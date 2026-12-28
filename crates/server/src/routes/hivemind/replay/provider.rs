use super::super::feedback_key;
use super::{ApiError, Value, error, invalid, json};
use std::time::Duration;

fn client() -> Result<reqwest::Client, ApiError> {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|_| invalid())
}

fn auth(port: u16, req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    if let Some(key) = feedback_key(port) {
        req.bearer_auth(key)
    } else {
        req
    }
}

async fn body(mut res: reqwest::Response, limit: usize) -> Result<Value, ApiError> {
    if !res.status().is_success() {
        return Err(error(&format!(
            "Replay model returned HTTP {}.",
            res.status()
        )));
    }
    let mut bytes = vec![];
    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|_| error("Incomplete model response."))?
    {
        if bytes.len() + chunk.len() > limit {
            return Err(error("Replay model response too large."));
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| error("Expected a JSON chat response."))
}

pub(in crate::routes::hivemind) async fn models(port: u16) -> Result<Vec<String>, ApiError> {
    let res = auth(
        port,
        client()?.get(format!("http://127.0.0.1:{port}/v1/models")),
    )
    .timeout(Duration::from_secs(15))
    .send()
    .await
    .map_err(|_| error("HiveRouter is unavailable."))?;
    let data = body(res, 8 * 1024 * 1024).await?;
    let mut ids: Vec<_> = data["data"]
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .filter_map(|row| {
            let id = row["id"].as_str()?;
            if id == "auto" || (id.starts_with("auto/") && row["owned_by"] != "hiverouter-auto") {
                return None;
            }
            Some(id)
        })
        .filter(|s| !s.is_empty() && s.len() <= 256)
        .map(str::to_owned)
        .collect();
    ids.sort();
    ids.dedup();
    Ok(ids)
}

pub struct Provider {
    pub(super) session: String,
    port: u16,
    router: bool,
    requested: String,
    pub resolved: Option<String>,
    pub(super) background: bool,
    pub calls: usize,
    pub(super) usage: super::metrics::Usage,
}
impl Provider {
    pub async fn new(port: u16, route: &str, model: &str, consent: bool) -> Result<Self, ApiError> {
        let (router, port, requested) = match route {
            "ollama" => {
                let (local_port, name) =
                    super::edit::local().ok_or_else(|| error("Configure local Ollama first."))?;
                if model != name {
                    return Err(invalid());
                }
                (false, local_port, name)
            }
            "hiverouter" if consent => {
                if !models(port).await?.iter().any(|m| m == model) {
                    return Err(error(
                        "Refresh the HiveRouter catalog and select an available model.",
                    ));
                }
                (true, port, model.to_owned())
            }
            _ => return Err(invalid()),
        };
        Ok(Self {
            session: uuid::Uuid::new_v4().to_string(),
            port,
            router,
            requested,
            resolved: None,
            background: false,
            calls: 0,
            usage: Default::default(),
        })
    }

