mod network;
use std::{
    collections::{HashMap, VecDeque},
    process::Stdio,
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

use anyhow::{Context, Result, anyhow};
use base64::Engine as _;
use dashmap::DashMap;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::{Child, Command},
    sync::{Mutex, RwLock, broadcast, mpsc, oneshot, watch},
};
use tokio_tungstenite::tungstenite::Message as WsMessage;
use uuid::Uuid;

use super::discovery::{EngineStatus, ensure_chromium_binary, is_headless_shell_binary};

const MAX_DIAGNOSTIC_LOGS: usize = 200;
const IDLE_PROJECT_REAP_SECS: u64 = 15 * 60;

// The desktop bridge subscribes only while connected. Avoid starting a browser
// (or creating a new tab) when a non-browser Crew run ends.
static RESET_PREVIEW: std::sync::LazyLock<broadcast::Sender<(Uuid, bool)>> =
    std::sync::LazyLock::new(|| broadcast::channel(128).0);

pub fn subscribe_preview_resets() -> broadcast::Receiver<(Uuid, bool)> {
    RESET_PREVIEW.subscribe()
}

pub async fn finish_preview(workspace_id: Uuid, continuing: bool) {
    let _ = RESET_PREVIEW.send((workspace_id, continuing));
    if let Some(slot) = GLOBAL_MANAGER
        .get()
        .and_then(|mgr| mgr.workspace_sessions.get(&workspace_id).map(|v| v.clone()))
        && let Some(session) = slot.lock().await.clone()
        && let Err(e) = session.reset_routes().await
    {
        tracing::warn!(%workspace_id,"Could not reset preview: {e}");
    }
}

static GLOBAL_MANAGER: OnceLock<Arc<BrowserCdpManager>> = OnceLock::new();

pub fn global_manager() -> &'static Arc<BrowserCdpManager> {
    GLOBAL_MANAGER.get_or_init(|| {
        let mgr = Arc::new(BrowserCdpManager::new());
        mgr.spawn_idle_reaper();
        mgr
    })
}

