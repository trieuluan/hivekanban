//! Project deletion with opt-in workspace cleanup (HIVE-109).
//!
//! The client confirms exact workspace IDs; each is re-checked here. The project
//! record goes first, so a failure there means nothing was touched. After that
//! the request never fails as a whole: every workspace reports its own result.

use std::collections::{BTreeMap, BTreeSet};

use axum::{
    extract::{Path, State},
    response::Json,
};
use db::models::{
    execution_process::ExecutionProcess, issue_workspace::IssueWorkspace, project::Project,
    repo::is_direct_branch, session_wakeup::SessionWakeup, workspace::Workspace,
    workspace_repo::WorkspaceRepo,
};
use deployment::Deployment;
use git::GitService;
use serde::{Deserialize, Serialize};
use services::services::container::ContainerService;
use sqlx::SqlitePool;
use ts_rs::TS;
use uuid::Uuid;

use super::{local_kanban::delete_project_record, workspaces::core::delete_workspace_strict};
use crate::{DeploymentImpl, error::ApiError};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum KeptWorkspaceReason {
    Pinned,
    Direct,
    NoWorktree,
    OtherProject,
    NotInProject,
}

/// Ordered from least to most worth warning about.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceGitState {
    Merged,
    Unmerged,
    Unknown,
    Uncommitted,
}

#[derive(Debug, Serialize, TS)]
pub struct ProjectDeletionWorkspace {
    pub id: Uuid,
    pub card: String,
    pub branch: String,
    pub running: bool,
    pub kept: Option<KeptWorkspaceReason>,
    /// `None` for kept workspaces.
    pub git: Option<WorkspaceGitState>,
    pub uncommitted_files: u32,
}

#[derive(Debug, Serialize, TS)]
pub struct ProjectDeletionPreview {
    pub child_board_count: u32,
    pub workspaces: Vec<ProjectDeletionWorkspace>,
}

#[derive(Debug, Deserialize, TS)]
pub struct DeleteProjectRequest {
    /// Exactly the workspaces the owner saw and confirmed. Empty keeps all.
    #[serde(default)]
    pub workspace_ids: Vec<Uuid>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceDeletionStatus {
    Deleted,
    Kept,
    Running,
    Failed,
    /// The server no longer knows this ID was confirmed (restart).
    Unverified,
}

#[derive(Debug, Serialize, TS)]
pub struct WorkspaceDeletionResult {
    pub id: Uuid,
    pub status: WorkspaceDeletionStatus,
    pub kept: Option<KeptWorkspaceReason>,
    pub detail: Option<String>,
}

#[derive(Debug, Serialize, TS)]
pub struct DeleteProjectResponse {
    /// `false` guarantees that nothing was stopped or removed.
    pub project_deleted: bool,
    pub error: Option<String>,
    pub results: Vec<WorkspaceDeletionResult>,
}

// ponytail: in memory; after a restart leftovers are cleaned from Spaces.
// The lock also serialises double submits and retries.
static CONFIRMED: tokio::sync::Mutex<BTreeMap<Uuid, BTreeSet<Uuid>>> =
    tokio::sync::Mutex::const_new(BTreeMap::new());

/// Workspaces linked to the project's cards, captains excluded.
async fn linked(pool: &SqlitePool, project: Uuid) -> Result<Vec<(Workspace, String)>, sqlx::Error> {
    let rows: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT iw.workspace_id, i.simple_id FROM issue_workspaces iw
         JOIN issues i ON i.id = iw.issue_id WHERE i.project_id = ?
         ORDER BY i.issue_number",
    )
    .bind(project)
    .fetch_all(pool)
    .await?;
    let mut out = Vec::new();
    for (id, card) in rows {
        if let Some(w) = Workspace::find_by_id(pool, id).await?
            && w.kind != Some(db::models::workspace::WorkspaceKind::Orchestrator)
        {
            out.push((w, card));
        }
    }
    Ok(out)
}

