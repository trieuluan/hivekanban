use axum::{
    Extension, Json,
    extract::{Query, State},
    http::StatusCode,
    response::Json as ResponseJson,
};
use db::models::{
    coding_agent_turn::CodingAgentTurn,
    execution_process::{ExecutionProcess, ExecutionProcessStatus},
    issue_workspace::IssueWorkspace,
    workspace::{Workspace, WorkspaceError},
};
use deployment::Deployment;
use serde::{Deserialize, Serialize};
use services::services::{container::ContainerService, project_config};
use sqlx::Error as SqlxError;
use ts_rs::TS;
use utils::response::ApiResponse;
use uuid::Uuid;
use workspace_manager::WorkspaceManager;

use crate::{DeploymentImpl, error::ApiError};

#[derive(Debug, Deserialize)]
pub struct DeleteWorkspaceQuery {
    #[serde(default)]
    pub delete_branches: bool,
    #[serde(default)]
    pub force: bool,
}

#[derive(Debug, Deserialize, TS)]
pub struct CleanupFinishedWorkspacesRequest {
    #[serde(default)]
    pub project_id: Option<Uuid>,
    #[serde(default)]
    pub dry_run: bool,
    #[serde(default)]
    #[ts(optional)]
    pub workspace_ids: Option<Vec<Uuid>>,
    #[serde(default)]
    #[ts(optional)]
    pub details: Option<bool>,
}

#[derive(Debug, Serialize, TS)]
pub struct CleanupWorkspaceDetail {
    workspace_id: Uuid,
    issue_key: String,
    branch: String,
    status: String,
    reason: String,
    holders: Vec<(u32, String)>,
    managed_servers: usize,
    size_kib: Option<u32>,
}

#[derive(Debug, Serialize, TS)]
pub struct CleanupFinishedWorkspacesResponse {
    pub deleted_count: usize,
    pub skipped_running_count: usize,
    pub skipped_usage_count: usize,
    pub docker_unavailable: bool,
    pub retained: Vec<String>,
    pub eligible_ids: Vec<Uuid>,
    pub details: Vec<CleanupWorkspaceDetail>,
}

