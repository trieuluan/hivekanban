use super::{ApiError, Value, error, invalid, json};
use serde::Deserialize;

#[derive(Deserialize)]
pub struct Edit {
    pub find: String,
    pub replace: String,
}

pub fn local() -> Option<(u16, String)> {
    let port = std::env::var("HIVEDECK_BENCHMARK_OLLAMA_PORT")
        .ok()?
        .parse()
        .ok()?;
    let model = super::super::benchmark::model()?;
    if model.to_ascii_lowercase().contains("cloud") || model.starts_with("auto/") {
        return None;
    }
    Some((port, model))
}

pub async fn generate(
    port: u16,
    model: &str,
    instructions: &str,
    task: &str,
    snippet: &str,
) -> Result<Option<Edit>, ApiError> {
    let failed = || error("Local model unavailable. Check Ollama and its installed model.");
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|_| failed())?;
    let mut response=client.post(format!("http://127.0.0.1:{port}/api/chat"))
        .json(&json!({"model":model,"stream":false,"options":{"temperature":0,"seed":42,"num_predict":1024},
          "format":{"type":"object","required":["find","replace"],"properties":{"find":{"type":"string"},"replace":{"type":"string"}}},
          "messages":[{"role":"system","content":format!("You are a coding agent. {instructions}")},
          {"role":"user","content":format!("Task: {task}\nReturn a minimal single edit as JSON. find must be a unique literal substring copied exactly from the original code. replace is its replacement.\nOriginal code:\n{snippet}")}]}))
        .send().await.and_then(|r|r.error_for_status()).map_err(|_|failed())?;
    let mut bytes = vec![];
    while let Some(chunk) = response.chunk().await.map_err(|_| failed())? {
        if bytes.len() + chunk.len() > 65536 {
            return Err(invalid());
        }
        bytes.extend_from_slice(&chunk);
    }
    let response: Value = serde_json::from_slice(&bytes).map_err(|_| failed())?;
    if response["model"] != model {
        return Err(error("Unexpected model in replay."));
    }
    Ok(
        serde_json::from_str::<Edit>(response["message"]["content"].as_str().unwrap_or_default())
            .ok()
            .filter(|e| {
                !e.find.is_empty()
                    && e.find != e.replace
                    && snippet.matches(&e.find).count() == 1
                    && e.replace.len() <= 8192
            })
            .map(|e| Edit {
                find: snippet.to_owned(),
                replace: snippet.replacen(&e.find, &e.replace, 1),
            }),
    )
}
