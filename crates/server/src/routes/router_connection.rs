use crate::{DeploymentImpl, error::ApiError};
use deployment::Deployment;
use services::services::nine_router::{self as router, NineRouterSettings};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use uuid::Uuid;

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
fn unavailable() -> ApiError {
    ApiError::BadRequest("Check HiveRouter management, Auto routing settings.".into())
}

// Reuse the existing managed client identity for previously authorized projects only.
pub(super) async fn client_key(settings: &NineRouterSettings) -> Option<String> {
    if let Some(key) = manual() {
        return Some(key);
    }
    if !settings.allow_management {
        return None;
    }
    if let Some(key) = key(settings.port) {
        return Some(key);
    }
    connect(settings).await.ok()?;
    key(settings.port)
}

async fn connect(settings: &NineRouterSettings) -> Result<(), ApiError> {
    let _guard = LOCK.lock().await;
    let port = settings.port;
    if key(port).is_none() {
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
            _ => return Err(unavailable()),
        };
        let name = format!("HiveDeck · HiveMind {id}");
        let value = api.managed_key(&name).await.map_err(|_| unavailable())?;
        *KEY.lock().unwrap() = value.map(|value| Credential {
            pid,
            port,
            value,
            checked: Instant::now(),
        });
        if key(port).is_none() {
            return Err(unavailable());
        }
    }
    Ok(())
}
pub(super) fn start(d: DeploymentImpl) {
    super::llm_proxy::measurements::start(d.clone());
    let app = d.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(300)).await;
            let config = app.config().read().await.nine_router.clone();
            if manual().is_none() {
                services::services::nine_router::idle::refresh(
                    &app.db().pool,
                    &config,
                    app.config(),
                )
                .await;
            }
        }
    });
}
