use super::*;
use serde_json::{Map, Value};
use std::{process::Stdio, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

type Reply = Result<Json<ApiResponse<Value>>, ApiError>;

pub(super) async fn read(
    Extension(dir): Extension<PathBuf>,
    RoutePath(name): RoutePath<String>,
) -> Reply {
    Ok(Json(ApiResponse::success(
        plugins::settings::view(&dir, &name, None).map_err(map_err)?,
    )))
}

pub(super) async fn save(
    Extension(dir): Extension<PathBuf>,
    RoutePath(name): RoutePath<String>,
    Json(values): Json<Map<String, Value>>,
) -> Reply {
    Ok(Json(ApiResponse::success(
        plugins::settings::view(&dir, &name, Some(values)).map_err(map_err)?,
    )))
}

#[derive(Deserialize)]
pub(super) struct Action {
    values: Map<String, Value>,
    #[serde(default)]
    text: String,
}

fn failed() -> ApiError {
    ApiError::BadRequest("Plugin action failed. Check dependencies and credentials.".into())
}

pub(super) async fn run(
    Extension(dir): Extension<PathBuf>,
    RoutePath((name, action)): RoutePath<(String, String)>,
    Json(req): Json<Action>,
) -> Reply {
    let handler =
        plugins::settings::handler(&dir, &name, &action, req.values, &req.text).map_err(map_err)?;
    let mut cmd = tokio::process::Command::new("node");
    cmd.arg("--").arg(&handler.script).env_clear();
    for key in [
        "PATH",
        "HOME",
        "TMPDIR",
        "TEMP",
        "SystemRoot",
        "USERPROFILE",
        "LANG",
    ] {
        if let Some(v) = std::env::var_os(key) {
            cmd.env(key, v);
        }
    }
    let mut child = cmd
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| failed())?;
    let bytes = tokio::time::timeout(Duration::from_secs(45), async {
        let mut stdin = child.stdin.take().ok_or_else(failed)?;
        stdin
            .write_all(handler.input.to_string().as_bytes())
            .await
            .map_err(|_| failed())?;
        drop(stdin);
        let mut bytes = Vec::new();
        const MAX: u64 = 8 * 1024 * 1024;
        child
            .stdout
            .take()
            .ok_or_else(failed)?
            .take(MAX + 1)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| failed())?;
        if bytes.len() as u64 > MAX || !child.wait().await.map_err(|_| failed())?.success() {
            return Err(failed());
        }
        Ok(bytes)
    })
    .await
    .map_err(|_| failed())??;
    let mut result: Value = serde_json::from_slice(&bytes).map_err(|_| failed())?;
    let content = result.to_string();
    if handler.input["values"].as_object().is_some_and(|map| {
        map.iter().any(|(k, v)| {
            k.starts_with("secret:") && v.as_str().is_some_and(|key| content.contains(key))
        })
    }) {
        return Err(failed());
    }
    if let Some(code) = result["error"].as_str() {
        let msg = match code {
            "missing_key" => "API key required",
            "missing_voice" => "Select an available voice",
            "unavailable" => "Provider unavailable. Check installation, models or connection.",
            "rejected" => "Provider rejected the request. Check credentials and quota.",
            _ => return Err(failed()),
        };
        return Err(ApiError::BadRequest(msg.into()));
    }
    if action == "preview" {
        result = preview_media(&result).ok_or_else(failed)?;
    } else if !result["options"].as_array().is_some_and(|items| {
        items
            .iter()
            .all(|i| i["id"].is_string() && i["label"].is_string())
    }) {
        return Err(failed());
    }
    Ok(Json(ApiResponse::success(result)))
}

fn preview_media(result: &Value) -> Option<Value> {
    for (key, types) in [
        ("audio", &["wav", "mpeg"][..]),
        ("image", &["png", "jpeg", "webp"][..]),
        ("video", &["mp4", "webm"][..]),
    ] {
        if let Some(src) = result[key].as_str()
            && types
                .iter()
                .any(|mime| src.starts_with(&format!("data:{key}/{mime};base64,")))
        {
            return Some(serde_json::json!({(key):src}));
        }
    }
    None
}

#[test]
fn only_inline_preview_media() {
    use serde_json::json;
    for (key, mime) in [("audio", "wav"), ("video", "mp4"), ("image", "png")] {
        let value = json!({(key):format!("data:{key}/{mime};base64,AA==")});
        assert_eq!(preview_media(&value), Some(value));
    }
    assert!(
        preview_media(
            &json!({"image":"data:image/svg+xml;base64,AA==","video":"https://example.org"})
        )
        .is_none()
    );
}
