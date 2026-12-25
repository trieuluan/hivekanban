mod context;
pub(crate) mod handoff;
mod handoff_models;
pub mod queue;
pub mod review;

use axum::{
    Extension, Json, Router,
    extract::{Query, State},
    middleware::from_fn_with_state,
    response::Json as ResponseJson,
    routing::{get, post},
};
use db::models::{
    coding_agent_turn::CodingAgentTurn,
    execution_process::{ExecutionProcess, ExecutionProcessRunReason},
    requests::UpdateSession,
    scratch::{DraftFollowUpData, Scratch, ScratchType},
    session::{CreateSession, Session, SessionError},
    workspace::{Workspace, WorkspaceError},
    workspace_repo::WorkspaceRepo,
};
use deployment::Deployment;
use executors::{
    actions::{
        ExecutorAction, ExecutorActionType, coding_agent_follow_up::CodingAgentFollowUpRequest,
    },
    interactive::InteractiveTmuxConfig,
    profile::ExecutorConfig,
};
use serde::{Deserialize, Serialize};
use services::services::container::{ContainerError, ContainerService};
use ts_rs::TS;
use utils::response::ApiResponse;
use uuid::Uuid;

use crate::{
    DeploymentImpl, error::ApiError, middleware::load_session_middleware,
    routes::workspaces::execution::RunScriptError,
};

#[derive(Debug, Deserialize)]
pub struct SessionQuery {
    pub workspace_id: Uuid,
}

#[derive(Debug, Deserialize, TS)]
pub struct CreateSessionRequest {
    pub workspace_id: Uuid,
    pub executor: Option<String>,
    pub name: Option<String>,
}

pub async fn get_sessions(
    State(deployment): State<DeploymentImpl>,
    Query(query): Query<SessionQuery>,
) -> Result<ResponseJson<ApiResponse<Vec<Session>>>, ApiError> {
    let pool = &deployment.db().pool;
    let sessions = Session::find_by_workspace_id(pool, query.workspace_id).await?;
    Ok(ResponseJson(ApiResponse::success(sessions)))
}

pub async fn get_session(
    Extension(session): Extension<Session>,
) -> Result<ResponseJson<ApiResponse<Session>>, ApiError> {
    Ok(ResponseJson(ApiResponse::success(session)))
}

/// List a session's execution processes (oldest first; the last is the most
/// recent). Lets a caller recover the current/kickoff `execution_id` from a
/// `session_id` alone — e.g. an orchestrator loop tick that holds only the session.
pub async fn get_session_executions(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
) -> Result<ResponseJson<ApiResponse<Vec<ExecutionProcess>>>, ApiError> {
    let pool = &deployment.db().pool;
    let executions = ExecutionProcess::find_by_session_id(pool, session.id, false).await?;
    Ok(ResponseJson(ApiResponse::success(executions)))
}

pub async fn create_session(
    State(deployment): State<DeploymentImpl>,
    Json(payload): Json<CreateSessionRequest>,
) -> Result<ResponseJson<ApiResponse<Session>>, ApiError> {
    let pool = &deployment.db().pool;

    // Verify workspace exists
    let _workspace = Workspace::find_by_id(pool, payload.workspace_id)
        .await?
        .ok_or(ApiError::Workspace(WorkspaceError::ValidationError(
            "Workspace not found".to_string(),
        )))?;

    let session = Session::create(
        pool,
        &CreateSession {
            executor: payload.executor,
            name: payload.name,
        },
        Uuid::new_v4(),
        payload.workspace_id,
    )
    .await?;

    Ok(ResponseJson(ApiResponse::success(session)))
}

pub async fn update_session(
    Extension(session): Extension<Session>,
    State(deployment): State<DeploymentImpl>,
    Json(request): Json<UpdateSession>,
) -> Result<ResponseJson<ApiResponse<Session>>, ApiError> {
    let pool = &deployment.db().pool;

    Session::update(pool, session.id, request.name.as_deref()).await?;

    let updated = Session::find_by_id(pool, session.id)
        .await?
        .ok_or(ApiError::Session(SessionError::NotFound))?;

    Ok(ResponseJson(ApiResponse::success(updated)))
}

#[derive(Debug, Deserialize, TS)]
pub struct CreateFollowUpAttempt {
    pub prompt: String,
    pub executor_config: ExecutorConfig,
    pub retry_process_id: Option<Uuid>,
    pub force_when_dirty: Option<bool>,
    pub perform_git_reset: Option<bool>,
}

#[derive(Debug, Deserialize, TS)]
pub struct ResetProcessRequest {
    pub process_id: Uuid,
    pub force_when_dirty: Option<bool>,
    pub perform_git_reset: Option<bool>,
}

/// Response for a session follow-up.
///
/// Flattens the [`ExecutionProcess`] so existing callers that parse the
/// execution process directly keep working, and adds `delivered_to_live_session`
/// so an orchestrator can tell whether the prompt was injected into an
/// already-live headed tmux session (the returned execution is the *existing*
/// one) versus a freshly spawned execution.
#[derive(Debug, Serialize)]
pub struct FollowUpResponse {
    #[serde(flatten)]
    pub execution_process: ExecutionProcess,
    pub delivered_to_live_session: bool,
    #[serde(default)]
    pub queued: bool,
}

/// Whether a headed follow-up should be delivered into an existing live tmux
/// session instead of spawning a new execution.
///
/// True only when (a) the incoming request is itself headed, (b) the session's
/// latest running coding-agent execution is an interactive (headed) execution
/// (`candidate_action` carries an `InteractiveTmuxConfig`), and (c) its tmux
/// session is currently alive. `tmux_alive` is supplied by the container's
/// liveness check (`tmux_has_session`).
fn should_deliver_to_live_session(
    want_interactive: bool,
    candidate_action: Option<&ExecutorAction>,
    tmux_alive: bool,
) -> bool {
    want_interactive
        && tmux_alive
        && candidate_action
            .map(|action| action.interactive_config().is_some())
            .unwrap_or(false)
}

// In-place delivery cannot change the live model or its commit policy.
fn check_live_phase(cfg: &ExecutorConfig, live: Option<&ExecutorAction>) -> Result<(), ApiError> {
    if let Some(phase) = cfg.crew_phase.as_deref()
        && live
            .and_then(ExecutorAction::executor_config)
            .and_then(|c| c.crew_phase.as_deref())
            != Some(phase)
    {
        return Err(ApiError::Conflict(
            "Wait for the live turn to finish before switching Crew phase.".into(),
        ));
    }
    Ok(())
}

