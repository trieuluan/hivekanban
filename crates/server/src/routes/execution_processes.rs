use anyhow;
use axum::{
    Extension, Router,
    extract::{Json, Path, Query, State, ws::Message},
    middleware::from_fn_with_state,
    response::{IntoResponse, Json as ResponseJson},
    routing::{get, post},
};
use db::models::{
    execution_process::{ExecutionProcess, ExecutionProcessStatus},
    execution_process_repo_state::ExecutionProcessRepoState,
};
use deployment::Deployment;
use futures_util::{StreamExt, TryStreamExt};
use serde::{Deserialize, Serialize};
use services::services::container::{AgentProgress, ContainerService};
use ts_rs::TS;
use utils::{log_msg::LogMsg, response::ApiResponse};
use uuid::Uuid;

use crate::{
    DeploymentImpl,
    error::ApiError,
    middleware::{
        load_execution_process_middleware,
        signed_ws::{MaybeSignedWebSocket, SignedWsUpgrade},
    },
};

#[derive(Debug, Deserialize)]
struct SessionExecutionProcessQuery {
    pub session_id: Uuid,
    /// If true, include soft-deleted (dropped) processes in results/stream
    #[serde(default)]
    pub show_soft_deleted: Option<bool>,
}

async fn get_execution_process_by_id(
    Extension(execution_process): Extension<ExecutionProcess>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<GetExecutionProcessResponse>>, ApiError> {
    let pool = &deployment.db().pool;

    let latest_session_execution_id =
        if execution_process.status == ExecutionProcessStatus::Completed {
            ExecutionProcess::find_next_execution_in_session(
                pool,
                execution_process.session_id,
                execution_process.created_at,
            )
            .await?
            .map(|ep| ep.id)
        } else {
            None
        };

    let launch = deployment
        .llm_inspector()
        .live_launches
        .get(&execution_process.id)
        .map(|item| item.clone());
    let combo = launch.as_ref().and_then(|l| l.combo.as_deref());
    let coding = execution_process.run_reason
        == db::models::execution_process::ExecutionProcessRunReason::CodingAgent;
    let mut models = if coding {
        observed_models(pool, execution_process.id).await?
    } else {
        vec![]
    };
    if coding
        && models.is_empty()
        && execution_process.status == ExecutionProcessStatus::Running
        && let Some(store) = deployment
            .container()
            .get_msg_store_by_id(&execution_process.id)
            .await
        && let Some(model) = store.latest_normalized(|entry| cli_model(entry, combo))
    {
        models.push(model);
    }
    Ok(ResponseJson(ApiResponse::success(
        GetExecutionProcessResponse {
            hive_router: launch.as_ref().map(|l| l.hive_router),
            combo: combo.map(str::to_owned),
            observed_models: models,
            configured_model: launch
                .and_then(|l| l.configured_model)
                .filter(|m| meaningful_model(m)),
            execution_process,
            latest_session_execution_id,
        },
    )))
}

fn meaningful_model(name: &str) -> bool {
    if name.starts_with("auto/") {
        return false;
    }
    !matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "" | "unknown" | "multiple" | "default" | "auto" | "<synthetic>"
    )
}

fn cli_model(entry: &serde_json::Value, combo: Option<&str>) -> Option<String> {
    let kind = &entry["entry_type"];
    let model = match kind["type"].as_str()? {
        "token_usage_info" => kind["model"].as_str()?,
        // Antigravity reports this before its first token usage update.
        "system_message" => entry["content"].as_str()?.strip_prefix("Model: ")?,
        _ => return None,
    }
    .trim();
    // CLI output can echo a router alias before the first proxy response.
    if let Some(combo) = combo
        && (model == combo
            || (services::services::nine_router::rotation::is_rotation_name(model)
                && model.rsplit_once("-r")?.0 == combo))
    {
        return None;
    }
    (meaningful_model(model) && !model.contains(['\n', '\r'])).then(|| model.to_owned())
}