#[derive(Debug, Clone)]
pub struct ScreencastFrameData {
    pub jpeg_bytes: bytes::Bytes,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportedIframeState {
    pub url: String,
    #[serde(default)]
    pub cookies: String,
    #[serde(default)]
    pub local_storage: Vec<(String, String)>,
    #[serde(default)]
    pub session_storage: Vec<(String, String)>,
    #[serde(default)]
    pub scroll_x: f64,
    #[serde(default)]
    pub scroll_y: f64,
    #[serde(default = "default_vp_w")]
    pub viewport_width: u32,
    #[serde(default = "default_vp_h")]
    pub viewport_height: u32,
}

fn default_vp_w() -> u32 {
    1280
}
fn default_vp_h() -> u32 {
    800
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConsoleLogEntry {
    pub level: String,
    pub text: String,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkErrorEntry {
    pub url: String,
    pub method: Option<String>,
    pub status: Option<u16>,
    pub error_text: Option<String>,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ElementBox {
    pub ref_id: String,
    pub tag: String,
    pub role: String,
    pub label: String,
    #[serde(default)]
    pub placeholder: Option<String>,
    #[serde(default)]
    pub value: Option<String>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreviewTarget {
    pub tab_id: Option<String>,
    pub web_contents_id: Option<u32>,
    pub connection: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotResult {
    #[serde(flatten, default, skip_serializing_if = "Option::is_none")]
    pub target: Option<PreviewTarget>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_key: Option<String>,
    pub url: String,
    pub title: String,
    pub viewport_width: u32,
    pub viewport_height: u32,
    pub elements: Vec<ElementBox>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserStateSnapshot {
    #[serde(flatten, default, skip_serializing_if = "Option::is_none")]
    pub target: Option<PreviewTarget>,
    pub workspace_id: Uuid,
    pub project_key: String,
    pub engine_status: EngineStatus,
    pub url: String,
    pub title: String,
    pub viewport_width: u32,
    pub viewport_height: u32,
    pub mobile: bool,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    pub console_error_count: usize,
    pub network_error_count: usize,
    pub agent_active: bool,
    pub user_took_over: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BrowserUiEvent {
    State(BrowserStateSnapshot),
    Frame {
        #[serde(skip)]
        jpeg_bytes: bytes::Bytes,
        width: u32,
        height: u32,
    },
    AgentCursor {
        x: f64,
        y: f64,
        label: String,
    },
    RevealBrowserTab,
    ScreenshotSaved {
        name: String,
        path: String,
    },
}

struct CdpTransport {
    next_id: AtomicU64,
    outbound_tx: mpsc::UnboundedSender<String>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value>>>>>,
    session_listeners: Arc<DashMap<String, mpsc::UnboundedSender<(String, Value)>>>,
    reader_alive: Arc<AtomicBool>,
}

impl CdpTransport {
    async fn connect(ws_url: &str) -> Result<Arc<Self>> {
        let (ws_stream, _) = tokio_tungstenite::connect_async(ws_url)
            .await
            .with_context(|| format!("Failed to connect CDP WebSocket at {ws_url}"))?;
        let (mut write, mut read) = ws_stream.split();
        let (outbound_tx, mut outbound_rx) = mpsc::unbounded_channel::<String>();
        let pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value>>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let session_listeners: Arc<DashMap<String, mpsc::UnboundedSender<(String, Value)>>> =
            Arc::new(DashMap::new());
        let reader_alive = Arc::new(AtomicBool::new(true));

        let pending_reader = Arc::clone(&pending);
        let listeners_reader = Arc::clone(&session_listeners);
        let alive_reader = Arc::clone(&reader_alive);

        tokio::spawn(async move {
            while let Some(msg) = outbound_rx.recv().await {
                if write.send(WsMessage::Text(msg.into())).await.is_err() {
                    break;
                }
            }
        });

        tokio::spawn(async move {
            while let Some(item) = read.next().await {
                let text = match item {
                    Ok(WsMessage::Text(t)) => t.to_string(),
                    Ok(WsMessage::Close(_)) | Err(_) => break,
                    _ => continue,
                };
                let Ok(val) = serde_json::from_str::<Value>(&text) else {
                    continue;
                };
                if let Some(id) = val.get("id").and_then(|v| v.as_u64()) {
                    if let Some(tx) = pending_reader.lock().await.remove(&id) {
                        if let Some(err) = val.get("error") {
                            let msg = err
                                .get("message")
                                .and_then(|m| m.as_str())
                                .unwrap_or("CDP error");
                            let _ = tx.send(Err(anyhow!("{msg}: {err}")));
                        } else {
                            let result = val.get("result").cloned().unwrap_or(Value::Null);
                            let _ = tx.send(Ok(result));
                        }
                    }
                    continue;
                }
                if let Some(method) = val.get("method").and_then(|m| m.as_str()) {
                    let params = val.get("params").cloned().unwrap_or(Value::Null);
                    if let Some(sid) = val.get("sessionId").and_then(|s| s.as_str())
                        && let Some(tx) = listeners_reader.get(sid)
                    {
                        let _ = tx.send((method.to_string(), params));
                    }
                }
            }
            alive_reader.store(false, Ordering::SeqCst);
            let mut map = pending_reader.lock().await;
            for (_, tx) in map.drain() {
                let _ = tx.send(Err(anyhow!("CDP WebSocket connection closed")));
            }
        });

        Ok(Arc::new(Self {
            next_id: AtomicU64::new(1),
            outbound_tx,
            pending,
            session_listeners,
            reader_alive,
        }))
    }

    fn is_alive(&self) -> bool {
        self.reader_alive.load(Ordering::SeqCst)
    }

    async fn call(&self, session_id: Option<&str>, method: &str, params: Value) -> Result<Value> {
        if !self.is_alive() {
            return Err(anyhow!("CDP connection closed"));
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id, tx);

        let mut payload = json!({
            "id": id,
            "method": method,
            "params": params,
        });
        if let Some(sid) = session_id {
            payload["sessionId"] = Value::String(sid.to_string());
        }

        if self.outbound_tx.send(payload.to_string()).is_err() {
            self.pending.lock().await.remove(&id);
            return Err(anyhow!("CDP writer channel closed"));
        }

        tokio::time::timeout(Duration::from_secs(20), rx)
            .await
            .map_err(|_| anyhow!("CDP call '{method}' timed out"))?
            .map_err(|_| anyhow!("CDP call '{method}' response dropped"))?
    }

    fn register_session(&self, session_id: String, tx: mpsc::UnboundedSender<(String, Value)>) {
        self.session_listeners.insert(session_id, tx);
    }

    fn unregister_session(&self, session_id: &str) {
        self.session_listeners.remove(session_id);
    }
}

pub struct ProjectBrowser {
    transport: Arc<CdpTransport>,
    _child: Mutex<Option<Child>>,
    source: String,
    executable: String,
    last_used: Mutex<Instant>,
}

async fn try_reuse_profile_browser(profile_dir: &std::path::Path) -> Option<Arc<CdpTransport>> {
    let port_file = profile_dir.join("DevToolsActivePort");
    let contents = tokio::fs::read_to_string(&port_file).await.ok()?;
    let mut lines = contents.lines();
    let port = lines.next()?.trim();
    let path = lines.next()?.trim();
    if port.is_empty() || !path.starts_with('/') {
        return None;
    }
    let ws_url = format!("ws://127.0.0.1:{port}{path}");
    tokio::time::timeout(Duration::from_millis(1500), CdpTransport::connect(&ws_url))
        .await
        .ok()?
        .ok()
}

async fn remove_stale_singleton_files(profile_dir: &std::path::Path) {
    for name in [
        "SingletonLock",
        "SingletonSocket",
        "SingletonCookie",
        "DevToolsActivePort",
    ] {
        let _ = tokio::fs::remove_file(profile_dir.join(name)).await;
    }
}

impl ProjectBrowser {
    async fn spawn(
        project_key: &str,
        progress_tx: Option<&watch::Sender<EngineStatus>>,
    ) -> Result<Arc<Self>> {
        let (binary, source) = ensure_chromium_binary(progress_tx).await?;
        let profile_dir = utils::assets::asset_dir()
            .join("browser-profiles")
            .join(sanitize_key(project_key));
        tokio::fs::create_dir_all(&profile_dir).await?;

        if let Some(transport) = try_reuse_profile_browser(&profile_dir).await {
            tracing::info!(
                project_key,
                profile = %profile_dir.display(),
                "Reattached to existing Chromium instance for project profile"
            );
            return Ok(Arc::new(Self {
                transport,
                _child: Mutex::new(None),
                source,
                executable: binary.to_string_lossy().into_owned(),
                last_used: Mutex::new(Instant::now()),
            }));
        }

        // Previous DevToolsActivePort wasn't reachable — clean stale Singleton locks before spawning.
        remove_stale_singleton_files(&profile_dir).await;

        let mut cmd = Command::new(&binary);
        cmd.kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());

        if !is_headless_shell_binary(&binary) {
            cmd.arg("--headless=new");
        }
        cmd.arg("--remote-debugging-port=0")
            .arg(format!("--user-data-dir={}", profile_dir.display()))
            .arg("--no-first-run")
            .arg("--no-default-browser-check")
            .arg("--disable-background-timer-throttling")
            .arg("--disable-backgrounding-occluded-windows")
            .arg("--disable-renderer-backgrounding")
            .arg("--window-size=1280,800")
            .arg("about:blank");

        let mut child = cmd
            .spawn()
            .with_context(|| format!("Failed to spawn Chromium binary at {}", binary.display()))?;

        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| anyhow!("Missing stderr pipe from Chromium"))?;
        let ws_url = wait_for_devtools_ws_url(stderr).await?;
        let transport = CdpTransport::connect(&ws_url).await?;

        Ok(Arc::new(Self {
            transport,
            _child: Mutex::new(Some(child)),
            source,
            executable: binary.to_string_lossy().into_owned(),
            last_used: Mutex::new(Instant::now()),
        }))
    }

    async fn touch(&self) {
        *self.last_used.lock().await = Instant::now();
    }

    async fn is_healthy(&self) -> bool {
        if !self.transport.is_alive() {
            return false;
        }
        let mut child = self._child.lock().await;
        match child.as_mut() {
            Some(c) => matches!(c.try_wait(), Ok(None)),
            None => true,
        }
    }
}

fn sanitize_key(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "default".to_string()
    } else {
        cleaned
    }
}

pub fn parse_devtools_ws_url(line: &str) -> Option<String> {
    let idx = line.find("ws://")?;
    let rest = &line[idx..];
    let end = rest.find(|c: char| c.is_whitespace()).unwrap_or(rest.len());
    Some(rest[..end].to_string())
}

async fn wait_for_devtools_ws_url(stderr: tokio::process::ChildStderr) -> Result<String> {
    let mut lines = BufReader::new(stderr).lines();
    let deadline = tokio::time::sleep(Duration::from_secs(15));
    tokio::pin!(deadline);
    let mut tail = Vec::new();
    loop {
        tokio::select! {
            _ = &mut deadline => {
                return Err(anyhow!(
                    "Timed out waiting for Chromium DevTools URL (stderr tail: {})",
                    tail.join(" | ")
                ));
            }
            line = lines.next_line() => {
                match line {
                    Ok(Some(l)) => {
                        if let Some(ws) = parse_devtools_ws_url(&l) {
                            // Keep draining stderr in background so Chromium never blocks on pipe writes.
                            tokio::spawn(async move {
                                while let Ok(Some(_)) = lines.next_line().await {}
                            });
                            return Ok(ws);
                        }
                        if tail.len() >= 8 {
                            tail.remove(0);
                        }
                        tail.push(l);
                    }
                    Ok(None) => {
                        return Err(anyhow!(
                            "Chromium exited before publishing DevTools URL (stderr: {})",
                            tail.join(" | ")
                        ));
                    }
                    Err(e) => {
                        return Err(anyhow!("Error reading Chromium stderr: {e}"));
                    }
                }
            }
        }
    }
}

struct SessionInnerState {
    url: String,
    title: String,
    viewport_width: u32,
    viewport_height: u32,
    mobile: bool,
    zoom_percent: u32,
    can_go_back: bool,
    can_go_forward: bool,
    engine_status: EngineStatus,
    agent_active: bool,
    user_took_over: bool,
    last_frame: Option<ScreencastFrameData>,
    console_entries: VecDeque<ConsoleLogEntry>,
    network_errors: VecDeque<NetworkErrorEntry>,
}

pub struct WorkspaceBrowserSession {
    qa: Mutex<network::Network>,
    dialog: Mutex<Option<(Instant, Value)>>,
    workspace_id: Uuid,
    project_key: String,
    browser: Arc<ProjectBrowser>,
    #[allow(dead_code)]
    target_id: String,
    session_id: String,
    state: Arc<RwLock<SessionInnerState>>,
    subscriber_count: AtomicUsize,
    screencast_active: Arc<Mutex<bool>>,
    wheel_restore_seq: Arc<AtomicU64>,
    events_tx: broadcast::Sender<BrowserUiEvent>,
}

impl Drop for WorkspaceBrowserSession {
    fn drop(&mut self) {
        self.browser.transport.unregister_session(&self.session_id);
    }
}

impl WorkspaceBrowserSession {
    async fn attach(
        workspace_id: Uuid,
        project_key: String,
        browser: Arc<ProjectBrowser>,
    ) -> Result<Arc<Self>> {
        Self::attach_target(
            workspace_id,
            project_key,
            browser,
            json!({"url":"about:blank"}),
        )
        .await
    }

    async fn attach_target(
        workspace_id: Uuid,
        project_key: String,
        browser: Arc<ProjectBrowser>,
        params: Value,
    ) -> Result<Arc<Self>> {
        browser.touch().await;
        let created = browser
            .transport
            .call(None, "Target.createTarget", params)
            .await?;
        let target_id = created["targetId"]
            .as_str()
            .ok_or_else(|| anyhow!("Target.createTarget missing targetId"))?
            .to_string();

        let attached = browser
            .transport
            .call(
                None,
                "Target.attachToTarget",
                json!({ "targetId": target_id, "flatten": true }),
            )
            .await?;
        let session_id = attached["sessionId"]
            .as_str()
            .ok_or_else(|| anyhow!("Target.attachToTarget missing sessionId"))?
            .to_string();

        let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<(String, Value)>();
        browser
            .transport
            .register_session(session_id.clone(), ev_tx);

        for method in [
            "Page.enable",
            "Runtime.enable",
            "Network.enable",
            "Log.enable",
        ] {
            let _ = browser
                .transport
                .call(Some(&session_id), method, json!({}))
                .await;
        }
        let _ = browser
            .transport
            .call(
                Some(&session_id),
                "Emulation.setDeviceMetricsOverride",
                json!({
                    "width": 1280,
                    "height": 800,
                    "deviceScaleFactor": 1.0,
                    "mobile": false,
                }),
            )
            .await;

        let (events_tx, _) = broadcast::channel(64);
        let inner = Arc::new(RwLock::new(SessionInnerState {
            url: "about:blank".to_string(),
            title: "New Tab".to_string(),
            viewport_width: 1280,
            viewport_height: 800,
            mobile: false,
            zoom_percent: 100,
            can_go_back: false,
            can_go_forward: false,
            engine_status: EngineStatus::Ready {
                executable: browser.executable.clone(),
                source: browser.source.clone(),
            },
            agent_active: false,
            user_took_over: false,
            last_frame: None,
            console_entries: VecDeque::with_capacity(MAX_DIAGNOSTIC_LOGS),
            network_errors: VecDeque::with_capacity(MAX_DIAGNOSTIC_LOGS),
        }));

        let session = Arc::new(Self {
            qa: Mutex::default(),
            dialog: Mutex::default(),
            workspace_id,
            project_key,
            browser,
            target_id,
            session_id,
            state: inner,
            subscriber_count: AtomicUsize::new(0),
            screencast_active: Arc::new(Mutex::new(false)),
            wheel_restore_seq: Arc::new(AtomicU64::new(0)),
            events_tx,
        });

        let session_weak = Arc::downgrade(&session);
        tokio::spawn(async move {
            while let Some((method, params)) = ev_rx.recv().await {
                let Some(sess) = session_weak.upgrade() else {
                    break;
                };
                sess.handle_cdp_event(&method, params).await;
            }
        });

        Ok(session)
    }

    async fn is_alive(&self) -> bool {
        self.browser.is_healthy().await
    }

    pub async fn diagnostic(&self, op: Value) -> Result<Value> {
        match op["kind"].as_str() {
            Some("trace") => {
                self.command(
                    "Page.captureScreenshot",
                    json!({"format":"jpeg","quality":42,"captureBeyondViewport":false}),
                )
                .await
            }
            Some("metrics") => {
                self.command("Performance.enable", json!({})).await?;
                self.command("Performance.getMetrics", json!({})).await
            }
            Some("accessibility") => {
                self.command("Accessibility.getFullAXTree", json!({"depth":8}))
                    .await
            }
            Some("dialog") => {
                *self.dialog.lock().await = Some((
                    Instant::now(),
                    json!({"accept":op["accept"],"promptText":op["prompt"].as_str().unwrap_or_default()}),
                ));
                Ok(json!({"armed_ms":10000}))
            }
            _ => Err(anyhow!("Invalid diagnostic")),
        }
    }

    async fn handle_cdp_event(&self, method: &str, params: Value) {
        if method == "Page.javascriptDialogOpening"
            && let Some((at, reply)) = self.dialog.lock().await.take()
            && at.elapsed() < Duration::from_secs(10)
            && !self.state.read().await.user_took_over
            && matches!(
                params["type"].as_str(),
                Some("alert" | "prompt" | "confirm")
            )
        {
            let _ = self.command("Page.handleJavaScriptDialog", reply).await;
        }
        if method.starts_with("Network.") || method == "Fetch.requestPaused" {
            self.network_event(method, &params).await;
        }
        match method {
            "Page.screencastFrame" => {
                let data = params["data"].as_str().unwrap_or_default();
                let ack_id = params["sessionId"].as_i64().unwrap_or(0);
                // Fire screencastFrameAck asynchronously so frame reader loop never stalls on ACK RTT.
                let transport = Arc::clone(&self.browser.transport);
                let sid = self.session_id.clone();
                tokio::spawn(async move {
                    let _ = transport
                        .call(
                            Some(&sid),
                            "Page.screencastFrameAck",
                            json!({ "sessionId": ack_id }),
                        )
                        .await;
                });
                if data.is_empty() {
                    return;
                }
                let Ok(raw_bytes) = base64::engine::general_purpose::STANDARD.decode(data) else {
                    return;
                };
                let jpeg_bytes = bytes::Bytes::from(raw_bytes);
                let meta_w = params["metadata"]["deviceWidth"].as_u64().map(|v| v as u32);
                let meta_h = params["metadata"]["deviceHeight"]
                    .as_u64()
                    .map(|v| v as u32);
                let (width, height) = {
                    let mut st = self.state.write().await;
                    let w = meta_w.unwrap_or(st.viewport_width);
                    let h = meta_h.unwrap_or(st.viewport_height);
                    st.last_frame = Some(ScreencastFrameData {
                        jpeg_bytes: jpeg_bytes.clone(),
                        width: w,
                        height: h,
                    });
                    (w, h)
                };
                let _ = self.events_tx.send(BrowserUiEvent::Frame {
                    jpeg_bytes,
                    width,
                    height,
                });
            }
            "Page.frameNavigated" => {
                if params["frame"]["parentId"].is_null()
                    && let Some(url) = params["frame"]["url"].as_str()
                {
                    let mut st = self.state.write().await;
                    st.url = url.to_string();
                    drop(st);
                    self.refresh_nav_metadata().await;
                    self.broadcast_state().await;
                }
            }
            "Page.navigatedWithinDocument" => {
                if let Some(url) = params["url"].as_str() {
                    {
                        let mut st = self.state.write().await;
                        st.url = url.to_string();
                    }
                    self.refresh_nav_metadata().await;
                    self.broadcast_state().await;
                }
            }
            "Runtime.consoleAPICalled" => {
                let level = params["type"].as_str().unwrap_or("log").to_string();
                let args = params["args"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|a| {
                                a.get("value")
                                    .and_then(|v| {
                                        v.as_str()
                                            .map(str::to_string)
                                            .or_else(|| Some(v.to_string()))
                                    })
                                    .or_else(|| {
                                        a.get("description")
                                            .and_then(|d| d.as_str())
                                            .map(str::to_string)
                                    })
                            })
                            .collect::<Vec<_>>()
                            .join(" ")
                    })
                    .unwrap_or_default();
                {
                    let mut st = self.state.write().await;
                    if st.console_entries.len() >= MAX_DIAGNOSTIC_LOGS {
                        st.console_entries.pop_front();
                    }
                    st.console_entries.push_back(ConsoleLogEntry {
                        level,
                        text: args,
                        timestamp_ms: now_ms(),
                    });
                }
                self.broadcast_state().await;
            }
            "Runtime.exceptionThrown" => {
                let text = params["exceptionDetails"]["exception"]["description"]
                    .as_str()
                    .or_else(|| params["exceptionDetails"]["text"].as_str())
                    .unwrap_or("Uncaught exception")
                    .to_string();
                {
                    let mut st = self.state.write().await;
                    if st.console_entries.len() >= MAX_DIAGNOSTIC_LOGS {
                        st.console_entries.pop_front();
                    }
                    st.console_entries.push_back(ConsoleLogEntry {
                        level: "error".to_string(),
                        text,
                        timestamp_ms: now_ms(),
                    });
                }
                self.broadcast_state().await;
            }
            "Network.responseReceived" => {
                let status = params["response"]["status"].as_u64().unwrap_or(0) as u16;
                if status >= 400 {
                    let url = params["response"]["url"]
                        .as_str()
                        .unwrap_or_default()
                        .to_string();
                    let status_text = params["response"]["statusText"]
                        .as_str()
                        .map(str::to_string);
                    {
                        let mut st = self.state.write().await;
                        if st.network_errors.len() >= MAX_DIAGNOSTIC_LOGS {
                            st.network_errors.pop_front();
                        }
                        st.network_errors.push_back(NetworkErrorEntry {
                            url,
                            method: None,
                            status: Some(status),
                            error_text: status_text,
                            timestamp_ms: now_ms(),
                        });
                    }
                    self.broadcast_state().await;
                }
            }
            "Network.loadingFailed" => {
                let error_text = params["errorText"].as_str().map(str::to_string);
                let canceled = params["canceled"].as_bool().unwrap_or(false);
                if !canceled {
                    let mut st = self.state.write().await;
                    if st.network_errors.len() >= MAX_DIAGNOSTIC_LOGS {
                        st.network_errors.pop_front();
                    }
                    st.network_errors.push_back(NetworkErrorEntry {
                        url: params["documentURL"]
                            .as_str()
                            .unwrap_or_default()
                            .to_string(),
                        method: None,
                        status: None,
                        error_text,
                        timestamp_ms: now_ms(),
                    });
                    drop(st);
                    self.broadcast_state().await;
                }
            }
            _ => {}
        }
    }

    async fn refresh_nav_metadata(&self) {
        if let Ok(hist) = self
            .browser
            .transport
            .call(
                Some(&self.session_id),
                "Page.getNavigationHistory",
                json!({}),
            )
            .await
            && let Some(idx) = hist["currentIndex"].as_i64()
            && let Some(entries) = hist["entries"].as_array()
        {
            let mut st = self.state.write().await;
            st.can_go_back = idx > 0;
            st.can_go_forward = (idx as usize + 1) < entries.len();
            if let Some(cur) = entries.get(idx as usize) {
                if let Some(u) = cur["url"].as_str() {
                    st.url = u.to_string();
                }
                if let Some(t) = cur["title"].as_str() {
                    st.title = t.to_string();
                }
            }
        }
    }

    pub async fn state_snapshot(&self) -> BrowserStateSnapshot {
        let st = self.state.read().await;
        let console_error_count = st
            .console_entries
            .iter()
            .filter(|e| e.level == "error" || e.level == "assert")
            .count();
        BrowserStateSnapshot {
            target: None,
            workspace_id: self.workspace_id,
            project_key: self.project_key.clone(),
            engine_status: st.engine_status.clone(),
            url: st.url.clone(),
            title: st.title.clone(),
            viewport_width: st.viewport_width,
            viewport_height: st.viewport_height,
            mobile: st.mobile,
            can_go_back: st.can_go_back,
            can_go_forward: st.can_go_forward,
            console_error_count,
            network_error_count: st.network_errors.len(),
            agent_active: st.agent_active,
            user_took_over: st.user_took_over,
        }
    }

    async fn broadcast_state(&self) {
        let snap = self.state_snapshot().await;
        let _ = self.events_tx.send(BrowserUiEvent::State(snap));
    }

    pub async fn subscribe_ui(
        &self,
    ) -> (
        broadcast::Receiver<BrowserUiEvent>,
        BrowserStateSnapshot,
        Option<ScreencastFrameData>,
    ) {
        let prev = self.subscriber_count.fetch_add(1, Ordering::SeqCst);
        if prev == 0 {
            let _ = self.ensure_screencast(true).await;
        }
        let rx = self.events_tx.subscribe();
        let snap = self.state_snapshot().await;
        let last_frame = self.state.read().await.last_frame.clone();
        (rx, snap, last_frame)
    }

    pub async fn unsubscribe_ui(&self) {
        let prev = self.subscriber_count.fetch_sub(1, Ordering::SeqCst);
        if prev <= 1 {
            let _ = self.ensure_screencast(false).await;
        }
    }

    async fn ensure_screencast(&self, enable: bool) -> Result<()> {
        let mut active = self.screencast_active.lock().await;
        if *active == enable {
            return Ok(());
        }
        if enable {
            self.browser
                .transport
                .call(
                    Some(&self.session_id),
                    "Page.startScreencast",
                    json!({
                        "format": "jpeg",
                        "quality": 82,
                        "maxWidth": 1440,
                        "maxHeight": 1080,
                        "everyNthFrame": 1,
                    }),
                )
                .await?;
        } else {
            let _ = self
                .browser
                .transport
                .call(Some(&self.session_id), "Page.stopScreencast", json!({}))
                .await;
        }
        *active = enable;
        Ok(())
    }

    pub async fn set_agent_active(&self, active: bool) {
        {
            let mut st = self.state.write().await;
            st.agent_active = active && !st.user_took_over;
        }
        self.broadcast_state().await;
    }

    pub async fn set_user_took_over(&self, took_over: bool) {
        {
            let mut st = self.state.write().await;
            st.user_took_over = took_over;
            if took_over {
                st.agent_active = false;
            }
        }
        if took_over {
            let _ = RESET_PREVIEW.send((self.workspace_id, false));
            let _ = self.reset_routes().await;
        }
        self.broadcast_state().await;
    }

    pub fn emit_reveal_tab(&self) {
        let _ = self.events_tx.send(BrowserUiEvent::RevealBrowserTab);
    }

    pub fn emit_screenshot_saved(&self, name: String, path: String) {
        let _ = self
            .events_tx
            .send(BrowserUiEvent::ScreenshotSaved { name, path });
    }

    pub async fn navigate(&self, url: &str) -> Result<BrowserStateSnapshot> {
        self.reset_routes().await?;
        self.navigate_with_routes(url).await
    }
    async fn navigate_with_routes(&self, url: &str) -> Result<BrowserStateSnapshot> {
        self.browser.touch().await;
        let target_url = if url.starts_with("http://")
            || url.starts_with("https://")
            || url.starts_with("about:")
        {
            url.to_string()
        } else {
            format!("http://{url}")
        };
        let res = self
            .browser
            .transport
            .call(
                Some(&self.session_id),
                "Page.navigate",
                json!({ "url": target_url }),
            )
            .await?;
        if let Some(err_text) = res.get("errorText").and_then(|v| v.as_str()) {
            return Err(anyhow!("Navigation error: {err_text}"));
        }
        {
            let mut st = self.state.write().await;
            st.url = target_url;
        }
        // Brief settle so DOM starts painting before snapshot/screenshot.
        tokio::time::sleep(Duration::from_millis(350)).await;
        self.refresh_nav_metadata().await;
        self.broadcast_state().await;
        Ok(self.state_snapshot().await)
    }

    pub async fn reload(&self) -> Result<()> {
        self.browser.touch().await;
        self.browser
            .transport
            .call(Some(&self.session_id), "Page.reload", json!({}))
            .await?;
        self.refresh_nav_metadata().await;
        self.broadcast_state().await;
        Ok(())
    }

    pub async fn go_back(&self) -> Result<()> {
        self.browser.touch().await;
        let hist = self
            .browser
            .transport
            .call(
                Some(&self.session_id),
                "Page.getNavigationHistory",
                json!({}),
            )
            .await?;
        if let Some(idx) = hist["currentIndex"].as_i64()
            && idx > 0
            && let Some(entry_id) = hist["entries"][(idx - 1) as usize]["id"].as_i64()
        {
            self.browser
                .transport
                .call(
                    Some(&self.session_id),
                    "Page.navigateToHistoryEntry",
                    json!({ "entryId": entry_id }),
                )
                .await?;
            tokio::time::sleep(Duration::from_millis(200)).await;
            self.refresh_nav_metadata().await;
            self.broadcast_state().await;
        }
        Ok(())
    }

    pub async fn go_forward(&self) -> Result<()> {
        self.browser.touch().await;
        let hist = self
            .browser
            .transport
            .call(
                Some(&self.session_id),
                "Page.getNavigationHistory",
                json!({}),
            )
            .await?;
        if let Some(idx) = hist["currentIndex"].as_i64()
            && let Some(entries) = hist["entries"].as_array()
            && ((idx + 1) as usize) < entries.len()
            && let Some(entry_id) = entries[(idx + 1) as usize]["id"].as_i64()
        {
            self.browser
                .transport
                .call(
                    Some(&self.session_id),
                    "Page.navigateToHistoryEntry",
                    json!({ "entryId": entry_id }),
                )
                .await?;
            tokio::time::sleep(Duration::from_millis(200)).await;
            self.refresh_nav_metadata().await;
            self.broadcast_state().await;
        }
        Ok(())
    }

    pub async fn set_viewport(&self, width: u32, height: u32, mobile: bool) -> Result<()> {
        self.set_scaled_viewport(width, height, mobile, 100).await
    }
    pub async fn set_scaled_viewport(
        &self,
        width: u32,
        height: u32,
        mobile: bool,
        zoom_percent: u32,
    ) -> Result<()> {
        self.browser.touch().await;
        let w = width.clamp(100, 2560);
        let h = height.clamp(100, 1800);
        {
            let st = self.state.read().await;
            if st.viewport_width == w
                && st.viewport_height == h
                && st.mobile == mobile
                && st.zoom_percent == zoom_percent
            {
                return Ok(());
            }
        }
        self.browser
            .transport
            .call(
                Some(&self.session_id),
                "Emulation.setDeviceMetricsOverride",
                json!({
                    "width": w,
                    "height": h,
                    "deviceScaleFactor": f64::from(zoom_percent)/100.,
                    "mobile": mobile,
                }),
            )
            .await?;
        self.browser
            .transport
            .call(
                Some(&self.session_id),
                "Emulation.setTouchEmulationEnabled",
                json!({"enabled":mobile,"maxTouchPoints":5}),
            )
            .await?;
        {
            let mut st = self.state.write().await;
            st.viewport_width = w;
            st.viewport_height = h;
            st.mobile = mobile;
            st.zoom_percent = zoom_percent;
        }
        self.broadcast_state().await;
        Ok(())
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "Mirror the CDP mouse event parameters"
    )]
    pub async fn dispatch_mouse(
        &self,
        event_type: &str,
        x: f64,
        y: f64,
        button: Option<&str>,
        click_count: Option<i64>,
        delta_x: Option<f64>,
        delta_y: Option<f64>,
    ) -> Result<()> {
        self.browser.touch().await;
        let mut params = json!({
            "type": event_type,
            "x": x,
            "y": y,
        });
        if let Some(btn) = button {
            params["button"] = Value::String(btn.to_string());
        }
        if let Some(cnt) = click_count {
            params["clickCount"] = json!(cnt);
        }
        if let Some(dx) = delta_x {
            params["deltaX"] = json!(dx);
        }
        if let Some(dy) = delta_y {
            params["deltaY"] = json!(dy);
        }
        self.browser
            .transport
            .call(Some(&self.session_id), "Input.dispatchMouseEvent", params)
            .await?;

        if event_type == "mouseWheel" {
            self.bump_wheel_screencast_quality();
        }
        Ok(())
    }

    fn bump_wheel_screencast_quality(&self) {
        let seq = self.wheel_restore_seq.fetch_add(1, Ordering::SeqCst) + 1;
        let transport = Arc::clone(&self.browser.transport);
        let sid = self.session_id.clone();
        let active_lock = Arc::clone(&self.screencast_active);
        let seq_ref = Arc::clone(&self.wheel_restore_seq);
        tokio::spawn(async move {
            if !*active_lock.lock().await {
                return;
            }
            let _ = transport
                .call(
                    Some(&sid),
                    "Page.startScreencast",
                    json!({
                        "format": "jpeg",
                        "quality": 58,
                        "maxWidth": 1440,
                        "maxHeight": 1080,
                        "everyNthFrame": 1,
                    }),
                )
                .await;
            tokio::time::sleep(Duration::from_millis(260)).await;
            if seq_ref.load(Ordering::SeqCst) == seq && *active_lock.lock().await {
                let _ = transport
                    .call(
                        Some(&sid),
                        "Page.startScreencast",
                        json!({
                            "format": "jpeg",
                            "quality": 82,
                            "maxWidth": 1440,
                            "maxHeight": 1080,
                            "everyNthFrame": 1,
                        }),
                    )
                    .await;
            }
        });
    }

    pub async fn dispatch_key(
        &self,
        event_type: &str,
        key: &str,
        code: Option<&str>,
        text: Option<&str>,
        modifiers: i64,
        windows_virtual_key_code: Option<i64>,
    ) -> Result<()> {
        self.browser.touch().await;
        let mut params = json!({
            "type": event_type,
            "key": key,
            "modifiers": modifiers,
        });
        if let Some(c) = code {
            params["code"] = Value::String(c.to_string());
        }
        if let Some(t) = text {
            params["text"] = Value::String(t.to_string());
        }
        if let Some(vk) = windows_virtual_key_code {
            params["windowsVirtualKeyCode"] = json!(vk);
        }
        self.browser
            .transport
            .call(Some(&self.session_id), "Input.dispatchKeyEvent", params)
            .await?;
        Ok(())
    }

    pub async fn insert_text(&self, text: &str) -> Result<()> {
        self.browser.touch().await;
        self.browser
            .transport
            .call(
                Some(&self.session_id),
                "Input.insertText",
                json!({ "text": text }),
            )
            .await?;
        Ok(())
    }

    pub async fn snapshot(&self) -> Result<SnapshotResult> {
        self.browser.touch().await;
        let js = r#"(() => {
            const interactive = [];
            window.__hivePreviewRefs = new Map();
            const seen = new Set();
            let counter = 1;
            const selector = 'a[href],button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="combobox"],[tabindex]';
            function walk(root) {
                for (const el of root.querySelectorAll(selector)) {
                    if (seen.has(el)) continue;
                    seen.add(el);
                    const style = window.getComputedStyle(el);
                    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
                    const rect = el.getBoundingClientRect();
                    if (rect.width < 2 || rect.height < 2) continue;
                    const refId = 'e' + (counter++);
                    window.__hivePreviewRefs.set(refId,el);
                    const role = el.getAttribute('role') || el.tagName.toLowerCase();
                    const label = (
                        el.getAttribute('aria-label') ||
                        el.innerText ||
                        (el.type==='password'?'':el.value) ||
                        el.getAttribute('title') ||
                        el.getAttribute('alt') ||
                        ''
                    ).trim().replace(/\s+/g, ' ').slice(0, 100);
                    interactive.push({
                        ref_id: refId,
                        tag: el.tagName.toLowerCase(),
                        role,
                        label,
                        placeholder: el.getAttribute('placeholder') || null,
                        value: el.type!=='password' && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') ? String(el.value || '').slice(0, 80) : null,
                        x: Math.round(rect.left * 10) / 10,
                        y: Math.round(rect.top * 10) / 10,
                        width: Math.round(rect.width * 10) / 10,
                        height: Math.round(rect.height * 10) / 10,
                    });
                    if (interactive.length >= 120) break;
                }
                for (const host of root.querySelectorAll('*')) {
                    if (host.shadowRoot) walk(host.shadowRoot);
                    if (interactive.length >= 120) break;
                }
            }
            walk(document);
            return {
                url: location.href,
                title: document.title || '',
                viewport_width: window.innerWidth,
                viewport_height: window.innerHeight,
                elements: interactive,
            };
        })()"#;

        let val = self.eval_js(js).await?;
        let snap: SnapshotResult =
            serde_json::from_value(val).context("Failed to decode browser snapshot")?;
        {
            let mut st = self.state.write().await;
            st.url = snap.url.clone();
            st.title = snap.title.clone();
        }
        self.broadcast_state().await;
        Ok(snap)
    }