async fn enforce_planning_executor_config(
    pool: &sqlx::SqlitePool,
    executor_config: &mut ExecutorConfig,
) {
    let profiles = executors::profile::ExecutorConfigs::get_cached();
    let _ = pool;
    executor_config.permission_policy = Some(executors::model_selector::PermissionPolicy::Plan);
    if executor_config.variant.is_none() && profiles.has_variant(executor_config.executor, "PLAN") {
        executor_config.variant = Some("PLAN".into());
    }
    profiles.normalize_config_variant(executor_config);
}

pub(crate) async fn guard_automatic_retry(
    pool: &sqlx::SqlitePool,
    session: &Session,
    headers: &axum::http::HeaderMap,
) -> Result<(), ApiError> {
    let workspace = headers.get("x-hivekanban-mcp-workspace");
    if session.executor.as_deref() != Some("ANTIGRAVITY")
        || (workspace.is_none() && !headers.contains_key("x-hivekanban-mcp-caller"))
    {
        return Ok(());
    }
    let (failures, _) =
        crate::captain_loop::reviews::agy_denials(&mut *pool.acquire().await?, session.id, None)
            .await?;
    if failures < 2 {
        return Ok(());
    }
    if let Some(id) = workspace
        .and_then(|v| v.to_str().ok())
        .and_then(|v| Uuid::parse_str(v.trim()).ok())
        && Session::find_by_workspace_id(pool, id)
            .await?
            .iter()
            .any(|s| crate::captain_loop::is_owner_chat_turn(s.id))
    {
        return Ok(());
    }
    Err(ApiError::Conflict("Repeated AGY permission denial. Stop automatic retries and request Owner review of the blocked tool and target.".into()))
}

pub(super) async fn prepare_plan_follow_up(
    deployment: &DeploymentImpl,
    session: &Session,
    executor_config: &mut ExecutorConfig,
    headers: Option<&axum::http::HeaderMap>,
) -> Result<Option<Uuid>, ApiError> {
    let pool = &deployment.db().pool;
    if let Err(reason) = executors::permissions::validate_captain(executor_config)
        && Workspace::find_by_id(pool, session.workspace_id)
            .await?
            .is_some_and(|w| w.kind == Some(db::models::workspace::WorkspaceKind::Orchestrator))
    {
        return Err(ApiError::BadRequest(reason.into()));
    }
    prepare_plan_follow_up_with_stopper(
        pool,
        session,
        executor_config,
        headers,
        None,
        |exec_id| async move {
            let Some(process) = ExecutionProcess::find_by_id(pool, exec_id).await? else {
                return Ok(());
            };
            if process.status != db::models::execution_process::ExecutionProcessStatus::Running {
                return Ok(());
            }
            let approvals = deployment
                .approvals()
                .pending_infos_for_execution(process.id);
            if approvals.len() == 1
                && matches!(
                    approvals[0].kind,
                    utils::approvals::ApprovalKind::PlanApproval
                )
            {
                services::services::plan_first::activity::stop_request(
                    pool,
                    None,
                    Some(exec_id),
                    "system",
                    "release_plan_approval",
                )
                .await;
                deployment
                    .container()
                    .stop_execution(
                        &process,
                        db::models::execution_process::ExecutionProcessStatus::Killed,
                    )
                    .await?;
                Ok(())
            } else {
                Err(ApiError::Conflict(
                    "Wait for the planning turn to finish".into(),
                ))
            }
        },
    )
    .await
}

async fn prepare_plan_follow_up_with_stopper<F, Fut>(
    pool: &sqlx::SqlitePool,
    session: &Session,
    executor_config: &mut ExecutorConfig,
    headers: Option<&axum::http::HeaderMap>,
    artifact_root: Option<&std::path::Path>,
    stop_parked: F,
) -> Result<Option<Uuid>, ApiError>
where
    F: FnOnce(Uuid) -> Fut,
    Fut: std::future::Future<Output = Result<(), ApiError>>,
{
    let boundary = services::services::remediation::boundary(pool, session.workspace_id).await?;
    if !boundary.held && !boundary.scoped {
        if boundary.planning {
            enforce_planning_executor_config(pool, executor_config).await;
        }
        return Ok(None);
    }
    if boundary.scoped {
        return Err(ApiError::Conflict(
            "Owner hold or pending review. Resolve it before sending a new turn.".into(),
        ));
    }

    let linked_plan: Option<(Uuid, String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT i.id,
                json_extract(i.extension_metadata,'$.plan_workflow.status'),
                json_extract(i.extension_metadata,'$.plan_workflow.snapshot.workspace'),
                json_extract(i.extension_metadata,'$.plan_workflow.snapshot.execution')
         FROM issues i
         JOIN issue_workspaces l ON l.issue_id=i.id
         WHERE l.workspace_id=?1
           AND i.completed_at IS NULL
           AND json_extract(i.extension_metadata,'$.plan_workflow.enabled')=1
           AND json_extract(i.extension_metadata,'$.plan_workflow.status') IN ('captain_review','awaiting_approval')
         LIMIT 1",
    )
    .bind(session.workspace_id)
    .fetch_optional(pool)
    .await?;

    let Some((issue_id, plan_status, owner_ws_raw, parked_exec_raw)) = linked_plan else {
        return Err(ApiError::Conflict(
            "Owner hold or pending review. Resolve it before sending a new turn.".into(),
        ));
    };
    let owner_ws = owner_ws_raw
        .as_deref()
        .and_then(|s| Uuid::parse_str(s.trim()).ok());
    let parked_exec = parked_exec_raw
        .as_deref()
        .and_then(|s| Uuid::parse_str(s.trim()).ok());

    if owner_ws != Some(session.workspace_id) {
        return Err(ApiError::Conflict(
            "Plan is bound to another workspace. Switch to the bound workspace to revise it."
                .into(),
        ));
    }

    let mcp_workspace_header = headers
        .and_then(|h| h.get("x-hivekanban-mcp-workspace"))
        .and_then(|v| v.to_str().ok());
    let is_mcp_caller = mcp_workspace_header.is_some()
        || headers.is_some_and(|h| h.contains_key("x-hivekanban-mcp-caller"));
    let count_captain_round = if is_mcp_caller {
        let mut owner_chat_authorized = false;
        if let Some(cap_ws) = mcp_workspace_header.and_then(|raw| Uuid::parse_str(raw.trim()).ok())
            && let Ok(cap_sessions) = Session::find_by_workspace_id(pool, cap_ws).await
        {
            owner_chat_authorized = cap_sessions
                .iter()
                .any(|s| crate::captain_loop::is_owner_chat_turn(s.id));
        }
        if !owner_chat_authorized {
            if plan_status == "awaiting_approval" {
                return Err(ApiError::Conflict(
                    "Plan is awaiting Owner approval; unattended Captain turns cannot reopen it"
                        .into(),
                ));
            }
            true
        } else {
            false
        }
    } else {
        false
    };

    let _lock = services::services::context_handoff::lock(issue_id)
        .map_err(|_| ApiError::Conflict("Plan action in progress".into()))?;

    if let Some(exec_id) = parked_exec {
        stop_parked(exec_id).await?;
    }

    // Releasing a parked CLI prompt does not revoke the host's approval.
    // Chat is discussion until the Crew publishes a complete replacement.
    if !is_mcp_caller && plan_status == "awaiting_approval" {
        let execution =
            parked_exec.ok_or_else(|| ApiError::Conflict("Missing plan execution".into()))?;
        enforce_planning_executor_config(pool, executor_config).await;
        return Ok(Some(execution));
    }

    services::services::plan_first::begin_replan_from(
        pool,
        issue_id,
        None,
        count_captain_round,
        None,
        artifact_root,
        super::plan_actor(headers),
    )
    .await
    .map_err(|e| ApiError::Conflict(e.to_string()))?;
    enforce_planning_executor_config(pool, executor_config).await;
    Ok(None)
}

