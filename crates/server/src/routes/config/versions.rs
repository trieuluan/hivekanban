use super::{CLI_SPECS, find_cli_binary};
use axum::{Json, extract::Path};
use executors::versions::{
    self, PACKAGES, Policy, Release, probe,
    update::{self, Action},
};
use serde_json::{Value, json};
use std::time::Duration;
use tokio_util::sync::CancellationToken;
use utils::response::ApiResponse;

async fn status(bin: &str) -> Result<Value, String> {
    let pkg = versions::package(bin);
    let local = CLI_SPECS.iter().any(|s| s.binary_name == bin);
    if pkg.is_none() && !local {
        return Err("Unknown executor".into());
    }
    let s = if let Some(p) = pkg {
        versions::read(&p.dir()).map_err(|e| e.to_string())?
    } else {
        Default::default()
    };
    let source = match (pkg, &s.active) {
        (None, _) | (_, Release::Local) => "local",
        (_, Release::Managed(_)) => "managed",
        _ => "npx",
    };
    let active = if source == "local" {
        if let Some(path) = find_cli_binary(bin) {
            probe::version(std::path::Path::new(&path)).await.ok()
        } else {
            None
        }
    } else {
        pkg.and_then(|p| p.version(&s.active)).map(String::from)
    };
    let previous = s
        .previous
        .as_ref()
        .map(|r| pkg.and_then(|p| p.version(r)).unwrap_or("Local"));
    Ok(json!({
        "policy": if pkg.is_none(){Policy::Local}else{s.policy},
        "source":source,
        "active":active,
        "previous":previous,
        "checked":s.checked,
        "latest":s.latest,
        "error":s.error,
        "package":pkg.map(|p|p.npm)
    }))
}
pub(super) async fn get(Path(bin): Path<String>) -> Json<ApiResponse<Value>> {
    Json(match status(&bin).await {
        Ok(v) => ApiResponse::success(v),
        Err(e) => ApiResponse::error(&e),
    })
}
pub(super) async fn change(
    Path(bin): Path<String>,
    Json(a): Json<Action>,
) -> Json<ApiResponse<Value>> {
    let Some(p) = versions::package(&bin) else {
        return Json(ApiResponse::error("Unmanaged CLI"));
    };
    // An HTTP disconnect must not leave a verified install half-published.
    match tokio::spawn(update::run(p, a)).await {
        Ok(Ok(_)) => get(Path(bin)).await,
        Ok(Err(e)) => Json(ApiResponse::error(&e)),
        Err(_) => Json(ApiResponse::error("Update interrupted")),
    }
}
pub fn spawn(cancel: CancellationToken) {
    tokio::spawn(async move {
        let mut delay = Duration::from_secs(45);
        loop {
            tokio::select! {
                _ = cancel.cancelled() => return,
                _ = versions::FIRST_USE.notified() => {},
                _ = tokio::time::sleep(delay) => {},
            }
            delay = Duration::from_secs(6 * 3600);
            for &p in PACKAGES {
                let dir = p.dir();
                // Do not install every CLI on machines that use just one.
                let Ok(s) = versions::read(&dir) else {
                    continue;
                };
                if !dir.join("sessions").exists() && s.active == Release::Baseline {
                    continue;
                }
                if !matches!(s.policy, Policy::AutoStable | Policy::Latest) {
                    continue;
                }
                let remaining = s
                    .checked
                    .saturating_add(21600)
                    .saturating_sub(chrono::Utc::now().timestamp());
                if (1..=21600).contains(&remaining) {
                    delay = delay.min(Duration::from_secs(remaining as u64));
                    continue;
                }
                tokio::select! {
                    _ = cancel.cancelled() => return,
                    result = update::run(p,Action::Tick) => {
                        if let Err(e) = result {
                            tracing::warn!(cli=p.bin,"Executor update: {e}");
                        }
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn unknown_cli_cannot_reach_filesystem() {
        assert!(status("../codex").await.is_err());
        assert!(serde_json::from_value::<Action>(json!({"action":"tick"})).is_err());
    }
    #[test]
    fn registry_covers_all_npx_commands() {
        for spec in CLI_SPECS {
            if spec.install_mode == super::super::CliInstallMode::Npx {
                assert_eq!(
                    versions::package(spec.binary_name).unwrap().agent,
                    spec.agent
                );
            }
        }
    }
}