    async fn resolve_target_center(&self, target: &str) -> Result<(f64, f64)> {
        let js = super::automation::probe(json!({"condition":"point","target":target}));
        let val = self.eval_js(&js).await?;
        if self.state.read().await.user_took_over {
            return Err(anyhow!("User took over the preview"));
        }
        let x = val["x"]
            .as_f64()
            .ok_or_else(|| anyhow!("Target '{target}' not found in DOM or snapshot refs"))?;
        let y = val["y"]
            .as_f64()
            .ok_or_else(|| anyhow!("Target '{target}' missing y coordinate"))?;
        Ok((x, y))
    }

    pub async fn click_target(&self, target: &str) -> Result<(f64, f64)> {
        let (x, y) = self.resolve_target_center(target).await?;
        self.set_agent_active(true).await;
        let _ = self.events_tx.send(BrowserUiEvent::AgentCursor {
            x,
            y,
            label: format!("click {target}"),
        });
        self.dispatch_mouse("mouseMoved", x, y, None, None, None, None)
            .await?;
        self.dispatch_mouse("mousePressed", x, y, Some("left"), Some(1), None, None)
            .await?;
        self.dispatch_mouse("mouseReleased", x, y, Some("left"), Some(1), None, None)
            .await?;
        tokio::time::sleep(Duration::from_millis(180)).await;
        self.set_agent_active(false).await;
        Ok((x, y))
    }

