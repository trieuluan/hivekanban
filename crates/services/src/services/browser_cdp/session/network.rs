use super::*;
use crate::services::browser_cdp::automation::{Routes, local_origin, validate_routes};

#[derive(Default)]
pub(super) struct Network {
    log: VecDeque<Value>,
    frames: VecDeque<Value>,
    routes: Routes,
    origin: String,
    generation: u64,
    throttled: bool,
}

impl Network {
    fn push(&mut self, entry: Value) {
        if self.log.len() >= MAX_DIAGNOSTIC_LOGS {
            self.log.pop_front();
        }
        self.log.push_back(entry);
    }
    fn record(&mut self, method: &str, p: &Value) {
        let id = &p["requestId"];
        match method {
            "Network.requestWillBeSent" => {
                let Ok(url) = url::Url::parse(p["request"]["url"].as_str().unwrap_or("")) else {
                    return;
                };
                if !matches!(url.scheme(), "http" | "https") {
                    return;
                }
                self.push(json!({
                    "request_id":id, "origin":url.origin().ascii_serialization(), "path":url.path(),
                    "method":p["request"]["method"], "timestamp":p["timestamp"],
                    "has_body":p["request"]["hasPostData"]==true
                }));
            }
            "Network.webSocketCreated" => {
                if let Ok(mut url) = url::Url::parse(p["url"].as_str().unwrap_or_default()) {
                    let scheme = if url.scheme() == "wss" {
                        "https"
                    } else {
                        "http"
                    };
                    let _ = url.set_scheme(scheme);
                    self.push(json!({"request_id":id,"origin":url.origin().ascii_serialization(),"path":url.path(),"socket":true}));
                }
            }
            "Network.webSocketFrameReceived" | "Network.webSocketFrameSent" => {
                if p["response"]["opcode"] == 1
                    && p["response"]["payloadData"]
                        .as_str()
                        .is_some_and(|s| s.len() <= 4096)
                    && self.log.iter().any(|e| {
                        e["request_id"] == *id
                            && e["socket"] == true
                            && local_origin(e["origin"].as_str().unwrap_or_default()).is_ok()
                    })
                {
                    let body = json_body(&p["response"]["payloadData"]);
                    if body.is_object() || body.is_array() {
                        if self.frames.len() >= 20 {
                            self.frames.pop_front();
                        }
                        self.frames
                            .push_back(json!({"socket_id":id,"event":method,"body":body}));
                    }
                }
                self.push(json!({"socket_id":id,"event":method,"timestamp":p["timestamp"],"size":p["response"]["payloadData"].as_str().map(str::len)}));
            }
            "Network.responseReceived" | "Network.loadingFailed" | "Network.loadingFinished" => {
                let Some(entry) = self.log.iter_mut().rev().find(|e| e["request_id"] == *id) else {
                    return;
                };
                if method == "Network.responseReceived" {
                    entry["status"] = p["response"]["status"].clone();
                    entry["protocol"] = p["response"]["protocol"].clone();
                    entry["cached"] = p["response"]["fromDiskCache"].clone();
                    entry["timing"] = p["response"]["timing"].clone();
                    entry["mime"] = p["response"]["mimeType"].clone();
                } else {
                    entry["encoded_bytes"] = p["encodedDataLength"].clone();
                    entry["duration_ms"] = json!(
                        ((p["timestamp"].as_f64().unwrap_or_default()
                            - entry["timestamp"].as_f64().unwrap_or_default())
                            * 1000.)
                            .round()
                    );
                    entry["error"] = p["errorText"].clone();
                }
            }
            _ => {}
        }
    }
    fn intercept(&mut self, p: &Value) -> (&'static str, Value) {
        let id = &p["requestId"];
        let req = &p["request"];
        if self.routes.is_empty() {
            return ("Fetch.continueRequest", json!({"requestId":id}));
        }
        let parsed = url::Url::parse(req["url"].as_str().unwrap_or("")).ok();
        if let Some(url) = parsed
            && url.origin().ascii_serialization() == self.origin
            && req["method"] == "GET"
        {
            if let Some(value) = self.routes.get(url.path()) {
                if let Some(entry) = self
                    .log
                    .iter_mut()
                    .rev()
                    .find(|e| e["request_id"] == p["networkId"])
                {
                    entry["mocked"] = json!(true);
                }
                return (
                    "Fetch.fulfillRequest",
                    json!({
                        "requestId":id,"responseCode":200,
                        "responseHeaders":[
                            {"name":"Content-Type","value":"application/json"},
                            {"name":"Cache-Control","value":"no-store"}
                        ],
                        "body":base64::engine::general_purpose::STANDARD.encode(value.to_string())
                    }),
                );
            }
            if url.path() != "/api"
                && !url.path().starts_with("/api/")
                && !matches!(p["resourceType"].as_str(), Some("Fetch" | "XHR"))
            {
                return ("Fetch.continueRequest", json!({"requestId":id}));
            }
        }
        (
            "Fetch.failRequest",
            json!({"requestId":id,"errorReason":"BlockedByClient"}),
        )
    }
}