pub async fn follow_up(
    Extension(session): Extension<Session>,
    State(deployment): State<DeploymentImpl>,
    headers: axum::http::HeaderMap,
    Json(mut payload): Json<CreateFollowUpAttempt>,
) -> Result<ResponseJson<ApiResponse<FollowUpResponse>>, ApiError> {
    let pool = &deployment.db().pool;

    if payload.retry_process_id.is_none()
        && let Some(focus) = services::services::context_handoff::slash(&payload.prompt)
    {
        let response = context::compact(&deployment, &session, focus).await?;
        let execution_process = ExecutionProcess::find_by_session_id(pool, session.id, false)
            .await?
            .into_iter()
            .rev()
            .find(|e| e.run_reason == ExecutionProcessRunReason::CodingAgent)
            .ok_or_else(|| ApiError::BadRequest("No previous turn".into()))?;
        return Ok(Json(ApiResponse::success(FollowUpResponse {
            execution_process,
            queued: response["deferred"] == true,
            delivered_to_live_session: false,
        })));
    }
    guard_automatic_retry(pool, &session, &headers).await?;
    let discuss_plan = prepare_plan_follow_up(
        &deployment,
        &session,
        &mut payload.executor_config,
        Some(&headers),
    )
    .await?;
    if discuss_plan.is_some() && payload.retry_process_id.is_some() {
        return Err(ApiError::Conflict(
            "Cannot reset the pending plan's history during review".into(),
        ));
    }
    if headers
        .get("x-hivekanban-plan-source")
        .is_some_and(|v| v == "captain")
    {
        handoff_models::select(&deployment, &session, &mut payload.executor_config).await?;
    }
    // Headless race guard: if a turn (such as Captain auto-tick) started just before
    // this follow-up arrived, enqueue it FIFO instead of failing with 409 Conflict.
    if payload.retry_process_id.is_none()
        && !payload.executor_config.profile_id().executor.is_headed()
        && let Some(running) =
            ExecutionProcess::find_latest_running_coding_agent_for_session(pool, session.id).await?
    {
        deployment.queued_message_service().enqueue_message(
            session.id,
            DraftFollowUpData {
                discuss_plan,
                message: payload.prompt,
                executor_config: payload.executor_config,
            },
        );
        return Ok(ResponseJson(ApiResponse::success(FollowUpResponse {
            execution_process: running,
            delivered_to_live_session: false,
            queued: true,
        })));
    }

    let workspace = Workspace::find_by_id(pool, session.workspace_id)
        .await?
        .ok_or(ApiError::Workspace(WorkspaceError::ValidationError(
            "Workspace not found".to_string(),
        )))?;

    dispatch_follow_up(
        &deployment,
        session,
        workspace,
        payload.prompt,
        payload.executor_config,
        payload.retry_process_id,
        payload.force_when_dirty,
        payload.perform_git_reset,
        DispatchMode::chat(discuss_plan),
    )
    .await
}