    pub async fn hover_target(&self, target: &str) -> Result<(f64, f64)> {
        let (x, y) = self.resolve_target_center(target).await?;
        self.set_agent_active(true).await;
        let _ = self.events_tx.send(BrowserUiEvent::AgentCursor {
            x,
            y,
            label: format!("hover {target}"),
        });
        self.dispatch_mouse("mouseMoved", x, y, None, None, None, None)
            .await?;
        tokio::time::sleep(Duration::from_millis(120)).await;
        self.set_agent_active(false).await;
        Ok((x, y))
    }

    pub async fn type_target(&self, target: &str, text: &str, submit: bool) -> Result<()> {
        let (x, y) = self.resolve_target_center(target).await?;
        self.set_agent_active(true).await;
        let _ = self.events_tx.send(BrowserUiEvent::AgentCursor {
            x,
            y,
            label: format!("type {target}"),
        });
        self.dispatch_mouse("mousePressed", x, y, Some("left"), Some(1), None, None)
            .await?;
        self.dispatch_mouse("mouseReleased", x, y, Some("left"), Some(1), None, None)
            .await?;
        self.insert_text(text).await?;
        if submit {
            self.dispatch_key(
                "rawKeyDown",
                "Enter",
                Some("Enter"),
                Some("\r"),
                0,
                Some(13),
            )
            .await?;
            self.dispatch_key("keyUp", "Enter", Some("Enter"), None, 0, Some(13))
                .await?;
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
        self.set_agent_active(false).await;
        Ok(())
    }

    pub async fn run_input(&self, steps: &[super::automation::Step]) -> Result<()> {
        self.set_agent_active(true).await;
        let result = self.dispatch_steps(steps).await;
        self.set_agent_active(false).await;
        result
    }

    async fn dispatch_steps(&self, steps: &[super::automation::Step]) -> Result<()> {
        self.browser.touch().await;
        for step in steps {
            if step.delay_ms > 0 {
                tokio::time::sleep(Duration::from_millis(step.delay_ms)).await;
            }
            let state = self.state.read().await;
            anyhow::ensure!(!state.user_took_over, "User took over the browser");
            if step.method == "Input.dispatchTouchEvent" {
                anyhow::ensure!(
                    state.mobile,
                    "Enable mobile emulation before touch gestures"
                );
            }
            drop(state);
            self.browser
                .transport
                .call(Some(&self.session_id), step.method, step.params.clone())
                .await?;
        }
        Ok(())
    }

    pub async fn scroll(&self, delta_x: f64, delta_y: f64, target: Option<&str>) -> Result<()> {
        let (x, y) = if let Some(t) = target {
            self.resolve_target_center(t).await?
        } else {
            let st = self.state.read().await;
            (
                st.viewport_width as f64 / 2.0,
                st.viewport_height as f64 / 2.0,
            )
        };
        self.dispatch_mouse("mouseWheel", x, y, None, None, Some(delta_x), Some(delta_y))
            .await
    }

    pub async fn console_logs(&self, clear: bool) -> Vec<ConsoleLogEntry> {
        let mut st = self.state.write().await;
        let out: Vec<_> = st.console_entries.iter().cloned().collect();
        if clear {
            st.console_entries.clear();
            drop(st);
            self.broadcast_state().await;
        }
        out
    }

    pub async fn network_error_logs(&self, clear: bool) -> Vec<NetworkErrorEntry> {
        let mut st = self.state.write().await;
        let out: Vec<_> = st.network_errors.iter().cloned().collect();
        if clear {
            st.network_errors.clear();
            drop(st);
            self.broadcast_state().await;
        }
        out
    }

    pub async fn eval_js(&self, expression: &str) -> Result<Value> {
        self.browser.touch().await;
        let res = self
            .browser
            .transport
            .call(
                Some(&self.session_id),
                "Runtime.evaluate",
                json!({
                    "expression": expression,
                    "returnByValue": true,
                    "awaitPromise": true,
                }),
            )
            .await?;
        if let Some(ex) = res.get("exceptionDetails") {
            let msg = ex["exception"]["description"]
                .as_str()
                .or_else(|| ex["text"].as_str())
                .unwrap_or("JS evaluation failed");
            return Err(anyhow!("{msg}"));
        }
        Ok(res["result"]["value"].clone())
    }

    pub async fn capture_screenshot(&self, full_page: bool) -> Result<Vec<u8>> {
        self.browser.touch().await;
        let res = self
            .browser
            .transport
            .call(
                Some(&self.session_id),
                "Page.captureScreenshot",
                json!({
                    "format": "png",
                    "captureBeyondViewport": full_page,
                }),
            )
            .await?;
        let b64 = res["data"]
            .as_str()
            .ok_or_else(|| anyhow!("Page.captureScreenshot missing base64 data"))?;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .context("Invalid base64 PNG from Chromium")?;
        Ok(bytes)
    }

    pub async fn sync_state_and_capture_screenshot(
        &self,
        exported: &ExportedIframeState,
        full_page: bool,
    ) -> Result<Vec<u8>> {
        let target_url = rewrite_proxy_url_to_localhost(&exported.url);
        let _ = self
            .set_viewport(exported.viewport_width, exported.viewport_height, false)
            .await;

        if !exported.cookies.trim().is_empty()
            && let Ok(parsed) = url::Url::parse(&target_url)
            && let Some(host) = parsed.host_str()
        {
            for pair in exported.cookies.split(';') {
                if let Some((k, v)) = pair.trim().split_once('=') {
                    let _ = self
                        .browser
                        .transport
                        .call(
                            Some(&self.session_id),
                            "Network.setCookie",
                            json!({
                                "name": k.trim(),
                                "value": v.trim(),
                                "domain": host,
                                "path": "/",
                            }),
                        )
                        .await;
                }
            }
        }

        self.navigate(&target_url).await?;

        let ls_json =
            serde_json::to_string(&exported.local_storage).unwrap_or_else(|_| "[]".into());
        let ss_json =
            serde_json::to_string(&exported.session_storage).unwrap_or_else(|_| "[]".into());
        let hydrate_js = format!(
            r#"(() => {{
                try {{
                    for (const [k, v] of {ls_json}) localStorage.setItem(k, v);
                    for (const [k, v] of {ss_json}) sessionStorage.setItem(k, v);
                    window.scrollTo({sx}, {sy});
                }} catch (_) {{}}
            }})()"#,
            sx = exported.scroll_x,
            sy = exported.scroll_y
        );
        let _ = self.eval_js(&hydrate_js).await;
        tokio::time::sleep(Duration::from_millis(160)).await;
        self.capture_screenshot(full_page).await
    }
}