impl WorkspaceBrowserSession {
    pub(super) async fn command(&self, method: &str, params: Value) -> Result<Value> {
        self.browser
            .transport
            .call(Some(&self.session_id), method, params)
            .await
    }
    pub(super) async fn network_event(&self, method: &str, p: &Value) {
        if method == "Fetch.requestPaused" {
            let (method, data) = self.qa.lock().await.intercept(p);
            if self.command(method, data).await.is_err() {
                let _ = self
                    .command(
                        "Fetch.failRequest",
                        json!({"requestId":p["requestId"],"errorReason":"Failed"}),
                    )
                    .await;
            }
        } else {
            self.qa.lock().await.record(method, p);
        }
    }
    pub async fn requests(&self, id: Option<String>, clear: bool) -> Result<Value> {
        let mut qa = self.qa.lock().await;
        let Some(id) = id else {
            let out = json!({"requests":qa.log,"mock_paths":qa.routes.keys().collect::<Vec<_>>()});
            if clear {
                qa.log.clear();
                qa.frames.clear();
            }
            return Ok(out);
        };
        let mut entry = qa
            .log
            .iter()
            .rev()
            .find(|e| e["request_id"] == id)
            .cloned()
            .context("Unknown request_id")?;
        if entry["socket"] == true {
            entry["frames"] = json!(
                qa.frames
                    .iter()
                    .filter(|v| v["socket_id"] == id)
                    .collect::<Vec<_>>()
            );
        }
        drop(qa);
        let current = self.eval_js("location.origin").await?;
        anyhow::ensure!(
            current == entry["origin"] && local_origin(current.as_str().unwrap_or("")).is_ok(),
            "Detail only available for same-origin local requests"
        );
        if entry["has_body"] == true
            && let Ok(body) = self
                .command("Network.getRequestPostData", json!({"requestId":id}))
                .await
        {
            entry["payload"] = json_body(&body["postData"]);
        }
        if entry["mime"].as_str().is_some_and(|s| s.contains("json")) {
            let body = self
                .command("Network.getResponseBody", json!({"requestId":id}))
                .await?;
            entry["body"] = json_body(&body["body"]);
        }
        Ok(entry)
    }

    fn expire(self: &Arc<Self>, generation: u64) {
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(300)).await;
            if let Some(s) = weak.upgrade() {
                let mut qa = s.qa.lock().await;
                if qa.generation == generation {
                    let _ = s.reset_locked(&mut qa).await;
                }
            }
        });
    }
    pub async fn mock_routes(
        self: &Arc<Self>,
        origin: String,
        routes: Routes,
        reload: bool,
        start_path: Option<String>,
    ) -> Result<Value> {
        validate_routes(&origin, &routes)?;
        crate::services::browser_cdp::automation::validate_start_path(
            start_path.as_deref(),
            reload,
        )?;
        let start_url = if let Some(path) = start_path {
            anyhow::ensure!(
                self.eval_js("location.href").await? == "about:blank",
                "Open about:blank first"
            );
            Some(format!("{origin}{path}"))
        } else {
            anyhow::ensure!(
                self.eval_js("location.origin").await? == origin,
                "Origin must match local tab"
            );
            None
        };
        let mut qa = self.qa.lock().await;
        self.command("Network.setBypassServiceWorker", json!({"bypass":true}))
            .await?;
        if let Err(e) = self
            .command(
                "Fetch.enable",
                json!({"patterns":[{"urlPattern":"*","requestStage":"Request"}]}),
            )
            .await
        {
            let _ = self
                .command("Network.setBypassServiceWorker", json!({"bypass":false}))
                .await;
            return Err(e);
        }
        qa.origin = origin;
        qa.routes = routes;
        qa.generation += 1;
        self.expire(qa.generation);
        let result =
            json!({"mock_paths":qa.routes.keys().collect::<Vec<_>>(),"expires_in_seconds":300});
        drop(qa);
        if let Some(url) = start_url {
            self.navigate_with_routes(&url).await?;
        } else if reload {
            self.reload().await?;
        }
        Ok(result)
    }
    pub async fn network_mode(self: &Arc<Self>, mode: &str) -> Result<()> {
        local_origin(
            self.eval_js("location.origin")
                .await?
                .as_str()
                .unwrap_or(""),
        )?;
        anyhow::ensure!(
            matches!(mode, "offline" | "slow" | "online"),
            "Expected offline, slow or online"
        );
        let mut qa = self.qa.lock().await;
        let slow = mode == "slow";
        self.command(
            "Network.emulateNetworkConditions",
            json!({
                "offline":mode=="offline","latency":if slow{400}else{0},
                "downloadThroughput":if slow{64000}else{-1},
                "uploadThroughput":if slow{32000}else{-1}
            }),
        )
        .await?;
        qa.throttled = mode != "online";
        qa.generation += 1;
        self.expire(qa.generation);
        Ok(())
    }
    pub async fn reset_routes(&self) -> Result<()> {
        self.dialog.lock().await.take();
        let mut qa = self.qa.lock().await;
        self.reset_locked(&mut qa).await
    }
    async fn reset_locked(&self, qa: &mut Network) -> Result<()> {
        if !qa.routes.is_empty() {
            self.command("Fetch.disable", json!({})).await?;
            self.command("Network.setBypassServiceWorker", json!({"bypass":false}))
                .await?;
            qa.routes.clear();
        }
        if qa.throttled {
            self.command(
                "Network.emulateNetworkConditions",
                json!({"offline":false,"latency":0,"downloadThroughput":-1,"uploadThroughput":-1}),
            )
            .await?;
            qa.throttled = false;
        }
        qa.generation += 1;
        Ok(())
    }
}