#[test]
fn live_cli_model_uses_normalized_telemetry_only() {
    use executors::logs::{NormalizedEntry, NormalizedEntryType, utils::patch::ConversationPatch};
    let store = utils::msg_store::MsgStore::new();
    let push = |index, entry_type, content: &str| {
        store.push_patch(ConversationPatch::add_normalized_entry(
            index,
            NormalizedEntry {
                timestamp: None,
                entry_type,
                content: content.into(),
                metadata: None,
            },
        ));
    };
    for alias in ["custom", "custom-r2"] {
        let entry = serde_json::json!({"entry_type":{"type":"token_usage_info","model":alias}});
        assert_eq!(cli_model(&entry, Some("custom")), None);
        assert_eq!(cli_model(&entry, None).as_deref(), Some(alias));
    }
    store.push_stdout("Model: raw");
    push(0, NormalizedEntryType::UserMessage, "Model: fake");
    push(1, NormalizedEntryType::SystemMessage, "Model: default");
    assert_eq!(
        store.latest_normalized(|entry| cli_model(entry, None)),
        None
    );
    push(
        2,
        NormalizedEntryType::SystemMessage,
        "Model: gemini-4-hydrogen-medium",
    );
    assert_eq!(
        store
            .latest_normalized(|entry| cli_model(entry, None))
            .as_deref(),
        Some("gemini-4-hydrogen-medium")
    );
    push(3, serde_json::from_value(serde_json::json!({
        "type":"token_usage_info","total_tokens":12,"model_context_window":100,"model":"native-new"
    })).unwrap(), "");
    push(4, NormalizedEntryType::AssistantMessage, "Model: fake");
    assert_eq!(
        store
            .latest_normalized(|entry| cli_model(entry, None))
            .as_deref(),
        Some("native-new")
    );
    assert_eq!(store.latest_activity().unwrap()["content"], "Model: fake");
}

// A proxy observation wins over CLI aliases. Preserve every fallback model.
pub(super) async fn observed_models(
    pool: &sqlx::SqlitePool,
    id: Uuid,
) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar("SELECT DISTINCT trim(model) FROM usage_events
        WHERE execution=?1 AND auxiliary=0 AND trim(model) NOT LIKE 'auto/%' AND trim(model) NOT IN ('','unknown','multiple','default','DEFAULT','auto','<synthetic>')
        AND (source='proxy' OR (source='cli' AND model NOT IN ('planner','coder','fast','reviewer')
            AND NOT EXISTS (SELECT 1 FROM usage_events WHERE execution=?1 AND source='proxy')))
        ORDER BY 1").bind(id).fetch_all(pool).await
}