/// `retry` skips the worktree check: a partial cleanup may have removed it.
async fn kept_reason(
    pool: &SqlitePool,
    w: &Workspace,
    retry: bool,
) -> Result<Option<KeptWorkspaceReason>, sqlx::Error> {
    if w.pinned {
        return Ok(Some(KeptWorkspaceReason::Pinned));
    }
    let repos = WorkspaceRepo::find_repos_for_workspace(pool, w.id).await?;
    let dir = w.container_ref.as_deref().map(std::path::Path::new);
    if is_direct_branch(&w.branch)
        || (!repos.is_empty()
            && repos
                .iter()
                .all(|r| r.is_direct_folder() && r.path.exists()))
        || repos.iter().any(|r| Some(r.path.as_path()) == dir)
    {
        return Ok(Some(KeptWorkspaceReason::Direct));
    }
    if w.kind.is_some_and(|k| k.is_no_worktree())
        || dir.is_none()
        || (!retry && (w.worktree_deleted || !dir.is_some_and(|d| d.exists())))
    {
        return Ok(Some(KeptWorkspaceReason::NoWorktree));
    }
    Ok(None)
}

/// Any read failure is `Unknown`, never clean or merged.
async fn git_state(pool: &SqlitePool, w: &Workspace) -> (WorkspaceGitState, u32) {
    let repos = WorkspaceRepo::find_repos_with_target_branch_for_workspace(pool, w.id).await;
    let (Ok(repos), Some(dir)) = (repos, w.container_ref.clone()) else {
        return (WorkspaceGitState::Unknown, 0);
    };
    let branch = w.branch.clone();
    tokio::task::spawn_blocking(move || {
        let git = GitService::new();
        let mut state = None;
        let mut files = 0;
        for r in repos.iter().filter(|r| !r.repo.is_direct_folder()) {
            let worktree = std::path::Path::new(&dir).join(&r.repo.name);
            // Without its `.git`, git would answer for an enclosing repo.
            if !worktree.join(".git").exists() {
                state = state.max(Some(WorkspaceGitState::Unknown));
                continue;
            }
            let changes = git.get_worktree_change_counts(&worktree);
            let one = match changes {
                Ok((tracked, untracked)) if tracked + untracked > 0 => {
                    files += (tracked + untracked) as u32;
                    WorkspaceGitState::Uncommitted
                }
                Ok(_) => match git.get_branch_status(&r.repo.path, &branch, &r.target_branch) {
                    Ok((0, _)) => WorkspaceGitState::Merged,
                    Ok(_) => WorkspaceGitState::Unmerged,
                    Err(_) => WorkspaceGitState::Unknown,
                },
                Err(_) => WorkspaceGitState::Unknown,
            };
            state = state.max(Some(one));
        }
        (state.unwrap_or(WorkspaceGitState::Unknown), files)
    })
    .await
    .unwrap_or((WorkspaceGitState::Unknown, 0))
}

async fn preview_of(pool: &SqlitePool, id: Uuid) -> Result<ProjectDeletionPreview, ApiError> {
    let child_board_count: u32 =
        sqlx::query_scalar("SELECT COUNT(*) FROM projects WHERE parent_id = ?")
            .bind(id)
            .fetch_one(pool)
            .await?;
    let mut workspaces = Vec::new();
    for (w, card) in linked(pool, id).await? {
        let kept = kept_reason(pool, &w, false).await?;
        let (git, uncommitted_files) = match kept {
            None => {
                let (state, files) = git_state(pool, &w).await;
                (Some(state), files)
            }
            Some(_) => (None, 0),
        };
        workspaces.push(ProjectDeletionWorkspace {
            running: ExecutionProcess::has_running_non_dev_server_processes_for_workspace(
                pool, w.id,
            )
            .await?,
            id: w.id,
            card,
            branch: w.branch,
            kept,
            git,
            uncommitted_files,
        });
    }
    Ok(ProjectDeletionPreview {
        child_board_count,
        workspaces,
    })
}

/// Side effects on the running system, faked in tests.
trait Effects {
    /// Stop the project's crews and retire its captain.
    async fn retire(&self, workspaces: &[Workspace], captain: Option<Workspace>);
    async fn delete(&self, workspace: Workspace) -> Result<(), ApiError>;
}

impl Effects for DeploymentImpl {
    async fn retire(&self, workspaces: &[Workspace], captain: Option<Workspace>) {
        let pool = &self.db().pool;
        if let Some(captain) = captain {
            super::local_kanban::retire_captain(self, captain).await;
        }
        for w in workspaces {
            if let Err(e) = SessionWakeup::cancel_all_pending_for_workspace(pool, w.id).await {
                tracing::warn!("failed to cancel wake-ups of {}: {e}", w.id);
            }
            self.container().try_stop(w, false).await;
        }
    }