pub fn rewrite_proxy_url_to_localhost(raw: &str) -> String {
    let Ok(mut parsed) = url::Url::parse(raw) else {
        return raw.to_string();
    };
    let Some(host) = parsed.host_str().map(str::to_string) else {
        return raw.to_string();
    };
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() >= 2
        && parts[1..].join(".") == "localhost"
        && let Some(port_token) = parts[0].split("--").next()
        && let Ok(dev_port) = port_token.parse::<u16>()
    {
        let _ = parsed.set_host(Some("localhost"));
        let _ = parsed.set_port(Some(dev_port));
        return parsed.to_string();
    }
    raw.to_string()
}

pub struct BrowserCdpManager {
    project_browsers: DashMap<String, Arc<Mutex<Option<Arc<ProjectBrowser>>>>>,
    workspace_sessions: DashMap<Uuid, Arc<Mutex<Option<Arc<WorkspaceBrowserSession>>>>>,
    engine_status_tx: watch::Sender<EngineStatus>,
    engine_status_rx: watch::Receiver<EngineStatus>,
}

impl BrowserCdpManager {
    pub fn new() -> Self {
        let (tx, rx) = watch::channel(EngineStatus::Idle);

        Self {
            project_browsers: DashMap::new(),
            workspace_sessions: DashMap::new(),
            engine_status_tx: tx,
            engine_status_rx: rx,
        }
    }