#[tokio::test]
async fn observed_models_prefers_proxy_and_retains_fallbacks() {
    let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
    let id = Uuid::new_v4();
    sqlx::query("CREATE TABLE usage_events(execution BLOB, source TEXT, model TEXT, auxiliary INTEGER DEFAULT 0)")
        .execute(&pool)
        .await
        .unwrap();
    assert!(observed_models(&pool, id).await.unwrap().is_empty());
    sqlx::query("INSERT INTO usage_events(execution,source,model) VALUES (?1,'cli','reviewer'),(?1,'cli','native')")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(observed_models(&pool, id).await.unwrap(), ["native"]);
    sqlx::query(
        "INSERT INTO usage_events(execution,source,model) VALUES (?1,'proxy','b'),(?1,'proxy','a'),(?1,'proxy','a')",
    )
    .bind(id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO usage_events VALUES (?1,'proxy','helper',1)")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(observed_models(&pool, id).await.unwrap(), ["a", "b"]);
}

async fn stream_raw_logs_ws(
    ws: SignedWsUpgrade,
    State(deployment): State<DeploymentImpl>,
    Path(exec_id): Path<Uuid>,
) -> impl IntoResponse {
    // Always accept the WebSocket upgrade — handle "not found" inside the
    // connection by sending `finished` and closing cleanly, instead of
    // rejecting with HTTP 404 which the browser surfaces as an opaque
    // connection failure.
    ws.on_upgrade(move |socket| async move {
        if let Err(e) = handle_raw_logs_ws(socket, deployment, exec_id).await {
            tracing::warn!("raw logs WS closed: {}", e);
        }
    })
}

async fn handle_raw_logs_ws(
    mut socket: MaybeSignedWebSocket,
    deployment: DeploymentImpl,
    exec_id: Uuid,
) -> anyhow::Result<()> {
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    use executors::logs::utils::patch::ConversationPatch;
    use utils::log_msg::LogMsg;

    // Get the raw stream — if not found, send finished and close cleanly
    let raw_stream = match deployment.container().stream_raw_logs(&exec_id).await {
        Some(stream) => stream,
        None => {
            // No logs available: send finished so the client gets a clean
            // close instead of retrying endlessly.
            let _ = socket
                .send(LogMsg::Finished.to_ws_message_unchecked())
                .await;
            let _ = socket.close().await;
            return Ok(());
        }
    };

    let counter = Arc::new(AtomicUsize::new(0));
    let mut stream = raw_stream.map_ok({
        let counter = counter.clone();
        move |m| match m {
            LogMsg::Stdout(content) => {
                let index = counter.fetch_add(1, Ordering::SeqCst);
                let patch = ConversationPatch::add_stdout(index, content);
                LogMsg::JsonPatch(patch).to_ws_message_unchecked()
            }
            LogMsg::Stderr(content) => {
                let index = counter.fetch_add(1, Ordering::SeqCst);
                let patch = ConversationPatch::add_stderr(index, content);
                LogMsg::JsonPatch(patch).to_ws_message_unchecked()
            }
            LogMsg::Finished => LogMsg::Finished.to_ws_message_unchecked(),
            _ => unreachable!("Raw stream should only have Stdout/Stderr/Finished"),
        }
    });

    loop {
        tokio::select! {
            item = stream.next() => {
                match item {
                    Some(Ok(msg)) => {
                        if socket.send(msg).await.is_err() {
                            break;
                        }
                    }
                    Some(Err(e)) => {
                        tracing::error!("stream error: {}", e);
                        break;
                    }
                    None => break,
                }
            }
            inbound = socket.recv() => {
                match inbound {
                    Ok(Some(Message::Close(_))) => break,
                    Ok(Some(_)) => {}
                    Ok(None) => break,
                    Err(_) => break,
                }
            }
        }
    }
    // Send a proper close frame so the client sees code 1000 (normal closure)
    // instead of an abnormal TCP drop that triggers reconnection attempts.
    let _ = socket.close().await;
    Ok(())
}

async fn stream_normalized_logs_ws(
    ws: SignedWsUpgrade,
    State(deployment): State<DeploymentImpl>,
    Path(exec_id): Path<Uuid>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| async move {
        let stream = deployment
            .container()
            .stream_normalized_logs(&exec_id)
            .await;

        match stream {
            Some(stream) => {
                let stream = stream.err_into::<anyhow::Error>().into_stream();
                if let Err(e) = handle_normalized_logs_ws(socket, stream).await {
                    tracing::warn!("normalized logs WS closed: {}", e);
                }
            }
            None => {
                // No logs available: send finished and close cleanly
                let mut socket = socket;
                let _ = socket
                    .send(utils::log_msg::LogMsg::Finished.to_ws_message_unchecked())
                    .await;
                let _ = socket.close().await;
            }
        }
    })
}

async fn handle_normalized_logs_ws(
    mut socket: MaybeSignedWebSocket,
    stream: impl futures_util::Stream<Item = anyhow::Result<LogMsg>> + Unpin + Send + 'static,
) -> anyhow::Result<()> {
    let mut stream = stream.map_ok(|msg| msg.to_ws_message_unchecked());
    loop {
        tokio::select! {
            item = stream.next() => {
                match item {
                    Some(Ok(msg)) => {
                        if socket.send(msg).await.is_err() {
                            break;
                        }
                    }
                    Some(Err(e)) => {
                        tracing::error!("stream error: {}", e);
                        break;
                    }
                    None => break,
                }
            }
            inbound = socket.recv() => {
                match inbound {
                    Ok(Some(Message::Close(_))) => break,
                    Ok(Some(_)) => {}
                    Ok(None) => break,
                    Err(_) => break,
                }
            }
        }
    }
    let _ = socket.close().await;
    Ok(())
}

