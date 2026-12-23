use std::{
    collections::HashMap,
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};

use axum::{
    Extension, Json, Router,
    extract::{State, ws::Message},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{get, post},
};
use base64::Engine as _;
use db::models::{issue_workspace::IssueWorkspace, workspace::Workspace};
use deployment::Deployment;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use services::services::browser_cdp::{
    BrowserStateSnapshot, BrowserUiEvent, ConsoleLogEntry, NetworkErrorEntry, SnapshotResult,
    automation, global_manager,
    session::{ExportedIframeState, WorkspaceBrowserSession},
};
use tokio::sync::{Mutex, RwLock, broadcast, mpsc, oneshot};
use utils::response::ApiResponse;
use uuid::Uuid;

use crate::{
    DeploymentImpl,
    error::ApiError,
    middleware::signed_ws::{MaybeSignedWebSocket, SignedWsUpgrade},
};

mod native;
mod qa;
use api_types::browser_qa::BrowserOperation;

pub fn router() -> Router<DeploymentImpl> {
    Router::new()
        .route("/ws", get(browser_ws))
        .route("/state", get(get_browser_state))
        .route("/capabilities", post(preview_capabilities))
        .route("/rpc", post(browser_rpc))
        .route("/qa", post(qa::run))
        .route("/screenshot", post(save_ui_screenshot))
}

pub fn electron_host_router() -> Router<DeploymentImpl> {
    Router::new().route("/ws", get(electron_host_ws))
}

struct ElectronHostBridge {
    outbound_tx: RwLock<Option<mpsc::UnboundedSender<(Uuid, Value)>>>,
    next_req_id: AtomicU64,
    pending: Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
}

impl ElectronHostBridge {
    fn new() -> Self {
        Self {
            outbound_tx: RwLock::new(None),
            next_req_id: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
        }
    }

    async fn is_connected(&self) -> bool {
        self.outbound_tx.read().await.is_some()
    }

    async fn call_rpc(
        &self,
        workspace_id: Uuid,
        project_key: &str,
        request: Value,
    ) -> Result<Value, String> {
        let outbound = self.outbound_tx.read().await;
        let tx = outbound
            .as_ref()
            .ok_or_else(|| "Electron browser host is not connected".to_string())?;

        let req_id = self.next_req_id.fetch_add(1, Ordering::Relaxed);
        let (resp_tx, resp_rx) = oneshot::channel();
        self.pending.lock().await.insert(req_id, resp_tx);

        let payload = json!({
            "req_id": req_id,
            "workspace_id": workspace_id,
            "project_key": project_key,
            "request": request,
        });
        if tx.send((workspace_id, payload)).is_err() {
            self.pending.lock().await.remove(&req_id);
            return Err("Failed to send command to Electron browser host".to_string());
        }

        drop(outbound);
        match tokio::time::timeout(Duration::from_secs(15), resp_rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("Electron browser host channel dropped".to_string()),
            Err(_) => {
                self.pending.lock().await.remove(&req_id);
                Err("Timed out waiting for Electron browser host response".to_string())
            }
        }
    }
}

static ELECTRON_HOST_BRIDGE: OnceLock<Arc<ElectronHostBridge>> = OnceLock::new();

fn electron_host_bridge() -> &'static Arc<ElectronHostBridge> {
    ELECTRON_HOST_BRIDGE.get_or_init(|| Arc::new(ElectronHostBridge::new()))
}

#[derive(Debug, Deserialize)]
struct ElectronHostReply {
    req_id: u64,
    ok: bool,
    #[serde(default)]
    response: Option<Value>,
    #[serde(default)]
    error: Option<String>,
}