pub async fn get_workspaces(
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<Vec<Workspace>>>, ApiError> {
    let pool = &deployment.db().pool;
    let workspaces = Workspace::fetch_all(pool).await?;
    Ok(ResponseJson(ApiResponse::success(workspaces)))
}

pub async fn get_workspace(
    Extension(workspace): Extension<Workspace>,
) -> Result<ResponseJson<ApiResponse<Workspace>>, ApiError> {
    Ok(ResponseJson(ApiResponse::success(workspace)))
}

/// Open (creating if needed) a persistent workspace-level tmux session in the
/// user's configured terminal emulator, so the workspace's working directory
/// pops up in a real terminal window.
pub async fn open_terminal(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    deployment
        .container()
        .open_workspace_terminal(&workspace)
        .await?;
    Ok(ResponseJson(ApiResponse::success(())))
}

pub async fn update_workspace(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Json(request): Json<db::models::requests::UpdateWorkspace>,
) -> Result<ResponseJson<ApiResponse<Workspace>>, ApiError> {
    let pool = &deployment.db().pool;
    let is_archiving = request.archived == Some(true) && !workspace.archived;
    if is_archiving {
        let children = super::lineage::find_active_child_workspaces(pool, workspace.id).await?;
        if !children.is_empty() {
            return Err(ApiError::Conflict(format!(
                "Cannot archive workspace while {} child workspace(s) depend on its branch.",
                children.len()
            )));
        }
    }

    Workspace::update(
        pool,
        workspace.id,
        request.archived,
        request.pinned,
        request.name.as_deref(),
    )
    .await?;
    let updated = Workspace::find_by_id(pool, workspace.id)
        .await?
        .ok_or(WorkspaceError::WorkspaceNotFound)?;

    if is_archiving && let Err(e) = deployment.container().archive_workspace(workspace.id).await {
        tracing::error!("Failed to archive workspace {}: {}", workspace.id, e);
    }

    Ok(ResponseJson(ApiResponse::success(updated)))
}

pub async fn get_first_user_message(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<Option<String>>>, ApiError> {
    let pool = &deployment.db().pool;
    let message = Workspace::get_first_user_message(pool, workspace.id).await?;
    Ok(ResponseJson(ApiResponse::success(message)))
}

pub async fn delete_workspace(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Query(query): Query<DeleteWorkspaceQuery>,
) -> Result<(StatusCode, ResponseJson<ApiResponse<()>>), ApiError> {
    if !query.force {
        let children =
            super::lineage::find_active_child_workspaces(&deployment.db().pool, workspace.id)
                .await?;
        if !children.is_empty() {
            return Err(ApiError::Conflict(format!(
                "Cannot delete workspace while {} child workspace(s) depend on its branch.",
                children.len()
            )));
        }
    }
    delete_workspace_and_cleanup(&deployment, workspace, query.delete_branches).await?;
    Ok((StatusCode::ACCEPTED, ResponseJson(ApiResponse::success(()))))
}

async fn check_cleanup_usage(workspace: &Workspace) -> Result<(), ApiError> {
    if let Some(path) = workspace.container_ref.as_deref() {
        utils::worktree_guard::check(std::path::Path::new(path))
            .await
            .map_err(|error| ApiError::Conflict(error.to_string()))?;
    }
    Ok(())
}
pub(crate) async fn delete_workspace_and_cleanup(
    deployment: &DeploymentImpl,
    workspace: Workspace,
    delete_branches: bool,
) -> Result<(), ApiError> {
    delete_checked(deployment, workspace, delete_branches, None, false).await
}

/// Delete worktree and local branch before the record, so any failure is
/// reported and the workspace stays retryable.
pub(crate) async fn delete_workspace_strict(
    deployment: &DeploymentImpl,
    workspace: Workspace,
) -> Result<(), ApiError> {
    delete_checked(deployment, workspace, true, None, true).await
}

async fn delete_checked(
    deployment: &DeploymentImpl,
    workspace: Workspace,
    delete_branches: bool,
    finished: Option<&CleanupFinishedWorkspacesRequest>,
    strict: bool,
) -> Result<(), ApiError> {
    let pool = &deployment.db().pool;
    let workspace_manager = deployment.workspace_manager();
    let workspace_id = workspace.id;

    if ExecutionProcess::has_running_non_dev_server_processes_for_workspace(pool, workspace_id)
        .await?
    {
        return Err(ApiError::Conflict(
            "Cannot delete workspace while processes are running. Stop all processes first."
                .to_string(),
        ));
    }

    check_cleanup_usage(&workspace).await?;
    let dev_servers =
        ExecutionProcess::find_running_dev_servers_by_workspace(pool, workspace_id).await?;

    if let Some(request) = finished
        && (!dev_servers.is_empty()
            || !still_finished(pool, &workspace, request.project_id).await?)
    {
        return Err(ApiError::Conflict(
            "Workspace changed or has dependent children".into(),
        ));
    }
    for dev_server in dev_servers {
        tracing::info!(
            "Stopping dev server {} before deleting workspace {}",
            dev_server.id,
            workspace_id
        );

        if let Err(e) = deployment
            .container()
            .stop_execution(&dev_server, ExecutionProcessStatus::Killed)
            .await
        {
            tracing::error!(
                "Failed to stop dev server {} for workspace {}: {}",
                dev_server.id,
                workspace_id,
                e
            );
        }
    }

    deployment
        .container()
        .force_clean_workspace_nested_worktrees(workspace_id)
        .await;

    let managed_workspace = workspace_manager.load_managed_workspace(workspace).await?;
    let mut deletion_context = managed_workspace.prepare_deletion_context().await?;
    // Keep the record retryable if a new holder appears during cleanup.
    if (strict || finished.is_some())
        && let Some(dir) = deletion_context.workspace_dir.take()
    {
        WorkspaceManager::cleanup_workspace(&dir, &deletion_context.repositories)
            .await
            .map_err(|e| ApiError::Conflict(e.to_string()))?;
    }
    if strict && !db::models::repo::is_direct_branch(&deletion_context.branch_name) {
        let git = git::GitService::new();
        let branch = &deletion_context.branch_name;
        for repo in &deletion_context.repositories {
            if repo.is_direct_folder() {
                continue;
            }
            let failed = |e: git::GitServiceError| ApiError::Conflict(e.to_string());
            if git
                .check_branch_exists(&repo.path, branch)
                .map_err(failed)?
            {
                git.delete_branch(&repo.path, branch).map_err(failed)?;
            }
        }
    }
    let rows_affected = managed_workspace.delete_record().await?;

    if rows_affected == 0 {
        return Err(ApiError::Database(SqlxError::RowNotFound));
    }

    if strict || finished.is_some() {
        // Strict mode already removed the branches above.
        WorkspaceManager::complete_workspace_deletion(deletion_context, delete_branches && !strict)
            .await;
    } else {
        WorkspaceManager::spawn_workspace_deletion_cleanup(deletion_context, delete_branches);
    }
    Ok(())
}

pub(super) async fn still_finished(
    pool: &sqlx::SqlitePool,
    workspace: &Workspace,
    project_id: Option<Uuid>,
) -> Result<bool, ApiError> {
    let Some(current) = Workspace::find_by_id(pool, workspace.id).await? else {
        return Ok(false);
    };
    if current.pinned
        || current.branch != workspace.branch
        || current.container_ref != workspace.container_ref
        || current.kind.is_some_and(|k| k.is_no_worktree())
    {
        return Ok(false);
    }
    let Some((_, project)) =
        IssueWorkspace::find_issue_and_project_by_workspace(pool, workspace.id).await?
    else {
        return Ok(false);
    };
    if project_id.is_some_and(|p| p != project) {
        return Ok(false);
    }
    let status = IssueWorkspace::find_linked_issue_status_by_workspace(pool, workspace.id).await?;
    Ok(
        status.is_some_and(|(name, terminal)| project_config::is_finished_status(&name, terminal))
            && super::lineage::find_active_child_workspaces(pool, workspace.id)
                .await?
                .is_empty(),
    )
}

async fn finished_preflight(
    deployment: &DeploymentImpl,
    workspace: &Workspace,
    mounts: Option<&utils::worktree_guard::Mounts>,
    holders: &mut Vec<u32>,
) -> Result<Vec<ExecutionProcess>, ApiError> {
    let pool = &deployment.db().pool;
    let servers =
        ExecutionProcess::find_running_dev_servers_by_workspace(pool, workspace.id).await?;
    let mut groups = Vec::new();
    for server in &servers {
        let group = deployment
            .container()
            .managed_dev_server_group(server.id)
            .await
            .ok_or_else(|| ApiError::Conflict("Cannot verify dev server ownership".into()))?;
        groups.push(group);
    }
    if let Some(path) = workspace.container_ref.as_deref().map(std::path::Path::new)
        && path.try_exists().unwrap_or(true)
    {
        let snapshot =
            mounts.ok_or_else(|| ApiError::Conflict("Docker metadata unavailable".into()))?;
        *holders = utils::worktree_guard::unmanaged_holders(path, snapshot, &groups)
            .await
            .map_err(|e| ApiError::Conflict(e.to_string()))?;
    }
    if let Some(pid) = holders.first() {
        return Err(ApiError::Conflict(format!(
            "External or unverified process PID {pid}"
        )));
    }
    Ok(servers)
}

pub(crate) async fn cleanup_available(
    deployment: &DeploymentImpl,
    workspace: &Workspace,
) -> Result<bool, ApiError> {
    let pool = &deployment.db().pool;
    if ExecutionProcess::has_running_non_dev_server_processes_for_workspace(pool, workspace.id)
        .await?
        || !still_finished(pool, workspace, None).await?
    {
        return Ok(false);
    }
    let mounts = utils::worktree_guard::inspect_mounts().await.ok();
    Ok(
        finished_preflight(deployment, workspace, mounts.as_ref(), &mut Vec::new())
            .await
            .is_ok(),
    )
}

async fn cleanup_candidate(
    deployment: &DeploymentImpl,
    workspace: &Workspace,
    request: &CleanupFinishedWorkspacesRequest,
    mounts: Option<&utils::worktree_guard::Mounts>,
    holders: &mut Vec<u32>,
    managed_servers: &mut usize,
) -> Result<(), ApiError> {
    let pool = &deployment.db().pool;
    let servers = finished_preflight(deployment, workspace, mounts, holders).await?;
    *managed_servers = servers.len();
    if !still_finished(pool, workspace, request.project_id).await? {
        return Err(ApiError::Conflict(
            "Workspace changed or has dependent children".into(),
        ));
    }
    if request.dry_run {
        return Ok(());
    }
    for server in servers {
        if deployment
            .container()
            .managed_dev_server_group(server.id)
            .await
            .is_none()
            || ExecutionProcess::has_running_non_dev_server_processes_for_workspace(
                pool,
                workspace.id,
            )
            .await?
        {
            return Err(ApiError::Conflict(
                "Execution changed during cleanup".into(),
            ));
        }
        deployment
            .container()
            .stop_execution(&server, ExecutionProcessStatus::Killed)
            .await
            .map_err(|_| ApiError::Conflict("Failed to stop managed dev server".into()))?;
    }
    // The final check has no exceptions, including newly opened files or mounts.
    delete_checked(deployment, workspace.clone(), true, Some(request), false).await
}

pub async fn cleanup_finished_workspaces(
    State(deployment): State<DeploymentImpl>,
    Json(request): Json<CleanupFinishedWorkspacesRequest>,
) -> Result<ResponseJson<ApiResponse<CleanupFinishedWorkspacesResponse>>, ApiError> {
    if request.dry_run {
        return run_finished_cleanup(deployment, request).await;
    }
    // A confirmed batch survives navigation. Never start a competing batch
    // from another view while the first one is stopping managed servers.
    static CLEANUP: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let guard = CLEANUP
        .try_lock()
        .map_err(|_| ApiError::Conflict("Cleanup already running".into()))?;
    tokio::spawn(async move {
        let _guard = guard;
        run_finished_cleanup(deployment, request).await
    })
    .await
    .map_err(|_| ApiError::Conflict("Cleanup interrupted".into()))?
}

async fn run_finished_cleanup(
    deployment: DeploymentImpl,
    request: CleanupFinishedWorkspacesRequest,
) -> Result<ResponseJson<ApiResponse<CleanupFinishedWorkspacesResponse>>, ApiError> {
    let pool = &deployment.db().pool;
    let candidates =
        IssueWorkspace::list_non_pinned_linked_with_status(pool, request.project_id).await?;
    let targets = request.workspace_ids.as_ref().map(|ids| {
        ids.iter()
            .copied()
            .collect::<std::collections::HashSet<_>>()
    });
    let mut skipped_running_count = 0;
    let mut retained = Vec::new();
    let mut eligible_ids = Vec::new();
    let mut details = Vec::new();
    let mounts = utils::worktree_guard::inspect_mounts().await.ok();

    for row in candidates {
        let w = &row.workspace;
        if targets.as_ref().is_some_and(|ids| !ids.contains(&w.id))
            || w.kind.is_some_and(|k| k.is_no_worktree())
            || !project_config::is_finished_status(&row.status_name, row.status_is_terminal)
        {
            continue;
        }
        let mut pids = Vec::new();
        let mut managed_servers = 0;
        let reason =
            if ExecutionProcess::has_running_non_dev_server_processes_for_workspace(pool, w.id)
                .await?
            {
                skipped_running_count += 1;
                retained.push(format!("{} — active agent or script", w.branch));
                "active"
            } else {
                match cleanup_candidate(
                    &deployment,
                    w,
                    &request,
                    mounts.as_ref(),
                    &mut pids,
                    &mut managed_servers,
                )
                .await
                {
                    Ok(()) => {
                        eligible_ids.push(w.id);
                        if request.dry_run { "ready" } else { "deleted" }
                    }
                    Err(ApiError::Conflict(reason)) => {
                        retained.push(format!("{} — {}", w.branch, reason));
                        if !pids.is_empty() {
                            "external"
                        } else if reason.contains(utils::worktree_guard::PROCESS_SCAN_BUSY) {
                            "scanBusy"
                        } else if reason.contains(utils::worktree_guard::PROCESS_SCAN_TIMEOUT) {
                            "timeout"
                        } else if reason.contains("Docker") {
                            "docker"
                        } else if reason.contains("dependent children") {
                            "changed"
                        } else {
                            "unknown"
                        }
                    }
                    Err(error) => {
                        tracing::warn!(%error, workspace=%w.id, "Cleanup failed");
                        retained.push(format!("{} — cleanup failed", w.branch));
                        "failed"
                    }
                }
            };
        if request.details == Some(true) {
            let holders = holder_labels(&pids).await;
            let reason =
                if reason == "external" && holders.iter().all(|(_, name)| name == "CodeMap MCP") {
                    "codemap"
                } else {
                    reason
                };
            let size_kib = if request.dry_run && reason == "ready" {
                worktree_kib(w.container_ref.as_deref()).await
            } else {
                None
            };
            details.push(CleanupWorkspaceDetail {
                workspace_id: w.id,
                issue_key: row.issue_key,
                branch: w.branch.clone(),
                status: row.status_name,
                reason: reason.into(),
                holders,
                managed_servers,
                size_kib,
            });
        }
    }
    Ok(ResponseJson(ApiResponse::success(
        CleanupFinishedWorkspacesResponse {
            details,
            deleted_count: eligible_ids.len(),
            eligible_ids,
            skipped_running_count,
            skipped_usage_count: retained.len() - skipped_running_count,
            docker_unavailable: mounts.is_none(),
            retained,
        },
    )))
}

#[axum::debug_handler]
pub async fn mark_seen(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    let pool = &deployment.db().pool;
    CodingAgentTurn::mark_seen_by_workspace_id(pool, workspace.id).await?;
    Ok(ResponseJson(ApiResponse::success(())))
}

#[derive(Debug, Serialize)]
pub struct WorkspaceMcpItem {
    pub name: String,
    pub summary: String,
    pub injection_mode: executors::plugins::McpInjectionMode,
    pub selected: bool,
    pub is_project_scoped: bool,
}

fn matches_workspace_board(boards: &[String], board: Option<&str>) -> bool {
    boards.is_empty() || board.is_some_and(|b| boards.iter().any(|item| item == b))
}

#[derive(Debug, Serialize)]
pub struct WorkspaceMcpResponse {
    pub items: Vec<WorkspaceMcpItem>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateWorkspaceMcpRequest {
    pub selected: Vec<String>,
}

#[axum::debug_handler]
pub async fn get_workspace_mcp_servers(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<WorkspaceMcpResponse>>, ApiError> {
    let pool = &deployment.db().pool;
    let selected = Workspace::get_selected_mcp_servers(pool, workspace.id).await?;
    let board = IssueWorkspace::find_issue_and_project_by_workspace(pool, workspace.id)
        .await?
        .map(|(_, project_id)| project_id.to_string());
    let dir = utils::assets::asset_dir();
    let plugins = executors::plugins::read_plugins(&dir).unwrap_or_default();

    let mut items = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    for plugin in plugins {
        if !plugin.enabled {
            continue;
        }
        for entry in plugin.mcp {
            if !entry.enabled
                || entry.name == "hivekanban"
                || !entry.roles.iter().any(|r| r == "crew")
                || !matches_workspace_board(&entry.boards, board.as_deref())
                || !seen.insert(entry.name.clone())
            {
                continue;
            }
            let summary: String = entry
                .instructions
                .as_deref()
                .or(entry.server_instructions.as_deref())
                .unwrap_or("")
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty() && !l.starts_with('#'))
                .unwrap_or("")
                .chars()
                .take(100)
                .collect();
            let is_selected = entry.injection_mode == executors::plugins::McpInjectionMode::Always
                || selected.iter().any(|s| s == &entry.name);
            items.push(WorkspaceMcpItem {
                name: entry.name,
                summary,
                injection_mode: entry.injection_mode,
                selected: is_selected,
                is_project_scoped: !entry.boards.is_empty(),
            });
        }
    }
    Ok(ResponseJson(ApiResponse::success(WorkspaceMcpResponse {
        items,
    })))
}

#[axum::debug_handler]
pub async fn update_workspace_mcp_servers(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Json(req): Json<UpdateWorkspaceMcpRequest>,
) -> Result<ResponseJson<ApiResponse<Vec<String>>>, ApiError> {
    let pool = &deployment.db().pool;
    Workspace::set_selected_mcp_servers(pool, workspace.id, &req.selected).await?;
    let updated = Workspace::get_selected_mcp_servers(pool, workspace.id).await?;
    Ok(ResponseJson(ApiResponse::success(updated)))
}

#[derive(Debug, Serialize)]
pub struct WorkspaceSkillItem {
    pub name: String,
    pub plugin_name: String,
    pub injection_mode: executors::plugins::McpInjectionMode,
    pub selected: bool,
    pub is_project_scoped: bool,
}

#[derive(Debug, Serialize)]
pub struct WorkspaceSkillResponse {
    pub items: Vec<WorkspaceSkillItem>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateWorkspaceSkillsRequest {
    pub selected: Vec<String>,
}

#[axum::debug_handler]
pub async fn get_workspace_skills(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<WorkspaceSkillResponse>>, ApiError> {
    let pool = &deployment.db().pool;
    let selected = Workspace::get_selected_skills(pool, workspace.id).await?;
    let board = IssueWorkspace::find_issue_and_project_by_workspace(pool, workspace.id)
        .await?
        .map(|(_, project_id)| project_id.to_string());
    let dir = utils::assets::asset_dir();
    let plugins = executors::plugins::read_plugins(&dir).unwrap_or_default();

    let mut items = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    for plugin in plugins {
        if !plugin.enabled {
            continue;
        }
        for skill in plugin.skills {
            if !skill.enabled
                || !skill.roles.iter().any(|r| r == "crew")
                || !matches_workspace_board(&skill.boards, board.as_deref())
                || !seen.insert(skill.name.clone())
            {
                continue;
            }
            let is_selected = skill.injection_mode == executors::plugins::McpInjectionMode::Always
                || selected.iter().any(|s| s == &skill.name);
            items.push(WorkspaceSkillItem {
                name: skill.name,
                plugin_name: plugin.name.clone(),
                injection_mode: skill.injection_mode,
                selected: is_selected,
                is_project_scoped: !skill.boards.is_empty(),
            });
        }
    }
    Ok(ResponseJson(ApiResponse::success(WorkspaceSkillResponse {
        items,
    })))
}

#[axum::debug_handler]
pub async fn update_workspace_skills(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Json(req): Json<UpdateWorkspaceSkillsRequest>,
) -> Result<ResponseJson<ApiResponse<Vec<String>>>, ApiError> {
    let pool = &deployment.db().pool;
    Workspace::set_selected_skills(pool, workspace.id, &req.selected).await?;
    let updated = Workspace::get_selected_skills(pool, workspace.id).await?;
    Ok(ResponseJson(ApiResponse::success(updated)))
}

#[derive(Debug, Serialize)]
pub struct WorkspaceLiveTelemetry {
    pub process_id: Uuid,
    pub phase: Option<String>,
    pub profile: Option<String>,
    pub executor: Option<executors::executors::BaseCodingAgent>,
    pub started_at: chrono::DateTime<chrono::Utc>,
    pub context_percent: Option<u32>,
    pub activity: Option<utils::tool_activity::ToolActivity>,
    pub inference: Option<services::services::llm_inspector::Inference>,
    pub build_hints: Option<executors::env::BuildHints>,
}

#[axum::debug_handler]
pub async fn get_live_workspace_telemetry(
    State(deployment): State<DeploymentImpl>,
) -> Result<
    ResponseJson<ApiResponse<std::collections::HashMap<Uuid, WorkspaceLiveTelemetry>>>,
    ApiError,
> {
    let mut live = live_turns(&deployment.db().pool, deployment.llm_inspector()).await?;
    for turn in live.values_mut() {
        if let Some(store) = deployment
            .container()
            .get_msg_store_by_id(&turn.process_id)
            .await
        {
            turn.activity = store.active_tool();
        }
    }
    Ok(ResponseJson(ApiResponse::success(live)))
}

async fn live_turns(
    pool: &sqlx::SqlitePool,
    inspector: &services::services::llm_inspector::LlmInspector,
) -> sqlx::Result<std::collections::HashMap<Uuid, WorkspaceLiveTelemetry>> {
    use db::models::execution_process::ExecutorActionField;
    #[derive(sqlx::FromRow)]
    struct RunningTurn {
        workspace_id: Uuid,
        id: Uuid,
        session_id: Uuid,
        started_at: chrono::DateTime<chrono::Utc>,
        executor_action: sqlx::types::Json<ExecutorActionField>,
    }
    let running = sqlx::query_as::<_, RunningTurn>(
        "SELECT s.workspace_id, ep.id, ep.session_id, ep.started_at, ep.executor_action
         FROM execution_processes ep JOIN sessions s ON s.id=ep.session_id
         WHERE ep.run_reason='codingagent' AND ep.status='running' AND ep.dropped=0
         ORDER BY ep.created_at ASC, ep.rowid ASC",
    )
    .fetch_all(pool)
    .await?;
    let mut out = std::collections::HashMap::new();
    for turn in running {
        let ExecutorActionField::ExecutorAction(action) = turn.executor_action.0 else {
            continue;
        };
        let executor = action.base_executor();
        let config = action.executor_config();
        let profile = config.and_then(|c| c.variant.clone());
        let phase = if action.is_review() {
            Some("review".into())
        } else {
            config.and_then(|c| c.crew_phase.clone())
        };
        let context_percent = inspector
            .get_session_telemetry(turn.session_id)
            .and_then(|b| {
                let win = b.model_context_window?;
                if win == 0 || b.payload_tokens == 0 {
                    return None;
                }
                Some(
                    ((b.payload_tokens as u64 * 100 + (win as u64 / 2)) / (win as u64)).min(100)
                        as u32,
                )
            });
        out.insert(
            turn.workspace_id,
            WorkspaceLiveTelemetry {
                process_id: turn.id,
                phase,
                profile,
                executor,
                started_at: turn.started_at,
                context_percent,
                activity: None,
                inference: inspector.current_inference(turn.id),
                build_hints: inspector
                    .live_launches
                    .get(&turn.id)
                    .and_then(|l| l.build_hints.get().copied()),
            },
        );
    }
    Ok(out)
}

#[tokio::test]
async fn live_turns_reports_latest_active_agent_per_workspace() {
    let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
    sqlx::raw_sql("CREATE TABLE sessions(id BLOB,workspace_id BLOB);
        CREATE TABLE execution_processes(id BLOB,session_id BLOB,started_at TEXT,executor_action TEXT,run_reason TEXT,status TEXT,dropped INTEGER,created_at INTEGER);")
        .execute(&pool).await.unwrap();
    let workspace = Uuid::new_v4();
    let mut active = Uuid::nil();
    for (index, (reason, status, dropped)) in [
        ("codingagent", "running", false),
        ("codingagent", "running", false),
        ("codingagent", "completed", false),
        ("codingagent", "running", true),
        ("devserver", "running", false),
    ]
    .into_iter()
    .enumerate()
    {
        let id = Uuid::new_v4();
        if index == 1 {
            active = id;
        }
        sqlx::query("INSERT INTO sessions VALUES(?,?)")
            .bind(id)
            .bind(workspace)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO execution_processes VALUES(?1,?1,?2,?3,?4,?5,?6,?7)")
            .bind(id).bind(chrono::Utc::now())
            .bind(serde_json::json!({"typ":{"type":"ReviewRequest","executor_config":{"executor":"CLAUDE_CODE","variant":"FAST"},"prompt":"test"}}).to_string())
            .bind(reason).bind(status).bind(dropped).bind(index as i64)
            .execute(&pool).await.unwrap();
    }
    let turns = live_turns(&pool, &Default::default()).await.unwrap();
    assert_eq!(turns.len(), 1);
    let turn = &turns[&workspace];
    assert_eq!(turn.process_id, active);
    assert_eq!(turn.phase.as_deref(), Some("review"));
    assert_eq!(turn.profile.as_deref(), Some("FAST"));
    assert_eq!(
        serde_json::to_value(turn).unwrap()["executor"],
        "CLAUDE_CODE"
    );
}

// Presentation only. Never display command arguments, environment, or full paths.
fn label_processes(pids: &[u32], report: &str) -> Vec<(u32, String)> {
    let mut names = std::collections::HashMap::new();
    let mut codemap = std::collections::HashSet::new();
    for line in report.lines() {
        let mut parts = line.split_whitespace();
        let Some(pid) = parts.next().and_then(|n| n.parse::<u32>().ok()) else {
            continue;
        };
        let Some(parent) = parts.next().and_then(|n| n.parse::<u32>().ok()) else {
            continue;
        };
        let Some(bin) = parts
            .next()
            .and_then(|p| std::path::Path::new(p).file_name())
            .and_then(|s| s.to_str())
        else {
            continue;
        };
        if bin == "npm"
            && parts.next() == Some("exec")
            && parts
                .next()
                .is_some_and(|s| s == "@codemap-ai/mcp" || s.starts_with("@codemap-ai/mcp@"))
        {
            codemap.insert(pid);
        }
        names.insert(pid, (parent, bin));
    }
    pids.iter()
        .map(|&pid| {
            let label = match names.get(&pid) {
                Some((parent, bin))
                    if codemap.contains(&pid) || (*bin == "node" && codemap.contains(parent)) =>
                {
                    "CodeMap MCP".to_owned()
                }
                Some((_, bin)) => bin.chars().take(48).collect(),
                None => String::new(),
            };
            (pid, label)
        })
        .collect()
}

async fn holder_labels(pids: &[u32]) -> Vec<(u32, String)> {
    if pids.is_empty() {
        return Vec::new();
    }
    let ids = pids
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        tokio::process::Command::new("ps")
            .args(["-p", &ids, "-o", "pid=,ppid=,comm="])
            .kill_on_drop(true)
            .output(),
    )
    .await;
    match output {
        Ok(Ok(out)) => label_processes(pids, &String::from_utf8_lossy(&out.stdout)),
        _ => label_processes(pids, ""),
    }
}

async fn worktree_kib(path: Option<&str>) -> Option<u32> {
    let path = std::path::Path::new(path?);
    if !path.is_absolute() || path.is_symlink() {
        return None;
    }
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        tokio::process::Command::new("du")
            .arg("-skx")
            .arg(path)
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8_lossy(&output.stdout)
        .split_whitespace()
        .next()?
        .parse()
        .ok()
}

#[test]
fn cleanup_labels_do_not_expose_arguments_or_mislabel_other_nodes() {
    let report = "23 22 /usr/bin/node\n22 1 npm exec @codemap-ai/mcp@latest\n24 1 /usr/bin/node private\n25 1 /bin/zsh";
    assert_eq!(
        label_processes(&[22, 23, 24, 25, 26], report),
        [
            (22, "CodeMap MCP".into()),
            (23, "CodeMap MCP".into()),
            (24, "node".into()),
            (25, "zsh".into()),
            (26, String::new())
        ]
    );
}