#[derive(serde::Deserialize)]
struct StopDetails {
    reason: Option<String>,
}

async fn stop_execution_process(
    Extension(execution_process): Extension<ExecutionProcess>,
    State(deployment): State<DeploymentImpl>,
    headers: axum::http::HeaderMap,
    body: axum::body::Bytes,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    let details = serde_json::from_slice::<StopDetails>(&body).ok();
    let reason = details
        .as_ref()
        .and_then(|d| d.reason.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("execution_stop");
    services::services::plan_first::activity::stop_request(
        &deployment.db().pool,
        None,
        Some(execution_process.id),
        super::plan_actor(Some(&headers)),
        reason,
    )
    .await;
    deployment
        .container()
        .stop_execution(&execution_process, ExecutionProcessStatus::Killed)
        .await?;

    Ok(ResponseJson(ApiResponse::success(())))
}

async fn open_terminal_process(
    Extension(execution_process): Extension<ExecutionProcess>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    deployment
        .container()
        .open_interactive_terminal(&execution_process)
        .await?;
    Ok(ResponseJson(ApiResponse::success(())))
}

/// Open a NEW detached tmux session running `claude --resume <session_uuid>` for
/// this headed execution and attach a terminal to it (distinct from the live
/// `vk-<id>` session).
async fn open_claude_resume_process(
    Extension(execution_process): Extension<ExecutionProcess>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    deployment
        .container()
        .open_claude_resume_terminal(&execution_process)
        .await?;
    Ok(ResponseJson(ApiResponse::success(())))
}

/// Open a terminal in the execution's owning workspace directory.
async fn open_workspace_terminal_process(
    Extension(execution_process): Extension<ExecutionProcess>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    deployment
        .container()
        .open_workspace_terminal_for_process(&execution_process)
        .await?;
    Ok(ResponseJson(ApiResponse::success(())))
}

/// Reveal the execution's owning workspace directory in the OS file manager
/// (Finder / xdg-open).
async fn reveal_workspace_process(
    Extension(execution_process): Extension<ExecutionProcess>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    deployment
        .container()
        .reveal_workspace_for_process(&execution_process)
        .await?;
    Ok(ResponseJson(ApiResponse::success(())))
}

#[derive(Debug, Deserialize)]
struct SendInputBody {
    text: String,
}

/// Max length of a single line of interactive input (defensive guard; the UI is
/// single-line and an answer/approval is always short).
const MAX_INPUT_LEN: usize = 10_000;

async fn send_input_process(
    Extension(execution_process): Extension<ExecutionProcess>,
    State(deployment): State<DeploymentImpl>,
    Json(body): Json<SendInputBody>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    let text = body.text.trim();
    if text.is_empty() {
        return Err(ApiError::BadRequest("Input is empty".to_string()));
    }
    if text.len() > MAX_INPUT_LEN {
        return Err(ApiError::BadRequest(format!(
            "Input is too long (max {MAX_INPUT_LEN} characters)"
        )));
    }
    // The UI is single-line; a newline would submit mid-message in the TUI, and
    // other control chars could inject unintended keystrokes.
    if text.chars().any(|c| c.is_control()) {
        return Err(ApiError::BadRequest(
            "Input must be a single line without control characters".to_string(),
        ));
    }
    deployment
        .container()
        .send_interactive_input(&execution_process, text)
        .await?;
    Ok(ResponseJson(ApiResponse::success(())))
}

async fn stream_execution_processes_by_session_ws(
    ws: SignedWsUpgrade,
    State(deployment): State<DeploymentImpl>,
    Query(query): Query<SessionExecutionProcessQuery>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| async move {
        if let Err(e) = handle_execution_processes_by_session_ws(
            socket,
            deployment,
            query.session_id,
            query.show_soft_deleted.unwrap_or(false),
        )
        .await
        {
            tracing::warn!("execution processes by session WS closed: {}", e);
        }
    })
}