    pub fn spawn_idle_reaper(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(120));
            loop {
                interval.tick().await;
                let Some(mgr) = weak.upgrade() else { break };
                mgr.reap_idle_browsers().await;
            }
        });
    }

    async fn reap_idle_browsers(&self) {
        let keys: Vec<String> = self
            .project_browsers
            .iter()
            .map(|r| r.key().clone())
            .collect();
        for key in keys {
            if let Some(lock) = self.project_browsers.get(&key) {
                let mut slot = lock.lock().await;
                if let Some(browser) = slot.as_ref()
                    && browser.last_used.lock().await.elapsed().as_secs() > IDLE_PROJECT_REAP_SECS
                {
                    *slot = None;
                }
            }
        }
    }

    pub fn subscribe_engine_status(&self) -> watch::Receiver<EngineStatus> {
        self.engine_status_rx.clone()
    }

    async fn ensure_project_browser(&self, project_key: &str) -> Result<Arc<ProjectBrowser>> {
        let lock = self
            .project_browsers
            .entry(project_key.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(None)))
            .clone();
        let mut slot = lock.lock().await;
        if let Some(existing) = slot.as_ref()
            && existing.is_healthy().await
        {
            return Ok(Arc::clone(existing));
        }
        let spawned = ProjectBrowser::spawn(project_key, Some(&self.engine_status_tx)).await?;
        *slot = Some(Arc::clone(&spawned));
        Ok(spawned)
    }

    pub async fn isolated_tab(&self, workspace_id: Uuid, project_key: &str) -> Result<IsolatedTab> {
        if let Some(slot) = self
            .workspace_sessions
            .get(&workspace_id)
            .map(|v| v.clone())
            && let Some(session) = slot.lock().await.clone()
            && session.state_snapshot().await.user_took_over
        {
            return Err(anyhow!("User took over the preview"));
        }
        let browser = self.ensure_project_browser(project_key).await?;
        let ctx = browser
            .transport
            .call(
                None,
                "Target.createBrowserContext",
                json!({"disposeOnDetach":true}),
            )
            .await?;
        let guard = ContextGuard {
            browser: browser.clone(),
            id: ctx["browserContextId"]
                .as_str()
                .ok_or_else(|| anyhow!("Missing browser context"))?
                .to_owned(),
        };
        let session = WorkspaceBrowserSession::attach_target(
            workspace_id,
            project_key.to_owned(),
            browser,
            json!({"url":"about:blank","browserContextId":guard.id,"background":true}),
        )
        .await?;
        Ok(IsolatedTab {
            session,
            _guard: guard,
        })
    }

    pub async fn get_or_create_session(
        &self,
        workspace_id: Uuid,
        project_key: &str,
    ) -> Result<Arc<WorkspaceBrowserSession>> {
        let lock = self
            .workspace_sessions
            .entry(workspace_id)
            .or_insert_with(|| Arc::new(Mutex::new(None)))
            .clone();
        let mut slot = lock.lock().await;
        if let Some(existing) = slot.as_ref()
            && existing.project_key == project_key
            && existing.is_alive().await
        {
            return Ok(Arc::clone(existing));
        }
        let browser = self.ensure_project_browser(project_key).await?;
        let sess =
            WorkspaceBrowserSession::attach(workspace_id, project_key.to_string(), browser).await?;
        *slot = Some(Arc::clone(&sess));
        Ok(sess)
    }
}

