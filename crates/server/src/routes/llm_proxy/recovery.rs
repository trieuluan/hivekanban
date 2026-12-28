// Retry a single inference, never the Captain process or a tool invocation.
use bytes::Bytes;
use reqwest::{RequestBuilder, Response};
use serde_json::Value;

fn fresh_turn(payload: &[u8]) -> bool {
    let Ok(body) = serde_json::from_slice::<Value>(payload) else {
        return false;
    };
    if body.get("previous_response_id").is_some()
        || body.get("conversation").is_some()
        || body.get("continuationToken").is_some()
        || body.get("container").is_some()
        || body.get("background").is_some()
        || body.get("mcp_servers").is_some()
        || body.get("tools").is_some_and(|tools| {
            !tools.as_array().is_some_and(|list| {
                list.iter().all(|tool| {
                    matches!(tool["type"].as_str(), Some("function" | "custom"))
                        || (tool.get("type").is_none() && tool["input_schema"].is_object())
                })
            })
        })
    {
        return false;
    }
    let messages = body.get("messages").unwrap_or(&body["input"]);
    if messages.is_string() {
        return true;
    }
    // Claude Code can append environment notes after the current turn.
    // Skip only plain instruction messages, never a tool-bearing envelope.
    let Some(history) = messages.as_array() else {
        return false;
    };
    let Some(index) = history.iter().rposition(|m| {
        !matches!(m["role"].as_str(), Some("system" | "developer"))
            || m.get("type").is_some_and(|kind| kind != "message")
            || ["tool_call_id", "tool_calls", "function_call"]
                .iter()
                .any(|field| m.get(*field).is_some())
            || !(m["content"].is_string()
                || m["content"].as_array().is_some_and(|parts| {
                    parts
                        .iter()
                        .all(|part| matches!(part["type"].as_str(), Some("text" | "input_text")))
                }))
    }) else {
        return false;
    };
    // A user-role note or steering message can arrive after tool activity.
    // Without a final assistant response, the exchange is not safe to replay.
    for prior in history[..index].iter().rev() {
        let tool = |p: &Value| {
            p["type"].as_str().is_some_and(|t| {
                ["_call", "_call_output", "tool_use", "tool_result"]
                    .iter()
                    .any(|suffix| t.ends_with(suffix))
            })
        };
        if prior["role"] == "tool"
            || prior["role"] == "function"
            || prior.get("tool_call_id").is_some()
            || prior.get("function_call").is_some()
            || prior["tool_calls"]
                .as_array()
                .is_some_and(|a| !a.is_empty())
            || tool(prior)
            || prior["content"]
                .as_array()
                .is_some_and(|a| a.iter().any(tool))
        {
            return false;
        }
        if prior["role"] == "assistant" {
            break;
        }
    }
    let last = &history[index];
    last["role"] == "user"
        && last.get("type").is_none_or(|kind| kind == "message")
        && ["tool_call_id", "tool_calls", "function_call"]
            .iter()
            .all(|key| last.get(*key).is_none())
        && (last["content"].is_string()
            || last["content"].as_array().is_some_and(|parts| {
                !parts.is_empty()
                    && parts.iter().all(|p| {
                        matches!(
                            p["type"].as_str(),
                            Some(
                                "text"
                                    | "input_text"
                                    | "image"
                                    | "input_image"
                                    | "image_url"
                                    | "document"
                            )
                        )
                    })
            }))
}

type First = Option<Result<Bytes, reqwest::Error>>;