async fn handle_execution_processes_by_session_ws(
    mut socket: MaybeSignedWebSocket,
    deployment: DeploymentImpl,
    session_id: uuid::Uuid,
    show_soft_deleted: bool,
) -> anyhow::Result<()> {
    // Get the raw stream and convert LogMsg to WebSocket messages
    let mut stream = deployment
        .events()
        .stream_execution_processes_for_session_raw(session_id, show_soft_deleted)
        .await?
        .map_ok(|msg| msg.to_ws_message_unchecked());

    loop {
        tokio::select! {
            item = stream.next() => {
                match item {
                    Some(Ok(msg)) => {
                        if socket.send(msg).await.is_err() {
                            break;
                        }
                    }
                    Some(Err(e)) => {
                        tracing::error!("stream error: {}", e);
                        break;
                    }
                    None => break,
                }
            }
            inbound = socket.recv() => {
                match inbound {
                    Ok(Some(Message::Close(_))) => break,
                    Ok(Some(_)) => {}
                    Ok(None) => break,
                    Err(_) => break,
                }
            }
        }
    }
    Ok(())
}

/// One-shot snapshot of a running (or finished) agent's progress: the latest
/// assistant message plus, for Claude Code Headed runs, the direct-access
/// identifiers. Consumed by the MCP layer (`get_execution`).
async fn get_agent_progress(
    Extension(execution_process): Extension<ExecutionProcess>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<AgentProgress>>, ApiError> {
    let progress = deployment
        .container()
        .agent_progress(&execution_process)
        .await;
    Ok(ResponseJson(ApiResponse::success(progress)))
}

async fn get_execution_process_repo_states(
    Extension(execution_process): Extension<ExecutionProcess>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<Vec<ExecutionProcessRepoState>>>, ApiError> {
    let pool = &deployment.db().pool;
    let repo_states =
        ExecutionProcessRepoState::find_by_execution_process_id(pool, execution_process.id).await?;
    Ok(ResponseJson(ApiResponse::success(repo_states)))
}

pub(super) fn router(deployment: &DeploymentImpl) -> Router<DeploymentImpl> {
    let workspace_id_router = Router::new()
        .route("/", get(get_execution_process_by_id))
        .route("/stop", post(stop_execution_process))
        .route("/open-terminal", post(open_terminal_process))
        .route("/open-claude-resume", post(open_claude_resume_process))
        .route(
            "/open-workspace-terminal",
            post(open_workspace_terminal_process),
        )
        .route("/reveal-workspace", post(reveal_workspace_process))
        .route("/send-input", post(send_input_process))
        .route("/repo-states", get(get_execution_process_repo_states))
        .route("/agent-progress", get(get_agent_progress))
        .route("/raw-logs/ws", get(stream_raw_logs_ws))
        .route("/normalized-logs/ws", get(stream_normalized_logs_ws))
        .layer(from_fn_with_state(
            deployment.clone(),
            load_execution_process_middleware,
        ));

    let workspaces_router = Router::new()
        .route(
            "/stream/session/ws",
            get(stream_execution_processes_by_session_ws),
        )
        .nest("/{id}", workspace_id_router);

    Router::new().nest("/execution-processes", workspaces_router)
}

#[derive(Debug, Serialize, TS)]
pub struct GetExecutionProcessResponse {
    #[serde(flatten)]
    pub execution_process: ExecutionProcess,
    pub latest_session_execution_id: Option<Uuid>,
    pub hive_router: Option<bool>,
    pub combo: Option<String>,
    pub observed_models: Vec<String>,
    pub configured_model: Option<String>,
}