impl Default for BrowserCdpManager {
    fn default() -> Self {
        Self::new()
    }
}

pub struct IsolatedTab {
    pub session: Arc<WorkspaceBrowserSession>,
    _guard: ContextGuard,
}

struct ContextGuard {
    browser: Arc<ProjectBrowser>,
    id: String,
}

impl Drop for ContextGuard {
    fn drop(&mut self) {
        let browser = self.browser.clone();
        let params = json!({"browserContextId":self.id});
        tokio::spawn(async move {
            if let Err(e) = browser
                .transport
                .call(None, "Target.disposeBrowserContext", params)
                .await
            {
                tracing::warn!(%e,"Could not dispose QA browser context");
            }
        });
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_devtools_ws_url_from_stderr_line() {
        let line = "DevTools listening on ws://127.0.0.1:59342/devtools/browser/abc-123\r";
        assert_eq!(
            parse_devtools_ws_url(line).as_deref(),
            Some("ws://127.0.0.1:59342/devtools/browser/abc-123")
        );
        assert_eq!(parse_devtools_ws_url("Starting up..."), None);
    }

    #[test]
    fn sanitizes_project_profile_key() {
        assert_eq!(sanitize_key("abc-123_def"), "abc-123_def");
        assert_eq!(sanitize_key("../weird/key"), "___weird_key");
        assert_eq!(sanitize_key(""), "default");
    }
}
