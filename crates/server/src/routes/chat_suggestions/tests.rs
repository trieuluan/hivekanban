use super::*;

fn draft() -> Draft {
    Draft {
        provider: Provider::Router,
        model: "fast".into(),
        base_url: String::new(),
        prefix: "check".into(),
        next: false,
        context: "{}".into(),
    }
}
#[test]
fn config_migrates_and_rejects_stale_requests() {
    let mut old = serde_json::to_value(Config::default()).unwrap();
    old.as_object_mut().unwrap().remove("suggestion_provider");
    old["chat_suggestions_router"] = json!(true);
    let mut c: Config = serde_json::from_value(old).unwrap();
    assert_eq!(c.suggestion_provider, Provider::Router);
    let mut d = draft();
    c.suggestion_model = d.model.clone();
    assert!(SuggestionService::resolve(&c, &d).is_none());
    c.chat_suggestions = true;
    assert!(SuggestionService::resolve(&c, &d).is_some());
    d.next = true;
    d.prefix.clear();
    assert!(SuggestionService::resolve(&c, &d).is_none());
    c.next_prompt = true;
    assert!(SuggestionService::resolve(&c, &d).is_some());
    for p in [
        Provider::Openai,
        Provider::Ollama,
        Provider::Claude,
        Provider::Codex,
        Provider::Gemini,
    ] {
        d.provider = p;
        assert!(SuggestionService::resolve(&c, &d).is_none());
        c.suggestion_provider = p;
        assert!(SuggestionService::resolve(&c, &d).is_some());
    }
    d.model = "--bad".into();
    c.suggestion_model = d.model.clone();
    assert!(SuggestionService::resolve(&c, &d).is_none());
}

#[tokio::test]
async fn credential_bound_to_endpoint() {
    for url in [
        "http://example.com",
        "file:///tmp",
        "https://a:b@host",
        "https://host/?key=1",
    ] {
        assert!(endpoint(url).is_none())
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("key");
    save_key(
        &path,
        Credential {
            base_url: "https://example.org/v1".into(),
            key: "test".into(),
        },
    )
    .unwrap();
    assert_eq!(
        key_for(&path, &endpoint("https://example.org/v1/").unwrap())
            .await
            .as_deref(),
        Some("test")
    );
    assert!(
        key_for(&path, &endpoint("https://example.org/other").unwrap())
            .await
            .is_none()
    );
    save_key(
        &path,
        Credential {
            base_url: String::new(),
            key: String::new(),
        },
    )
    .unwrap();
    assert!(!path.exists());
}
#[tokio::test]
async fn stateless_completion_rejects_multiline() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let app = Router::new().route(
        "/v1/chat/completions",
        post(|Json(body): Json<serde_json::Value>| async move {
            if body["messages"][0]["content"]
                .as_str()
                .unwrap()
                .contains("next message")
            {
                assert_eq!(body["max_tokens"], 256);
            } else {
                let long = body["messages"][1]["content"]
                    .as_str()
                    .unwrap()
                    .contains("long mode");
                assert_eq!(body["max_tokens"], if long { 128 } else { 64 });
            }
            assert_eq!(body["model"], "fast");
            assert!(body.get("tools").is_none());
            let text = if body["messages"][1]["content"]
                .as_str()
                .unwrap()
                .contains("multiline")
            {
                "bad\ntext"
            } else if body["messages"][1]["content"]
                .as_str()
                .unwrap()
                .contains("extended")
            {
                return Json(json!({"choices":[{"message":{"content":"long draft ".repeat(40)}}]}));
            } else {
                " logs"
            };
            Json(json!({"choices":[{"message":{"content":text}}]}))
        }),
    );
    let handle = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let mut d = draft();
    for provider in [Provider::Router, Provider::Openai, Provider::Ollama] {
        let service = SuggestionService {
            provider,
            model: "fast".into(),
            base: format!("http://127.0.0.1:{port}/v1"),
            long: false,
        };
        assert_eq!(service.complete(&d).await.as_deref(), Some(" logs"));
    }
    d.context = "multiline".into();
    let service = SuggestionService {
        provider: Provider::Router,
        model: "fast".into(),
        base: format!("http://127.0.0.1:{port}/v1"),
        long: false,
    };
    assert!(service.complete(&d).await.is_none());
    d.next = true;
    d.prefix.clear();
    d.context = "pending decision".into();
    assert_eq!(service.complete(&d).await.as_deref(), Some("logs"));
    d.context = "extended".into();
    assert!(service.complete(&d).await.unwrap().len() > 384);
    d.next = false;
    d.prefix = "check".into();
    assert!(service.complete(&d).await.unwrap().len() > 384);
    d.context = "long mode".into();
    let service = SuggestionService {
        long: true,
        ..service
    };
    assert_eq!(service.complete(&d).await.as_deref(), Some(" logs"));
    handle.abort();
}

#[test]
fn sanitize_completion_strips_think_and_quotes_and_preserves_inline_space() {
    assert_eq!(
        sanitize_completion("<think>reasoning\nhere</think> logs", false).as_deref(),
        Some(" logs")
    );
    assert_eq!(
        sanitize_completion(
            "<think>reasoning</think>\n\"What do you recommend next?\"",
            true
        )
        .as_deref(),
        Some("What do you recommend next?")
    );
    assert!(sanitize_completion("<think>unclosed reasoning", false).is_none());
    assert!(sanitize_completion("line1\nline2", false).is_none());
}

#[tokio::test]
async fn key_status_reports_binding_without_exposing_secret() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("key");
    let initial = read_key_status(&path, "https://api.openai.com/v1").await;
    assert!(!initial.has_key);
    assert!(initial.bound_base_url.is_none());
    assert!(!initial.matches_current_url);

    save_key(
        &path,
        Credential {
            base_url: "https://api.openai.com/v1".into(),
            key: "sk-super-secret".into(),
        },
    )
    .unwrap();

    let matching = read_key_status(&path, "https://api.openai.com/v1/").await;
    assert!(matching.has_key);
    assert_eq!(
        matching.bound_base_url.as_deref(),
        Some("https://api.openai.com/v1")
    );
    assert!(matching.matches_current_url);

    let mismatched = read_key_status(&path, "https://other.example.com/v1").await;
    assert!(mismatched.has_key);
    assert!(!mismatched.matches_current_url);
}