    async fn delete(&self, workspace: Workspace) -> Result<(), ApiError> {
        delete_workspace_strict(self, workspace).await
    }
}

async fn delete_one(
    pool: &SqlitePool,
    fx: &impl Effects,
    id: Uuid,
    confirmed: Option<&BTreeSet<Uuid>>,
    retry: bool,
) -> Result<WorkspaceDeletionResult, ApiError> {
    use WorkspaceDeletionStatus as Status;
    let result = |status, kept, detail| WorkspaceDeletionResult {
        id,
        status,
        kept,
        detail,
    };
    let Some(w) = Workspace::find_by_id(pool, id).await? else {
        return Ok(result(Status::Deleted, None, None));
    };
    if IssueWorkspace::find_issue_and_project_by_workspace(pool, id)
        .await?
        .is_some()
        && retry
    {
        // The old links went with the project, so this one is someone else's.
        return Ok(result(
            Status::Kept,
            Some(KeptWorkspaceReason::OtherProject),
            None,
        ));
    }
    match confirmed {
        None => return Ok(result(Status::Unverified, None, None)),
        Some(set) if !set.contains(&id) => {
            return Ok(result(
                Status::Kept,
                Some(KeptWorkspaceReason::NotInProject),
                None,
            ));
        }
        Some(_) => {}
    }
    if let Some(reason) = kept_reason(pool, &w, retry).await? {
        return Ok(result(Status::Kept, Some(reason), None));
    }
    if ExecutionProcess::has_running_non_dev_server_processes_for_workspace(pool, id).await? {
        return Ok(result(Status::Running, None, None));
    }
    Ok(match fx.delete(w).await {
        Ok(()) => result(Status::Deleted, None, None),
        Err(e) => result(Status::Failed, None, Some(e.to_string())),
    })
}

async fn run(
    pool: &SqlitePool,
    fx: &impl Effects,
    project: Uuid,
    ids: Vec<Uuid>,
) -> DeleteProjectResponse {
    let mut confirmed = CONFIRMED.lock().await;
    let ids: BTreeSet<Uuid> = ids.into_iter().collect();
    let prepared: Result<bool, ApiError> = async {
        if Project::find_by_id(pool, project).await?.is_none() {
            return Ok(true);
        }
        // Read everything first: the card links go with the project.
        let workspaces: Vec<Workspace> = linked(pool, project)
            .await?
            .into_iter()
            .map(|(w, _)| w)
            .collect();
        let captain = Workspace::find_captain(pool, Some(project)).await?;
        delete_project_record(pool, project).await?;
        confirmed.insert(
            project,
            workspaces
                .iter()
                .map(|w| w.id)
                .filter(|id| ids.contains(id))
                .collect(),
        );
        fx.retire(&workspaces, captain).await;
        Ok(false)
    }
    .await;
    let retry = match prepared {
        Ok(already_gone) => already_gone,
        Err(e) => {
            return DeleteProjectResponse {
                project_deleted: false,
                error: Some(e.to_string()),
                results: Vec::new(),
            };
        }
    };
    let mut results = Vec::new();
    for id in ids {
        // A workspace confirmed in this very request keeps the worktree check.
        let one = delete_one(pool, fx, id, confirmed.get(&project), retry).await;
        results.push(one.unwrap_or_else(|e| WorkspaceDeletionResult {
            id,
            status: WorkspaceDeletionStatus::Failed,
            kept: None,
            detail: Some(e.to_string()),
        }));
    }
    DeleteProjectResponse {
        project_deleted: true,
        error: None,
        results,
    }
}

pub(crate) async fn preview(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
) -> Result<Json<ProjectDeletionPreview>, ApiError> {
    Ok(Json(preview_of(&deployment.db().pool, id).await?))
}

pub(crate) async fn delete(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
    Json(request): Json<DeleteProjectRequest>,
) -> Result<Json<DeleteProjectResponse>, ApiError> {
    // Spawned so a dropped connection cannot cancel a half-done cleanup.
    let task = tokio::spawn(async move {
        run(
            &deployment.db().pool,
            &deployment,
            id,
            request.workspace_ids,
        )
        .await
    });
    task.await
        .map(Json)
        .map_err(|e| ApiError::Conflict(e.to_string()))
}

#[cfg(test)]
mod tests;