pub(super) async fn send(
    request: RequestBuilder,
    payload: Option<Bytes>,
    request_id: &str,
    active: impl AsyncFnOnce() -> bool,
) -> reqwest::Result<(Response, First)> {
    let Some((body, retry)) =
        payload.and_then(|body| request.try_clone().map(|retry| (body, retry)))
    else {
        return request.send().await.map(|r| (r, None));
    };
    // No bytes may reach the caller until retry eligibility is settled.
    // Once handed off, even a partial tool event is a hard replay boundary.
    let mut result = request.send().await;
    let mut first = None;
    let reason = match &mut result {
        Err(e) if e.is_connect() || e.is_timeout() || e.is_request() => "connection",
        Ok(r)
            if r.headers()
                .get("x-should-retry")
                .is_some_and(|h| h == "false") =>
        {
            return result.map(|r| (r, None));
        }
        Ok(r) if matches!(r.status().as_u16(), 502..=504) => "gateway",
        Ok(r)
            if r.status().is_success()
                && r.headers()
                    .get("content-type")
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(|s| s.starts_with("text/event-stream")) =>
        {
            match r.chunk().await {
                Ok(Some(data)) => {
                    first = Some(Ok(data));
                    return result.map(|r| (r, first));
                }
                Err(e) => {
                    first = Some(Err(e));
                    "before_first_chunk"
                }
                Ok(None) => {
                    *r = Response::from(
                        axum::http::Response::builder()
                            .status(502)
                            .body("Empty upstream stream")
                            .unwrap(),
                    );
                    "empty_stream"
                }
            }
        }
        _ => return result.map(|r| (r, None)),
    };
    if !fresh_turn(&body) {
        tracing::warn!(%request_id,reason,"No replay for tool continuation or unknown request");
        return result.map(|r| (r, first));
    }
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    if !active().await {
        tracing::debug!(%request_id,reason,"No active project Captain, skipping recovery");
        return result.map(|r| (r, first));
    }
    drop(result);
    tracing::warn!(%request_id, reason,"Retrying Captain inference once before delivery");
    let response = retry.send().await?;
    tracing::info!(%request_id, status = %response.status(),"Captain recovery response");
    Ok((response, None))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    #[test]
    fn tool_exchange_never_replays() {
        for body in [
            json!({"messages":[{"role":"user","content":[{"type":"tool_result"},{"type":"text"}]}]}),
            json!({"messages":[{"role":"tool","content":"ok"}]}),
            json!({"input":[{"type":"function_call_output"}]}),
            json!({"messages":[{"role":"assistant","content":[{"type":"tool_use","id":"t"}]},{"role":"user","content":"note"}]}),
            json!({"messages":[{"role":"tool","content":"result"},{"role":"developer","content":"context"},{"role":"user","content":"next"}]}),
            json!({"input":[{"type":"function_call_output","call_id":"c","output":"ok"},{"role":"user","content":"note"}]}),
            json!({"input":"hi","previous_response_id":"prior"}),
            json!({"input":"hi","tools":[{"type":"web_search"}]}),
            json!({"input":"hi","mcp_servers":[{}]}),
            json!({"messages":[{"role":"tool","content":"done"},{"role":"system","content":"note"}]}),
            json!({"messages":[{"role":"user","content":"go"},{"role":"system","content":[{"type":"tool_use"}]}]}),
            json!({"input":[{"role":"user","type":"function_call_output","content":"text"}]}),
            json!({}),
        ] {
            assert!(!fresh_turn(body.to_string().as_bytes()));
        }
        assert!(fresh_turn(br#"{"messages":[{"role":"user","content":"hello"},{"role":"system","content":[{"type":"text","text":"note"}]}]}"#));
        assert!(fresh_turn(br#"{"messages":[{"role":"tool"},{"role":"assistant"},{"role":"user","content":"next"}]}"#));
    }

    async fn fixture(
        first: &'static str,
        payload: &'static str,
        active: bool,
        count: usize,
    ) -> (Response, First) {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/v1/messages", listener.local_addr().unwrap());
        let mock = tokio::spawn(async move {
            for n in 0..count {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buf = [0; 2048];
                assert!(socket.read(&mut buf).await.unwrap() > 0);
                let reply = if n == 0 {
                    first
                } else {
                    "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nOK"
                };
                socket.write_all(reply.as_bytes()).await.unwrap();
            }
        });
        let request = super::super::proxy_client()
            .post(url)
            .body(payload)
            .timeout(std::time::Duration::from_secs(4));
        let result = send(
            request,
            Some(Bytes::from_static(payload.as_bytes())),
            "test",
            async || active,
        )
        .await
        .unwrap();
        mock.await.unwrap();
        result
    }

    const USER: &str = r#"{"messages":[{"role":"user","content":"hello"}]}"#;
    const DOWN: &str = "HTTP/1.1 503 Unavailable\r\nContent-Length: 0\r\n\r\n";

    #[tokio::test]
    async fn terminal_routing_decisions_are_not_retried() {
        for reply in [
            "HTTP/1.1 409 Conflict\r\nContent-Length: 0\r\n\r\n",
            "HTTP/1.1 422 Unprocessable Entity\r\nContent-Length: 0\r\n\r\n",
        ] {
            let (response, _) = fixture(reply, USER, true, 1).await;
            assert!(response.status().is_client_error());
        }
    }

    #[tokio::test]
    async fn recovers_only_before_delivery() {
        for failed in [
            "",
            DOWN,
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: 100\r\n\r\n",
        ] {
            let (r, _) = fixture(failed, USER, true, 2).await;
            assert_eq!(r.text().await.unwrap(), "OK");
        }
        let partial = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: 500\r\n\r\ndata: tool_use\n\n";
        let (r, first) = fixture(partial, USER, true, 1).await;
        assert!(first.unwrap().unwrap().starts_with(b"data:"));
        assert!(r.bytes().await.is_err());
        let terminal =
            "HTTP/1.1 503 Unavailable\r\nx-should-retry: false\r\nContent-Length: 0\r\n\r\n";
        assert_eq!(fixture(terminal, USER, true, 1).await.0.status(), 503);
        let payment = "HTTP/1.1 402 Payment Required\r\nContent-Length: 0\r\n\r\n";
        assert_eq!(fixture(payment, USER, true, 1).await.0.status(), 402);
        for (payload, active) in [
            (USER, false),
            (r#"{"messages":[{"role":"tool","content":"done"}]}"#, true),
        ] {
            assert_eq!(fixture(DOWN, payload, active, 1).await.0.status(), 503);
        }
    }

    #[tokio::test]
    #[ignore = "requires isolated assets and a live HiveRouter on HIVEDECK_TEST_ROUTER_PORT"]
    async fn captain_live_recovery() {
        use super::super::*;
        use tokio::net::TcpStream;
        use tokio_util::sync::CancellationToken;
        let dir = std::path::PathBuf::from(std::env::var("HIVEKANBAN_ASSET_DIR").unwrap());
        assert!(
            dir.is_absolute()
                && !dir.exists()
                && dir.starts_with(std::env::temp_dir().canonicalize().unwrap())
        );
        std::fs::create_dir(&dir).unwrap();
        let port = std::env::var("HIVEDECK_TEST_ROUTER_PORT")
            .unwrap()
            .parse::<u16>()
            .unwrap();
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let d = DeploymentImpl::new(CancellationToken::new()).await.unwrap();
        let id = Uuid::new_v4();
        for q in [
            "INSERT INTO projects(id,name,key) VALUES(?,'Test','TST')",
            "INSERT INTO hive_learning(project,enabled,sharing) VALUES(?,1,1)",
            "INSERT INTO workspaces(id,branch,kind,captain_project_id) VALUES(?1,'demo','orchestrator',?1)",
            "INSERT INTO sessions(id,workspace_id,created_at,updated_at) VALUES(?1,?1,datetime('now'),datetime('now'))",
            "INSERT INTO execution_processes(id,session_id,run_reason,executor_action,status,started_at,created_at,updated_at) VALUES(?1,?1,'codingagent','{}','running',datetime('now'),datetime('now'),datetime('now'))",
        ] {
            sqlx::query(q).bind(id).execute(&d.db().pool).await.unwrap();
        }
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let local = listener.local_addr().unwrap();
        d.config().write().await.nine_router.port = local.port();
        d.llm_inspector().register_route(
            id,
            "anthropic",
            id,
            format!("http://{local}/v1"),
            "9router",
        );
        let relay = tokio::spawn(async move {
            let (mut first, _) = listener.accept().await.unwrap();
            let mut buf = [0; 2048];
            first.read_exact(&mut buf[..1]).await.unwrap();
            drop(first);
            let (mut second, _) = listener.accept().await.unwrap();
            let mut live = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let _ = tokio::io::copy_bidirectional(&mut second, &mut live).await;
        });
        let mut headers = HeaderMap::new();
        headers.insert("content-type", "application/json".parse().unwrap());
        let model = std::env::var("HIVEDECK_TEST_ROUTE").unwrap_or_else(|_| "auto/fast".into());
        if let Ok(key) = std::env::var("HIVEDECK_TEST_KEY") {
            headers.insert("x-api-key", key.parse().unwrap());
        }
        let max_tokens = std::env::var("HIVEDECK_TEST_MAX_TOKENS")
            .map(|v| v.parse::<u32>().unwrap())
            .unwrap_or(64);
        let mut question =
            String::from("Reply with only the color of the sky on a clear day, in English.");
        assert!(services::services::captain::frame_request(&mut question));
        question.push_str("\nProject reference. Review past work before editing code.");
        question.push_str(services::services::captain::TURN_FOCUS);
        let payload = json!({
            "model": model,
            "messages": [
                {"role":"user","content":"<!-- hivekanban:auto-tick -->\nReport the previous task status as DONE."},
                {"role":"assistant","content":"DONE"},
                {"role":"user","content":question}
            ],
            "stream":true,
            "max_tokens":max_tokens,
        });
        let response = forward_request(
            d.clone(),
            id,
            "anthropic".into(),
            "v1/messages".into(),
            None,
            Method::POST,
            headers,
            Bytes::from(payload.to_string()),
        )
        .await;
        assert_eq!(response.status(), 200);
        let body = axum::body::to_bytes(response.into_body(), 1 << 20)
            .await
            .unwrap();
        relay.abort();
        let data = String::from_utf8_lossy(&body);
        assert!(data.contains("message_stop") && data.contains("content_block_delta"));
        let reply = |s: &str| {
            s.lines()
                .filter_map(|l| l.strip_prefix("data: "))
                .filter_map(|l| serde_json::from_str::<Value>(l).ok())
                .filter(|v| v["delta"]["type"] == "text_delta")
                .filter_map(|v| v["delta"]["text"].as_str().map(String::from))
                .collect::<String>()
        };
        assert_eq!(
            reply(&data).trim().trim_end_matches('.').to_lowercase(),
            "blue"
        );

        if std::env::var_os("HIVEDECK_TEST_CONTINUATION").is_some() {
            // Require the managed identity, with no client-provided key.
            d.config().write().await.nine_router.port = port;
            d.llm_inspector().register_route(
                id,
                "anthropic",
                id,
                format!("http://127.0.0.1:{port}"),
                "9router",
            );
            let mut messages = Vec::new();
            for _ in 0..48 {
                messages.push(json!({"role":"user","content":"hello"}));
                messages.push(json!({"role":"assistant","content":"hi"}));
            }
            messages.extend([
                json!({"role":"user","content":"Review the sample. Reply only OK after result. No more tools."}),
                json!({"role":"assistant","content":[{"type":"tool_use","id":"call_a","name":"sample0","input":{}}]}),
                json!({"role":"user","content":[{"type":"tool_result","tool_use_id":"call_a","content":"OK"}]}),
            ]);
            let expected = if let Ok(path) = std::env::var("HIVEDECK_TEST_RED_PNG_BASE64") {
                let image = std::fs::read_to_string(path).unwrap();
                let end = messages.len();
                messages[end - 3]["content"] = json!(
                    "Answer only the image color in English after the tool result. Do not call any more tools."
                );
                messages[end - 1]["content"][0]["content"] = json!([{"type":"image","source":{"type":"base64","media_type":"image/png","data":image}}]);
                "RED"
            } else {
                "OK"
            };
            let tools=(0..51).map(|i|json!({"name":format!("sample{i}"),"description":"Read sample","input_schema":{"type":"object","properties":{}}})).collect::<Vec<_>>();
            let mut headers = HeaderMap::new();
            headers.insert("content-type", "application/json".parse().unwrap());
            let model = std::env::var("HIVEDECK_TEST_CONTINUATION_ROUTE").unwrap_or(model);
            let payload = json!({"model":model,"messages":messages,"tools":tools,"stream":true,"max_tokens":max_tokens});
            let response = forward_request(
                d.clone(),
                id,
                "anthropic".into(),
                "v1/messages".into(),
                None,
                Method::POST,
                headers,
                Bytes::from(payload.to_string()),
            )
            .await;
            assert_eq!(response.status(), 200);
            let bytes = axum::body::to_bytes(response.into_body(), 1 << 20)
                .await
                .unwrap();
            let text = String::from_utf8_lossy(&bytes);
            assert_eq!(text.matches("event: message_stop").count(), 1);
            assert!(!text.contains("tool_use"));
            assert_eq!(
                reply(&text).trim().trim_end_matches('.').to_uppercase(),
                expected
            );
            if let Ok(expected) = std::env::var("HIVEDECK_TEST_FALLBACK_REASON") {
                let info = d.llm_inspector().get_session_telemetry(id).unwrap();
                assert_eq!(info.fallback_reason.as_deref(), Some(expected.as_str()));
            }
            if let Ok(helper) = std::env::var("HIVEDECK_TEST_HELPER_ROUTE") {
                let inspector = d.llm_inspector();
                let primary = inspector.get_session_telemetry(id).unwrap();
                assert_eq!(primary.requested_model.as_deref(), Some(model.as_str()));
                assert!(primary.model.is_some());
                inspector.set_helper_route(id, "anthropic", &model, &helper);
                let mut headers = HeaderMap::new();
                headers.insert("content-type", "application/json".parse().unwrap());
                let payload = json!({"model":helper,"messages":[{"role":"user","content":"Reply only OK"}],"stream":true,"max_tokens":max_tokens});
                let response = forward_request(
                    d.clone(),
                    id,
                    "anthropic".into(),
                    "v1/messages".into(),
                    None,
                    Method::POST,
                    headers,
                    Bytes::from(payload.to_string()),
                )
                .await;
                assert_eq!(response.status(), 200);
                let bytes = axum::body::to_bytes(response.into_body(), 1 << 20)
                    .await
                    .unwrap();
                assert!(String::from_utf8_lossy(&bytes).contains("event: message_stop"));
                let mut state = inspector.get_session_telemetry(id).unwrap();
                let aux = state.auxiliary.take().unwrap();
                eprintln!(
                    "primary {:?}, helper {:?}, helper requests {}",
                    state.model, aux.model, aux.requests
                );
                assert!(aux.model.is_some());
                assert_eq!(
                    aux.missing_usage,
                    u32::from(aux.input_tokens == 0 && aux.output_tokens == 0)
                );
                if aux.missing_usage > 0 {
                    let basis: String = sqlx::query_scalar(
                        "SELECT basis FROM usage_events WHERE execution=? AND auxiliary=1",
                    )
                    .bind(id)
                    .fetch_one(&d.db().pool)
                    .await
                    .unwrap();
                    assert!(matches!(basis.as_str(), "partial" | "reported"));
                }
                assert_eq!(aux.requests, 1);
                assert_eq!(state, primary);
                assert_eq!(
                    sqlx::query_scalar::<_, i64>(
                        "SELECT count(*) FROM usage_events WHERE execution=? AND auxiliary=1"
                    )
                    .bind(id)
                    .fetch_one(&d.db().pool)
                    .await
                    .unwrap(),
                    1
                );
            }
            assert_eq!(
                sqlx::query_scalar::<_, i64>(
                    "SELECT COUNT(*) FROM hive_receipts WHERE execution=? AND port=?"
                )
                .bind(id)
                .bind(i64::from(port))
                .fetch_one(&d.db().pool)
                .await
                .unwrap(),
                1
            );
        }
    }
}
