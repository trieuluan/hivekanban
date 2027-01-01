use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};

use axum::{
    Extension, Json, Router,
    extract::State,
    response::{IntoResponse, Json as ResponseJson},
    routing::{get, post},
};
use db::models::{
    execution_process::ExecutionProcess,
    issue::Issue as DbIssue,
    issue_workspace::IssueWorkspace,
    merge::{Merge, MergeStatus, PrMerge, PullRequestInfo},
    project_status::ProjectStatus as DbProjectStatus,
    repo::{Repo, RepoError},
    workspace::Workspace,
    workspace_repo::WorkspaceRepo,
};
use deployment::Deployment;
use git::{ConflictOp, GitCliError, GitServiceError};
use serde::{Deserialize, Serialize};
use services::services::container::ContainerService;
use ts_rs::TS;
use utils::response::ApiResponse;
use uuid::Uuid;

use super::streams::{DiffStreamQuery, stream_workspace_diff_ws};
use crate::{DeploymentImpl, error::ApiError, middleware::signed_ws::SignedWsUpgrade};

#[derive(Debug, Deserialize, Serialize, TS)]
pub struct RebaseWorkspaceRequest {
    pub repo_id: Uuid,
    pub old_base_branch: Option<String>,
    pub new_base_branch: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, TS)]
pub struct AbortConflictsRequest {
    pub repo_id: Uuid,
}

#[derive(Debug, Deserialize, Serialize, TS)]
pub struct ContinueRebaseRequest {
    pub repo_id: Uuid,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(tag = "type", rename_all = "snake_case")]
pub enum GitOperationError {
    MergeConflicts {
        message: String,
        op: ConflictOp,
        conflicted_files: Vec<String>,
        target_branch: String,
    },
    RebaseInProgress,
}

#[derive(Debug, Deserialize, Serialize, TS)]
pub struct MergeWorkspaceRequest {
    pub repo_id: Uuid,
    #[serde(default)]
    pub await_approval: bool,
}

/// One-click "Merge" from an In Review card: commit leftovers, rebase if
/// behind, squash-merge into the target branch, optionally push it, archive
/// the workspace. Stops before merging on conflicts.
#[derive(Debug, Deserialize, Serialize, TS)]
pub struct ShipWorkspaceRequest {
    /// Push the target branch to its remote after merging.
    #[serde(default)]
    pub push: bool,
    /// Delete non-pinned workspace, its worktree, and its git branch after merging.
    #[serde(default)]
    pub cleanup: bool,
}

#[derive(Debug, Serialize, Deserialize, TS)]
pub struct ShipWorkspaceResponse {
    /// Repos whose changes were merged.
    pub merged_repos: Vec<String>,
    /// Repos that had nothing to merge.
    pub unchanged_repos: Vec<String>,
    /// Whether the target branches were pushed (when asked to).
    pub pushed: bool,
    /// Why pushing failed, if it did. The merge itself stands.
    pub push_error: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, TS)]
pub struct CommitWorkspaceRequest {
    pub repo_id: Uuid,
}