/// Shared follow-up dispatcher: ensures the container exists, validates the
/// executor against the session, and spawns a coding-agent execution with the
/// given prompt. Used by the `POST /api/sessions/{id}/follow-up` route and by
/// the `POST /api/issues/{id}/dispatch-to-workspace` route.
#[allow(clippy::too_many_arguments)] // internal dispatcher mirroring FollowUpPayload + context
pub(crate) async fn run_follow_up(
    deployment: &DeploymentImpl,
    session: Session,
    workspace: Workspace,
    prompt: String,
    executor_config: ExecutorConfig,
    retry_process_id: Option<Uuid>,
    force_when_dirty: Option<bool>,
    perform_git_reset: Option<bool>,
) -> Result<ResponseJson<ApiResponse<FollowUpResponse>>, ApiError> {
    dispatch_follow_up(
        deployment,
        session,
        workspace,
        prompt,
        executor_config,
        retry_process_id,
        force_when_dirty,
        perform_git_reset,
        DispatchMode::Chat,
    )
    .await
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum DispatchMode {
    Chat,
    Discuss(Uuid),
    Revise,
    /// Only the reviewed execution may supply a native conversation.
    Implement(Uuid),
}
impl DispatchMode {
    fn chat(snapshot: Option<Uuid>) -> Self {
        snapshot.map_or(Self::Chat, Self::Discuss)
    }
}

// A session can have multiple native threads. Never select an arbitrary
// previous thread, even if the planning process failed to report its ID.
async fn reviewed_thread(
    pool: &sqlx::SqlitePool,
    session: Uuid,
    execution: Uuid,
    agent: executors::executors::BaseCodingAgent,
) -> Result<Option<db::models::coding_agent_turn::CodingAgentResumeInfo>, sqlx::Error> {
    use executors::executors::BaseCodingAgent::{Antigravity, ClaudeCode, Codex};
    // Headed terminals and other CLIs without a verified cross-mode
    // handshake receive the complete handoff in a fresh process.
    if !matches!(agent, Antigravity | ClaudeCode | Codex) {
        return Ok(None);
    }
    let id: Option<String> = sqlx::query_scalar(
        r#"SELECT t.agent_session_id
           FROM execution_processes e JOIN coding_agent_turns t ON t.execution_process_id=e.id
           WHERE e.id=?1 AND e.session_id=?2 AND e.dropped=0 AND e.status='completed'
             AND e.run_reason='codingagent' AND t.agent_session_id IS NOT NULL
             AND json_extract(e.executor_action,'$.typ.executor_config.executor')=?3
             AND json_extract(e.executor_action,'$.typ.executor_config.permission_policy')='PLAN'
             AND NOT EXISTS (
                SELECT 1 FROM execution_processes later
                WHERE later.session_id=e.session_id AND later.run_reason='codingagent'
                  AND later.dropped=0 AND later.rowid>e.rowid)
             AND NOT EXISTS (
                SELECT 1 FROM coding_agent_turns other
                JOIN execution_processes prev ON prev.id=other.execution_process_id
                WHERE other.agent_session_id=t.agent_session_id
                  AND (prev.dropped=1 OR prev.session_id<>e.session_id))"#,
    )
    .bind(execution)
    .bind(session)
    .bind(agent.to_string())
    .fetch_optional(pool)
    .await?;
    Ok(id
        .filter(|id| {
            Uuid::parse_str(id).is_ok_and(|uuid| !uuid.is_nil() && uuid.to_string() == *id)
        })
        .map(
            |session_id| db::models::coding_agent_turn::CodingAgentResumeInfo {
                session_id,
                message_id: None,
            },
        ))
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn dispatch_follow_up(
    deployment: &DeploymentImpl,
    session: Session,
    workspace: Workspace,
    prompt: String,
    mut executor_config: ExecutorConfig,
    retry_process_id: Option<Uuid>,
    force_when_dirty: Option<bool>,
    perform_git_reset: Option<bool>,
    mode: DispatchMode,
) -> Result<ResponseJson<ApiResponse<FollowUpResponse>>, ApiError> {
    let pool = &deployment.db().pool;

    if workspace.kind == Some(db::models::workspace::WorkspaceKind::Orchestrator) {
        executors::permissions::validate_captain(&executor_config)
            .map_err(|reason| ApiError::BadRequest(reason.into()))?;
    }
    crate::captain_loop::record_prompt_turn_source(session.id, &prompt);

    tracing::info!("{:?}", workspace);

    deployment
        .container()
        .ensure_container_exists(&workspace)
        .await?;

    let profiles = executors::profile::ExecutorConfigs::get_cached();
    // Keep an explicit Captain DEFAULT until permission resolution. Clearing it
    // here makes the container inherit the last turn's variant and model.
    let explicit_base = workspace.kind == Some(db::models::workspace::WorkspaceKind::Orchestrator)
        && executor_config.variant.as_deref() == Some("DEFAULT");
    if !explicit_base
        && profiles.normalize_config_variant(&mut executor_config)
        && executor_config.permission_policy.is_none()
    {
        executor_config.permission_policy = Some(executors::model_selector::PermissionPolicy::Plan);
    }

    let executor_profile_id = executor_config.profile_id();

    // A native review may use another executor without changing the session owner.
    let expected_executor = match &session.executor {
        Some(executor) => Some(executor.clone()),
        None => ExecutionProcess::latest_executor_profile_for_session(pool, session.id)
            .await?
            .map(|profile| profile.executor.to_string()),
    };

    if let Some(expected) = expected_executor {
        let actual = executor_profile_id.executor.to_string();
        if expected != actual {
            return Err(ApiError::Session(SessionError::ExecutorMismatch {
                expected,
                actual,
            }));
        }
    }

    if session.executor.is_none() {
        Session::update_executor(pool, session.id, &executor_profile_id.executor.to_string())
            .await?;
    }

    if let Some(proc_id) = retry_process_id {
        let force = force_when_dirty.unwrap_or(false);
        let reset = perform_git_reset.unwrap_or(true);
        deployment
            .container()
            .reset_session_to_process(session.id, proc_id, reset, force)
            .await?;
    }

    // A new OS process can still --resume the old read-only design conversation.
    let force_new_process = matches!(mode, DispatchMode::Revise | DispatchMode::Implement(_));
    let latest_session_info = if let DispatchMode::Implement(execution) = mode {
        let verified =
            reviewed_thread(pool, session.id, execution, executor_profile_id.executor).await?;
        tracing::info!(%execution, resume=verified.is_some(), "Plan approval conversation selection");
        verified
    } else {
        CodingAgentTurn::find_latest_session_info(
            pool,
            session.id,
            &executor_profile_id.executor.to_string(),
        )
        .await?
    };

    let repos = WorkspaceRepo::find_repos_for_workspace(pool, workspace.id).await?;
    let cleanup_action = deployment.container().cleanup_actions_for_repos(&repos);

    let working_dir = session
        .agent_working_dir
        .as_ref()
        .filter(|dir| !dir.is_empty())
        .cloned();

    // A "headed" agent (Claude Code Headed, OpenCode Headed) runs in a detached
    // tmux terminal rather than headless. When such an executor is selected we
    // attach an interactive config: the forced session id is the existing
    // conversation's id for a follow-up (so `--resume`/`-c` reattaches it) or a
    // fresh uuid for an initial run. The terminal emulator comes from the user
    // config.
    let want_interactive = executor_profile_id.executor.is_headed();
    let interactive = if want_interactive {
        let terminal = deployment.config().read().await.terminal;
        let session_uuid = latest_session_info
            .as_ref()
            .and_then(|info| Uuid::parse_str(&info.session_id).ok())
            .unwrap_or_else(Uuid::new_v4);
        Some(InteractiveTmuxConfig {
            session_uuid,
            terminal,
        })
    } else {
        None
    };

    // Headed live-delivery gate: when this is a headed follow-up (not a
    // retry/reset) and the session already has a *live* interactive execution,
    // inject the prompt into that running tmux/Claude TUI instead of spawning a
    // second `--resume` agent. Falls back to the normal spawn path when no live
    // session exists, or if the session dies between the liveness check and the
    // send (so the prompt is never silently dropped).
    if !force_new_process
        && want_interactive
        && retry_process_id.is_none()
        && let Some(candidate) =
            ExecutionProcess::find_latest_running_coding_agent_for_session(pool, session.id).await?
    {
        let tmux_alive = deployment
            .container()
            .is_interactive_session_live(&candidate)
            .await;
        let candidate_action = candidate.executor_action().ok();
        if should_deliver_to_live_session(want_interactive, candidate_action, tmux_alive) {
            check_live_phase(&executor_config, candidate_action)?;
            match deployment
                .container()
                .send_interactive_message(&candidate, &prompt)
                .await
            {
                Ok(()) => {
                    // Best-effort: clear the draft follow-up scratch.
                    if let Err(e) =
                        Scratch::delete(pool, session.id, &ScratchType::DraftFollowUp).await
                    {
                        tracing::debug!(
                            "Failed to delete draft follow-up scratch for session {}: {}",
                            session.id,
                            e
                        );
                    }
                    return Ok(ResponseJson(ApiResponse::success(FollowUpResponse {
                        execution_process: candidate,
                        delivered_to_live_session: true,
                        queued: false,
                    })));
                }
                Err(ContainerError::InteractiveSessionGone) => {
                    tracing::info!(
                        "Live headed session for {} vanished before delivery; \
                         spawning a fresh execution",
                        session.id
                    );
                    // fall through to the normal spawn path
                }
                Err(e) => return Err(e.into()),
            }
        }
    }

    // An implicit DEFAULT with no policy would inherit PLAN from the previous
    // turn in start_execution_with_id, even on a fresh native conversation.
    if matches!(mode, DispatchMode::Implement(_)) && executor_config.variant.is_none() {
        executor_config.variant = Some("DEFAULT".into());
    }
    let action_type = if let Some(info) = latest_session_info {
        let is_reset = retry_process_id.is_some();
        ExecutorActionType::CodingAgentFollowUpRequest(CodingAgentFollowUpRequest {
            prompt: prompt.clone(),
            session_id: info.session_id,
            reset_to_message_id: if is_reset { info.message_id } else { None },
            executor_config: executor_config.clone(),
            working_dir: working_dir.clone(),
            interactive: interactive.clone(),
        })
    } else {
        ExecutorActionType::CodingAgentInitialRequest(
            executors::actions::coding_agent_initial::CodingAgentInitialRequest {
                prompt,
                executor_config: executor_config.clone(),
                working_dir,
                interactive,
            },
        )
    };

    let mut action = ExecutorAction::new(action_type, cleanup_action.map(Box::new));
    if let DispatchMode::Discuss(execution) = mode {
        action.discuss_plan = Some(Box::new(execution));
        action.next_action = None;
    }
    action.approved_resume = matches!(mode, DispatchMode::Implement(_))
        && matches!(
            action.typ(),
            ExecutorActionType::CodingAgentFollowUpRequest(_)
        );

    let execution_process = deployment
        .container()
        .start_execution(
            &workspace,
            &session,
            &action,
            &ExecutionProcessRunReason::CodingAgent,
        )
        .await?;

    // Clear the draft follow-up scratch on successful spawn
    // This ensures the scratch is wiped even if the user navigates away quickly
    if !force_new_process
        && let Err(e) = Scratch::delete(pool, session.id, &ScratchType::DraftFollowUp).await
    {
        // Log but don't fail the request - scratch deletion is best-effort
        tracing::debug!(
            "Failed to delete draft follow-up scratch for session {}: {}",
            session.id,
            e
        );
    }

    Ok(ResponseJson(ApiResponse::success(FollowUpResponse {
        execution_process,
        delivered_to_live_session: false,
        queued: false,
    })))
}

pub async fn reset_process(
    Extension(session): Extension<Session>,
    State(deployment): State<DeploymentImpl>,
    Json(payload): Json<ResetProcessRequest>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    let force_when_dirty = payload.force_when_dirty.unwrap_or(false);
    let perform_git_reset = payload.perform_git_reset.unwrap_or(true);

    deployment
        .container()
        .reset_session_to_process(
            session.id,
            payload.process_id,
            perform_git_reset,
            force_when_dirty,
        )
        .await?;

    Ok(ResponseJson(ApiResponse::success(())))
}

pub async fn run_setup_script(
    Extension(session): Extension<Session>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<ExecutionProcess, RunScriptError>>, ApiError> {
    let pool = &deployment.db().pool;

    let workspace = Workspace::find_by_id(pool, session.workspace_id)
        .await?
        .ok_or(ApiError::Workspace(WorkspaceError::ValidationError(
            "Workspace not found".to_string(),
        )))?;

    if ExecutionProcess::has_running_non_dev_server_processes_for_workspace(pool, workspace.id)
        .await?
    {
        return Ok(ResponseJson(ApiResponse::error_with_data(
            RunScriptError::ProcessAlreadyRunning,
        )));
    }

    deployment
        .container()
        .ensure_container_exists(&workspace)
        .await?;

    let repos = WorkspaceRepo::find_repos_for_workspace(pool, workspace.id).await?;
    let executor_action = match deployment.container().setup_actions_for_repos(&repos) {
        Some(action) => action,
        None => {
            return Ok(ResponseJson(ApiResponse::error_with_data(
                RunScriptError::NoScriptConfigured,
            )));
        }
    };

    let execution_process = deployment
        .container()
        .start_execution(
            &workspace,
            &session,
            &executor_action,
            &ExecutionProcessRunReason::SetupScript,
        )
        .await?;

    Ok(ResponseJson(ApiResponse::success(execution_process)))
}

// Restore per-prompt counts without opening every historic log stream.
#[derive(Serialize, sqlx::FromRow)]
struct PromptUsage {
    execution_id: Uuid,
    input_tokens: i64,
    output_tokens: i64,
    cache_read_tokens: Option<i64>,
    cache_creation_tokens: Option<i64>,
}

async fn prompt_usage(
    Extension(session): Extension<Session>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<Vec<PromptUsage>>>, ApiError> {
    let rows = sqlx::query_as::<_, PromptUsage>(
        "SELECT e.id AS execution_id, u.input AS input_tokens, u.output AS output_tokens,
                u.cache_read AS cache_read_tokens, u.cache_write AS cache_creation_tokens
         FROM execution_processes e JOIN remediation_usage u ON u.execution=e.id
         WHERE e.session_id=? AND e.dropped=0 AND u.source='cli'
           AND json_extract(e.executor_action,'$.typ.executor_config.executor')='ANTIGRAVITY'",
    )
    .bind(session.id)
    .fetch_all(&deployment.db().pool)
    .await?;
    Ok(ResponseJson(ApiResponse::success(rows)))
}

pub async fn get_session_context_breakdown(
    Extension(session): Extension<Session>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<Option<executors::logs::ContextBreakdown>>>, ApiError> {
    if let Some(breakdown) = deployment.llm_inspector().get_session_telemetry(session.id) {
        return Ok(ResponseJson(ApiResponse::success(Some(breakdown))));
    }
    let persisted = Session::get_context_breakdown(&deployment.db().pool, session.id).await?;
    let breakdown = persisted
        .as_deref()
        .and_then(|json| serde_json::from_str::<executors::logs::ContextBreakdown>(json).ok());
    if let Some(ref data) = breakdown {
        deployment
            .llm_inspector()
            .seed_session_telemetry(session.id, data.clone());
    }
    Ok(ResponseJson(ApiResponse::success(breakdown)))
}

async fn session_permissions(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
) -> Result<ResponseJson<ApiResponse<serde_json::Value>>, ApiError> {
    use executors::{
        executors::{CodingAgent, codex::SandboxMode},
        model_selector::PermissionPolicy,
        profile::ExecutorConfigs,
    };
    let pool = &deployment.db().pool;
    let Some(cfg) = ExecutionProcess::latest_config(pool, session.id).await? else {
        return Ok(ResponseJson(ApiResponse::success(serde_json::Value::Null)));
    };
    let boundary = services::services::remediation::boundary(pool, session.workspace_id).await?;
    let stage = Workspace::captain_stage(pool, session.workspace_id).await?;
    let workspace = Workspace::find_by_id(pool, session.workspace_id)
        .await?
        .ok_or(ApiError::Conflict("Missing workspace".into()))?;
    let plan = cfg.permission_policy == Some(PermissionPolicy::Plan)
        || cfg
            .variant
            .as_deref()
            .is_some_and(|v| v.eq_ignore_ascii_case("plan"));
    let sandbox = match ExecutorConfigs::get_cached().get_coding_agent(&cfg.profile_id()) {
        Some(CodingAgent::Codex(c)) => match c.sandbox {
            _ if stage.as_deref().is_some_and(|s| s != "implementation") => "read-only",
            Some(SandboxMode::ReadOnly) => "read-only",
            Some(SandboxMode::DangerFullAccess) => "full access",
            _ => "workspace-write",
        },
        Some(CodingAgent::Antigravity(a)) if a.sandbox.unwrap_or_default() || stage.is_some() => {
            "AGY sandbox"
        }
        _ => "CLI / hooks",
    };
    let enabled = deployment.config().read().await.auto_commit_enabled;
    let commit =
        services::services::container::auto_commit_allowed(pool, &workspace, &cfg, enabled).await?;
    Ok(ResponseJson(ApiResponse::success(serde_json::json!({
      "executor":cfg.executor,"variant":cfg.variant,"mode":cfg.permission_policy,"stage":stage,"sandbox":sandbox,"commit":commit,
      "hold":boundary.held||boundary.scoped,"planning":boundary.planning,
      "mcp":if plan {"Plan"}else if workspace.kind==Some(db::models::workspace::WorkspaceKind::Orchestrator) {"Captain"}else{"Crew"}
    }))))
}

pub fn router(deployment: &DeploymentImpl) -> Router<DeploymentImpl> {
    let session_id_router = Router::new()
        .route("/", get(get_session).put(update_session))
        .route("/permissions", get(session_permissions))
        .route("/executions", get(get_session_executions))
        .route("/context", post(context::action))
        .route("/remediation", get(context::activity))
        .route("/remediation/events", get(context::activity_events))
        .route("/remediation/inbox", get(context::inbox))
        .route("/execution-holds/release", post(context::release))
        .route("/prompt-usage", get(prompt_usage))
        .route("/context-breakdown", get(get_session_context_breakdown))
        .route("/follow-up", post(follow_up))
        .route("/handoff", post(handoff::send))
        .route("/steer", post(queue::steer_session_direct))
        .route("/reset", post(reset_process))
        .route("/setup", post(run_setup_script))
        .route("/review", post(review::start_review))
        .layer(from_fn_with_state(
            deployment.clone(),
            load_session_middleware,
        ));

    let sessions_router = Router::new()
        .route("/", get(get_sessions).post(create_session))
        .nest("/{session_id}", session_id_router)
        .nest("/{session_id}/queue", queue::router(deployment));

    Router::new()
        .route(
            "/captain-policy/ui-language",
            axum::routing::put(context::ui_language),
        )
        .route("/captain-policy/dispatch", post(context::dispatch))
        .nest("/sessions", sessions_router)
        .route(
            "/captain-policy",
            get(context::policy).put(context::save_policy),
        )
}

#[cfg(test)]
mod tests {
    use executors::{executors::BaseCodingAgent, interactive::TerminalKind};
    use uuid::Uuid;

    use super::*;

    #[tokio::test]
    async fn approval_only_resumes_the_reviewed_native_thread() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql("CREATE TABLE execution_processes(id BLOB PRIMARY KEY,session_id BLOB,dropped BOOLEAN DEFAULT 0,status TEXT DEFAULT 'completed',run_reason TEXT DEFAULT 'codingagent',executor_action TEXT);
            CREATE TABLE coding_agent_turns(execution_process_id BLOB,agent_session_id TEXT);").execute(&pool).await.unwrap();
        for agent in [
            BaseCodingAgent::Codex,
            BaseCodingAgent::Antigravity,
            BaseCodingAgent::ClaudeCode,
        ] {
            let session = Uuid::new_v4();
            let execution = Uuid::new_v4();
            let native = Uuid::new_v4().to_string();
            let action = serde_json::json!({"typ":{"executor_config":{"executor":agent,"permission_policy":"PLAN"}}});
            sqlx::query(
                "INSERT INTO execution_processes(id,session_id,executor_action) VALUES(?,?,?)",
            )
            .bind(execution)
            .bind(session)
            .bind(action.to_string())
            .execute(&pool)
            .await
            .unwrap();
            let resume = || reviewed_thread(&pool, session, execution, agent);
            assert!(resume().await.unwrap().is_none());
            sqlx::query("INSERT INTO coding_agent_turns VALUES(?,?)")
                .bind(execution)
                .bind(&native)
                .execute(&pool)
                .await
                .unwrap();
            assert_eq!(resume().await.unwrap().unwrap().session_id, native);
            assert!(
                reviewed_thread(&pool, Uuid::new_v4(), execution, agent)
                    .await
                    .unwrap()
                    .is_none()
            );
            assert!(
                reviewed_thread(&pool, session, execution, BaseCodingAgent::Gemini)
                    .await
                    .unwrap()
                    .is_none()
            );
            assert!(
                reviewed_thread(
                    &pool,
                    session,
                    execution,
                    if agent == BaseCodingAgent::Codex {
                        BaseCodingAgent::Antigravity
                    } else {
                        BaseCodingAgent::Codex
                    }
                )
                .await
                .unwrap()
                .is_none()
            );
            let later = Uuid::new_v4();
            sqlx::query(
                "INSERT INTO execution_processes(id,session_id,executor_action) VALUES(?,?,?)",
            )
            .bind(later)
            .bind(session)
            .bind(action.to_string())
            .execute(&pool)
            .await
            .unwrap();
            assert!(resume().await.unwrap().is_none());
            sqlx::query("UPDATE execution_processes SET dropped=1 WHERE id=?")
                .bind(later)
                .execute(&pool)
                .await
                .unwrap();
            assert!(resume().await.unwrap().is_some());
            sqlx::query("INSERT INTO coding_agent_turns VALUES(?,?)")
                .bind(later)
                .bind(native)
                .execute(&pool)
                .await
                .unwrap();
            assert!(resume().await.unwrap().is_none());
        }
    }

    fn follow_up_action(interactive: bool) -> ExecutorAction {
        let interactive = interactive.then(|| InteractiveTmuxConfig {
            session_uuid: Uuid::new_v4(),
            terminal: TerminalKind::None,
        });
        ExecutorAction::new(
            ExecutorActionType::CodingAgentFollowUpRequest(CodingAgentFollowUpRequest {
                prompt: "hi".to_string(),
                session_id: "claude-session".to_string(),
                reset_to_message_id: None,
                executor_config: ExecutorConfig::new(BaseCodingAgent::ClaudeCodeHeaded),
                working_dir: None,
                interactive,
            }),
            None,
        )
    }

    #[test]
    fn live_phase_switch_waits_without_blocking_ordinary_steering() {
        let mut action = follow_up_action(true);
        let mut cfg = action.executor_config().unwrap().clone();
        assert!(check_live_phase(&cfg, Some(&action)).is_ok());
        cfg.crew_phase = Some("review".into());
        assert!(check_live_phase(&cfg, Some(&action)).is_err());
        action.executor_config_mut().unwrap().crew_phase = cfg.crew_phase.clone();
        assert!(action.is_review());
        assert!(check_live_phase(&cfg, Some(&action)).is_ok());
        cfg.crew_phase = Some("implementation".into());
        assert!(check_live_phase(&cfg, Some(&action)).is_err());
    }

    #[test]
    fn delivers_when_headed_and_tmux_alive_and_candidate_interactive() {
        let action = follow_up_action(true);
        assert!(should_deliver_to_live_session(true, Some(&action), true));
    }

    #[test]
    fn spawns_when_tmux_not_alive() {
        // The session died (tmux_has_session == false) → fall back to spawning,
        // never inject into a dead pane.
        let action = follow_up_action(true);
        assert!(!should_deliver_to_live_session(true, Some(&action), false));
    }

    #[test]
    fn spawns_when_request_not_headed() {
        let action = follow_up_action(true);
        assert!(!should_deliver_to_live_session(false, Some(&action), true));
    }

    #[test]
    fn spawns_when_candidate_not_interactive() {
        // Latest running execution exists but is a headless (non-interactive)
        // coding agent → there is no live tmux TUI to deliver into.
        let action = follow_up_action(false);
        assert!(!should_deliver_to_live_session(true, Some(&action), true));
    }

    #[test]
    fn spawns_when_no_candidate() {
        assert!(!should_deliver_to_live_session(true, None, true));
    }

    #[tokio::test]
    async fn plan_follow_up_preserves_owner_review_and_enforces_mcp_round_limit() {
        use executors::model_selector::PermissionPolicy;
        use sqlx::{SqlitePool, sqlite::SqlitePoolOptions};

        let pool: SqlitePool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();

        let project = Uuid::new_v4();
        let status = Uuid::new_v4();
        let issue = Uuid::new_v4();
        let bound_ws = Uuid::new_v4();
        let secondary_ws = Uuid::new_v4();
        let captain_ws = Uuid::new_v4();
        let bound_sess = Uuid::new_v4();
        let secondary_sess = Uuid::new_v4();
        let captain_sess = Uuid::new_v4();
        let exec_id = Uuid::new_v4();

        sqlx::query("INSERT INTO projects(id,name,key) VALUES(?1,'PlanTest','PT')")
            .bind(project)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO project_statuses(id,project_id,name,color) VALUES(?1,?2,'In Progress','#888')")
            .bind(status)
            .bind(project)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title) VALUES(?1,?2,1,'PT-1',?3,'Test Plan')")
            .bind(issue)
            .bind(project)
            .bind(status)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO workspaces(id,branch) VALUES(?1,'bound'),(?2,'secondary')")
            .bind(bound_ws)
            .bind(secondary_ws)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO workspaces(id,branch,kind,captain_project_id) VALUES(?1,'captain','orchestrator',?2)")
            .bind(captain_ws)
            .bind(project)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO issue_workspaces(id,issue_id,workspace_id) VALUES(?1,?2,?1),(?3,?2,?3)",
        )
        .bind(bound_ws)
        .bind(issue)
        .bind(secondary_ws)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO sessions(id,workspace_id) VALUES(?1,?2),(?3,?4),(?5,?6)")
            .bind(bound_sess)
            .bind(bound_ws)
            .bind(secondary_sess)
            .bind(secondary_ws)
            .bind(captain_sess)
            .bind(captain_ws)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO execution_processes(id,session_id,status,run_reason) VALUES(?1,?2,'completed','codingagent')")
            .bind(exec_id)
            .bind(bound_sess)
            .execute(&pool)
            .await
            .unwrap();

        let tmp = tempfile::tempdir().unwrap();
        let set_state = |status_name: &'static str, rounds: u32| {
            let pool = pool.clone();
            let root = tmp.path().to_path_buf();
            async move {
                let meta = serde_json::json!({
                    "plan_workflow": {
                        "enabled": true,
                        "status": status_name,
                        "captain_rounds": rounds,
                        "snapshot": {
                            "workspace": bound_ws,
                            "execution": exec_id,
                            "revision": "rev-1",
                            "bases": []
                        }
                    }
                });
                sqlx::query("UPDATE issues SET extension_metadata=?1 WHERE id=?2")
                    .bind(meta.to_string())
                    .bind(issue)
                    .execute(&pool)
                    .await
                    .unwrap();
                let plan_dir = root.join(bound_ws.to_string());
                std::fs::create_dir_all(&plan_dir).unwrap();
                std::fs::write(plan_dir.join("plan.md"), "# Test plan\n").unwrap();
            }
        };

        let bound_session = Session::find_by_id(&pool, bound_sess)
            .await
            .unwrap()
            .unwrap();
        let secondary_session = Session::find_by_id(&pool, secondary_sess)
            .await
            .unwrap()
            .unwrap();
        let mut cfg = ExecutorConfig::new(BaseCodingAgent::ClaudeCode);
        cfg.permission_policy = Some(PermissionPolicy::Supervised);

        // 1. Secondary workspace must stay locked (409 Conflict).
        set_state("awaiting_approval", 0).await;
        let sec_res = prepare_plan_follow_up_with_stopper(
            &pool,
            &secondary_session,
            &mut cfg,
            None,
            Some(tmp.path()),
            |_| async { Ok(()) },
        )
        .await;
        assert!(matches!(sec_res, Err(ApiError::Conflict(_))));

        // 2. Owner chat retains the original approval, even when the CLI pause is released.
        let mut owner_headers = axum::http::HeaderMap::new();
        owner_headers.insert("x-hivekanban-plan-source", "owner_ui".parse().unwrap());
        let discussion = prepare_plan_follow_up_with_stopper(
            &pool,
            &bound_session,
            &mut cfg,
            Some(&owner_headers),
            Some(tmp.path()),
            |_| async { Ok(()) },
        )
        .await
        .unwrap();
        assert_eq!(cfg.permission_policy, Some(PermissionPolicy::Plan));
        let (st, rounds): (String, u32) = sqlx::query_as(
            "SELECT json_extract(extension_metadata,'$.plan_workflow.status'),
                    coalesce(json_extract(extension_metadata,'$.plan_workflow.captain_rounds'),0)
             FROM issues WHERE id=?1",
        )
        .bind(issue)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(discussion, Some(exec_id));
        assert_eq!(st, "awaiting_approval");
        assert_eq!(rounds, 0);

        // 3. Unattended MCP caller cannot reopen awaiting_approval.
        let mut mcp_headers = axum::http::HeaderMap::new();
        mcp_headers.insert(
            "x-hivekanban-mcp-workspace",
            captain_ws.to_string().parse().unwrap(),
        );
        set_state("awaiting_approval", 0).await;
        let unattended_res = prepare_plan_follow_up_with_stopper(
            &pool,
            &bound_session,
            &mut cfg,
            Some(&mcp_headers),
            Some(tmp.path()),
            |_| async { Ok(()) },
        )
        .await;
        assert!(matches!(unattended_res, Err(ApiError::Conflict(_))));

        // 4. Unattended MCP caller in captain_review counts rounds up to MAX (2), fails on round >= 2.
        mcp_headers.insert("x-hivekanban-plan-source", "captain".parse().unwrap());
        set_state("captain_review", 1).await;
        prepare_plan_follow_up_with_stopper(
            &pool,
            &bound_session,
            &mut cfg,
            Some(&mcp_headers),
            Some(tmp.path()),
            |_| async { Ok(()) },
        )
        .await
        .unwrap();
        let rounds_after: u32 = sqlx::query_scalar(
            "SELECT json_extract(extension_metadata,'$.plan_workflow.captain_rounds') FROM issues WHERE id=?1",
        )
        .bind(issue)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(rounds_after, 2);
        let events = services::services::plan_first::activity::recent(&pool, issue)
            .await
            .unwrap();
        let events = serde_json::to_value(events).unwrap();
        // Discussion is not a revision request. Only the Captain requested one.
        assert_eq!(events.as_array().unwrap().len(), 1);
        assert_eq!(events[0]["actor"], "captain");
        assert_eq!(events[0]["reason"], "chat_follow_up");

        set_state("captain_review", 2).await;
        let cap_hit = prepare_plan_follow_up_with_stopper(
            &pool,
            &bound_session,
            &mut cfg,
            Some(&mcp_headers),
            Some(tmp.path()),
            |_| async { Ok(()) },
        )
        .await;
        assert!(matches!(cap_hit, Err(ApiError::Conflict(_))));

        // 5. Captain during an active Owner chat turn can reopen awaiting_approval unlimited times.
        crate::captain_loop::record_prompt_turn_source(captain_sess, "Please add retry handling");
        set_state("awaiting_approval", 2).await;
        prepare_plan_follow_up_with_stopper(
            &pool,
            &bound_session,
            &mut cfg,
            Some(&mcp_headers),
            Some(tmp.path()),
            |_| async { Ok(()) },
        )
        .await
        .unwrap();
        crate::captain_loop::clear_owner_chat_prompt(captain_sess);
    }
}