async fn electron_host_ws(
    State(deployment): State<DeploymentImpl>,
    ws: SignedWsUpgrade,
    headers: HeaderMap,
) -> impl IntoResponse {
    if headers.get(axum::http::header::ORIGIN).is_some() {
        return (StatusCode::FORBIDDEN, "Browser origins forbidden").into_response();
    }
    if let Some(secret) = std::env::var("HIVEKANBAN_ELECTRON_SECRET")
        .ok()
        .filter(|s| !s.is_empty())
    {
        let provided = headers
            .get("x-hivekanban-electron-secret")
            .and_then(|v| v.to_str().ok());
        if provided != Some(secret.as_str()) {
            return (StatusCode::FORBIDDEN, "Invalid electron host secret").into_response();
        }
    }

    ws.on_upgrade(|mut socket| async move {
        let bridge = electron_host_bridge().clone();
        let (tx, mut rx) = mpsc::unbounded_channel::<(Uuid, Value)>();
        let sender = tx.downgrade();
        {
            let mut outbound = bridge.outbound_tx.write().await;
            if outbound.is_some() {
                for (_, waiter) in bridge.pending.lock().await.drain() {
                    let _ = waiter.send(Err("Electron host changed; verify Preview target".into()));
                }
            }
            *outbound = Some(tx);
        }
        let mut resets = services::services::browser_cdp::session::subscribe_preview_resets();
        tracing::info!("Electron CDP browser host connected");

        loop {
            tokio::select! {
                Ok((workspace_id, continuing)) = resets.recv() => {
                    let message = json!({
                        "req_id": 0, "workspace_id": workspace_id, "project_key": "",
                        "request": {"action":"finish_preview","continuing":continuing}
                    });
                    if socket.send(Message::Text(message.to_string().into())).await.is_err() {
                        break;
                    }
                }
                outbound = rx.recv() => {
                    let Some((workspace, mut outbound)) = outbound else { break };
                    // Attribute browser activity at the trusted bridge, never from tool input.
                    // Ambiguous concurrent sessions must not attach evidence to another chat.
                    if outbound["request"]["action"] != "state" {
                        let runs = sqlx::query_scalar::<_, Uuid>(
                            "SELECT e.id FROM execution_processes e JOIN sessions s ON s.id=e.session_id
                             WHERE s.workspace_id=? AND e.status='running' AND e.run_reason='codingagent'
                             AND e.dropped=0 LIMIT 2"
                        ).bind(workspace).fetch_all(&deployment.db().pool).await;
                        if let Ok(ids) = runs && let [id] = ids.as_slice() {
                            outbound["execution_id"] = json!(id);
                        }
                    }
                    if socket.send(Message::Text(outbound.to_string().into())).await.is_err() {
                        break;
                    }
                }
                incoming = socket.next() => {
                    match incoming {
                        Some(Ok(Message::Text(text))) => {
                            if let Ok(reply) = serde_json::from_str::<ElectronHostReply>(&text)
                                && let Some(waiter) = bridge.pending.lock().await.remove(&reply.req_id)
                            {
                                let res = if reply.ok {
                                    Ok(reply.response.unwrap_or(Value::Null))
                                } else {
                                    Err(reply.error.unwrap_or_else(|| "Electron CDP error".to_string()))
                                };
                                let _ = waiter.send(res);
                            }
                        }
                        Some(Ok(Message::Ping(p))) => {
                            if socket.send(Message::Pong(p)).await.is_err() {
                                break;
                            }
                        }
                        Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                        _ => {}
                    }
                }
            }
        }

        // A late close from an older socket cannot clear the new connection.
        let mut outbound = bridge.outbound_tx.write().await;
        if !sender.upgrade().is_some_and(|old| {
            outbound.as_ref().is_some_and(|active| active.same_channel(&old))
        }) {
            return;
        }
        *outbound = None;
        let mut pending = bridge.pending.lock().await;
        for (_id, waiter) in pending.drain() {
            let _ = waiter.send(Err("Electron browser host disconnected".to_string()));
        }
        tracing::info!("Electron CDP browser host disconnected");
    })
    .into_response()
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum BridgeControlEvent {
    RevealBrowserTab { url: Option<String> },
    ScreenshotSaved { name: String, path: String },
    BridgeRpcCall { req_id: u64, request: Value },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PreviewEngine {
    Electron,
    Iframe,
    Chromium,
}

// Discovery must not create a browser, activate a tab or change the binding.
async fn preview_capabilities(
    Extension(workspace): Extension<Workspace>,
) -> Json<ApiResponse<Value>> {
    let bridge = bridge_entry_for(workspace.id).await;
    let desktop = electron_host_bridge().is_connected().await;
    let iframe = bridge.iframe_active.load(Ordering::SeqCst);
    let pin = *bridge.engine.lock().await;
    let engine = select_engine(pin, desktop, iframe, None)
        .ok()
        .filter(|e| *e == PreviewEngine::Electron || ensure_standalone_available().is_ok());
    let mode = match engine {
        Some(PreviewEngine::Electron) => "electron",
        Some(PreviewEngine::Iframe) => "iframe",
        Some(PreviewEngine::Chromium) => "chromium_on_demand",
        None => "detached",
    };
    Json(ApiResponse::success(json!({
        "workspace_id":workspace.id,"route":mode,"bound":pin.is_some(),
        "desktop_connected":desktop,"iframe_active":iframe,
        "tab_controls":engine==Some(PreviewEngine::Electron),
        "native_zoom":engine==Some(PreviewEngine::Electron),
        "native_input":matches!(engine,Some(PreviewEngine::Electron|PreviewEngine::Chromium)),
        "open_with_viewport":desktop || ensure_standalone_available().is_ok()
    })))
}

fn select_engine(
    previous: Option<PreviewEngine>,
    electron: bool,
    iframe: bool,
    open: Option<bool>,
) -> Result<PreviewEngine, ApiError> {
    use PreviewEngine::*;
    // Only an explicit open may change the browser. Late UI events cannot
    // redirect the next action into a different document.
    let selected = if let Some(matches) = open {
        if electron {
            Electron
        } else if iframe && matches {
            Iframe
        } else {
            Chromium
        }
    } else {
        previous.unwrap_or(if electron {
            Electron
        } else if iframe {
            Iframe
        } else {
            Chromium
        })
    };
    if (selected == Electron && !electron) || (selected == Iframe && !iframe) {
        return Err(ApiError::BadRequest(
            "TARGET_DETACHED: reconnect Preview or open the intended URL and refresh references"
                .into(),
        ));
    }
    Ok(selected)
}

struct WorkspaceBridgeEntry {
    engine: Mutex<Option<PreviewEngine>>,
    control_tx: broadcast::Sender<BridgeControlEvent>,
    iframe_active: AtomicBool,
    iframe_url: RwLock<Option<String>>,
    next_req_id: AtomicU64,
    pending_rpc: Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
}

impl WorkspaceBridgeEntry {
    fn new() -> Self {
        let (control_tx, _) = broadcast::channel(64);
        Self {
            control_tx,
            engine: Mutex::new(None),
            iframe_active: AtomicBool::new(false),
            iframe_url: RwLock::new(None),
            next_req_id: AtomicU64::new(1),
            pending_rpc: Mutex::new(HashMap::new()),
        }
    }

    async fn call_bridge(&self, request: Value) -> Result<Value, String> {
        let req_id = self.next_req_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending_rpc.lock().await.insert(req_id, tx);
        if self
            .control_tx
            .send(BridgeControlEvent::BridgeRpcCall { req_id, request })
            .is_err()
        {
            self.pending_rpc.lock().await.remove(&req_id);
            return Err("No active preview UI WebSocket connected".to_string());
        }
        match tokio::time::timeout(Duration::from_secs(6), rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("Bridge response channel dropped".to_string()),
            Err(_) => {
                self.pending_rpc.lock().await.remove(&req_id);
                Err("Timed out waiting for preview iframe MCP bridge response".to_string())
            }
        }
    }
}

static BRIDGE_REGISTRY: OnceLock<RwLock<HashMap<Uuid, Arc<WorkspaceBridgeEntry>>>> =
    OnceLock::new();

async fn bridge_entry_for(workspace_id: Uuid) -> Arc<WorkspaceBridgeEntry> {
    let map_lock = BRIDGE_REGISTRY.get_or_init(|| RwLock::new(HashMap::new()));
    if let Some(existing) = map_lock.read().await.get(&workspace_id).cloned() {
        return existing;
    }
    let mut guard = map_lock.write().await;
    guard
        .entry(workspace_id)
        .or_insert_with(|| Arc::new(WorkspaceBridgeEntry::new()))
        .clone()
}

pub fn encode_binary_frame(width: u32, height: u32, jpeg: &[u8]) -> bytes::Bytes {
    let mut out = bytes::BytesMut::with_capacity(8 + jpeg.len());
    let w = width.min(u16::MAX as u32) as u16;
    let h = height.min(u16::MAX as u32) as u16;
    out.extend_from_slice(&[0x43, 0x44]); // 'C', 'D' magic header
    out.extend_from_slice(&w.to_be_bytes());
    out.extend_from_slice(&h.to_be_bytes());
    out.extend_from_slice(&[0, 0]);
    out.extend_from_slice(jpeg);
    out.freeze()
}

fn is_loopback_url(raw: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw) else {
        return false;
    };
    matches!(
        parsed.host_str(),
        Some("localhost" | "127.0.0.1" | "0.0.0.0" | "::1" | "[::1]")
    ) || parsed.host_str().is_some_and(|h| h.ends_with(".localhost"))
}

async fn resolve_project_and_issue(
    deployment: &DeploymentImpl,
    workspace_id: Uuid,
) -> (String, Option<Uuid>) {
    match IssueWorkspace::find_issue_and_project_by_workspace(&deployment.db().pool, workspace_id)
        .await
    {
        Ok(Some((issue_id, project_id))) => (project_id.to_string(), Some(issue_id)),
        _ => ("default".to_string(), None),
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum BrowserWsCommand {
    SetEngineMode {
        mode: String,
    },
    BridgeStatus {
        active: bool,
        url: Option<String>,
    },
    BridgeRpcResponse {
        req_id: u64,
        ok: bool,
        #[serde(default)]
        result: Option<Value>,
        #[serde(default)]
        error: Option<String>,
    },
    Navigate {
        url: String,
    },
    Reload,
    Back,
    Forward,
    SetViewport {
        width: u32,
        height: u32,
        #[serde(default)]
        mobile: bool,
    },
    Mouse {
        event_type: String,
        x: f64,
        y: f64,
        button: Option<String>,
        click_count: Option<i64>,
        delta_x: Option<f64>,
        delta_y: Option<f64>,
    },
    Key {
        event_type: String,
        key: String,
        code: Option<String>,
        text: Option<String>,
        #[serde(default)]
        modifiers: i64,
        windows_virtual_key_code: Option<i64>,
    },
    Paste {
        text: String,
    },
    TakeOver {
        active: bool,
    },
    Screenshot {
        filename: Option<String>,
        #[serde(default)]
        full_page: bool,
    },
}

pub async fn browser_ws(
    ws: SignedWsUpgrade,
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| async move {
        if let Err(err) = handle_browser_ws(socket, deployment, workspace).await {
            tracing::warn!("browser WS closed: {err}");
        }
    })
}

async fn ensure_cdp_session_with_progress(
    socket: &mut MaybeSignedWebSocket,
    workspace_id: Uuid,
    project_key: &str,
) -> anyhow::Result<Arc<WorkspaceBrowserSession>> {
    let mgr = global_manager();
    let mut engine_rx = mgr.subscribe_engine_status();
    let session_fut = mgr.get_or_create_session(workspace_id, project_key);
    tokio::pin!(session_fut);
    loop {
        tokio::select! {
            res = &mut session_fut => return res,
            changed = engine_rx.changed() => {
                if changed.is_ok() {
                    let status = engine_rx.borrow().clone();
                    let msg = json!({
                        "type": "engine_status",
                        "engine_status": status,
                    });
                    if socket.send(Message::Text(msg.to_string().into())).await.is_err() {
                        return Err(anyhow::anyhow!("WebSocket disconnected while starting Chromium"));
                    }
                }
            }
        }
    }
}

async fn handle_browser_ws(
    mut socket: MaybeSignedWebSocket,
    deployment: DeploymentImpl,
    workspace: Workspace,
) -> anyhow::Result<()> {
    let (project_key, issue_id) = resolve_project_and_issue(&deployment, workspace.id).await;
    let bridge_entry = bridge_entry_for(workspace.id).await;
    let mut bridge_rx = bridge_entry.control_tx.subscribe();

    let mut cdp_session: Option<Arc<WorkspaceBrowserSession>> = None;
    let mut cdp_events_rx: Option<broadcast::Receiver<BrowserUiEvent>> = None;
    let mut cdp_subscribed = false;

    loop {
        tokio::select! {
            ctrl = bridge_rx.recv() => {
                match ctrl {
                    Ok(ev) => {
                        if let Ok(text) = serde_json::to_string(&ev)
                            && socket.send(Message::Text(text.into())).await.is_err()
                        {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            ev = async {
                match cdp_events_rx.as_mut() {
                    Some(rx) => rx.recv().await,
                    None => std::future::pending().await,
                }
            } => {
                match ev {
                    Ok(BrowserUiEvent::Frame { jpeg_bytes, width, height }) => {
                        if cdp_subscribed {
                            let bin = encode_binary_frame(width, height, &jpeg_bytes);
                            if socket.send(Message::Binary(bin)).await.is_err() {
                                break;
                            }
                        }
                    }
                    Ok(event) => {
                        if let Ok(text) = serde_json::to_string(&event)
                            && socket.send(Message::Text(text.into())).await.is_err()
                        {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => {
                        cdp_events_rx = None;
                    }
                }
            }
            incoming = socket.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(cmd) = serde_json::from_str::<BrowserWsCommand>(&text) {
                            match cmd {
                                BrowserWsCommand::SetEngineMode { mode } => {
                                    if mode == "cdp" {
                                        if cdp_session.is_none() {
                                            match ensure_cdp_session_with_progress(&mut socket, workspace.id, &project_key).await {
                                                Ok(s) => cdp_session = Some(s),
                                                Err(err) => {
                                                    let err_msg = json!({
                                                        "type": "engine_status",
                                                        "engine_status": {
                                                            "phase": "unavailable",
                                                            "message": err.to_string(),
                                                        }
                                                    });
                                                    let _ = socket.send(Message::Text(err_msg.to_string().into())).await;
                                                    continue;
                                                }
                                            }
                                        }
                                        if !cdp_subscribed
                                            && let Some(ref s) = cdp_session
                                        {
                                            let (rx, initial_state, last_frame) = s.subscribe_ui().await;
                                            cdp_events_rx = Some(rx);
                                            cdp_subscribed = true;
                                            if let Ok(state_txt) = serde_json::to_string(&BrowserUiEvent::State(initial_state)) {
                                                let _ = socket.send(Message::Text(state_txt.into())).await;
                                            }
                                            if let Some(frame) = last_frame {
                                                let bin = encode_binary_frame(frame.width, frame.height, &frame.jpeg_bytes);
                                                let _ = socket.send(Message::Binary(bin)).await;
                                            }
                                        }
                                    } else if cdp_subscribed
                                        && let Some(ref s) = cdp_session
                                    {
                                        s.unsubscribe_ui().await;
                                        cdp_subscribed = false;
                                        cdp_events_rx = None;
                                    }
                                }
                                BrowserWsCommand::BridgeStatus { active, url } => {
                                    bridge_entry.iframe_active.store(active, Ordering::SeqCst);
                                    *bridge_entry.iframe_url.write().await = url;
                                }
                                BrowserWsCommand::BridgeRpcResponse { req_id, ok, result, error } => {
                                    if let Some(tx) = bridge_entry.pending_rpc.lock().await.remove(&req_id) {
                                        let outcome = if ok {
                                            Ok(result.unwrap_or(Value::Null))
                                        } else {
                                            Err(error.unwrap_or_else(|| "Bridge RPC error".to_string()))
                                        };
                                        let _ = tx.send(outcome);
                                    }
                                }
                                other => {
                                    if cdp_session.is_none() {
                                        match ensure_cdp_session_with_progress(&mut socket, workspace.id, &project_key).await {
                                            Ok(s) => cdp_session = Some(s),
                                            Err(_) => continue,
                                        }
                                    }
                                    let Some(ref session) = cdp_session else {
                                        continue;
                                    };
                                    match other {
                                        BrowserWsCommand::Navigate { url } => {
                                            let _ = session.navigate(&url).await;
                                        }
                                        BrowserWsCommand::Reload => {
                                            let _ = session.reload().await;
                                        }
                                        BrowserWsCommand::Back => {
                                            let _ = session.go_back().await;
                                        }
                                        BrowserWsCommand::Forward => {
                                            let _ = session.go_forward().await;
                                        }
                                        BrowserWsCommand::SetViewport { width, height, mobile } => {
                                            let _ = session.set_viewport(width, height, mobile).await;
                                        }
                                        BrowserWsCommand::Mouse {
                                            event_type,
                                            x,
                                            y,
                                            button,
                                            click_count,
                                            delta_x,
                                            delta_y,
                                        } => {
                                            let _ = session
                                                .dispatch_mouse(
                                                    &event_type,
                                                    x,
                                                    y,
                                                    button.as_deref(),
                                                    click_count,
                                                    delta_x,
                                                    delta_y,
                                                )
                                                .await;
                                        }
                                        BrowserWsCommand::Key {
                                            event_type,
                                            key,
                                            code,
                                            text,
                                            modifiers,
                                            windows_virtual_key_code,
                                        } => {
                                            let _ = session
                                                .dispatch_key(
                                                    &event_type,
                                                    &key,
                                                    code.as_deref(),
                                                    text.as_deref(),
                                                    modifiers,
                                                    windows_virtual_key_code,
                                                )
                                                .await;
                                        }
                                        BrowserWsCommand::Paste { text } => {
                                            let _ = session.insert_text(&text).await;
                                        }
                                        BrowserWsCommand::TakeOver { active } => {
                                            session.set_user_took_over(active).await;
                                        }
                                        BrowserWsCommand::Screenshot { filename, full_page } => {
                                            let png_res = if bridge_entry.iframe_active.load(Ordering::SeqCst) {
                                                match bridge_entry.call_bridge(json!({ "action": "export_state" })).await {
                                                    Ok(val) => match serde_json::from_value::<ExportedIframeState>(val) {
                                                        Ok(exported) => session.sync_state_and_capture_screenshot(&exported, full_page).await.map_err(|e| ApiError::BadRequest(e.to_string())),
                                                        Err(e) => Err(ApiError::BadRequest(e.to_string())),
                                                    },
                                                    Err(_) => session.capture_screenshot(full_page).await.map_err(|e| ApiError::BadRequest(e.to_string())),
                                                }
                                            } else {
                                                session.capture_screenshot(full_page).await.map_err(|e| ApiError::BadRequest(e.to_string()))
                                            };
                                            if let Ok(png) = png_res
                                                && let Ok((name, path)) = write_screenshot_png(workspace.id, issue_id, filename, &png).await
                                            {
                                                let _ = bridge_entry.control_tx.send(BridgeControlEvent::ScreenshotSaved { name: name.clone(), path: path.clone() });
                                                session.emit_screenshot_saved(name, path);
                                            }
                                        }
                                        BrowserWsCommand::SetEngineMode { .. }
                                        | BrowserWsCommand::BridgeStatus { .. }
                                        | BrowserWsCommand::BridgeRpcResponse { .. } => {}
                                    }
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Ping(p))) => {
                        if socket.send(Message::Pong(p)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    _ => {}
                }
            }
        }
    }

    bridge_entry.iframe_active.store(false, Ordering::SeqCst);
    if cdp_subscribed && let Some(ref s) = cdp_session {
        s.unsubscribe_ui().await;
    }
    Ok(())
}

fn ensure_standalone_available() -> Result<(), ApiError> {
    if std::env::var("HIVEKANBAN_ELECTRON_SECRET").is_ok_and(|s| !s.is_empty()) {
        return Err(ApiError::BadRequest(
            "Electron Preview is disconnected. Reconnect Workbench before retrying.".into(),
        ));
    }
    Ok(())
}

fn iframe_state(workspace_id: Uuid, project_key: String, url: String) -> BrowserStateSnapshot {
    BrowserStateSnapshot {
        target: Some(services::services::browser_cdp::session::PreviewTarget {
            connection: "iframe".into(),
            tab_id: None,
            web_contents_id: None,
        }),
        workspace_id,
        project_key,
        engine_status: services::services::browser_cdp::EngineStatus::Idle,
        url,
        title: "Live 60fps Iframe Preview".to_string(),
        viewport_width: 1280,
        viewport_height: 800,
        mobile: false,
        can_go_back: false,
        can_go_forward: false,
        console_error_count: 0,
        network_error_count: 0,
        agent_active: false,
        user_took_over: false,
    }
}

async fn get_browser_state(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
) -> Result<Json<ApiResponse<BrowserStateSnapshot>>, ApiError> {
    let (project_key, _) = resolve_project_and_issue(&deployment, workspace.id).await;
    let bridge = bridge_entry_for(workspace.id).await;
    let binding = bridge.engine.lock().await;
    let engine = select_engine(
        *binding,
        electron_host_bridge().is_connected().await,
        bridge.iframe_active.load(Ordering::SeqCst),
        None,
    )?;
    if engine == PreviewEngine::Iframe {
        let url = bridge
            .iframe_url
            .read()
            .await
            .clone()
            .ok_or_else(|| ApiError::BadRequest("Iframe Preview is not ready".into()))?;
        return Ok(Json(ApiResponse::success(iframe_state(
            workspace.id,
            project_key,
            url,
        ))));
    }
    if engine == PreviewEngine::Electron {
        let val = electron_host_bridge()
            .call_rpc(workspace.id, &project_key, json!({ "action": "state" }))
            .await
            .map_err(ApiError::BadRequest)?;
        let snapshot: BrowserStateSnapshot = serde_json::from_value(val)
            .map_err(|e| ApiError::BadRequest(format!("Invalid Electron browser state: {e}")))?;
        return Ok(Json(ApiResponse::success(snapshot)));
    }
    ensure_standalone_available()?;
    let session = global_manager()
        .get_or_create_session(workspace.id, &project_key)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(Json(ApiResponse::success(session.state_snapshot().await)))
}

#[derive(Debug, Deserialize)]
struct SaveScreenshotRequest {
    filename: Option<String>,
    png_base64: String,
}

#[derive(Debug, Serialize)]
struct SaveScreenshotResponse {
    name: String,
    path: String,
}

async fn save_ui_screenshot(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Json(req): Json<SaveScreenshotRequest>,
) -> Result<Json<ApiResponse<SaveScreenshotResponse>>, ApiError> {
    let (_, issue_id) = resolve_project_and_issue(&deployment, workspace.id).await;
    let png = base64::engine::general_purpose::STANDARD
        .decode(req.png_base64.trim())
        .map_err(|e| ApiError::BadRequest(format!("Invalid base64 PNG: {e}")))?;
    let (name, path) = write_screenshot_png(workspace.id, issue_id, req.filename, &png).await?;
    let bridge_entry = bridge_entry_for(workspace.id).await;
    let _ = bridge_entry
        .control_tx
        .send(BridgeControlEvent::ScreenshotSaved {
            name: name.clone(),
            path: path.clone(),
        });
    Ok(Json(ApiResponse::success(SaveScreenshotResponse {
        name,
        path,
    })))
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum BrowserRpcRequest {
    Control {
        operation: BrowserOperation,
    },
    Select {
        target: String,
        value: String,
    },
    SetChecked {
        target: String,
        checked: bool,
    },
    Dialog {
        accept: bool,
        prompt: Option<String>,
    },
    Open {
        url: String,
        #[serde(default)]
        mobile: Option<bool>,
        #[serde(default)]
        width: Option<u32>,
        #[serde(default)]
        height: Option<u32>,
    },
    Zoom {
        percent: u32,
    },
    ZoomStatus,
    Resize {
        zoom_percent: Option<u32>,
        #[serde(default)]
        width: Option<u32>,
        #[serde(default)]
        height: Option<u32>,
        #[serde(default)]
        mobile: Option<bool>,
        #[serde(default)]
        reset: bool,
    },
    Snapshot,
    Click {
        target: String,
    },
    Hover {
        target: String,
    },
    Type {
        target: String,
        text: String,
        #[serde(default)]
        submit: bool,
    },
    PressKey {
        key: String,
        phase: Option<String>,
    },
    Gesture {
        #[serde(flatten)]
        gesture: automation::Gesture,
    },
    Inspect {
        target: String,
    },
    WaitFor {
        target: Option<String>,
        condition: String,
        expected: Option<String>,
        timeout_ms: Option<u64>,
    },
    Assert {
        target: Option<String>,
        condition: String,
        expected: Option<String>,
    },
    Requests {
        request_id: Option<String>,
        clear: Option<bool>,
    },
    MockRoutes {
        origin: String,
        start_path: Option<String>,
        routes: std::collections::BTreeMap<String, Value>,
        reload: Option<bool>,
    },
    ResetRoutes,
    NetworkMode {
        mode: String,
    },
    Scroll {
        #[serde(default)]
        delta_x: f64,
        delta_y: f64,
        target: Option<String>,
    },
    Console {
        #[serde(default)]
        clear: bool,
    },
    Network {
        #[serde(default)]
        clear: bool,
    },
    Eval {
        expression: String,
    },
    Screenshot {
        filename: Option<String>,
        #[serde(default)]
        full_page: bool,
    },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum BrowserRpcResponse {
    State(BrowserStateSnapshot),
    Snapshot(SnapshotResult),
    Coords { x: f64, y: f64 },
    Ok { ok: bool },
    Console { entries: Vec<ConsoleLogEntry> },
    Network { errors: Vec<NetworkErrorEntry> },
    Eval { value: Value },
    Screenshot { name: String, path: String },
}

async fn write_screenshot_png(
    workspace_id: Uuid,
    issue_id: Option<Uuid>,
    filename: Option<String>,
    png: &[u8],
) -> Result<(String, String), ApiError> {
    let raw_name = filename
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("preview-{}.png", chrono::Utc::now().format("%Y%m%d-%H%M%S")));
    let safe_name = raw_name
        .replace(['/', '\\'], "_")
        .trim_start_matches('.')
        .to_string();
    let final_name = if safe_name.to_ascii_lowercase().ends_with(".png") {
        safe_name
    } else {
        format!("{safe_name}.png")
    };

    let root_id = issue_id.unwrap_or(workspace_id);
    let dir = utils::path::artifacts_dir()
        .map_err(|e| ApiError::BadRequest(e.to_string()))?
        .join(root_id.to_string())
        .join(workspace_id.to_string());
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    let path = dir.join(&final_name);
    tokio::fs::write(&path, png)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok((final_name, path.to_string_lossy().into_owned()))
}

async fn save_workspace_screenshot(
    session: &WorkspaceBrowserSession,
    workspace_id: Uuid,
    issue_id: Option<Uuid>,
    filename: Option<String>,
    full_page: bool,
) -> Result<(String, String), ApiError> {
    let png = session
        .capture_screenshot(full_page)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    write_screenshot_png(workspace_id, issue_id, filename, &png).await
}

fn input_plan(req: &BrowserRpcRequest) -> Result<Option<Vec<automation::Step>>, ApiError> {
    match req {
        BrowserRpcRequest::PressKey { key, phase } => {
            automation::keys(key, phase.as_deref().unwrap_or("press"))
        }
        BrowserRpcRequest::Gesture { gesture } => gesture.plan(),
        _ => return Ok(None),
    }
    .map(Some)
    .map_err(|e| ApiError::BadRequest(e.to_string()))
}

fn prepare_preview(req: BrowserRpcRequest) -> Result<BrowserRpcRequest, ApiError> {
    use BrowserRpcRequest::*;
    if matches!(&req, Zoom {percent} if !(50..=300).contains(percent)) {
        return Err(ApiError::BadRequest(
            "Native zoom must be 50 to 300 percent".into(),
        ));
    }
    if let Resize {
        width: Some(w),
        height: Some(h),
        zoom_percent: Some(z),
        reset: false,
        mobile,
    } = req
    {
        if !(100..=300).contains(&z)
            || !(200..=2560).contains(&w)
            || !(200..=1800).contains(&h)
            || mobile == Some(true)
        {
            return Err(ApiError::BadRequest(
                "Use desktop dimensions with zoom_percent from 100 to 300".into(),
            ));
        }
        return Ok(Resize {
            width: Some((w * 100 / z).max(100)),
            height: Some((h * 100 / z).max(100)),
            mobile: Some(false),
            zoom_percent: Some(z),
            reset: false,
        });
    }
    if matches!(
        req,
        Resize {
            zoom_percent: Some(_),
            reset: false,
            ..
        }
    ) {
        return Err(ApiError::BadRequest(
            "Layout zoom requires width and height".into(),
        ));
    }
    let args = match &req {
        Control {
            operation: BrowserOperation::Select { target, value },
        }
        | Select { target, value } => {
            json!({"target":target,"condition":"select","expected":value})
        }
        Control {
            operation: BrowserOperation::SetChecked { target, checked },
        }
        | SetChecked { target, checked } => {
            json!({"target":target,"condition":"set_checked","expected":checked})
        }
        Dialog { accept, prompt } => {
            return Ok(Control {
                operation: BrowserOperation::Dialog {
                    accept: *accept,
                    prompt: prompt.clone(),
                },
            });
        }
        Inspect { target } => json!({"target":target,"condition":"inspect"}),
        WaitFor {
            target,
            condition,
            expected,
            timeout_ms,
        } => {
            json!({"target":target,"condition":condition,"expected":expected,"timeout_ms":timeout_ms.unwrap_or(4000).min(10000)})
        }
        Assert {
            target,
            condition,
            expected,
        } => json!({"target":target,"condition":condition,"expected":expected}),
        MockRoutes {
            origin,
            routes,
            start_path,
            reload,
        } => {
            automation::validate_start_path(start_path.as_deref(), reload.unwrap_or(false))
                .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            automation::validate_routes(origin, routes)
                .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            return Ok(req);
        }
        _ => return Ok(req),
    };
    Ok(Eval {
        expression: automation::probe(args),
    })
}

async fn route_bridge_rpc(
    entry: &WorkspaceBridgeEntry,
    req: &BrowserRpcRequest,
) -> Result<BrowserRpcResponse, ApiError> {
    let payload = serde_json::to_value(req).map_err(|e| ApiError::BadRequest(e.to_string()))?;
    let val = entry
        .call_bridge(payload)
        .await
        .map_err(ApiError::BadRequest)?;
    match req {
        BrowserRpcRequest::Snapshot => {
            let snap: SnapshotResult = serde_json::from_value(val)
                .map_err(|e| ApiError::BadRequest(format!("Invalid bridge snapshot: {e}")))?;
            Ok(BrowserRpcResponse::Snapshot(snap))
        }
        BrowserRpcRequest::Click { .. } | BrowserRpcRequest::Hover { .. } => {
            let x = val["x"].as_f64().unwrap_or(0.0);
            let y = val["y"].as_f64().unwrap_or(0.0);
            Ok(BrowserRpcResponse::Coords { x, y })
        }
        BrowserRpcRequest::Type { .. }
        | BrowserRpcRequest::PressKey { .. }
        | BrowserRpcRequest::Scroll { .. } => Ok(BrowserRpcResponse::Ok { ok: true }),
        BrowserRpcRequest::Console { .. } => {
            let entries: Vec<ConsoleLogEntry> = serde_json::from_value(val["entries"].clone())
                .map_err(|e| ApiError::BadRequest(format!("Invalid bridge console logs: {e}")))?;
            Ok(BrowserRpcResponse::Console { entries })
        }
        BrowserRpcRequest::Network { .. } => {
            let errors: Vec<NetworkErrorEntry> = serde_json::from_value(val["errors"].clone())
                .map_err(|e| ApiError::BadRequest(format!("Invalid bridge network logs: {e}")))?;
            Ok(BrowserRpcResponse::Network { errors })
        }
        BrowserRpcRequest::Eval { .. } => Ok(BrowserRpcResponse::Eval {
            value: val["value"].clone(),
        }),
        BrowserRpcRequest::Open { .. } | BrowserRpcRequest::Screenshot { .. } => {
            Err(ApiError::BadRequest("Handled separately".into()))
        }
        _ => Err(ApiError::BadRequest(
            "Resize requires Electron host or standalone CDP".into(),
        )),
    }
}

pub fn resolve_open_target_url(
    raw_url: &str,
    workspace_id: Uuid,
    backend_host: &str,
    artifacts_root: Option<&std::path::Path>,
) -> String {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return "about:blank".to_string();
    }

    if let Some(rest) = trimmed.strip_prefix("artifact://") {
        let rel = rest.trim_start_matches(['/', '\\']).replace('\\', "/");
        if !rel.is_empty() {
            return format!("http://{backend_host}/api/artifact-preview/{workspace_id}/{rel}");
        }
    }

    if trimmed.starts_with("file://") || trimmed.starts_with('/') {
        let fs_path = trimmed.strip_prefix("file://").unwrap_or(trimmed);
        let decoded = fs_path.replace("%20", " ");
        if let Some(root) = artifacts_root {
            let candidate = std::path::Path::new(&decoded);
            if let Ok(stripped) = candidate.strip_prefix(root) {
                let mut parts: Vec<String> = stripped
                    .components()
                    .filter_map(|c| match c {
                        std::path::Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
                        _ => None,
                    })
                    .collect();
                if parts.len() >= 3
                    && Uuid::parse_str(&parts[0]).is_ok()
                    && Uuid::parse_str(&parts[1]).is_ok()
                {
                    parts.drain(0..2);
                } else if parts.len() >= 2 && Uuid::parse_str(&parts[0]).is_ok() {
                    parts.remove(0);
                }
                let rel = parts.join("/");
                if !rel.is_empty() {
                    return format!(
                        "http://{backend_host}/api/artifact-preview/{workspace_id}/{rel}"
                    );
                }
            }
        }
        return trimmed.to_string();
    }

    if !trimmed.contains("://")
        && !trimmed.starts_with("localhost")
        && !trimmed.starts_with("127.0.0.1")
        && !trimmed.starts_with("0.0.0.0")
        && !trimmed.starts_with("[::1]")
    {
        let rel = trimmed
            .trim_start_matches("./")
            .trim_start_matches('/')
            .replace('\\', "/");
        let lower = rel.to_ascii_lowercase();
        let is_artifact_ext = [".html", ".htm", ".svg", ".png", ".jpg", ".jpeg", ".webp"]
            .iter()
            .any(|ext| lower.ends_with(ext));
        let first_seg = rel.split('/').next().unwrap_or("");
        let first_seg_is_domain = first_seg.contains('.') && !is_artifact_ext_exact(first_seg);
        if is_artifact_ext && !first_seg_is_domain && !rel.is_empty() {
            return format!("http://{backend_host}/api/artifact-preview/{workspace_id}/{rel}");
        }
    }

    trimmed.to_string()
}

fn is_artifact_ext_exact(segment: &str) -> bool {
    let lower = segment.to_ascii_lowercase();
    [".html", ".htm", ".svg", ".png", ".jpg", ".jpeg", ".webp"]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

async fn route_electron_rpc(
    workspace_id: Uuid,
    issue_id: Option<Uuid>,
    project_key: &str,
    bridge_entry: &WorkspaceBridgeEntry,
    req: &BrowserRpcRequest,
    qa_id: Option<Uuid>,
) -> Result<BrowserRpcResponse, ApiError> {
    if let BrowserRpcRequest::Control { operation } = req {
        return native::control(workspace_id, issue_id, project_key, qa_id, None, operation).await;
    }
    let mut payload = serde_json::to_value(req).map_err(|e| ApiError::BadRequest(e.to_string()))?;
    if let Some(steps) = input_plan(req)? {
        payload = json!({"action":"input","steps":steps});
    }
    if matches!(
        req,
        BrowserRpcRequest::Click { .. }
            | BrowserRpcRequest::Hover { .. }
            | BrowserRpcRequest::Type { .. }
            | BrowserRpcRequest::Scroll { .. }
    ) {
        payload["probe"] = json!(automation::PROBE);
    }
    if let Some(id) = qa_id {
        payload["qa_id"] = json!(id);
    }
    let val = electron_host_bridge()
        .call_rpc(workspace_id, project_key, payload)
        .await
        .map_err(ApiError::BadRequest)?;
    match req {
        BrowserRpcRequest::Zoom { .. }
        | BrowserRpcRequest::ZoomStatus
        | BrowserRpcRequest::Gesture { .. }
        | BrowserRpcRequest::Requests { .. }
        | BrowserRpcRequest::MockRoutes { .. }
        | BrowserRpcRequest::ResetRoutes
        | BrowserRpcRequest::NetworkMode { .. } => Ok(BrowserRpcResponse::Eval { value: val }),
        BrowserRpcRequest::Select { .. }
        | BrowserRpcRequest::SetChecked { .. }
        | BrowserRpcRequest::Dialog { .. }
        | BrowserRpcRequest::Control { .. }
        | BrowserRpcRequest::Inspect { .. }
        | BrowserRpcRequest::WaitFor { .. }
        | BrowserRpcRequest::Assert { .. } => unreachable!("normalized before dispatch"),

        BrowserRpcRequest::Open { .. } | BrowserRpcRequest::Resize { .. } => {
            let state: BrowserStateSnapshot = serde_json::from_value(val).map_err(|e| {
                ApiError::BadRequest(format!("Invalid Electron browser state: {e}"))
            })?;
            Ok(BrowserRpcResponse::State(state))
        }
        BrowserRpcRequest::Snapshot => {
            let snap: SnapshotResult = serde_json::from_value(val)
                .map_err(|e| ApiError::BadRequest(format!("Invalid Electron snapshot: {e}")))?;
            Ok(BrowserRpcResponse::Snapshot(snap))
        }
        BrowserRpcRequest::Click { .. } | BrowserRpcRequest::Hover { .. } => {
            let x = val["x"].as_f64().unwrap_or(0.0);
            let y = val["y"].as_f64().unwrap_or(0.0);
            Ok(BrowserRpcResponse::Coords { x, y })
        }
        BrowserRpcRequest::Type { .. }
        | BrowserRpcRequest::PressKey { .. }
        | BrowserRpcRequest::Scroll { .. } => Ok(BrowserRpcResponse::Ok { ok: true }),
        BrowserRpcRequest::Console { .. } => {
            let entries: Vec<ConsoleLogEntry> = serde_json::from_value(val["entries"].clone())
                .map_err(|e| ApiError::BadRequest(format!("Invalid Electron console logs: {e}")))?;
            Ok(BrowserRpcResponse::Console { entries })
        }
        BrowserRpcRequest::Network { .. } => {
            let errors: Vec<NetworkErrorEntry> = serde_json::from_value(val["errors"].clone())
                .map_err(|e| ApiError::BadRequest(format!("Invalid Electron network logs: {e}")))?;
            Ok(BrowserRpcResponse::Network { errors })
        }
        BrowserRpcRequest::Eval { .. } => Ok(BrowserRpcResponse::Eval {
            value: val["value"].clone(),
        }),
        BrowserRpcRequest::Screenshot { filename, .. } => {
            let png_b64 = val["png_base64"].as_str().ok_or_else(|| {
                ApiError::BadRequest("Missing png_base64 from Electron host".into())
            })?;
            let png = base64::engine::general_purpose::STANDARD
                .decode(png_b64)
                .map_err(|e| ApiError::BadRequest(format!("Invalid Electron PNG data: {e}")))?;
            let (name, path) =
                write_screenshot_png(workspace_id, issue_id, filename.clone(), &png).await?;
            let _ = bridge_entry
                .control_tx
                .send(BridgeControlEvent::ScreenshotSaved {
                    name: name.clone(),
                    path: path.clone(),
                });
            Ok(BrowserRpcResponse::Screenshot { name, path })
        }
    }
}

async fn browser_rpc(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    headers: HeaderMap,
    Json(mut req): Json<BrowserRpcRequest>,
) -> Result<Json<ApiResponse<BrowserRpcResponse>>, ApiError> {
    let native_only = matches!(
        &req,
        BrowserRpcRequest::PressKey { .. }
            | BrowserRpcRequest::Gesture { .. }
            | BrowserRpcRequest::Requests { .. }
            | BrowserRpcRequest::MockRoutes { .. }
            | BrowserRpcRequest::ResetRoutes
            | BrowserRpcRequest::NetworkMode { .. }
            | BrowserRpcRequest::Select { .. }
            | BrowserRpcRequest::SetChecked { .. }
            | BrowserRpcRequest::Dialog { .. }
            | BrowserRpcRequest::Control { .. }
            | BrowserRpcRequest::Inspect { .. }
            | BrowserRpcRequest::WaitFor { .. }
            | BrowserRpcRequest::Assert { .. }
    );
    req = prepare_preview(req)?;
    let backend_host = headers
        .get(axum::http::header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("127.0.0.1:3002");

    if let BrowserRpcRequest::Open { ref mut url, .. } = req {
        *url = resolve_open_target_url(
            url,
            workspace.id,
            backend_host,
            utils::path::artifacts_dir().ok().as_deref(),
        );
    }

    let (project_key, issue_id) = resolve_project_and_issue(&deployment, workspace.id).await;
    let bridge_entry = bridge_entry_for(workspace.id).await;

    let mut binding = bridge_entry.engine.lock().await;
    let open = if let BrowserRpcRequest::Open {
        url,
        width,
        height,
        mobile,
    } = &req
    {
        Some(
            width.is_none()
                && height.is_none()
                && mobile.is_none()
                && is_loopback_url(url)
                && bridge_entry.iframe_url.read().await.as_deref() == Some(url.as_str()),
        )
    } else {
        None
    };
    let engine = select_engine(
        *binding,
        electron_host_bridge().is_connected().await,
        bridge_entry.iframe_active.load(Ordering::SeqCst),
        open,
    )?;
    *binding = Some(engine);
    if engine == PreviewEngine::Electron {
        let resp = route_electron_rpc(
            workspace.id,
            issue_id,
            &project_key,
            &bridge_entry,
            &req,
            None,
        )
        .await?;
        return Ok(Json(ApiResponse::success(resp)));
    }

    ensure_standalone_available()?;
    if matches!(
        req,
        BrowserRpcRequest::Zoom { .. } | BrowserRpcRequest::ZoomStatus
    ) {
        return Err(ApiError::BadRequest(
            "Native browser zoom requires HiveKanban Desktop with the Electron host connected"
                .into(),
        ));
    }
    if let BrowserRpcRequest::Open { ref url, .. } = req {
        let _ = bridge_entry
            .control_tx
            .send(BridgeControlEvent::RevealBrowserTab {
                url: Some(url.clone()),
            });
        if engine == PreviewEngine::Iframe {
            return Ok(Json(ApiResponse::success(BrowserRpcResponse::State(
                iframe_state(workspace.id, project_key, url.clone()),
            ))));
        }
    }

    if (native_only || matches!(req, BrowserRpcRequest::Resize { .. }))
        && engine == PreviewEngine::Iframe
    {
        return Err(ApiError::BadRequest("Native preview QA requires Electron or standalone Chromium CDP. The active iframe cannot send trusted input.".into()));
    }
    // Route live DOM interactions directly to the active 60fps preview iframe when present!
    let is_dom_rpc = matches!(
        req,
        BrowserRpcRequest::Snapshot
            | BrowserRpcRequest::Click { .. }
            | BrowserRpcRequest::Hover { .. }
            | BrowserRpcRequest::Type { .. }
            | BrowserRpcRequest::Scroll { .. }
            | BrowserRpcRequest::Console { .. }
            | BrowserRpcRequest::Network { .. }
            | BrowserRpcRequest::Eval { .. }
    );
    if is_dom_rpc && engine == PreviewEngine::Iframe {
        let resp = route_bridge_rpc(&bridge_entry, &req).await?;
        return Ok(Json(ApiResponse::success(resp)));
    }

    let session = global_manager()
        .get_or_create_session(workspace.id, &project_key)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;

    let resp = standalone_rpc(
        workspace.id,
        issue_id,
        &bridge_entry,
        session,
        req,
        engine == PreviewEngine::Iframe,
    )
    .await?;
    Ok(Json(ApiResponse::success(resp)))
}

async fn standalone_rpc(
    workspace_id: Uuid,
    issue_id: Option<Uuid>,
    bridge_entry: &WorkspaceBridgeEntry,
    session: Arc<WorkspaceBrowserSession>,
    req: BrowserRpcRequest,
    capture_iframe: bool,
) -> Result<BrowserRpcResponse, ApiError> {
    if session.state_snapshot().await.user_took_over
        && !matches!(req, BrowserRpcRequest::ResetRoutes)
    {
        return Err(ApiError::BadRequest("User took over the preview".into()));
    }
    if let BrowserRpcRequest::Control { operation } = &req {
        return native::control(workspace_id, issue_id, "", None, Some(&session), operation).await;
    }
    let resp = match req {
        BrowserRpcRequest::Zoom { .. } | BrowserRpcRequest::ZoomStatus => {
            return Err(ApiError::BadRequest("Native zoom requires Electron".into()));
        }
        BrowserRpcRequest::Open {
            url,
            mobile,
            width,
            height,
        } => {
            if let Some((w, h)) = width.zip(height) {
                let is_mobile = mobile.unwrap_or(w <= 480);
                session
                    .set_viewport(w.max(200), h.max(200), is_mobile)
                    .await
                    .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            } else if let Some(m) = mobile {
                let (w, h) = if m { (390, 844) } else { (1280, 800) };
                session
                    .set_viewport(w, h, m)
                    .await
                    .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            }
            let st = session
                .navigate(&url)
                .await
                .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            session.emit_reveal_tab();
            BrowserRpcResponse::State(st)
        }
        BrowserRpcRequest::Resize {
            zoom_percent,
            width,
            height,
            mobile,
            reset,
        } => {
            if reset {
                session
                    .set_viewport(1280, 800, false)
                    .await
                    .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            } else if let Some((w, h)) = width.zip(height) {
                let is_mobile = mobile.unwrap_or(w <= 480);
                session
                    .set_scaled_viewport(w, h, is_mobile, zoom_percent.unwrap_or(100))
                    .await
                    .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            } else if let Some(m) = mobile {
                let (w, h) = if m { (390, 844) } else { (1280, 800) };
                session
                    .set_viewport(w, h, m)
                    .await
                    .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            }
            BrowserRpcResponse::State(session.state_snapshot().await)
        }
        BrowserRpcRequest::Snapshot => {
            let snap = session
                .snapshot()
                .await
                .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            BrowserRpcResponse::Snapshot(snap)
        }
        BrowserRpcRequest::Click { target } => {
            let (x, y) = session
                .click_target(&target)
                .await
                .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            BrowserRpcResponse::Coords { x, y }
        }
        BrowserRpcRequest::Hover { target } => {
            let (x, y) = session
                .hover_target(&target)
                .await
                .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            BrowserRpcResponse::Coords { x, y }
        }
        BrowserRpcRequest::Type {
            target,
            text,
            submit,
        } => {
            session
                .type_target(&target, &text, submit)
                .await
                .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            BrowserRpcResponse::Ok { ok: true }
        }
        ref input @ (BrowserRpcRequest::PressKey { .. } | BrowserRpcRequest::Gesture { .. }) => {
            let steps = input_plan(input)?.expect("input variant");
            session
                .run_input(&steps)
                .await
                .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            BrowserRpcResponse::Ok { ok: true }
        }
        BrowserRpcRequest::Requests { request_id, clear } => BrowserRpcResponse::Eval {
            value: session
                .requests(request_id, clear.unwrap_or(false))
                .await
                .map_err(|e| ApiError::BadRequest(e.to_string()))?,
        },
        BrowserRpcRequest::MockRoutes {
            origin,
            start_path,
            routes,
            reload,
        } => BrowserRpcResponse::Eval {
            value: session
                .mock_routes(origin, routes, reload.unwrap_or(false), start_path)
                .await
                .map_err(|e| ApiError::BadRequest(e.to_string()))?,
        },
        BrowserRpcRequest::ResetRoutes => {
            session
                .reset_routes()
                .await
                .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            BrowserRpcResponse::Ok { ok: true }
        }
        BrowserRpcRequest::NetworkMode { mode } => {
            session
                .network_mode(&mode)
                .await
                .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            BrowserRpcResponse::Ok { ok: true }
        }
        BrowserRpcRequest::Select { .. }
        | BrowserRpcRequest::SetChecked { .. }
        | BrowserRpcRequest::Dialog { .. }
        | BrowserRpcRequest::Control { .. }
        | BrowserRpcRequest::Inspect { .. }
        | BrowserRpcRequest::WaitFor { .. }
        | BrowserRpcRequest::Assert { .. } => unreachable!("normalized before dispatch"),
        BrowserRpcRequest::Scroll {
            delta_x,
            delta_y,
            target,
        } => {
            session
                .scroll(delta_x, delta_y, target.as_deref())
                .await
                .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            BrowserRpcResponse::Ok { ok: true }
        }
        BrowserRpcRequest::Console { clear } => BrowserRpcResponse::Console {
            entries: session.console_logs(clear).await,
        },
        BrowserRpcRequest::Network { clear } => BrowserRpcResponse::Network {
            errors: session.network_error_logs(clear).await,
        },
        BrowserRpcRequest::Eval { expression } => {
            let value = session
                .eval_js(&expression)
                .await
                .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            BrowserRpcResponse::Eval { value }
        }
        BrowserRpcRequest::Screenshot {
            filename,
            full_page,
        } => {
            let (name, path) = if capture_iframe {
                let val = bridge_entry
                    .call_bridge(json!({ "action": "export_state" }))
                    .await
                    .map_err(ApiError::BadRequest)?;
                let exported: ExportedIframeState =
                    serde_json::from_value(val).map_err(|e| ApiError::BadRequest(e.to_string()))?;
                let png = session
                    .sync_state_and_capture_screenshot(&exported, full_page)
                    .await
                    .map_err(|e| ApiError::BadRequest(e.to_string()))?;
                write_screenshot_png(workspace_id, issue_id, filename, &png).await?
            } else {
                save_workspace_screenshot(&session, workspace_id, issue_id, filename, full_page)
                    .await?
            };
            let _ = bridge_entry
                .control_tx
                .send(BridgeControlEvent::ScreenshotSaved {
                    name: name.clone(),
                    path: path.clone(),
                });
            session.emit_screenshot_saved(name.clone(), path.clone());
            BrowserRpcResponse::Screenshot { name, path }
        }
    };

    Ok(resp)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_preserves_electron_identity_without_changing_standalone_snapshots() {
        let mut snap = json!({"url":"https://example.org/", "title":"dashboard",
            "viewport_width":1440,"viewport_height":900,"elements":[]});
        let parsed: SnapshotResult = serde_json::from_value(snap.clone()).unwrap();
        assert_eq!(serde_json::to_value(parsed).unwrap(), snap);
        snap["tab_id"] = json!("owner");
        snap["connection"] = json!("workbench");
        snap["web_contents_id"] = json!(37);
        snap["workspace_id"] = json!(Uuid::new_v4());
        snap["project_key"] = json!("project");
        let parsed: SnapshotResult = serde_json::from_value(snap.clone()).unwrap();
        assert_eq!(
            serde_json::to_value(BrowserRpcResponse::Snapshot(parsed)).unwrap(),
            snap
        );
    }

    #[test]
    fn preview_engine_stays_bound_until_explicit_open() {
        use PreviewEngine::*;
        assert_eq!(
            select_engine(Some(Chromium), true, true, None).unwrap(),
            Chromium
        );
        assert_eq!(
            select_engine(None, false, true, Some(false)).unwrap(),
            Chromium
        );
        assert_eq!(
            select_engine(None, false, true, Some(true)).unwrap(),
            Iframe
        );
        assert!(select_engine(Some(Iframe), true, false, None).is_err());
        assert!(select_engine(Some(Electron), false, true, None).is_err());
        assert_eq!(
            select_engine(Some(Chromium), true, true, Some(false)).unwrap(),
            Electron
        );
    }

    #[test]
    fn preview_wire_contract() {
        for payload in [
            json!({"action":"press_key","key":"Escape"}),
            json!({"action":"gesture","kind":"drag","x":10,"y":20,"end_x":55,"end_y":80}),
        ] {
            let req: BrowserRpcRequest = serde_json::from_value(payload).unwrap();
            assert!(input_plan(&req).unwrap().unwrap().len() >= 2);
        }
        let request = serde_json::from_value(
            json!({"action":"resize","width":1440,"height":900,"zoom_percent":200}),
        )
        .unwrap();
        assert!(matches!(
            prepare_preview(request).unwrap(),
            BrowserRpcRequest::Resize {
                width: Some(720),
                height: Some(450),
                mobile: Some(false),
                ..
            }
        ));
        let request = serde_json::from_value(
            json!({"action":"wait_for","condition":"hidden","target":"dialog","timeout_ms":60000}),
        )
        .unwrap();
        assert!(
            matches!(prepare_preview(request).unwrap(),BrowserRpcRequest::Eval{expression} if expression.contains("10000"))
        );
    }

    #[test]
    fn binary_frame_header_encodes_dimensions_and_payload() {
        let payload = [0xff_u8, 0xd8, 0xff, 0xd9];
        let encoded = encode_binary_frame(1280, 800, &payload);
        assert_eq!(encoded.len(), 12);
        assert_eq!(&encoded[0..2], b"CD");
        assert_eq!(u16::from_be_bytes([encoded[2], encoded[3]]), 1280);
        assert_eq!(u16::from_be_bytes([encoded[4], encoded[5]]), 800);
        assert_eq!(&encoded[6..8], &[0, 0]);
        assert_eq!(&encoded[8..], &payload);
    }

    #[test]
    fn detects_loopback_and_proxy_urls() {
        assert!(is_loopback_url("http://localhost:3000/checkout"));
        assert!(is_loopback_url("http://127.0.0.1:5173"));
        assert!(is_loopback_url("http://3000.localhost:54321/app"));
        assert!(!is_loopback_url("https://example.com"));
    }

    #[test]
    fn resolves_artifact_and_relative_mockup_urls() {
        let ws = Uuid::new_v4();
        let issue = Uuid::new_v4();
        let root = std::path::Path::new("/tmp/hivekanban-artifacts");

        assert_eq!(
            resolve_open_target_url("artifact://mockup.html", ws, "127.0.0.1:3002", Some(root)),
            format!("http://127.0.0.1:3002/api/artifact-preview/{ws}/mockup.html")
        );
        assert_eq!(
            resolve_open_target_url(
                &format!("file:///tmp/hivekanban-artifacts/{issue}/{ws}/screens/v2.html"),
                ws,
                "127.0.0.1:3002",
                Some(root),
            ),
            format!("http://127.0.0.1:3002/api/artifact-preview/{ws}/screens/v2.html")
        );
        assert_eq!(
            resolve_open_target_url("mockup.html", ws, "127.0.0.1:3002", Some(root)),
            format!("http://127.0.0.1:3002/api/artifact-preview/{ws}/mockup.html")
        );
        assert_eq!(
            resolve_open_target_url("https://google.com", ws, "127.0.0.1:3002", Some(root)),
            "https://google.com"
        );
        assert_eq!(
            resolve_open_target_url("http://localhost:5173", ws, "127.0.0.1:3002", Some(root)),
            "http://localhost:5173"
        );
    }
}