#[derive(Debug, Serialize, Deserialize, TS)]
pub struct CommitWorkspaceResponse {
    /// Whether a new commit was created. `false` means the worktree was clean
    /// (nothing to commit) — not an error.
    pub committed: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum PushTarget {
    #[default]
    Workspace,
    TargetBranch,
}

#[derive(Debug, Deserialize, Serialize, TS)]
pub struct PushWorkspaceRequest {
    pub repo_id: Uuid,
    #[serde(default)]
    pub await_approval: bool,
    #[serde(default)]
    pub target: PushTarget,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(tag = "type", rename_all = "snake_case")]
pub enum PushError {
    ForcePushRequired,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct BranchStatus {
    pub commits_behind: Option<usize>,
    pub commits_ahead: Option<usize>,
    pub has_uncommitted_changes: Option<bool>,
    pub head_oid: Option<String>,
    pub uncommitted_count: Option<usize>,
    pub untracked_count: Option<usize>,
    pub target_branch_name: String,
    pub remote_commits_behind: Option<usize>,
    pub remote_commits_ahead: Option<usize>,
    pub merges: Vec<Merge>,
    pub is_rebase_in_progress: bool,
    pub conflict_op: Option<ConflictOp>,
    pub conflicted_files: Vec<String>,
    pub is_target_remote: bool,
}

#[derive(Debug, Clone, Serialize, TS)]
pub struct RepoBranchStatus {
    pub repo_id: Uuid,
    pub repo_name: String,
    #[serde(flatten)]
    pub status: BranchStatus,
}

#[derive(Deserialize, Debug, TS)]
pub struct ChangeTargetBranchRequest {
    pub repo_id: Uuid,
    pub new_target_branch: String,
}

#[derive(Serialize, Debug, TS)]
pub struct ChangeTargetBranchResponse {
    pub repo_id: Uuid,
    pub new_target_branch: String,
    pub status: (usize, usize),
}

#[derive(Deserialize, Debug, TS)]
pub struct RenameBranchRequest {
    pub new_branch_name: String,
}

#[derive(Serialize, Debug, TS)]
pub struct RenameBranchResponse {
    pub branch: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(tag = "type", rename_all = "snake_case")]
pub enum RenameBranchError {
    EmptyBranchName,
    InvalidBranchNameFormat,
    OpenPullRequest,
    BranchAlreadyExists { repo_name: String },
    RebaseInProgress { repo_name: String },
    RenameFailed { repo_name: String, message: String },
}

pub fn router() -> Router<DeploymentImpl> {
    Router::new()
        .route("/status", get(get_workspace_branch_status))
        .route("/diff/ws", get(stream_diff_ws))
        .route("/merge", post(merge_workspace))
        .route("/ship", post(ship_workspace))
        .route("/commit", post(commit_workspace))
        .route("/push", post(push_workspace_branch))
        .route("/push/force", post(force_push_workspace_branch))
        .route("/rebase", post(rebase_workspace))
        .route("/rebase/continue", post(continue_workspace_rebase))
        .route("/conflicts/abort", post(abort_workspace_conflicts))
        .route("/target-branch", axum::routing::put(change_target_branch))
        .route("/branch", axum::routing::put(rename_branch))
}

async fn resolve_hivekanban_identifier(
    _deployment: &DeploymentImpl,
    local_workspace_id: Uuid,
) -> String {
    local_workspace_id.to_string()
}

#[axum::debug_handler]
pub async fn stream_diff_ws(
    ws: SignedWsUpgrade,
    query: axum::extract::Query<DiffStreamQuery>,
    workspace: Extension<Workspace>,
    deployment: State<DeploymentImpl>,
) -> impl IntoResponse {
    stream_workspace_diff_ws(ws, query, workspace, deployment).await
}

/// HIVE-85: a linked board issue must carry a `revision`-scoped approval
/// whose SHA matches the current workspace head before merge/push is allowed.
/// Synchronous `ensure_revision_approval` validates existing approval state when
/// `await_approval == false`; interactive confirmation requests from MCP go
/// through `/api/git-confirmations/request` (`PendingGitConfirmation`).
pub(crate) async fn ensure_revision_approval(
    deployment: &DeploymentImpl,
    workspace_id: Uuid,
    head_oid: Option<&str>,
    action: &str,
    destination: &str,
    await_approval: bool,
) -> Result<(), ApiError> {
    let Some((issue_id, _)) =
        IssueWorkspace::find_issue_and_project_by_workspace(&deployment.db().pool, workspace_id)
            .await?
    else {
        return Err(ApiError::BadRequest(
            "merge/push requires a linked issue".into(),
        ));
    };
    let Some(issue) = DbIssue::find_by_id(&deployment.db().pool, issue_id).await? else {
        return Err(ApiError::BadRequest("linked issue not found".into()));
    };

    let requires_explicit_push_approval = await_approval && matches!(action, "push" | "push_force");
    if requires_explicit_push_approval
        || validate_issue_revision_approval(&issue, head_oid).is_err()
    {
        if !await_approval {
            return validate_issue_revision_approval(&issue, head_oid);
        }
        return Err(ApiError::BadRequest(
            "Use /api/git-confirmations/request for asynchronous owner confirmation".into(),
        ));
    }

    let approved = issue.approval_revision.as_deref().unwrap_or("unborn");
    tracing::info!(
        action = action,
        destination = destination,
        workspace_id = %workspace_id,
        issue_id = %issue.id,
        issue_number = issue.issue_number,
        owner = issue.approval_owner.as_deref().unwrap_or("unknown"),
        approved_at = ?issue.approval_at,
        approved_revision = approved,
        head = head_oid.unwrap_or("unborn"),
        "merge/push authorized by owner revision approval"
    );
    Ok(())
}

pub(crate) fn validate_issue_revision_approval(
    issue: &DbIssue,
    head_oid: Option<&str>,
) -> Result<(), ApiError> {
    if issue
        .extension_metadata
        .get("hivekanban_approval_proposal")
        .is_some()
    {
        return Err(ApiError::BadRequest(
            "revision proposal requires confirmation".into(),
        ));
    }
    validate_revision_approval(
        issue.approval_scope.as_deref(),
        issue.approval_revision.as_deref(),
        head_oid,
    )
}

fn validate_revision_approval(
    scope: Option<&str>,
    revision: Option<&str>,
    head_oid: Option<&str>,
) -> Result<(), ApiError> {
    if scope != Some("revision") {
        return Err(ApiError::BadRequest(
            "merge/push requires a revision-scoped approval".into(),
        ));
    }
    let Some(approved) = revision else {
        return Err(ApiError::BadRequest(
            "revision-scoped approval is missing a revision SHA".into(),
        ));
    };
    if !revision_approval_matches(scope, Some(approved), head_oid) {
        return Err(ApiError::BadRequest(format!(
            "revision approval does not match workspace head (approved {approved}, head {})",
            head_oid.unwrap_or("unborn")
        )));
    }
    Ok(())
}

fn revision_approval_matches(
    scope: Option<&str>,
    revision: Option<&str>,
    head_oid: Option<&str>,
) -> bool {
    scope == Some("revision") && revision.is_some() && revision == head_oid
}

pub(crate) async fn validate_no_open_sub_issues_for_issue(
    pool: &sqlx::SqlitePool,
    issue_id: Uuid,
) -> Result<(), ApiError> {
    let Some(issue) = DbIssue::find_by_id(pool, issue_id).await? else {
        return Ok(());
    };
    let rows: Vec<(String, String, bool)> = sqlx::query_as(
        "SELECT i.simple_id, ps.name, ps.is_terminal
         FROM issues i
         JOIN project_statuses ps ON ps.id = i.status_id
         WHERE i.parent_issue_id = ?
         ORDER BY i.issue_number ASC",
    )
    .bind(issue_id)
    .fetch_all(pool)
    .await?;

    let open: Vec<String> = rows
        .into_iter()
        .filter(|(_, status_name, is_terminal)| {
            !services::services::project_config::is_finished_status(status_name, *is_terminal)
        })
        .map(|(simple_id, status_name, _)| format!("{simple_id} ({status_name})"))
        .collect();

    if open.is_empty() {
        return Ok(());
    }

    Err(ApiError::BadRequest(format!(
        "Không thể merge/ship {} khi vẫn còn issue con chưa hoàn tất: {}. Hãy hoàn tất, gộp hoặc huỷ các issue con trước.",
        issue.simple_id,
        open.join(", ")
    )))
}

async fn validate_no_open_sub_issues_for_workspace(
    pool: &sqlx::SqlitePool,
    workspace_id: Uuid,
) -> Result<(), ApiError> {
    if let Some((issue_id, _)) =
        IssueWorkspace::find_issue_and_project_by_workspace(pool, workspace_id).await?
    {
        validate_no_open_sub_issues_for_issue(pool, issue_id).await?;
    }
    Ok(())
}

async fn find_active_workspace_owner_for_branch(
    pool: &sqlx::SqlitePool,
    exclude_workspace_id: Uuid,
    repo_id: Uuid,
    branch_name: &str,
) -> Result<Option<(Workspace, String)>, ApiError> {
    if db::models::repo::is_direct_branch(branch_name) || branch_name.trim().is_empty() {
        return Ok(None);
    }
    let Some(target_ws) = sqlx::query_as::<_, Workspace>(
        r#"SELECT w.*
           FROM workspaces w
           JOIN workspace_repos wr ON wr.workspace_id = w.id
           WHERE w.archived = 0
             AND w.id != ?1
             AND wr.repo_id = ?2
             AND w.branch = ?3
           ORDER BY w.created_at DESC
           LIMIT 1"#,
    )
    .bind(exclude_workspace_id)
    .bind(repo_id)
    .bind(branch_name)
    .fetch_optional(pool)
    .await?
    else {
        return Ok(None);
    };

    let issue_key: Option<String> = sqlx::query_scalar(
        "SELECT i.simple_id
         FROM issue_workspaces iw
         JOIN issues i ON i.id = iw.issue_id
         WHERE iw.workspace_id = ?
         LIMIT 1",
    )
    .bind(target_ws.id)
    .fetch_optional(pool)
    .await?;

    let label = issue_key.unwrap_or_else(|| {
        target_ws
            .name
            .clone()
            .unwrap_or_else(|| target_ws.branch.clone())
    });
    Ok(Some((target_ws, label)))
}

async fn validate_target_workspace_ready_for_merge(
    deployment: &DeploymentImpl,
    current_workspace_id: Uuid,
    repo: &Repo,
    target_branch: &str,
) -> Result<(), ApiError> {
    let pool = &deployment.db().pool;
    let Some((target_ws, label)) =
        find_active_workspace_owner_for_branch(pool, current_workspace_id, repo.id, target_branch)
            .await?
    else {
        return Ok(());
    };

    if ExecutionProcess::find_latest_running_coding_agent_for_workspace(pool, target_ws.id)
        .await?
        .is_some()
    {
        return Err(ApiError::BadRequest(format!(
            "Workspace của thẻ đích {label} đang có agent chạy; hãy chờ hoàn tất hoặc dừng agent trước khi gộp nhánh con vào."
        )));
    }

    if let Some(container_ref) = target_ws.container_ref.as_deref() {
        let wt_path = Path::new(container_ref).join(&repo.name);
        if wt_path.exists()
            && let Ok((tracked_uncommitted, _)) =
                deployment.git().get_worktree_change_counts(&wt_path)
            && tracked_uncommitted > 0
        {
            return Err(ApiError::BadRequest(format!(
                "Workspace của thẻ đích {label} đang có thay đổi chưa commit; hãy commit hoặc dọn sạch trên workspace cha trước khi gộp nhánh con."
            )));
        }
    }

    Ok(())
}

async fn validate_not_pushing_internal_parent_branch(
    pool: &sqlx::SqlitePool,
    current_workspace_id: Uuid,
    repo: &Repo,
    branch_name: &str,
) -> Result<(), ApiError> {
    if repo.default_target_branch.as_deref() == Some(branch_name)
        || matches!(branch_name.trim(), "main" | "master" | "develop" | "trunk")
    {
        return Ok(());
    }
    if let Some((_, owner_label)) =
        find_active_workspace_owner_for_branch(pool, current_workspace_id, repo.id, branch_name)
            .await?
    {
        return Err(ApiError::BadRequest(format!(
            "Đích `{branch_name}` là nhánh workspace nội bộ của {owner_label}, không phải nhánh gốc. Hãy gộp nội bộ (push=false) và chỉ push khi Ship thẻ cha về nhánh gốc."
        )));
    }
    Ok(())
}

pub(crate) struct MergeWorkspacePreflight {
    pub workspace_repo: WorkspaceRepo,
    pub repo: Repo,
    pub worktree_path: PathBuf,
    pub head_oid: Option<String>,
}

pub(crate) async fn preflight_merge_workspace(
    deployment: &DeploymentImpl,
    workspace: &Workspace,
    repo_id: Uuid,
) -> Result<MergeWorkspacePreflight, ApiError> {
    let pool = &deployment.db().pool;
    super::origin::guard(pool, workspace.id).await?;

    validate_no_open_sub_issues_for_workspace(pool, workspace.id).await?;

    let workspace_repo = WorkspaceRepo::find_by_workspace_and_repo_id(pool, workspace.id, repo_id)
        .await?
        .ok_or(RepoError::NotFound)?;

    let repo = Repo::find_by_id(pool, workspace_repo.repo_id)
        .await?
        .ok_or(RepoError::NotFound)?;

    validate_target_workspace_ready_for_merge(
        deployment,
        workspace.id,
        &repo,
        &workspace_repo.target_branch,
    )
    .await?;

    let merges = Merge::find_by_workspace_and_repo_id(pool, workspace.id, repo_id).await?;
    let has_open_pr = merges
        .iter()
        .any(|m| matches!(m, Merge::Pr(pr) if matches!(pr.pr_info.status, MergeStatus::Open)));
    if has_open_pr {
        return Err(ApiError::BadRequest(
            "Cannot merge directly when a pull request is open for this repository.".to_string(),
        ));
    }

    let is_target_remote = deployment
        .git()
        .is_remote_branch(&repo.path, &workspace_repo.target_branch)?;
    if is_target_remote {
        return Err(ApiError::BadRequest(
            "Cannot merge directly into a remote branch. Please create a pull request instead."
                .to_string(),
        ));
    }

    let container_ref = deployment
        .container()
        .ensure_container_exists(workspace)
        .await?;
    let worktree_path = Path::new(&container_ref).join(&repo.name);
    let head_oid = deployment
        .git()
        .get_head_info(&worktree_path)
        .ok()
        .map(|h| h.oid);

    Ok(MergeWorkspacePreflight {
        workspace_repo,
        repo,
        worktree_path,
        head_oid,
    })
}

pub(crate) async fn execute_merge_workspace_authorized(
    deployment: &DeploymentImpl,
    workspace: &Workspace,
    preflight: &MergeWorkspacePreflight,
) -> Result<(), ApiError> {
    let pool = &deployment.db().pool;
    let workspace_label = workspace.name.as_deref().unwrap_or(&workspace.branch);
    let vk_id = resolve_hivekanban_identifier(deployment, workspace.id).await;
    let commit_message = format!("{} (hivekanban {})", workspace_label, vk_id);

    deployment
        .git()
        .commit(&preflight.worktree_path, &commit_message)?;

    let target = &preflight.workspace_repo.target_branch;
    let (_, behind) =
        deployment
            .git()
            .get_branch_status(&preflight.repo.path, &workspace.branch, target)?;
    if behind > 0
        && let Err(e) = deployment.git().rebase_branch(
            &preflight.repo.path,
            &preflight.worktree_path,
            target,
            target,
            &workspace.branch,
        )
    {
        return match e {
            GitServiceError::MergeConflicts {
                message,
                conflicted_files,
            } => Err(ApiError::BadRequest(format!(
                "Conflict khi tự động rebase lên `{target}` ({}): {message}",
                conflicted_files.join(", ")
            ))),
            GitServiceError::RebaseInProgress => Err(ApiError::BadRequest(
                "Đang có rebase chưa xử lý trong workspace trước khi merge.".to_string(),
            )),
            other => Err(ApiError::GitService(other)),
        };
    }

    let merge_commit_id = deployment.git().merge_changes(
        &preflight.repo.path,
        &preflight.worktree_path,
        &workspace.branch,
        target,
        &commit_message,
    )?;

    Merge::create_direct(
        pool,
        workspace.id,
        preflight.workspace_repo.repo_id,
        &preflight.workspace_repo.target_branch,
        &merge_commit_id,
    )
    .await?;

    if !workspace.pinned
        && let Err(e) = deployment.container().archive_workspace(workspace.id).await
    {
        tracing::error!("Failed to archive workspace {}: {}", workspace.id, e);
    }

    deployment
        .container()
        .force_clean_workspace_nested_worktrees(workspace.id)
        .await;

    Ok(())
}

#[axum::debug_handler]
pub async fn merge_workspace(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Json(request): Json<MergeWorkspaceRequest>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    let preflight = preflight_merge_workspace(&deployment, &workspace, request.repo_id).await?;
    ensure_revision_approval(
        &deployment,
        workspace.id,
        preflight.head_oid.as_deref(),
        "merge",
        &preflight.workspace_repo.target_branch,
        request.await_approval,
    )
    .await?;

    execute_merge_workspace_authorized(&deployment, &workspace, &preflight).await?;
    Ok(ResponseJson(ApiResponse::success(())))
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ShipChainMode {
    #[default]
    ToRoot,
    ToParent,
}

#[derive(Debug, Deserialize, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ShipIssueWorkspacesRequest {
    #[serde(default)]
    pub workspace_ids: Vec<Uuid>,
    #[serde(default)]
    pub mode: ShipChainMode,
    #[serde(default)]
    pub push: bool,
    #[serde(default)]
    pub archive_unselected: bool,
    #[serde(default)]
    pub await_approval: bool,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ShipFailure {
    pub workspace_id: Uuid,
    pub target_branch: String,
    pub op: ConflictOp,
    pub conflicted_files: Vec<String>,
    pub message: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ShipIssueWorkspacesResponse {
    pub succeeded_workspace_ids: Vec<Uuid>,
    pub merged_to_root: bool,
    pub pushed: bool,
    pub push_error: Option<String>,
    pub failed_at: Option<ShipFailure>,
}

/// Build an ordered list of `(workspace_id, target_branch, is_root_merge)` steps
/// for `ship_issue_workspaces`, merging deeper descendants into their parents first
/// and deduping shared ancestors so each edge is merged at most once.
pub fn plan_ship_steps(
    lineage: &[super::lineage::WorkspaceLineageNode],
    selected_tips: &[Uuid],
    mode: ShipChainMode,
) -> Vec<(Uuid, String, bool)> {
    use std::collections::{HashMap, HashSet};
    let by_id: HashMap<Uuid, &super::lineage::WorkspaceLineageNode> =
        lineage.iter().map(|n| (n.workspace_id, n)).collect();
    let mut seen_edges: HashSet<(Uuid, String)> = HashSet::new();
    let mut steps = Vec::new();

    if mode == ShipChainMode::ToParent {
        for &tip_id in selected_tips {
            if let Some(node) = by_id.get(&tip_id)
                && let Some(target) = node.target_branch.clone()
            {
                let is_root = node.parent_workspace_id.is_none();
                if seen_edges.insert((tip_id, target.clone())) {
                    steps.push((tip_id, target, is_root));
                }
            }
        }
        return steps;
    }

    // Collect all nodes along chains from selected_tips up to root, then process
    // from deepest depth down to 0 so child->parent merges happen before parent->root.
    let mut active_nodes: HashSet<Uuid> = HashSet::new();
    for &tip_id in selected_tips {
        let mut cur = Some(tip_id);
        while let Some(id) = cur {
            if !active_nodes.insert(id) {
                break;
            }
            cur = by_id.get(&id).and_then(|n| n.parent_workspace_id);
        }
    }

    let mut ordered: Vec<&super::lineage::WorkspaceLineageNode> = active_nodes
        .into_iter()
        .filter_map(|id| by_id.get(&id).copied())
        .collect();
    ordered.sort_by(|a, b| {
        b.depth
            .cmp(&a.depth)
            .then_with(|| a.workspace_id.cmp(&b.workspace_id))
    });

    for node in ordered {
        let target = node
            .parent_workspace_id
            .and_then(|pid| by_id.get(&pid).map(|p| p.branch.clone()))
            .or_else(|| node.target_branch.clone());
        if let Some(target) = target {
            let is_root = node.parent_workspace_id.is_none();
            if seen_edges.insert((node.workspace_id, target.clone())) {
                steps.push((node.workspace_id, target, is_root));
            }
        }
    }
    steps
}

fn ship_target<'a>(root: bool, parent_branch: &'a str, repo_target: &'a str) -> &'a str {
    if root { repo_target } else { parent_branch }
}

pub(crate) struct ShipIssuePreflight {
    pub lineage: Vec<super::lineage::WorkspaceLineageNode>,
    pub selected_tips: Vec<Uuid>,
    pub primary_ws: Workspace,
    pub primary_head_oid: Option<String>,
    pub root_label: String,
    pub chain_label: String,
}

pub(crate) async fn preflight_ship_issue(
    deployment: &DeploymentImpl,
    issue_id: Uuid,
    request: &ShipIssueWorkspacesRequest,
) -> Result<ShipIssuePreflight, ApiError> {
    let pool = &deployment.db().pool;
    let git = deployment.git();
    validate_no_open_sub_issues_for_issue(pool, issue_id).await?;
    let lineage = super::lineage::load_issue_lineage(pool, issue_id).await?;
    for node in &lineage {
        super::origin::guard(pool, node.workspace_id).await?;
    }
    if lineage.is_empty() {
        return Err(ApiError::BadRequest(
            "Issue has no active linked workspaces".into(),
        ));
    }

    let selected_tips: Vec<Uuid> = if request.workspace_ids.is_empty() {
        let tips: Vec<Uuid> = lineage
            .iter()
            .filter(|n| n.is_leaf_tip)
            .map(|n| n.workspace_id)
            .collect();
        if tips.len() == 1 {
            tips
        } else {
            return Err(ApiError::BadRequest(
                "Issue has multiple independent workspace branches; specify workspace_ids to ship."
                    .into(),
            ));
        }
    } else {
        for id in &request.workspace_ids {
            if !lineage.iter().any(|n| n.workspace_id == *id) {
                return Err(ApiError::BadRequest(format!(
                    "Workspace {id} is not an active workspace on issue {issue_id}"
                )));
            }
        }
        request.workspace_ids.clone()
    };

    let primary_tip_id = selected_tips[0];
    let primary_ws = Workspace::find_by_id(pool, primary_tip_id)
        .await?
        .ok_or_else(|| ApiError::NotFound("Workspace not found".into()))?;
    let primary_container = deployment
        .container()
        .ensure_container_exists(&primary_ws)
        .await?;
    let primary_repos = WorkspaceRepo::find_by_workspace_id(pool, primary_ws.id).await?;
    let primary_head_oid = if let Some(first_wr) = primary_repos.first()
        && let Ok(Some(repo)) = Repo::find_by_id(pool, first_wr.repo_id).await
    {
        let wt_path = Path::new(&primary_container).join(&repo.name);
        git.get_head_info(&wt_path).ok().map(|h| h.oid)
    } else {
        None
    };

    let primary_node = lineage.iter().find(|n| n.workspace_id == primary_tip_id);
    // Validate all destinations before committing or merging the first repo.
    // The lineage has only one representative branch per workspace.
    let mut destinations = Vec::new();
    for (ws_id, chain_target, root) in plan_ship_steps(&lineage, &selected_tips, request.mode) {
        for wr in WorkspaceRepo::find_by_workspace_id(pool, ws_id).await? {
            let repo = Repo::find_by_id(pool, wr.repo_id)
                .await?
                .ok_or(RepoError::NotFound)?;
            let target = ship_target(root, &chain_target, &wr.target_branch);
            if git.is_remote_branch(&repo.path, target)? {
                return Err(ApiError::BadRequest(format!(
                    "{}: select a local tracking branch for '{target}'",
                    repo.name
                )));
            }
            if request.push && (root || request.mode == ShipChainMode::ToParent) {
                validate_not_pushing_internal_parent_branch(pool, ws_id, &repo, target).await?;
            }
            if root || request.mode == ShipChainMode::ToParent {
                destinations.push((repo.name, target.to_owned()));
            }
        }
    }
    destinations.sort();
    destinations.dedup();
    let root_label = match destinations.first() {
        None => return Err(ApiError::BadRequest("No merge destination".into())),
        Some((_, branch)) if destinations.iter().all(|(_, b)| b == branch) => branch.clone(),
        _ => destinations
            .iter()
            .map(|(repo, branch)| format!("{repo} → {branch}"))
            .collect::<Vec<_>>()
            .join(", "),
    };
    let chain_label = if selected_tips.len() > 1 {
        format!("{} nhánh", selected_tips.len())
    } else if primary_node.is_some_and(|n| n.depth > 0) {
        let mut chain_indices = Vec::new();
        let mut cur = Some(primary_tip_id);
        while let Some(id) = cur {
            if let Some(pos) = lineage.iter().position(|n| n.workspace_id == id) {
                chain_indices.push(format!("#{}", pos + 1));
                cur = lineage[pos].parent_workspace_id;
            } else {
                break;
            }
        }
        chain_indices.join(" → ")
    } else {
        primary_ws.branch.clone()
    };

    Ok(ShipIssuePreflight {
        lineage,
        selected_tips,
        primary_ws,
        primary_head_oid,
        root_label,
        chain_label,
    })
}

pub(crate) async fn execute_ship_issue_authorized(
    deployment: &DeploymentImpl,
    preflight: &ShipIssuePreflight,
    request: &ShipIssueWorkspacesRequest,
) -> Result<ApiResponse<ShipIssueWorkspacesResponse, GitOperationError>, ApiError> {
    let pool = &deployment.db().pool;
    let git = deployment.git();
    let steps = plan_ship_steps(&preflight.lineage, &preflight.selected_tips, request.mode);
    let mut succeeded_workspace_ids = Vec::new();
    let mut to_push: Vec<(PathBuf, String)> = Vec::new();
    let mut merged_to_root = false;

    for (ws_id, chain_target, is_root_merge) in steps {
        let workspace = Workspace::find_by_id(pool, ws_id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Workspace not found".into()))?;
        let container_ref = deployment
            .container()
            .ensure_container_exists(&workspace)
            .await?;
        let workspace_path = Path::new(&container_ref);
        let workspace_label = workspace.name.as_deref().unwrap_or(&workspace.branch);
        let vk_id = resolve_hivekanban_identifier(deployment, workspace.id).await;
        let commit_message = format!("{} (hivekanban {})", workspace_label, vk_id);

        for workspace_repo in WorkspaceRepo::find_by_workspace_id(pool, workspace.id).await? {
            let repo = Repo::find_by_id(pool, workspace_repo.repo_id)
                .await?
                .ok_or(RepoError::NotFound)?;
            // The lineage only carries one representative target. The parent
            // workspace branch is shared, but each root repo has its own base.
            let target =
                ship_target(is_root_merge, &chain_target, &workspace_repo.target_branch).to_owned();
            if git.is_remote_branch(&repo.path, &target)? {
                return Err(ApiError::BadRequest(format!(
                    "{}: the target '{target}' is a remote branch; create a pull request instead.",
                    repo.name
                )));
            }
            if request.push && is_root_merge {
                validate_not_pushing_internal_parent_branch(pool, workspace.id, &repo, &target)
                    .await?;
            }
            validate_target_workspace_ready_for_merge(deployment, workspace.id, &repo, &target)
                .await?;
            let worktree_path = workspace_path.join(&repo.name);
            git.commit(&worktree_path, &commit_message)?;

            let (_, behind) = git.get_branch_status(&repo.path, &workspace.branch, &target)?;
            if behind > 0
                && let Err(e) = git.rebase_branch(
                    &repo.path,
                    &worktree_path,
                    &target,
                    &target,
                    &workspace.branch,
                )
            {
                let failure = match e {
                    GitServiceError::MergeConflicts {
                        message,
                        conflicted_files,
                    } => ShipFailure {
                        workspace_id: ws_id,
                        target_branch: target.clone(),
                        op: ConflictOp::Rebase,
                        conflicted_files,
                        message,
                    },
                    GitServiceError::RebaseInProgress => ShipFailure {
                        workspace_id: ws_id,
                        target_branch: target.clone(),
                        op: ConflictOp::Rebase,
                        conflicted_files: Vec::new(),
                        message: "Rebase already in progress".to_string(),
                    },
                    other => return Err(ApiError::GitService(other)),
                };
                return Ok(ApiResponse::success(ShipIssueWorkspacesResponse {
                    succeeded_workspace_ids,
                    merged_to_root,
                    pushed: false,
                    push_error: None,
                    failed_at: Some(failure),
                }));
            }

            let (ahead, _) = git.get_branch_status(&repo.path, &workspace.branch, &target)?;
            if ahead > 0 {
                let merge_commit_id = git.merge_changes(
                    &repo.path,
                    &worktree_path,
                    &workspace.branch,
                    &target,
                    &commit_message,
                )?;
                if is_root_merge {
                    Merge::create_direct(pool, workspace.id, repo.id, &target, &merge_commit_id)
                        .await?;
                    merged_to_root = true;
                    to_push.push((repo.path.clone(), target.clone()));
                }
            }
        }
        succeeded_workspace_ids.push(ws_id);
    }

    let mut pushed = false;
    let mut push_error = None;
    if request.push && !to_push.is_empty() {
        pushed = true;
        for (repo_path, target) in to_push {
            if let Err(e) = git.push_to_remote(&repo_path, &target, false) {
                pushed = false;
                push_error = Some(e.to_string());
                break;
            }
        }
    }

    if request.archive_unselected {
        let selected_set: std::collections::HashSet<Uuid> =
            succeeded_workspace_ids.iter().copied().collect();
        for node in preflight.lineage.iter().rev() {
            if !selected_set.contains(&node.workspace_id) {
                let _ = Workspace::update(pool, node.workspace_id, Some(true), None, None).await;
            }
        }
    }

    for ws_id in &succeeded_workspace_ids {
        deployment
            .container()
            .force_clean_workspace_nested_worktrees(*ws_id)
            .await;
    }

    Ok(ApiResponse::success(ShipIssueWorkspacesResponse {
        succeeded_workspace_ids,
        merged_to_root,
        pushed,
        push_error,
        failed_at: None,
    }))
}

pub async fn ship_issue_workspaces(
    deployment: &DeploymentImpl,
    issue_id: Uuid,
    request: ShipIssueWorkspacesRequest,
) -> Result<ApiResponse<ShipIssueWorkspacesResponse, GitOperationError>, ApiError> {
    let preflight = preflight_ship_issue(deployment, issue_id, &request).await?;
    ensure_revision_approval(
        deployment,
        preflight.primary_ws.id,
        preflight.primary_head_oid.as_deref(),
        "merge",
        &preflight.root_label,
        request.await_approval,
    )
    .await?;

    execute_ship_issue_authorized(deployment, &preflight, &request).await
}

#[derive(Debug, Deserialize, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MergeReadySubIssuesRequest {
    #[serde(default)]
    pub approve_owner: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MergeReadySubIssuesResponse {
    pub merged_issue_ids: Vec<Uuid>,
    pub merged_workspace_ids: Vec<Uuid>,
    pub failed_at: Option<ShipFailure>,
}

pub async fn merge_ready_sub_issues(
    deployment: &DeploymentImpl,
    parent_issue_id: Uuid,
    request: MergeReadySubIssuesRequest,
) -> Result<ApiResponse<MergeReadySubIssuesResponse, GitOperationError>, ApiError> {
    let pool = &deployment.db().pool;
    let git = deployment.git();
    let Some(parent_issue) = DbIssue::find_by_id(pool, parent_issue_id).await? else {
        return Err(ApiError::NotFound("Parent issue not found".into()));
    };

    let parent_lineage = super::lineage::load_issue_lineage(pool, parent_issue_id).await?;
    let parent_branches: HashSet<String> = parent_lineage
        .into_iter()
        .map(|n| n.branch)
        .filter(|b| !db::models::repo::is_direct_branch(b))
        .collect();
    if parent_branches.is_empty() {
        return Err(ApiError::BadRequest(format!(
            "{} chưa có nhánh workspace hoạt động để gộp các issue con.",
            parent_issue.simple_id
        )));
    }

    let statuses = DbProjectStatus::list_by_project(pool, parent_issue.project_id).await?;
    let status_by_id: HashMap<Uuid, &DbProjectStatus> =
        statuses.iter().map(|s| (s.id, s)).collect();
    let done_status_id = statuses
        .iter()
        .find(|s| {
            services::services::project_config::is_finished_status(&s.name, s.is_terminal)
                && !services::services::project_config::is_cancelled_status_name(&s.name)
        })
        .map(|s| s.id);

    let sub_issue_ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM issues
         WHERE parent_issue_id = ?
         ORDER BY COALESCE(parent_issue_sort_order, 1e18) ASC, issue_number ASC",
    )
    .bind(parent_issue_id)
    .fetch_all(pool)
    .await?;
    let mut sub_issues = Vec::with_capacity(sub_issue_ids.len());
    for id in sub_issue_ids {
        if let Some(child) = DbIssue::find_by_id(pool, id).await? {
            sub_issues.push(child);
        }
    }

    let mut ready_children: Vec<(DbIssue, ShipIssuePreflight)> = Vec::new();
    for child in sub_issues {
        let is_finished = status_by_id.get(&child.status_id).is_some_and(|s| {
            services::services::project_config::is_finished_status(&s.name, s.is_terminal)
        });
        if is_finished {
            continue;
        }
        let is_review = status_by_id
            .get(&child.status_id)
            .is_some_and(|s| crate::routes::local_kanban::is_review_status_name(&s.name));
        if !is_review {
            let st_name = status_by_id
                .get(&child.status_id)
                .map(|s| s.name.as_str())
                .unwrap_or("Open");
            return Err(ApiError::BadRequest(format!(
                "Issue con {} đang ở trạng thái '{}' chưa sẵn sàng gộp vào {}.",
                child.simple_id, st_name, parent_issue.simple_id
            )));
        }

        let ship_req = ShipIssueWorkspacesRequest {
            workspace_ids: Vec::new(),
            mode: ShipChainMode::ToRoot,
            push: false,
            archive_unselected: false,
            await_approval: false,
        };
        let preflight = preflight_ship_issue(deployment, child.id, &ship_req).await?;
        let targets_parent = preflight.lineage.iter().any(|n| {
            n.target_branch
                .as_deref()
                .is_some_and(|tb| parent_branches.contains(tb))
        });
        if !targets_parent {
            return Err(ApiError::BadRequest(format!(
                "Issue con {} không trỏ vào nhánh workspace của {} (đang trỏ '{}').",
                child.simple_id, parent_issue.simple_id, preflight.root_label
            )));
        }

        if let Some(owner) = request
            .approve_owner
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if validate_issue_revision_approval(&child, preflight.primary_head_oid.as_deref())
                .is_err()
            {
                let Some(head) = preflight.primary_head_oid.as_deref() else {
                    return Err(ApiError::BadRequest(format!(
                        "Không lấy được HEAD SHA cho issue con {}.",
                        child.simple_id
                    )));
                };
                DbIssue::set_approval(pool, child.id, owner, Some(head), "revision").await?;
            }
        } else {
            validate_issue_revision_approval(&child, preflight.primary_head_oid.as_deref())?;
        }

        ready_children.push((child, preflight));
    }

    let mut merged_issue_ids = Vec::new();
    let mut merged_workspace_ids = Vec::new();
    let ship_req = ShipIssueWorkspacesRequest {
        workspace_ids: Vec::new(),
        mode: ShipChainMode::ToRoot,
        push: false,
        archive_unselected: false,
        await_approval: false,
    };

    for (child, preflight) in ready_children {
        // Re-check target worktree idle/clean before each merge step.
        let container_ref = deployment
            .container()
            .ensure_container_exists(&preflight.primary_ws)
            .await?;
        let worktree_path = Path::new(&container_ref);
        for wr in WorkspaceRepo::find_by_workspace_id(pool, preflight.primary_ws.id).await? {
            if let Some(repo) = Repo::find_by_id(pool, wr.repo_id).await? {
                validate_target_workspace_ready_for_merge(
                    deployment,
                    preflight.primary_ws.id,
                    &repo,
                    &wr.target_branch,
                )
                .await?;
                let _ = git.get_head_info(&worktree_path.join(&repo.name));
            }
        }

        let res = execute_ship_issue_authorized(deployment, &preflight, &ship_req).await?;
        if !res.is_success() {
            let msg = res
                .message()
                .map(ToString::to_string)
                .unwrap_or_else(|| format!("Không thể gộp {}", child.simple_id));
            return Err(ApiError::BadRequest(msg));
        }
        let Some(data) = res.into_data() else {
            continue;
        };
        if let Some(failure) = data.failed_at {
            return Ok(ApiResponse::success(MergeReadySubIssuesResponse {
                merged_issue_ids,
                merged_workspace_ids,
                failed_at: Some(failure),
            }));
        }

        for ws_id in &data.succeeded_workspace_ids {
            if let Ok(Some(ws)) = Workspace::find_by_id(pool, *ws_id).await
                && !ws.pinned
            {
                let _ = deployment.container().archive_workspace(ws.id).await;
            }
        }

        if let Some(done_id) = done_status_id {
            let patch = api_types::UpdateIssueRequest {
                status_id: Some(done_id),
                title: None,
                description: None,
                priority: None,
                start_date: None,
                target_date: None,
                completed_at: None,
                sort_order: None,
                parent_issue_id: None,
                parent_issue_sort_order: None,
                extension_metadata: None,
            };
            let _ = crate::routes::local_kanban::update_issue_record(pool, child.id, patch).await?;
        }

        merged_issue_ids.push(child.id);
        merged_workspace_ids.extend(data.succeeded_workspace_ids);
    }

    Ok(ApiResponse::success(MergeReadySubIssuesResponse {
        merged_issue_ids,
        merged_workspace_ids,
        failed_at: None,
    }))
}

pub async fn ship_workspace(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Json(request): Json<ShipWorkspaceRequest>,
) -> Result<ResponseJson<ApiResponse<ShipWorkspaceResponse, GitOperationError>>, ApiError> {
    let pool = &deployment.db().pool;
    super::origin::guard(pool, workspace.id).await?;
    let git = deployment.git();
    validate_no_open_sub_issues_for_workspace(pool, workspace.id).await?;
    let container_ref = deployment
        .container()
        .ensure_container_exists(&workspace)
        .await?;
    let workspace_path = Path::new(&container_ref);
    let workspace_label = workspace.name.as_deref().unwrap_or(&workspace.branch);
    let vk_id = resolve_hivekanban_identifier(&deployment, workspace.id).await;
    let commit_message = format!("{} (hivekanban {})", workspace_label, vk_id);

    let mut response = ShipWorkspaceResponse {
        merged_repos: Vec::new(),
        unchanged_repos: Vec::new(),
        pushed: false,
        push_error: None,
    };
    // (worktree, target branch) pairs to push once everything merged.
    let mut to_push: Vec<(PathBuf, String)> = Vec::new();

    for workspace_repo in WorkspaceRepo::find_by_workspace_id(pool, workspace.id).await? {
        let repo = Repo::find_by_id(pool, workspace_repo.repo_id)
            .await?
            .ok_or(RepoError::NotFound)?;
        let target = workspace_repo.target_branch.clone();
        if git.is_remote_branch(&repo.path, &target)? {
            return Err(ApiError::BadRequest(format!(
                "{}: the target '{target}' is a remote branch; create a pull request instead.",
                repo.name
            )));
        }
        if request.push {
            validate_not_pushing_internal_parent_branch(pool, workspace.id, &repo, &target).await?;
        }
        validate_target_workspace_ready_for_merge(&deployment, workspace.id, &repo, &target)
            .await?;
        let worktree_path = workspace_path.join(&repo.name);

        // Work an agent left uncommitted (headed sessions don't auto-commit).
        git.commit(&worktree_path, &commit_message)?;

        let (_, behind) = git.get_branch_status(&repo.path, &workspace.branch, &target)?;
        if behind > 0
            && let Err(e) = git.rebase_branch(
                &repo.path,
                &worktree_path,
                &target,
                &target,
                &workspace.branch,
            )
        {
            return match e {
                GitServiceError::MergeConflicts {
                    message,
                    conflicted_files,
                } => Ok(ResponseJson(ApiResponse::error_with_data(
                    GitOperationError::MergeConflicts {
                        message,
                        op: ConflictOp::Rebase,
                        conflicted_files,
                        target_branch: target,
                    },
                ))),
                GitServiceError::RebaseInProgress => Ok(ResponseJson(
                    ApiResponse::error_with_data(GitOperationError::RebaseInProgress),
                )),
                other => Err(ApiError::GitService(other)),
            };
        }

        let (ahead, _) = git.get_branch_status(&repo.path, &workspace.branch, &target)?;
        if ahead == 0 {
            response.unchanged_repos.push(repo.name.clone());
            continue;
        }
        let head_oid = git.get_head_info(&worktree_path).ok().map(|h| h.oid);
        ensure_revision_approval(
            &deployment,
            workspace.id,
            head_oid.as_deref(),
            "ship",
            &target,
            false,
        )
        .await?;
        let merge_commit_id = git.merge_changes(
            &repo.path,
            &worktree_path,
            &workspace.branch,
            &target,
            &commit_message,
        )?;
        Merge::create_direct(pool, workspace.id, repo.id, &target, &merge_commit_id).await?;
        response.merged_repos.push(repo.name.clone());
        to_push.push((worktree_path, target));
    }

    // The captain owns issue status transitions now (HIVE-82). Merging/shipping
    // must only audit the event, never move linked cards by status name.
    tracing::info!(
        "Shipped workspace {}; issue status transitions are left to the captain",
        workspace.id
    );

    if request.push && !to_push.is_empty() {
        let mut errors = Vec::new();
        for (worktree_path, target) in &to_push {
            // Branch refs are shared by all worktrees of a repo, so the task
            // worktree (clean after the commit above) can push the target.
            if let Err(e) = git.push_to_remote(worktree_path, target, false) {
                errors.push(format!("{target}: {e}"));
            }
        }
        response.pushed = errors.is_empty();
        response.push_error = (!errors.is_empty()).then(|| errors.join("; "));
    }

    deployment
        .container()
        .force_clean_workspace_nested_worktrees(workspace.id)
        .await;

    if request.cleanup && !workspace.pinned {
        if let Err(e) =
            super::core::delete_workspace_and_cleanup(&deployment, workspace.clone(), true).await
        {
            tracing::warn!(
                "Shipped workspace {} but failed to delete it ({}); archiving instead",
                workspace.id,
                e
            );
            if let Err(err) = deployment.container().archive_workspace(workspace.id).await {
                tracing::error!("Failed to archive workspace {}: {}", workspace.id, err);
            }
        }
    } else if !workspace.pinned
        && let Err(e) = deployment.container().archive_workspace(workspace.id).await
    {
        tracing::error!("Failed to archive workspace {}: {}", workspace.id, e);
    }

    Ok(ResponseJson(ApiResponse::success(response)))
}

/// Commit all currently-uncommitted changes in the selected repo's worktree to
/// the task branch, reusing the same git plumbing as the coding-agent
/// auto-commit path (`GitService::commit` stages everything and skips when the
/// worktree is clean). This is the reliable way to capture work left behind by
/// headed (interactive) sessions, which do not auto-commit per turn.
#[axum::debug_handler]
pub async fn commit_workspace(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Json(request): Json<CommitWorkspaceRequest>,
) -> Result<ResponseJson<ApiResponse<CommitWorkspaceResponse>>, ApiError> {
    let pool = &deployment.db().pool;

    let workspace_repo =
        WorkspaceRepo::find_by_workspace_and_repo_id(pool, workspace.id, request.repo_id)
            .await?
            .ok_or(RepoError::NotFound)?;

    let repo = Repo::find_by_id(pool, workspace_repo.repo_id)
        .await?
        .ok_or(RepoError::NotFound)?;

    let container_ref = deployment
        .container()
        .ensure_container_exists(&workspace)
        .await?;
    let workspace_path = Path::new(&container_ref);
    let worktree_path = workspace_path.join(&repo.name);

    // Refuse to commit while the worktree is mid-rebase or has unresolved
    // conflicts — committing there would capture a half-resolved state.
    if deployment
        .git()
        .is_rebase_in_progress(&worktree_path)
        .unwrap_or(false)
    {
        return Err(ApiError::BadRequest(
            "Cannot commit while a rebase is in progress.".to_string(),
        ));
    }
    if !deployment
        .git()
        .get_conflicted_files(&worktree_path)
        .unwrap_or_default()
        .is_empty()
    {
        return Err(ApiError::BadRequest(
            "Cannot commit while there are unresolved conflicts.".to_string(),
        ));
    }

    let workspace_label = workspace.name.as_deref().unwrap_or(&workspace.branch);
    let vk_id = resolve_hivekanban_identifier(&deployment, workspace.id).await;
    let commit_message = format!(
        "Commit uncommitted changes for {} (hivekanban {})",
        workspace_label, vk_id
    );

    let committed = deployment.git().commit(&worktree_path, &commit_message)?;

    Ok(ResponseJson(ApiResponse::success(
        CommitWorkspaceResponse { committed },
    )))
}

pub(crate) struct PushWorkspacePreflight {
    pub push_path: PathBuf,
    pub branch_to_push: String,
    pub head_oid: Option<String>,
}

pub(crate) async fn preflight_push_workspace(
    deployment: &DeploymentImpl,
    workspace: &Workspace,
    request: &PushWorkspaceRequest,
    force: bool,
) -> Result<PushWorkspacePreflight, ApiError> {
    let pool = &deployment.db().pool;
    super::origin::guard(pool, workspace.id).await?;

    let workspace_repo =
        WorkspaceRepo::find_by_workspace_and_repo_id(pool, workspace.id, request.repo_id)
            .await?
            .ok_or(RepoError::NotFound)?;

    let repo = Repo::find_by_id(pool, workspace_repo.repo_id)
        .await?
        .ok_or(RepoError::NotFound)?;

    let container_ref = deployment
        .container()
        .ensure_container_exists(workspace)
        .await?;
    let workspace_path = Path::new(&container_ref);
    let worktree_path = workspace_path.join(&repo.name);

    if force {
        let head_oid = deployment
            .git()
            .get_head_info(&worktree_path)
            .ok()
            .map(|h| h.oid);
        return Ok(PushWorkspacePreflight {
            push_path: worktree_path,
            branch_to_push: workspace.branch.clone(),
            head_oid,
        });
    }

    let root_target_branch: Option<String> = if request.target == PushTarget::TargetBranch {
        if let Some((issue_id, _)) =
            IssueWorkspace::find_issue_and_project_by_workspace(pool, workspace.id).await?
        {
            let lineage = super::lineage::load_issue_lineage(pool, issue_id).await?;
            for node in &lineage {
                super::origin::guard(pool, node.workspace_id).await?;
            }
            let mut root = workspace.id;
            let mut visited = HashSet::new();
            while let Some(parent) = lineage
                .iter()
                .find(|n| n.workspace_id == root)
                .and_then(|n| n.parent_workspace_id)
            {
                if !visited.insert(root) {
                    return Err(ApiError::BadRequest("Workspace lineage cycle".into()));
                }
                root = parent;
            }
            Some(
                WorkspaceRepo::find_by_workspace_and_repo_id(pool, root, request.repo_id)
                    .await?
                    .ok_or(RepoError::NotFound)?
                    .target_branch,
            )
        } else {
            None
        }
    } else {
        None
    };
    let branch_to_push = match request.target {
        PushTarget::Workspace => workspace.branch.clone(),
        PushTarget::TargetBranch => {
            root_target_branch.unwrap_or_else(|| workspace_repo.target_branch.clone())
        }
    };
    if request.target == PushTarget::TargetBranch {
        validate_not_pushing_internal_parent_branch(pool, workspace.id, &repo, &branch_to_push)
            .await?;
    }
    let push_path = match request.target {
        PushTarget::Workspace => worktree_path.clone(),
        PushTarget::TargetBranch => repo.path.clone(),
    };
    let head_oid = match request.target {
        PushTarget::Workspace => deployment
            .git()
            .get_head_info(&worktree_path)
            .ok()
            .map(|h| h.oid),
        PushTarget::TargetBranch => deployment
            .git()
            .get_branch_oid(&repo.path, &branch_to_push)
            .ok(),
    };

    Ok(PushWorkspacePreflight {
        push_path,
        branch_to_push,
        head_oid,
    })
}

pub async fn push_workspace_branch(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Json(request): Json<PushWorkspaceRequest>,
) -> Result<ResponseJson<ApiResponse<(), PushError>>, ApiError> {
    let preflight = preflight_push_workspace(&deployment, &workspace, &request, false).await?;
    ensure_revision_approval(
        &deployment,
        workspace.id,
        preflight.head_oid.as_deref(),
        "push",
        &preflight.branch_to_push,
        request.await_approval,
    )
    .await?;

    match deployment
        .git()
        .push_to_remote(&preflight.push_path, &preflight.branch_to_push, false)
    {
        Ok(_) => Ok(ResponseJson(ApiResponse::success(()))),
        Err(GitServiceError::GitCLI(GitCliError::PushRejected(_))) => Ok(ResponseJson(
            ApiResponse::error_with_data(PushError::ForcePushRequired),
        )),
        Err(e) => Err(ApiError::GitService(e)),
    }
}

pub async fn force_push_workspace_branch(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Json(request): Json<PushWorkspaceRequest>,
) -> Result<ResponseJson<ApiResponse<(), PushError>>, ApiError> {
    let preflight = preflight_push_workspace(&deployment, &workspace, &request, true).await?;
    ensure_revision_approval(
        &deployment,
        workspace.id,
        preflight.head_oid.as_deref(),
        "push_force",
        &preflight.branch_to_push,
        request.await_approval,
    )
    .await?;

    deployment
        .git()
        .push_to_remote(&preflight.push_path, &preflight.branch_to_push, true)?;

    Ok(ResponseJson(ApiResponse::success(())))
}

pub async fn get_workspace_branch_status(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<Vec<RepoBranchStatus>>>, ApiError> {
    let pool = &deployment.db().pool;

    let repositories = WorkspaceRepo::find_repos_for_workspace(pool, workspace.id).await?;
    let workspace_repos = WorkspaceRepo::find_by_workspace_id(pool, workspace.id).await?;
    let target_branches: HashMap<_, _> = workspace_repos
        .iter()
        .map(|wr| (wr.repo_id, wr.target_branch.clone()))
        .collect();

    let container_ref = deployment
        .container()
        .ensure_container_exists(&workspace)
        .await?;
    let workspace_dir = PathBuf::from(&container_ref);

    let all_merges = Merge::find_by_workspace_id(pool, workspace.id).await?;
    let merges_by_repo: HashMap<Uuid, Vec<Merge>> =
        all_merges
            .into_iter()
            .fold(HashMap::new(), |mut acc, merge| {
                let repo_id = match &merge {
                    Merge::Direct(dm) => dm.repo_id,
                    Merge::Pr(pm) => pm.repo_id,
                };
                acc.entry(repo_id).or_insert_with(Vec::new).push(merge);
                acc
            });

    let mut results = Vec::with_capacity(repositories.len());

    for repo in repositories {
        let Some(target_branch) = target_branches.get(&repo.id).cloned() else {
            continue;
        };

        let repo_merges = merges_by_repo.get(&repo.id).cloned().unwrap_or_default();
        let worktree_path = workspace_dir.join(&repo.name);

        let is_symlink = tokio::fs::symlink_metadata(&worktree_path)
            .await
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(false);
        if db::models::repo::is_direct_branch(&target_branch)
            || !repo.path.join(".git").exists()
            || is_symlink
        {
            results.push(RepoBranchStatus {
                repo_id: repo.id,
                repo_name: repo.name,
                status: BranchStatus {
                    commits_ahead: None,
                    commits_behind: None,
                    has_uncommitted_changes: Some(false),
                    head_oid: None,
                    uncommitted_count: Some(0),
                    untracked_count: Some(0),
                    remote_commits_ahead: None,
                    remote_commits_behind: None,
                    merges: repo_merges,
                    target_branch_name: target_branch,
                    is_rebase_in_progress: false,
                    conflict_op: None,
                    conflicted_files: Vec::new(),
                    is_target_remote: false,
                },
            });
            continue;
        }

        let head_oid = deployment
            .git()
            .get_head_info(&worktree_path)
            .ok()
            .map(|h| h.oid);

        let (is_rebase_in_progress, conflicted_files, conflict_op) = {
            let in_rebase = deployment
                .git()
                .is_rebase_in_progress(&worktree_path)
                .unwrap_or(false);
            let conflicts = deployment
                .git()
                .get_conflicted_files(&worktree_path)
                .unwrap_or_default();
            let op = if conflicts.is_empty() {
                None
            } else {
                deployment
                    .git()
                    .detect_conflict_op(&worktree_path)
                    .unwrap_or(None)
            };
            (in_rebase, conflicts, op)
        };

        let (uncommitted_count, untracked_count) =
            match deployment.git().get_worktree_change_counts(&worktree_path) {
                Ok((a, b)) => (Some(a), Some(b)),
                Err(_) => (None, None),
            };

        let has_uncommitted_changes = uncommitted_count.map(|c| c > 0);

        let is_target_remote = deployment
            .git()
            .is_remote_branch(&repo.path, &target_branch)?;

        let (commits_ahead, commits_behind) = if is_target_remote {
            let (ahead, behind) = deployment.git().get_remote_branch_status(
                &repo.path,
                &workspace.branch,
                Some(&target_branch),
            )?;
            (Some(ahead), Some(behind))
        } else {
            let (a, b) = deployment.git().get_branch_status(
                &repo.path,
                &workspace.branch,
                &target_branch,
            )?;
            (Some(a), Some(b))
        };

        let (remote_ahead, remote_behind) = if let Some(Merge::Pr(PrMerge {
            pr_info:
                PullRequestInfo {
                    status: MergeStatus::Open,
                    ..
                },
            ..
        })) = repo_merges.first()
        {
            match deployment
                .git()
                .get_remote_branch_status(&repo.path, &workspace.branch, None)
            {
                Ok((ahead, behind)) => (Some(ahead), Some(behind)),
                Err(_) => (None, None),
            }
        } else {
            (None, None)
        };

        results.push(RepoBranchStatus {
            repo_id: repo.id,
            repo_name: repo.name,
            status: BranchStatus {
                commits_ahead,
                commits_behind,
                has_uncommitted_changes,
                head_oid,
                uncommitted_count,
                untracked_count,
                remote_commits_ahead: remote_ahead,
                remote_commits_behind: remote_behind,
                merges: repo_merges,
                target_branch_name: target_branch,
                is_rebase_in_progress,
                conflict_op,
                conflicted_files,
                is_target_remote,
            },
        });
    }

    Ok(ResponseJson(ApiResponse::success(results)))
}

#[axum::debug_handler]
pub async fn change_target_branch(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Json(payload): Json<ChangeTargetBranchRequest>,
) -> Result<ResponseJson<ApiResponse<ChangeTargetBranchResponse>>, ApiError> {
    let repo_id = payload.repo_id;
    let new_target_branch = payload.new_target_branch;
    let pool = &deployment.db().pool;
    super::origin::guard(pool, workspace.id).await?;

    super::origin::guard_retarget(pool, workspace.id, repo_id, &new_target_branch).await?;
    let repo = Repo::find_by_id(pool, repo_id)
        .await?
        .ok_or(RepoError::NotFound)?;

    if !deployment
        .git()
        .check_branch_exists(&repo.path, &new_target_branch)?
    {
        return Ok(ResponseJson(ApiResponse::error(
            format!(
                "Branch '{}' does not exist in repository '{}'",
                new_target_branch, repo.name
            )
            .as_str(),
        )));
    };

    WorkspaceRepo::update_target_branch(pool, workspace.id, repo_id, &new_target_branch).await?;

    let status =
        deployment
            .git()
            .get_branch_status(&repo.path, &workspace.branch, &new_target_branch)?;

    Ok(ResponseJson(ApiResponse::success(
        ChangeTargetBranchResponse {
            repo_id,
            new_target_branch,
            status,
        },
    )))
}

#[axum::debug_handler]
pub async fn rename_branch(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Json(payload): Json<RenameBranchRequest>,
) -> Result<ResponseJson<ApiResponse<RenameBranchResponse, RenameBranchError>>, ApiError> {
    let new_branch_name = payload.new_branch_name.trim();

    if new_branch_name.is_empty() {
        return Ok(ResponseJson(ApiResponse::error_with_data(
            RenameBranchError::EmptyBranchName,
        )));
    }
    if !deployment.git().is_branch_name_valid(new_branch_name) {
        return Ok(ResponseJson(ApiResponse::error_with_data(
            RenameBranchError::InvalidBranchNameFormat,
        )));
    }
    if new_branch_name == workspace.branch {
        return Ok(ResponseJson(ApiResponse::success(RenameBranchResponse {
            branch: workspace.branch.clone(),
        })));
    }

    let pool = &deployment.db().pool;
    super::origin::guard(pool, workspace.id).await?;

    let merges = Merge::find_by_workspace_id(pool, workspace.id).await?;
    let has_open_pr = merges.into_iter().any(|merge| {
        matches!(merge, Merge::Pr(pr_merge) if matches!(pr_merge.pr_info.status, MergeStatus::Open))
    });
    if has_open_pr {
        return Ok(ResponseJson(ApiResponse::error_with_data(
            RenameBranchError::OpenPullRequest,
        )));
    }

    let repos = WorkspaceRepo::find_repos_for_workspace(pool, workspace.id).await?;
    let container_ref = deployment
        .container()
        .ensure_container_exists(&workspace)
        .await?;
    let workspace_dir = PathBuf::from(&container_ref);

    for repo in &repos {
        let worktree_path = workspace_dir.join(&repo.name);

        if deployment
            .git()
            .check_branch_exists(&repo.path, new_branch_name)?
        {
            return Ok(ResponseJson(ApiResponse::error_with_data(
                RenameBranchError::BranchAlreadyExists {
                    repo_name: repo.name.clone(),
                },
            )));
        }

        if deployment.git().is_rebase_in_progress(&worktree_path)? {
            return Ok(ResponseJson(ApiResponse::error_with_data(
                RenameBranchError::RebaseInProgress {
                    repo_name: repo.name.clone(),
                },
            )));
        }
    }

    let old_branch = workspace.branch.clone();
    let mut renamed_repos: Vec<&Repo> = Vec::new();

    for repo in &repos {
        let worktree_path = workspace_dir.join(&repo.name);

        match deployment.git().rename_local_branch(
            &worktree_path,
            &workspace.branch,
            new_branch_name,
        ) {
            Ok(()) => {
                renamed_repos.push(repo);
            }
            Err(e) => {
                for renamed_repo in &renamed_repos {
                    let rollback_path = workspace_dir.join(&renamed_repo.name);
                    if let Err(rollback_err) = deployment.git().rename_local_branch(
                        &rollback_path,
                        new_branch_name,
                        &old_branch,
                    ) {
                        tracing::error!(
                            "Failed to rollback branch rename in '{}': {}",
                            renamed_repo.name,
                            rollback_err
                        );
                    }
                }
                return Ok(ResponseJson(ApiResponse::error_with_data(
                    RenameBranchError::RenameFailed {
                        repo_name: repo.name.clone(),
                        message: e.to_string(),
                    },
                )));
            }
        }
    }

    db::models::workspace::Workspace::update_branch_name(pool, workspace.id, new_branch_name)
        .await?;
    let updated_children_count = WorkspaceRepo::update_target_branch_for_children_of_workspace(
        pool,
        workspace.id,
        &old_branch,
        new_branch_name,
    )
    .await?;

    if updated_children_count > 0 {
        tracing::info!(
            "Updated {} child workspaces to target new branch '{}'",
            updated_children_count,
            new_branch_name
        );
    }

    Ok(ResponseJson(ApiResponse::success(RenameBranchResponse {
        branch: new_branch_name.to_string(),
    })))
}

#[axum::debug_handler]
pub async fn rebase_workspace(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Json(payload): Json<RebaseWorkspaceRequest>,
) -> Result<ResponseJson<ApiResponse<(), GitOperationError>>, ApiError> {
    let pool = &deployment.db().pool;
    super::origin::guard(pool, workspace.id).await?;

    let workspace_repo =
        WorkspaceRepo::find_by_workspace_and_repo_id(pool, workspace.id, payload.repo_id)
            .await?
            .ok_or(RepoError::NotFound)?;

    let repo = Repo::find_by_id(pool, workspace_repo.repo_id)
        .await?
        .ok_or(RepoError::NotFound)?;

    let old_base_branch = payload
        .old_base_branch
        .unwrap_or_else(|| workspace_repo.target_branch.clone());
    let new_base_branch = payload
        .new_base_branch
        .unwrap_or_else(|| workspace_repo.target_branch.clone());

    super::origin::guard_retarget(pool, workspace.id, payload.repo_id, &new_base_branch).await?;
    match deployment
        .git()
        .check_branch_exists(&repo.path, &new_base_branch)?
    {
        true => {
            WorkspaceRepo::update_target_branch(
                pool,
                workspace.id,
                payload.repo_id,
                &new_base_branch,
            )
            .await?;
        }
        false => {
            return Ok(ResponseJson(ApiResponse::error(
                format!(
                    "Branch '{}' does not exist in the repository",
                    new_base_branch
                )
                .as_str(),
            )));
        }
    }

    let container_ref = deployment
        .container()
        .ensure_container_exists(&workspace)
        .await?;
    let workspace_path = Path::new(&container_ref);
    let worktree_path = workspace_path.join(&repo.name);

    let result = deployment.git().rebase_branch(
        &repo.path,
        &worktree_path,
        &new_base_branch,
        &old_base_branch,
        &workspace.branch.clone(),
    );
    if let Err(e) = result {
        return match e {
            GitServiceError::MergeConflicts {
                message,
                conflicted_files,
            } => Ok(ResponseJson(
                ApiResponse::<(), GitOperationError>::error_with_data(
                    GitOperationError::MergeConflicts {
                        message,
                        op: ConflictOp::Rebase,
                        conflicted_files,
                        target_branch: new_base_branch.clone(),
                    },
                ),
            )),
            GitServiceError::RebaseInProgress => Ok(ResponseJson(ApiResponse::<
                (),
                GitOperationError,
            >::error_with_data(
                GitOperationError::RebaseInProgress,
            ))),
            other => Err(ApiError::GitService(other)),
        };
    }

    Ok(ResponseJson(ApiResponse::success(())))
}

#[axum::debug_handler]
pub async fn abort_workspace_conflicts(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Json(payload): Json<AbortConflictsRequest>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    let pool = &deployment.db().pool;

    let repo = Repo::find_by_id(pool, payload.repo_id)
        .await?
        .ok_or(RepoError::NotFound)?;

    let container_ref = deployment
        .container()
        .ensure_container_exists(&workspace)
        .await?;
    let workspace_path = Path::new(&container_ref);
    let worktree_path = workspace_path.join(&repo.name);

    deployment.git().abort_conflicts(&worktree_path)?;

    Ok(ResponseJson(ApiResponse::success(())))
}

#[axum::debug_handler]
pub async fn continue_workspace_rebase(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Json(payload): Json<ContinueRebaseRequest>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    let pool = &deployment.db().pool;

    let repo = Repo::find_by_id(pool, payload.repo_id)
        .await?
        .ok_or(RepoError::NotFound)?;

    let container_ref = deployment
        .container()
        .ensure_container_exists(&workspace)
        .await?;
    let workspace_path = Path::new(&container_ref);
    let worktree_path = workspace_path.join(&repo.name);

    deployment.git().continue_rebase(&worktree_path)?;

    Ok(ResponseJson(ApiResponse::success(())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ship_uses_each_repo_base_only_at_the_root() {
        assert_eq!(
            super::ship_target(true, "main", "feature/dev"),
            "feature/dev"
        );
        assert_eq!(
            super::ship_target(false, "vk/parent", "feature/dev"),
            "vk/parent"
        );
    }

    #[tokio::test]
    async fn pending_confirmation_gates_mocked_git_actions() {
        use db::models::project::{NewProject, Project};
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        let project_id = Uuid::new_v4();
        let status_id = Uuid::new_v4();
        let issue_id = Uuid::new_v4();
        Project::create(
            &pool,
            NewProject {
                id: project_id,
                name: "Test",
                key: Some("TEST"),
                color: "#888",
                sort_order: 0,
                default_agent_working_dir: None,
                parent_id: None,
            },
        )
        .await
        .unwrap();
        sqlx::query("INSERT INTO project_statuses (id, project_id, name, color) VALUES (?, ?, 'Review', '#888')").bind(status_id).bind(project_id).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO issues (id, project_id, issue_number, simple_id, status_id, title) VALUES (?, ?, 1, 'TEST-1', ?, 'Test')").bind(issue_id).bind(project_id).bind(status_id).execute(&pool).await.unwrap();
        let proposal_id = Uuid::new_v4();
        let pending =
            DbIssue::propose_revision_approval(&pool, issue_id, proposal_id, "abc", "ready")
                .await
                .unwrap()
                .unwrap();
        assert_eq!(
            pending.extension_metadata["hivekanban_approval_proposal"]["reason"],
            "ready"
        );
        let mut git_calls = 0;
        let mut mocked_git = |issue: &DbIssue, head: &str| {
            if validate_issue_revision_approval(issue, Some(head)).is_ok() {
                git_calls += 1;
                true
            } else {
                false
            }
        };
        assert!(!mocked_git(&pending, "abc"));
        let mut inconsistent = pending.clone();
        inconsistent.approval_scope = Some("revision".into());
        inconsistent.approval_revision = Some("abc".into());
        assert!(!mocked_git(&inconsistent, "abc"));
        assert!(
            DbIssue::confirm_revision_approval(&pool, issue_id, proposal_id, "wrong", "owner")
                .await
                .unwrap()
                .is_none()
        );
        let approved =
            DbIssue::confirm_revision_approval(&pool, issue_id, proposal_id, "abc", "owner")
                .await
                .unwrap()
                .unwrap();
        assert!(mocked_git(&approved, "abc"));
        assert!(!mocked_git(&approved, "def"));
        assert_eq!(git_calls, 1);
        assert!(
            DbIssue::confirm_revision_approval(&pool, issue_id, proposal_id, "abc", "owner")
                .await
                .unwrap()
                .is_none()
        );
        let replacement = Uuid::new_v4();
        DbIssue::propose_revision_approval(&pool, issue_id, replacement, "def", "updated")
            .await
            .unwrap();
        assert!(
            DbIssue::confirm_revision_approval(&pool, issue_id, proposal_id, "abc", "owner")
                .await
                .unwrap()
                .is_none()
        );
        let direct = DbIssue::set_approval(&pool, issue_id, "owner", Some("def"), "revision")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(direct.approval_revision.as_deref(), Some("def"));
        assert!(
            direct
                .extension_metadata
                .get("hivekanban_approval_proposal")
                .is_none()
        );
    }

    #[test]
    fn revision_approval_requires_matching_revision_scope() {
        assert!(!revision_approval_matches(
            Some("issue"),
            Some("abc123"),
            Some("abc123")
        ));
        assert!(!revision_approval_matches(
            Some("revision"),
            None,
            Some("abc123")
        ));
        assert!(!revision_approval_matches(
            Some("revision"),
            Some("abc123"),
            Some("def456")
        ));
        assert!(!revision_approval_matches(
            Some("revision"),
            Some("abc123"),
            None
        ));
        assert!(revision_approval_matches(
            Some("revision"),
            Some("abc123"),
            Some("abc123")
        ));
    }

    #[test]
    fn validate_revision_approval_fails_closed_and_accepts_matching_revision() {
        assert!(matches!(
            validate_revision_approval(None, None, Some("abc123")),
            Err(ApiError::BadRequest(_))
        ));
        assert!(matches!(
            validate_revision_approval(Some("issue"), Some("abc123"), Some("abc123")),
            Err(ApiError::BadRequest(_))
        ));
        assert!(matches!(
            validate_revision_approval(Some("revision"), None, Some("abc123")),
            Err(ApiError::BadRequest(_))
        ));
        assert!(matches!(
            validate_revision_approval(Some("revision"), Some("abc123"), Some("def456")),
            Err(ApiError::BadRequest(_))
        ));
        assert!(matches!(
            validate_revision_approval(Some("revision"), Some("abc123"), None),
            Err(ApiError::BadRequest(_))
        ));
        assert!(
            validate_revision_approval(Some("revision"), Some("abc123"), Some("abc123")).is_ok()
        );
    }

    #[tokio::test]
    async fn validate_no_open_sub_issues_and_internal_push_guard() {
        use db::models::project::{NewProject, Project};
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        let project_id = Uuid::new_v4();
        let prog_id = Uuid::new_v4();
        let done_id = Uuid::new_v4();
        let parent_id = Uuid::new_v4();
        let child_id = Uuid::new_v4();
        Project::create(
            &pool,
            NewProject {
                id: project_id,
                name: "Guard",
                key: Some("GRD"),
                color: "#888",
                sort_order: 0,
                default_agent_working_dir: None,
                parent_id: None,
            },
        )
        .await
        .unwrap();
        sqlx::query("INSERT INTO project_statuses (id, project_id, name, color, is_terminal) VALUES (?, ?, 'In Progress', '#3b82f6', 0)")
            .bind(prog_id)
            .bind(project_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO project_statuses (id, project_id, name, color, is_terminal) VALUES (?, ?, 'Done', '#22c55e', 1)")
            .bind(done_id)
            .bind(project_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO issues (id, project_id, issue_number, simple_id, status_id, title) VALUES (?, ?, 1, 'GRD-1', ?, 'Parent')")
            .bind(parent_id)
            .bind(project_id)
            .bind(prog_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO issues (id, project_id, issue_number, simple_id, status_id, title, parent_issue_id) VALUES (?, ?, 2, 'GRD-2', ?, 'Child', ?)")
            .bind(child_id)
            .bind(project_id)
            .bind(prog_id)
            .bind(parent_id)
            .execute(&pool)
            .await
            .unwrap();

        let err = validate_no_open_sub_issues_for_issue(&pool, parent_id)
            .await
            .expect_err("open sub-issue must block merge/ship");
        assert!(err.to_string().contains("GRD-2"));

        sqlx::query("UPDATE issues SET status_id = ? WHERE id = ?")
            .bind(done_id)
            .bind(child_id)
            .execute(&pool)
            .await
            .unwrap();
        assert!(
            validate_no_open_sub_issues_for_issue(&pool, parent_id)
                .await
                .is_ok()
        );

        // Test internal parent branch push guard
        let repo_id = Uuid::new_v4();
        let parent_ws_id = Uuid::new_v4();
        let child_ws_id = Uuid::new_v4();
        sqlx::query("INSERT INTO repos (id, path, name, display_name, default_target_branch) VALUES (?, '/tmp/r', 'r', 'r', 'main')")
            .bind(repo_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO workspaces (id, branch, name) VALUES (?, 'vk/parent-1', 'Parent WS')",
        )
        .bind(parent_ws_id)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO workspaces (id, branch, name) VALUES (?, 'vk/child-2', 'Child WS')",
        )
        .bind(child_ws_id)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO workspace_repos (id, workspace_id, repo_id, target_branch) VALUES (?, ?, ?, 'main')")
            .bind(Uuid::new_v4())
            .bind(parent_ws_id)
            .bind(repo_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO issue_workspaces (id, issue_id, workspace_id) VALUES (?, ?, ?)")
            .bind(Uuid::new_v4())
            .bind(parent_id)
            .bind(parent_ws_id)
            .execute(&pool)
            .await
            .unwrap();

        let repo = Repo::find_by_id(&pool, repo_id).await.unwrap().unwrap();
        assert!(
            validate_not_pushing_internal_parent_branch(&pool, child_ws_id, &repo, "main")
                .await
                .is_ok()
        );
        let push_err =
            validate_not_pushing_internal_parent_branch(&pool, child_ws_id, &repo, "vk/parent-1")
                .await
                .expect_err("pushing internal parent branch must be blocked");
        assert!(push_err.to_string().contains("GRD-1"));
    }
}