    pub async fn ask(
        &mut self,
        system: &str,
        user: &str,
        action: &str,
    ) -> Result<String, ApiError> {
        if self.calls >= 10 {
            return Err(error("Replay request budget exhausted."));
        }
        self.calls += 1;
        let path = if self.router {
            "v1/chat/completions"
        } else {
            "api/chat"
        };
        let req = client()?.post(format!("http://127.0.0.1:{}/{path}", self.port));
        let mut payload = json!({"model":self.requested,"stream":false,"messages":[{"role":"system","content":system},{"role":"user","content":user}]});
        let edit = matches!(action, "edit" | "lines");
        let limit = if edit || action == "author" {
            1600
        } else {
            256
        };
        let schema = if action == "author" {
            Some(super::auto::author::schema())
        } else if action == "review" {
            Some(
                json!({"type":"object","additionalProperties":false,"required":["decision"],"properties":{"decision":{"type":"string","enum":["APPROVE","REVISE"]}}}),
            )
        } else if edit {
            let data: Value = serde_json::from_str(user).map_err(|_| invalid())?;
            let paths = data["files"]
                .as_object()
                .ok_or_else(invalid)?
                .keys()
                .collect::<Vec<_>>();
            let (key, def) = if action == "lines" {
                ("line", json!({"type":"integer","minimum":1}))
            } else {
                ("find", json!({"type":"string"}))
            };
            Some(json!({
                "type":"object","additionalProperties":false,"required":["edits"],
                "properties":{"edits":{"type":"array","minItems":1,"maxItems":16,
                "items":{"type":"object","additionalProperties":false,"required":["path",key,"replace"],
                  "properties":{"path":{"type":"string","enum":paths},(key):def,"replace":{"type":"string"}}}}}
            }))
        } else {
            None
        };
        let req = if self.router {
            payload["temperature"] = json!(0);
            payload["max_tokens"] = json!(limit);
            if let Some(schema) = schema {
                payload["response_format"] = json!({"type":"json_schema","json_schema":{"name":"hive_replay","schema":schema}});
            }
            let req = auth(self.port, req).header("x-session-id", &self.session);
            if self.background {
                req.header("x-hiverouter-background", "benchmark")
            } else {
                req
            }
        } else {
            payload["options"] = json!({"temperature":0,"seed":42,"num_predict":limit});
            if let Some(schema) = schema {
                payload["format"] = schema
            }
            req
        };
        let response = req
            .json(&payload)
            .send()
            .await
            .map_err(|_| error("Replay model unreachable or timed out."))?;
        let header = response
            .headers()
            .get("x-9router-model")
            .and_then(|h| h.to_str().ok())
            .map(str::to_owned);
        let data = body(response, 131072).await?;
        let actual = header
            .as_deref()
            .filter(|_| self.router)
            .or_else(|| data["model"].as_str())
            .filter(|s| !s.is_empty() && s.len() <= 256 && !s.starts_with("auto/") && *s != "auto")
            .ok_or_else(|| error("Missing resolved model."))?;
        if (!self.router && actual != self.requested)
            || self.resolved.get_or_insert_with(|| actual.to_string()) != actual
        {
            return Err(error("Resolved model changed. Pin one model and retry."));
        }
        self.usage.record(&data);
        let text = if self.router {
            &data["choices"][0]["message"]["content"]
        } else {
            &data["message"]["content"]
        };
        Ok(text.as_str().unwrap_or_default().trim().to_string())
    }
}

impl Provider {
    pub(super) async fn responses(&mut self, request: &Value) -> Result<String, ApiError> {
        if !self.router || request["input"].as_array().is_none() {
            return Err(invalid());
        }
        // Never forward arbitrary headers, remote tools, prior response IDs or URLs.
        let mut data = json!({"model":self.requested,"stream":true,"store":false});
        for key in [
            "input",
            "instructions",
            "tools",
            "tool_choice",
            "parallel_tool_calls",
            "reasoning",
            "include",
            "text",
        ] {
            if let Some(value) = request.get(key) {
                data[key] = value.clone();
            }
        }
        if data["tools"].as_array().is_some_and(|tools| {
            tools.iter().any(|t| {
                !matches!(
                    t["type"].as_str(),
                    Some("function" | "custom" | "namespace")
                )
            })
        }) {
            return Err(error("Unsupported remote Codex tool."));
        }
        self.calls += 1;
        let mut res = auth(
            self.port,
            client()?.post(format!("http://127.0.0.1:{}/v1/responses", self.port)),
        )
        .header("x-session-id", &self.session)
        .header(
            "x-hiverouter-background",
            if self.background {
                "benchmark"
            } else {
                "manual"
            },
        )
        .timeout(Duration::from_secs(180))
        .json(&data)
        .send()
        .await
        .map_err(|_| error("HiveRouter Responses unavailable."))?;
        if !res.status().is_success() {
            return Err(error(&format!(
                "HiveRouter Responses returned {}.",
                res.status()
            )));
        }
        let actual = res
            .headers()
            .get("x-9router-model")
            .and_then(|v| v.to_str().ok())
            .filter(|s| !s.is_empty() && s.len() <= 256)
            .ok_or_else(|| error("Missing HiveRouter model identity."))?;
        if self.resolved.get_or_insert_with(|| actual.to_owned()) != actual {
            return Err(error("HiveRouter switched model."));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = res
            .chunk()
            .await
            .map_err(|_| error("Interrupted Responses stream."))?
        {
            if bytes.len() + chunk.len() > 8_000_000 {
                return Err(error("Codex response too large."));
            }
            bytes.extend_from_slice(&chunk);
        }
        let stream = String::from_utf8(bytes).map_err(|_| invalid())?;
        self.usage.stream(&stream);
        Ok(stream)
    }
}