fn json_body(raw: &Value) -> Value {
    fn redact(v: &mut Value) {
        match v {
            Value::Object(obj) => {
                for (key, value) in obj {
                    if [
                        "auth", "password", "secret", "token", "cookie", "key", "session",
                    ]
                    .iter()
                    .any(|word| key.to_lowercase().contains(word))
                    {
                        *value = json!("[redacted]");
                    } else {
                        redact(value)
                    }
                }
            }
            Value::Array(items) => {
                for item in items {
                    redact(item)
                }
            }
            _ => {}
        }
    }
    let mut v = raw
        .as_str()
        .filter(|s| s.len() <= 65536)
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or(Value::Null);
    redact(&mut v);
    v
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::browser_cdp::automation::{Gesture, keys, probe};

    #[test]
    fn preview_network_scope_and_redaction() {
        let origin = "http://localhost:1234";
        let routes = Routes::from([("/api/trace".into(), json!({"ok":true}))]);
        assert!(validate_routes(origin, &routes).is_ok());
        assert!(validate_routes("https://example.org", &routes).is_err());
        assert!(
            validate_routes(origin, &Routes::from([("/api/../admin".into(), json!({}))])).is_err()
        );
        let mut qa = Network {
            origin: origin.into(),
            routes,
            ..Default::default()
        };
        qa.record(
            "Network.webSocketCreated",
            &json!({"requestId":"socket","url":"ws://localhost:1234/chat?token=secret"}),
        );
        qa.record("Network.webSocketFrameReceived",&json!({"requestId":"socket","response":{"opcode":1,"payloadData":r#"{"token":"secret","n":4}"#}}));
        assert_eq!(qa.frames[0]["body"], json!({"token":"[redacted]","n":4}));
        assert!(!json!(qa.log).to_string().contains("secret"));
        for (method, url) in [
            ("POST", "http://localhost:1234/api/trace"),
            ("GET", "http://localhost:1234/api/other"),
            ("GET", "http://localhost:1235/api/trace"),
        ] {
            assert_eq!(
                qa.intercept(&json!({"request":{"method":method,"url":url}}))
                    .0,
                "Fetch.failRequest"
            );
        }
        assert_eq!(
            json_body(&json!(r#"{"nested":[{"access_token":"private"}]}"#))["nested"][0]["access_token"],
            "[redacted]"
        );
    }

    #[tokio::test]
    #[ignore = "requires a local Chrome install"]
    async fn preview_chrome_smoke() -> Result<()> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let origin = format!("http://{}", listener.local_addr()?);
        let hits = Arc::new(AtomicUsize::new(0));
        let count = hits.clone();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let count = count.clone();
                tokio::spawn(async move {
                    let mut buf = [0; 4096];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    let api = String::from_utf8_lossy(&buf[..n]).contains(" /api/");
                    let (mime, body) = if api {
                        count.fetch_add(1, Ordering::SeqCst);
                        ("application/json", r#"{"source":"server"}"#)
                    } else {
                        (
                            "text/html",
                            r#"<meta name="viewport" content="width=device-width"><button id="layers" onclick="d.showModal()">Layers</button><dialog id="d">test</dialog><script>window.initial=fetch('/api/trace').then(r=>r.json()).then(v=>v.source);window.touches=0;document.addEventListener('touchstart',()=>touches++)</script>"#,
                        )
                    };
                    let _=stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",body.len()).as_bytes()).await;
                });
            }
        });
        let browser = ProjectBrowser::spawn(&format!("qa-{}", Uuid::new_v4()), None).await?;
        let s = WorkspaceBrowserSession::attach(Uuid::new_v4(), "qa".into(), browser).await?;
        s.set_viewport(320, 568, true).await?;
        s.mock_routes(
            origin.clone(),
            Routes::from([("/api/trace".into(), json!({"source":"fixture"}))]),
            false,
            Some("/".into()),
        )
        .await?;
        assert_eq!(s.eval_js("window.initial").await?, "fixture");
        assert_eq!(s.eval_js("navigator.maxTouchPoints").await?, 5);
        let snap = s.snapshot().await?;
        s.eval_js("layers.disabled=true;true").await?;
        assert!(s.click_target(&snap.elements[0].ref_id).await.is_err());
        assert!(!s.state_snapshot().await.agent_active);
        s.eval_js("layers.disabled=false;layers.style.marginTop='100px';true")
            .await?;
        s.click_target(&snap.elements[0].ref_id).await?;
        assert_eq!(s.eval_js("d.open").await?, true);
        s.run_input(&keys("Escape", "press")?).await?;
        s.eval_js(&probe(
            json!({"target":"#layers","condition":"focused","timeout_ms":1000}),
        ))
        .await?;
        assert_eq!(s.eval_js("d.open").await?, false);
        let g: Gesture =
            serde_json::from_value(json!({"kind":"swipe","x":200,"y":350,"end_x":55,"end_y":350}))?;
        s.run_input(&g.plan()?).await?;
        assert_eq!(s.eval_js("touches").await?, 1);
        s.eval_js("window.dragged=false;document.onmousemove=e=>{if(e.isTrusted && e.buttons===1)dragged=true};true").await?;
        let drag: Gesture =
            serde_json::from_value(json!({"kind":"drag","x":50,"y":160,"end_x":190,"end_y":205}))?;
        s.run_input(&drag.plan()?).await?;
        assert_eq!(s.eval_js("dragged").await?, true);
        s.eval_js("const edit=document.createElement('input');document.body.append(edit);edit.value='test';edit.focus();true").await?;
        s.run_input(&keys("Ctrl+a", "press")?).await?;
        assert_eq!(s.eval_js("edit.selectionEnd-edit.selectionStart").await?, 4);
        s.mock_routes(
            origin,
            Routes::from([("/api/trace".into(), json!({"source":"fixture"}))]),
            false,
            None,
        )
        .await?;
        let fetch = "fetch('/api/trace').then(r=>r.json()).then(r=>r.source)";
        assert_eq!(s.eval_js(fetch).await?, "fixture");
        assert!(s.eval_js("fetch('/api/other')").await.is_err());
        assert!(
            s.eval_js("fetch('/api/trace',{method:'POST'})")
                .await
                .is_err()
        );
        assert_eq!(hits.load(Ordering::SeqCst), 0);
        let log = s.requests(None, false).await?;
        let id = log["requests"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["mocked"] == true)
            .context("Missing mock evidence")?["request_id"]
            .as_str()
            .unwrap();
        assert_eq!(
            s.requests(Some(id.into()), false).await?["body"]["source"],
            "fixture"
        );
        s.set_user_took_over(true).await;
        assert!(s.run_input(&keys("Enter", "press")?).await.is_err());
        assert_eq!(s.eval_js(fetch).await?, "server");
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        s.set_user_took_over(false).await;
        s.set_scaled_viewport(720, 450, false, 200).await?;
        assert_eq!(
            s.eval_js("[innerWidth,devicePixelRatio,navigator.maxTouchPoints]")
                .await?,
            json!([720, 2, 0])
        );
        s.network_mode("offline").await?;
        assert!(s.eval_js(fetch).await.is_err());
        s.reset_routes().await?;
        assert_eq!(s.eval_js(fetch).await?, "server");
        Ok(())
    }
}
