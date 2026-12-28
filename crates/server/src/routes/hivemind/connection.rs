use super::*;
use services::services::nine_router::{self as router, NineRouterSettings};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

struct Credential {
    port: u16,
    pid: u32,
    value: String,
    checked: Instant,
}
static KEY: Mutex<Option<Credential>> = Mutex::new(None);
static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(super) fn manual() -> Option<String> {
    std::env::var("HIVEDECK_ROUTER_API_KEY")
        .ok()
        .filter(|v| !v.trim().is_empty())
}
pub(in crate::routes) fn key(port: u16) -> Option<String> {
    manual().or_else(|| {
        let guard = KEY.lock().ok()?;
        let k = guard.as_ref()?;
        (k.port == port
            && k.checked.elapsed() < Duration::from_secs(55)
            && utils::process::is_pid_alive(k.pid))
        .then(|| k.value.clone())
    })
}
pub(super) async fn capabilities(port: u16) -> Option<Value> {
    let c = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(2))
        .build()
        .ok()?;
    let mut req = c.get(format!("http://127.0.0.1:{port}/api/routing/capabilities"));
    if let Some(k) = key(port) {
        req = req.bearer_auth(k)
    }
    req.send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()
}
fn unavailable() -> ApiError {
    ApiError::BadRequest(
        "Check HiveRouter management, Auto routing and verified feedback settings.".into(),
    )
}

// Only an explicit user action may create a key or turn on feedback.
pub(super) async fn connect(
    settings: &NineRouterSettings,
    create: bool,
    feedback: bool,
) -> Result<(), ApiError> {
    let _guard = LOCK.lock().await;
    let port = settings.port;
    if manual().is_none() {
        if !settings.allow_management {
            *KEY.lock().unwrap() = None;
            return Err(unavailable());
        }
        let pid = router::managed_listener(port)
            .await
            .ok_or_else(unavailable)?;
        let api = router::api::Client::new(port).map_err(|_| unavailable())?;
        let file = router::runtime_dir().join("hivemind-key-id");
        let id = match std::fs::read_to_string(&file) {
            Ok(s) => Uuid::parse_str(s.trim()).map_err(|_| unavailable())?,
            Err(e) if create && e.kind() == std::io::ErrorKind::NotFound => {
                let id = Uuid::new_v4();
                std::fs::write(file, id.to_string()).map_err(|_| unavailable())?;
                id
            }
            _ => return Err(unavailable()),
        };
        let name = format!("HiveDeck · HiveMind {id}");
        let value = api
            .hive_key(&name, create)
            .await
            .map_err(|_| unavailable())?;
        *KEY.lock().unwrap() = value.map(|value| Credential {
            pid,
            port,
            value,
            checked: Instant::now(),
        });
        if key(port).is_none() {
            return Err(unavailable());
        }
        if feedback && create {
            let caps = capabilities(port).await.ok_or_else(unavailable)?;
            if caps["policies"].as_array().is_none_or(Vec::is_empty) {
                return Err(unavailable());
            }
            if caps["feedback"] == true {
                return Ok(());
            }
            api.enable_hive_feedback()
                .await
                .map_err(|_| unavailable())?;
        }
    }
    if feedback
        && capabilities(port)
            .await
            .is_none_or(|c| c["feedback"] != true)
    {
        return Err(unavailable());
    }
    Ok(())
}

// Background calls require a positive, authenticated signal. No inference probes.
pub(super) async fn ready(pool: &SqlitePool, port: u16, model: Option<&str>) -> bool {
    let busy:Result<bool,_>=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM execution_processes WHERE status='running' AND run_reason='codingagent')").fetch_one(pool).await;
    if !matches!(busy, Ok(false)) {
        return false;
    }
    let Some(model) = model else { return true };
    let Some(token) = key(port) else { return false };
    let Some(caps) = capabilities(port).await else {
        return false;
    };
    if caps["backgroundQuota"]["version"] != 1 {
        return false;
    }
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
    else {
        return false;
    };
    let mut request = client
        .get(format!(
            "http://127.0.0.1:{port}/api/routing/capabilities?quota=1"
        ))
        .bearer_auth(token);
    if let Some(policy) = model.strip_prefix("auto/") {
        request = request.query(&[("policy", policy)])
    }
    let Ok(response) = request.send().await.and_then(|r| r.error_for_status()) else {
        return false;
    };
    let Ok(report) = response.json::<Value>().await else {
        return false;
    };
    report["version"] == 1
        && report["available"] == true
        && if let Some(policy) = model.strip_prefix("auto/") {
            caps["policies"]
                .as_array()
                .is_some_and(|list| list.iter().any(|p| p == policy))
        } else {
            report["models"]
                .as_array()
                .is_some_and(|list| list.iter().any(|m| m == model))
        }
}
