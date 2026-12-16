use axum::{
    Json, Router,
    extract::{Path, Query, State},
    response::Json as ResponseJson,
    routing::{get, post},
};
use chrono::Utc;
use db::models::{
    execution_process::{ExecutionProcess, ExecutionProcessError},
    issue::Issue as DbIssue,
    issue_workspace::IssueWorkspace,
    pending_git_confirmation::{
        CreatePendingGitConfirmationInput, GIT_CONFIRMATION_MARKER, PendingGitActionKind,
        PendingGitConfirmation, PendingGitConfirmationStatus,
    },
    repo::Repo,
    scratch::DraftFollowUpData,
    session::Session,
    workspace::Workspace,
    workspace_repo::WorkspaceRepo,
};
use deployment::Deployment;
use git::GitServiceError;
use serde::{Deserialize, Serialize};
use utils::response::ApiResponse;
use uuid::Uuid;

use crate::{
    DeploymentImpl,
    error::ApiError,
    routes::{
        repo::{
            CreateReleaseTagRequest, CreateReleaseTagResponse, execute_release_tag_authorized,
            preflight_release_tag,
        },
        sessions::run_follow_up,
        workspaces::git::{
            PushTarget, PushWorkspaceRequest, ShipIssueWorkspacesRequest,
            execute_merge_workspace_authorized, execute_ship_issue_authorized,
            preflight_merge_workspace, preflight_push_workspace, preflight_ship_issue,
            validate_issue_revision_approval,
        },
    },
    wakeup_scheduler::resolve_session_executor_config,
};

pub fn router() -> Router<DeploymentImpl> {
    Router::new()
        .route("/git-confirmations", get(list_pending_git_confirmations))
        .route("/git-confirmations/request", post(request_git_confirmation))
        .route(
            "/git-confirmations/issue/{issue_id}",
            get(get_pending_git_confirmation_for_issue),
        )
        .route(
            "/git-confirmations/{id}/confirm",
            post(confirm_git_confirmation),
        )
        .route("/git-confirmations/{id}/deny", post(deny_git_confirmation))
}

#[derive(Debug, Deserialize)]
pub struct ListGitConfirmationsQuery {
    pub captain_workspace_id: Uuid,
    #[serde(default)]
    pub project_id: Option<Uuid>,
}

async fn list_pending_git_confirmations(
    State(deployment): State<DeploymentImpl>,
    Query(query): Query<ListGitConfirmationsQuery>,
) -> Result<ResponseJson<ApiResponse<Vec<PendingGitConfirmation>>>, ApiError> {
    let pool = &deployment.db().pool;
    let project_id = match query.project_id {
        Some(pid) => Some(pid),
        None => Workspace::captain_project_id(pool, query.captain_workspace_id).await?,
    };
    let rows = PendingGitConfirmation::list_pending_for_captain(
        pool,
        query.captain_workspace_id,
        project_id,
    )
    .await?;
    Ok(ResponseJson(ApiResponse::success(rows)))
}

async fn get_pending_git_confirmation_for_issue(
    State(deployment): State<DeploymentImpl>,
    Path(issue_id): Path<Uuid>,
) -> Result<ResponseJson<ApiResponse<Option<PendingGitConfirmation>>>, ApiError> {
    let row =
        PendingGitConfirmation::find_pending_for_issue(&deployment.db().pool, issue_id).await?;
    Ok(ResponseJson(ApiResponse::success(row)))
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RequestGitConfirmationPayload {
    ShipIssue {
        issue_id: Uuid,
        #[serde(default)]
        repo_id: Option<Uuid>,
        #[serde(default)]
        captain_workspace_id: Option<Uuid>,
        request: ShipIssueWorkspacesRequest,
    },
    MergeWorkspace {
        issue_id: Option<Uuid>,
        workspace_id: Uuid,
        repo_id: Uuid,
        #[serde(default)]
        captain_workspace_id: Option<Uuid>,
    },
    PushWorkspace {
        issue_id: Option<Uuid>,
        workspace_id: Uuid,
        repo_id: Uuid,
        #[serde(default)]
        force: bool,
        #[serde(default)]
        target: PushTarget,
        #[serde(default)]
        captain_workspace_id: Option<Uuid>,
    },
    ReleaseTag {
        repo_id: Uuid,
        #[serde(default)]
        project_id: Option<Uuid>,
        tag_name: String,
        #[serde(default)]
        message: Option<String>,
        #[serde(default = "default_true")]
        push_target_branch: bool,
        #[serde(default)]
        expected_head_oid: Option<String>,
        #[serde(default)]
        captain_workspace_id: Option<Uuid>,
    },
}

fn default_true() -> bool {
    true
}

/// Canonical payload stored in `pending_git_confirmations.request_payload_json`.
/// Excludes transient routing metadata (`captain_workspace_id`) so retries from
/// global vs project `/mcp` endpoints remain idempotent.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum StoredGitConfirmationPayload {
    ShipIssue {
        issue_id: Uuid,
        repo_id: Option<Uuid>,
        request: ShipIssueWorkspacesRequest,
    },
    MergeWorkspace {
        workspace_id: Uuid,
        repo_id: Uuid,
    },
    PushWorkspace {
        workspace_id: Uuid,
        repo_id: Uuid,
        force: bool,
        target: PushTarget,
    },
    ReleaseTag {
        repo_id: Uuid,
        project_id: Option<Uuid>,
        tag_name: String,
        message: Option<String>,
        push_target_branch: bool,
        annotation_msg: String,
        expected_head_oid: String,
    },
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RequestGitConfirmationResponse {
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confirmation_id: Option<Uuid>,
    #[serde(default)]
    pub reused: bool,
    pub action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repo_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_tag: Option<CreateReleaseTagResponse>,
    pub message: String,
}

#[derive(Debug, Deserialize)]
pub struct DenyGitConfirmationRequest {
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ConfirmGitConfirmationResponse {
    pub confirmation_id: Uuid,
    pub status: PendingGitConfirmationStatus,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_tag: Option<CreateReleaseTagResponse>,
}

async fn resolve_captain_target(
    pool: &sqlx::SqlitePool,
    provided_captain_ws: Option<Uuid>,
    project_id: Option<Uuid>,
) -> Result<(Uuid, Option<Uuid>), ApiError> {
    let captain_ws = if let Some(ws_id) = provided_captain_ws
        && let Some(ws) = Workspace::find_by_id(pool, ws_id).await?
        && !ws.archived
    {
        ws
    } else if let Some(pid) = project_id
        && let Some(ws) = Workspace::find_captain(pool, Some(pid)).await?
    {
        ws
    } else if let Some(ws) = Workspace::find_captain(pool, None).await? {
        ws
    } else {
        return Err(ApiError::BadRequest(
            "Không tìm thấy Captain workspace đang hoạt động để gửi thẻ xác nhận.".into(),
        ));
    };

    let captain_session_id = Session::find_latest_by_workspace_id(pool, captain_ws.id)
        .await?
        .map(|s| s.id);

    Ok((captain_ws.id, captain_session_id))
}

async fn resolve_issue_for_workspace(
    pool: &sqlx::SqlitePool,
    workspace_id: Uuid,
    hint_issue_id: Option<Uuid>,
) -> Result<DbIssue, ApiError> {
    let issue_id = if let Some(id) = hint_issue_id {
        id
    } else if let Some((id, _)) =
        IssueWorkspace::find_issue_and_project_by_workspace(pool, workspace_id).await?
    {
        id
    } else {
        return Err(ApiError::BadRequest(
            "merge/push requires a linked issue".into(),
        ));
    };

    DbIssue::find_by_id(pool, issue_id)
        .await?
        .ok_or_else(|| ApiError::BadRequest("linked issue not found".into()))
}

fn awaiting_owner_message() -> String {
    "Owner confirmation card posted in chat (no timeout). Do NOT retry or poll this tool, and do NOT move the card to Done yet. Mention this new decision once and end your turn cleanly; HiveKanban will execute the git action directly and notify your session when the owner confirms or denies.".to_string()
}

async fn repo_auto_confirms_owner_git_push(
    pool: &sqlx::SqlitePool,
    repo_id: Option<Uuid>,
    workspace_id: Option<Uuid>,
) -> bool {
    if let Some(id) = repo_id {
        return Repo::find_by_id(pool, id)
            .await
            .ok()
            .flatten()
            .is_some_and(|r| r.auto_confirm_owner_git_push);
    }
    if let Some(ws_id) = workspace_id {
        return WorkspaceRepo::find_repos_for_workspace(pool, ws_id)
            .await
            .ok()
            .is_some_and(|repos| {
                !repos.is_empty() && repos.iter().all(|r| r.auto_confirm_owner_git_push)
            });
    }
    false
}

async fn request_git_confirmation(
    State(deployment): State<DeploymentImpl>,
    Json(payload): Json<RequestGitConfirmationPayload>,
) -> Result<ResponseJson<ApiResponse<RequestGitConfirmationResponse>>, ApiError> {
    let pool = &deployment.db().pool;

    match payload {
        RequestGitConfirmationPayload::ShipIssue {
            issue_id,
            repo_id,
            captain_workspace_id,
            mut request,
        } => {
            request.await_approval = false;
            let issue = DbIssue::find_by_id(pool, issue_id)
                .await?
                .ok_or_else(|| ApiError::NotFound("Issue not found".into()))?;
            let preflight = preflight_ship_issue(&deployment, issue_id, &request).await?;
            let head_oid = preflight.primary_head_oid.clone();
            let ws_id = preflight.primary_ws.id;

            // Fast-path: local-only ship whose HEAD already matches owner's revision approval
            // OR when called during a direct owner chat turn (not background auto-tick).
            let resolved_captain =
                resolve_captain_target(pool, captain_workspace_id, Some(issue.project_id))
                    .await
                    .ok();
            let revision_approved =
                validate_issue_revision_approval(&issue, head_oid.as_deref()).is_ok();
            let owner_chat_authorized = resolved_captain
                .as_ref()
                .and_then(|(_, sid)| *sid)
                .is_some_and(crate::captain_loop::is_owner_chat_turn);
            let can_fast_path_local = !request.push && (revision_approved || owner_chat_authorized);
            let can_fast_path_push = request.push
                && owner_chat_authorized
                && repo_auto_confirms_owner_git_push(pool, repo_id, Some(ws_id)).await;
            if can_fast_path_local || can_fast_path_push {
                let api_resp =
                    execute_ship_issue_authorized(&deployment, &preflight, &request).await?;
                if !api_resp.is_success() {
                    let err_msg = api_resp
                        .message()
                        .map(ToString::to_string)
                        .unwrap_or_else(|| "Ship workspace failed".to_string());
                    return Err(ApiError::BadRequest(err_msg));
                }
                if let Some(data) = api_resp.into_data() {
                    if let Some(failure) = &data.failed_at {
                        return Err(ApiError::BadRequest(format!(
                            "Rebase conflict on {}: {}",
                            failure.target_branch, failure.message
                        )));
                    }
                    if request.push && !data.pushed {
                        let push_err = data
                            .push_error
                            .clone()
                            .unwrap_or_else(|| "Push remote chưa hoàn tất".to_string());
                        return Err(ApiError::BadRequest(push_err));
                    }
                }
                let message = if request.push {
                    "Ship/merge + push executed immediately (authorized by repo setting & owner's direct chat request)."
                } else if revision_approved {
                    "Ship/merge executed immediately using existing revision approval."
                } else {
                    "Ship/merge executed immediately (authorized by owner's direct chat request)."
                };
                return Ok(ResponseJson(ApiResponse::success(
                    RequestGitConfirmationResponse {
                        status: "executed".to_string(),
                        confirmation_id: None,
                        reused: false,
                        action: "merge".to_string(),
                        workspace_id: Some(ws_id),
                        repo_id,
                        release_tag: None,
                        message: message.to_string(),
                    },
                )));
            }

            let (cap_ws_id, cap_session_id) = match resolved_captain {
                Some(target) => target,
                None => {
                    resolve_captain_target(pool, captain_workspace_id, Some(issue.project_id))
                        .await?
                }
            };
            let stored = StoredGitConfirmationPayload::ShipIssue {
                issue_id,
                repo_id,
                request: ShipIssueWorkspacesRequest {
                    workspace_ids: request.workspace_ids,
                    mode: request.mode,
                    push: request.push,
                    archive_unselected: request.archive_unselected,
                    await_approval: false,
                },
            };
            let target_owner = crate::routes::workspaces::lineage::resolve_target_workspace_owner(
                pool,
                issue.project_id,
                Some(ws_id),
                &preflight.root_label,
            )
            .await?;
            let summary = serde_json::json!({
                "action": "merge",
                "issue_id": issue.id.to_string(),
                "issue_key": issue.simple_id,
                "project_id": issue.project_id.to_string(),
                "workspace_id": ws_id.to_string(),
                "branch": preflight.chain_label,
                "destination": preflight.root_label,
                "destination_kind": if target_owner.is_some() { "parent_workspace" } else { "root_branch" },
                "destination_issue_key": target_owner.as_ref().map(|(_, _, key)| key.as_str()),
                "head_sha": head_oid,
                "push_after": request.push,
            })
            .to_string();

            let (row, reused) = PendingGitConfirmation::upsert_pending(
                pool,
                CreatePendingGitConfirmationInput {
                    project_id: Some(issue.project_id),
                    captain_workspace_id: cap_ws_id,
                    captain_session_id: cap_session_id,
                    issue_id: Some(issue.id),
                    workspace_id: Some(ws_id),
                    repo_id,
                    action_kind: PendingGitActionKind::ShipIssue,
                    request_payload_json: serde_json::to_string(&stored)
                        .map_err(|e| ApiError::BadRequest(e.to_string()))?,
                    summary_json: summary,
                    expected_head_sha: head_oid,
                },
            )
            .await?;

            Ok(ResponseJson(ApiResponse::success(
                RequestGitConfirmationResponse {
                    status: "awaiting_owner_confirmation".to_string(),
                    confirmation_id: Some(row.id),
                    reused,
                    action: "merge".to_string(),
                    workspace_id: Some(ws_id),
                    repo_id,
                    release_tag: None,
                    message: awaiting_owner_message(),
                },
            )))
        }
        RequestGitConfirmationPayload::MergeWorkspace {
            issue_id,
            workspace_id,
            repo_id,
            captain_workspace_id,
        } => {
            let workspace = Workspace::find_by_id(pool, workspace_id)
                .await?
                .ok_or_else(|| ApiError::NotFound("Workspace not found".into()))?;
            let issue = resolve_issue_for_workspace(pool, workspace_id, issue_id).await?;
            let preflight = preflight_merge_workspace(&deployment, &workspace, repo_id).await?;

            let resolved_captain =
                resolve_captain_target(pool, captain_workspace_id, Some(issue.project_id))
                    .await
                    .ok();
            let revision_approved =
                validate_issue_revision_approval(&issue, preflight.head_oid.as_deref()).is_ok();
            let owner_chat_authorized = resolved_captain
                .as_ref()
                .and_then(|(_, sid)| *sid)
                .is_some_and(crate::captain_loop::is_owner_chat_turn);
            if revision_approved || owner_chat_authorized {
                execute_merge_workspace_authorized(&deployment, &workspace, &preflight).await?;
                let message = if revision_approved {
                    "Merge executed immediately using existing revision approval."
                } else {
                    "Merge executed immediately (authorized by owner's direct chat request)."
                };
                return Ok(ResponseJson(ApiResponse::success(
                    RequestGitConfirmationResponse {
                        status: "executed".to_string(),
                        confirmation_id: None,
                        reused: false,
                        action: "merge".to_string(),
                        workspace_id: Some(workspace.id),
                        repo_id: Some(repo_id),
                        release_tag: None,
                        message: message.to_string(),
                    },
                )));
            }

            let (cap_ws_id, cap_session_id) = match resolved_captain {
                Some(target) => target,
                None => {
                    resolve_captain_target(pool, captain_workspace_id, Some(issue.project_id))
                        .await?
                }
            };
            let stored = StoredGitConfirmationPayload::MergeWorkspace {
                workspace_id,
                repo_id,
            };
            let target_owner = crate::routes::workspaces::lineage::resolve_target_workspace_owner(
                pool,
                issue.project_id,
                Some(workspace.id),
                &preflight.workspace_repo.target_branch,
            )
            .await?;
            let summary = serde_json::json!({
                "action": "merge",
                "issue_id": issue.id.to_string(),
                "issue_key": issue.simple_id,
                "project_id": issue.project_id.to_string(),
                "workspace_id": workspace.id.to_string(),
                "branch": workspace.branch,
                "destination": preflight.workspace_repo.target_branch,
                "destination_kind": if target_owner.is_some() { "parent_workspace" } else { "root_branch" },
                "destination_issue_key": target_owner.as_ref().map(|(_, _, key)| key.as_str()),
                "head_sha": preflight.head_oid,
                "push_after": false,
            })
            .to_string();

            let (row, reused) = PendingGitConfirmation::upsert_pending(
                pool,
                CreatePendingGitConfirmationInput {
                    project_id: Some(issue.project_id),
                    captain_workspace_id: cap_ws_id,
                    captain_session_id: cap_session_id,
                    issue_id: Some(issue.id),
                    workspace_id: Some(workspace.id),
                    repo_id: Some(repo_id),
                    action_kind: PendingGitActionKind::MergeWorkspace,
                    request_payload_json: serde_json::to_string(&stored)
                        .map_err(|e| ApiError::BadRequest(e.to_string()))?,
                    summary_json: summary,
                    expected_head_sha: preflight.head_oid,
                },
            )
            .await?;

            Ok(ResponseJson(ApiResponse::success(
                RequestGitConfirmationResponse {
                    status: "awaiting_owner_confirmation".to_string(),
                    confirmation_id: Some(row.id),
                    reused,
                    action: "merge".to_string(),
                    workspace_id: Some(workspace.id),
                    repo_id: Some(repo_id),
                    release_tag: None,
                    message: awaiting_owner_message(),
                },
            )))
        }
        RequestGitConfirmationPayload::PushWorkspace {
            issue_id,
            workspace_id,
            repo_id,
            force,
            target,
            captain_workspace_id,
        } => {
            let workspace = Workspace::find_by_id(pool, workspace_id)
                .await?
                .ok_or_else(|| ApiError::NotFound("Workspace not found".into()))?;
            let issue = resolve_issue_for_workspace(pool, workspace_id, issue_id).await?;
            let push_req = PushWorkspaceRequest {
                repo_id,
                await_approval: false,
                target,
            };
            let preflight =
                preflight_push_workspace(&deployment, &workspace, &push_req, force).await?;

            let resolved_captain =
                resolve_captain_target(pool, captain_workspace_id, Some(issue.project_id))
                    .await
                    .ok();
            let owner_chat_authorized = resolved_captain
                .as_ref()
                .and_then(|(_, sid)| *sid)
                .is_some_and(crate::captain_loop::is_owner_chat_turn);
            if !force
                && owner_chat_authorized
                && repo_auto_confirms_owner_git_push(pool, Some(repo_id), Some(workspace.id)).await
            {
                match deployment.git().push_to_remote(
                    &preflight.push_path,
                    &preflight.branch_to_push,
                    false,
                ) {
                    Ok(_) => {
                        return Ok(ResponseJson(ApiResponse::success(
                            RequestGitConfirmationResponse {
                                status: "executed".to_string(),
                                confirmation_id: None,
                                reused: false,
                                action: "push".to_string(),
                                workspace_id: Some(workspace.id),
                                repo_id: Some(repo_id),
                                release_tag: None,
                                message: "Push executed immediately (authorized by repo setting & owner's direct chat request)."
                                    .to_string(),
                            },
                        )));
                    }
                    Err(GitServiceError::GitCLI(git::GitCliError::PushRejected(_))) => {
                        return Err(ApiError::BadRequest(
                            "Push bị remote từ chối (non-fast-forward). Cần Force Push hoặc pull/rebase trước."
                                .to_string(),
                        ));
                    }
                    Err(e) => return Err(e.into()),
                }
            }

            let (cap_ws_id, cap_session_id) = match resolved_captain {
                Some(target) => target,
                None => {
                    resolve_captain_target(pool, captain_workspace_id, Some(issue.project_id))
                        .await?
                }
            };
            let action = if force { "push_force" } else { "push" };
            let action_kind = if force {
                PendingGitActionKind::ForcePushWorkspace
            } else {
                PendingGitActionKind::PushWorkspace
            };
            let stored = StoredGitConfirmationPayload::PushWorkspace {
                workspace_id,
                repo_id,
                force,
                target,
            };
            let summary = serde_json::json!({
                "action": action,
                "issue_id": issue.id.to_string(),
                "issue_key": issue.simple_id,
                "project_id": issue.project_id.to_string(),
                "workspace_id": workspace.id.to_string(),
                "branch": workspace.branch,
                "destination": preflight.branch_to_push,
                "head_sha": preflight.head_oid,
                "push_after": false,
            })
            .to_string();

            let (row, reused) = PendingGitConfirmation::upsert_pending(
                pool,
                CreatePendingGitConfirmationInput {
                    project_id: Some(issue.project_id),
                    captain_workspace_id: cap_ws_id,
                    captain_session_id: cap_session_id,
                    issue_id: Some(issue.id),
                    workspace_id: Some(workspace.id),
                    repo_id: Some(repo_id),
                    action_kind,
                    request_payload_json: serde_json::to_string(&stored)
                        .map_err(|e| ApiError::BadRequest(e.to_string()))?,
                    summary_json: summary,
                    expected_head_sha: preflight.head_oid,
                },
            )
            .await?;

            Ok(ResponseJson(ApiResponse::success(
                RequestGitConfirmationResponse {
                    status: "awaiting_owner_confirmation".to_string(),
                    confirmation_id: Some(row.id),
                    reused,
                    action: action.to_string(),
                    workspace_id: Some(workspace.id),
                    repo_id: Some(repo_id),
                    release_tag: None,
                    message: awaiting_owner_message(),
                },
            )))
        }
        RequestGitConfirmationPayload::ReleaseTag {
            repo_id,
            project_id,
            tag_name,
            message,
            push_target_branch,
            expected_head_oid,
            captain_workspace_id,
        } => {
            let release_req = CreateReleaseTagRequest {
                tag_name,
                message: message.clone(),
                push_target_branch,
                await_approval: false,
                project_id,
                expected_head_oid,
            };
            let preflight = preflight_release_tag(&deployment, repo_id, &release_req).await?;
            let resolved_captain = resolve_captain_target(pool, captain_workspace_id, project_id)
                .await
                .ok();
            let owner_chat_authorized = resolved_captain
                .as_ref()
                .and_then(|(_, sid)| *sid)
                .is_some_and(crate::captain_loop::is_owner_chat_turn);
            if owner_chat_authorized && preflight.repo.auto_confirm_owner_git_push {
                let res = execute_release_tag_authorized(
                    &deployment,
                    &preflight.repo,
                    &preflight.tag_name,
                    &preflight.annotation_msg,
                    &preflight.snapshot.head_oid,
                    push_target_branch,
                )
                .await?;
                return Ok(ResponseJson(ApiResponse::success(
                    RequestGitConfirmationResponse {
                        status: "executed".to_string(),
                        confirmation_id: None,
                        reused: false,
                        action: "release_tag".to_string(),
                        workspace_id: None,
                        repo_id: Some(repo_id),
                        release_tag: Some(res),
                        message: "Release tag created/pushed immediately (authorized by repo setting & owner's direct chat request)."
                            .to_string(),
                    },
                )));
            }
            let (cap_ws_id, cap_session_id) = match resolved_captain {
                Some(target) => target,
                None => resolve_captain_target(pool, captain_workspace_id, project_id).await?,
            };

            let stored = StoredGitConfirmationPayload::ReleaseTag {
                repo_id,
                project_id,
                tag_name: preflight.tag_name.clone(),
                message,
                push_target_branch,
                annotation_msg: preflight.annotation_msg.clone(),
                expected_head_oid: preflight.snapshot.head_oid.clone(),
            };
            let summary = serde_json::json!({
                "action": "release_tag",
                "repo_id": preflight.repo.id.to_string(),
                "repo_name": preflight.repo_label,
                "project_id": project_id.map(|id| id.to_string()),
                "destination": preflight.snapshot.target_branch,
                "head_sha": preflight.snapshot.head_oid,
                "latest_tag": preflight.snapshot.latest_tag,
                "tag_name": preflight.tag_name,
                "message": preflight.annotation_msg,
                "push_after": preflight.push_after,
                "commits_ahead": preflight.snapshot.commits_ahead,
                "warning": preflight.warning,
            })
            .to_string();

            let (row, reused) = PendingGitConfirmation::upsert_pending(
                pool,
                CreatePendingGitConfirmationInput {
                    project_id,
                    captain_workspace_id: cap_ws_id,
                    captain_session_id: cap_session_id,
                    issue_id: None,
                    workspace_id: None,
                    repo_id: Some(repo_id),
                    action_kind: PendingGitActionKind::ReleaseTag,
                    request_payload_json: serde_json::to_string(&stored)
                        .map_err(|e| ApiError::BadRequest(e.to_string()))?,
                    summary_json: summary,
                    expected_head_sha: Some(preflight.snapshot.head_oid),
                },
            )
            .await?;

            Ok(ResponseJson(ApiResponse::success(
                RequestGitConfirmationResponse {
                    status: "awaiting_owner_confirmation".to_string(),
                    confirmation_id: Some(row.id),
                    reused,
                    action: "release_tag".to_string(),
                    workspace_id: None,
                    repo_id: Some(repo_id),
                    release_tag: None,
                    message: awaiting_owner_message(),
                },
            )))
        }
    }
}

fn check_head_drift(
    expected: Option<&str>,
    actual: Option<&str>,
    label: &str,
) -> Result<(), String> {
    if let Some(exp) = expected
        && actual != Some(exp)
    {
        return Err(format!(
            "HEAD của {label} đã thay đổi trong lúc chờ xác nhận (dự kiến {exp}, hiện tại {}). Hãy kiểm tra lại diff hoặc từ chối để Captain tạo yêu cầu mới.",
            actual.unwrap_or("unknown")
        ));
    }
    Ok(())
}

fn describe_confirmation(row: &PendingGitConfirmation) -> String {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&row.summary_json) {
        if let Some(tag) = v.get("tag_name").and_then(|s| s.as_str()) {
            let repo = v
                .get("repo_name")
                .and_then(|s| s.as_str())
                .unwrap_or("repository");
            let dest = v
                .get("destination")
                .and_then(|s| s.as_str())
                .unwrap_or("main");
            return format!("release tag `{tag}` on `{repo}` (`{dest}`)");
        }
        let issue_key = v
            .get("issue_key")
            .and_then(|s| s.as_str())
            .unwrap_or("issue");
        let action = v.get("action").and_then(|s| s.as_str()).unwrap_or("git");
        let branch = v.get("branch").and_then(|s| s.as_str()).unwrap_or("branch");
        let dest = v
            .get("destination")
            .and_then(|s| s.as_str())
            .unwrap_or("main");
        if let Some(parent_key) = v.get("destination_issue_key").and_then(|s| s.as_str()) {
            return format!("{action} for {issue_key} into {parent_key} (`{branch}` → `{dest}`)");
        }
        return format!("{action} for {issue_key} (`{branch}` → `{dest}`)");
    }
    row.action_kind.as_str().to_string()
}

async fn deliver_git_confirmation_notification(
    deployment: DeploymentImpl,
    row: PendingGitConfirmation,
    confirmed: bool,
    partial_warning: Option<String>,
    deny_reason: Option<String>,
) {
    let pool = &deployment.db().pool;
    let Ok(Some(workspace)) = Workspace::find_by_id(pool, row.captain_workspace_id).await else {
        return;
    };
    if workspace.archived {
        return;
    }

    let session = if let Some(sid) = row.captain_session_id {
        Session::find_by_id(pool, sid).await.ok().flatten()
    } else {
        None
    };
    let session = match session {
        Some(s) => s,
        None => {
            let Ok(Some(latest)) = Session::find_latest_by_workspace_id(pool, workspace.id).await
            else {
                return;
            };
            latest
        }
    };

    let Ok(executor_config) = resolve_session_executor_config(pool, &session, &workspace).await
    else {
        tracing::warn!(
            "Failed to resolve executor config for Captain notification on session {}",
            session.id
        );
        return;
    };

    let desc = describe_confirmation(&row);
    let message = if confirmed {
        if let Some(warning) = partial_warning {
            format!(
                "{GIT_CONFIRMATION_MARKER}\n[Git Confirmation Partially Executed] ⚠️ Owner confirmed {desc}. Local merge succeeded, but remote push returned an error: {warning}\nDo NOT merge again; report the push error to the owner or retry push_issue(target='target_branch') if instructed."
            )
        } else {
            let close_hint = if let Ok(v) =
                serde_json::from_str::<serde_json::Value>(&row.summary_json)
                && let Some(parent_key) = v.get("destination_issue_key").and_then(|s| s.as_str())
            {
                let issue_key = v
                    .get("issue_key")
                    .and_then(|s| s.as_str())
                    .unwrap_or("sub-issue");
                format!(
                    " Move sub-issue {issue_key} to the project's finished status; once all sub-issues of {parent_key} are closed, verify the integrated code on {parent_key} before moving {parent_key} to review."
                )
            } else if row.issue_id.is_some() {
                " If the card is ready to close, move it to the project's finished status and summarize briefly.".to_string()
            } else {
                " Summarize the completed release tag briefly for the owner.".to_string()
            };
            format!(
                "{GIT_CONFIRMATION_MARKER}\n[Git Confirmation Executed] ✓ Owner confirmed and executed {desc}.\nThe git action has already been completed by HiveKanban (do NOT call merge_issue / push_issue / create_release_tag again).{close_hint}"
            )
        }
    } else {
        let reason_line = deny_reason
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Không có ghi chú thêm");
        format!(
            "{GIT_CONFIRMATION_MARKER}\n[Git Confirmation Denied] ✕ Owner denied {desc}.\nReason: {reason_line}\nDo NOT retry the git action automatically; follow the owner's feedback."
        )
    };

    let is_running = ExecutionProcess::has_running_coding_agent_for_session(pool, session.id)
        .await
        .unwrap_or(false);
    if is_running {
        deployment.queued_message_service().enqueue_message(
            session.id,
            DraftFollowUpData {
                message,
                executor_config,
            },
        );
        return;
    }

    let message_clone = message.clone();
    let config_clone = executor_config.clone();
    let session_id = session.id;
    let res = run_follow_up(
        &deployment,
        session.clone(),
        workspace,
        message,
        executor_config,
        None,
        None,
        None,
    )
    .await;
    crate::captain_loop::clear_owner_chat_prompt(session_id);
    if let Err(err) = res {
        if matches!(
            err,
            ApiError::ExecutionProcess(ExecutionProcessError::AlreadyRunningCodingAgent { .. })
        ) {
            deployment.queued_message_service().enqueue_message(
                session.id,
                DraftFollowUpData {
                    message: message_clone,
                    executor_config: config_clone,
                },
            );
        } else {
            tracing::warn!(
                "Could not notify Captain session {} after git confirmation {}: {err:?}",
                session.id,
                row.id
            );
        }
    }
}

async fn confirm_git_confirmation(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
) -> Result<ResponseJson<ApiResponse<ConfirmGitConfirmationResponse>>, ApiError> {
    let pool = &deployment.db().pool;
    let Some(row) = PendingGitConfirmation::find_by_id(pool, id).await? else {
        return Err(ApiError::NotFound("Git confirmation not found".into()));
    };

    if row.status == PendingGitConfirmationStatus::Approved {
        return Err(ApiError::BadRequest(
            "Xác nhận Git này đã được thực thi trước đó.".into(),
        ));
    }

    if !PendingGitConfirmation::claim_executing(pool, id).await? {
        return Err(ApiError::BadRequest(
            "Yêu cầu xác nhận không ở trạng thái chờ hoặc đang được thực thi.".into(),
        ));
    }

    let payload: StoredGitConfirmationPayload =
        match serde_json::from_str(&row.request_payload_json) {
            Ok(p) => p,
            Err(e) => {
                let msg = format!("Dữ liệu yêu cầu Git bị lỗi: {e}");
                let _ = PendingGitConfirmation::requeue_pending_with_error(pool, id, &msg).await;
                return Err(ApiError::BadRequest(msg));
            }
        };

    let mut partial_warning: Option<String> = None;
    let mut release_tag_res: Option<CreateReleaseTagResponse> = None;

    let exec_result: Result<(), String> = match payload {
        StoredGitConfirmationPayload::ShipIssue {
            issue_id,
            mut request,
            ..
        } => {
            request.await_approval = false;
            match preflight_ship_issue(&deployment, issue_id, &request).await {
                Err(e) => Err(e.to_string()),
                Ok(preflight) => {
                    if let Err(drift) = check_head_drift(
                        row.expected_head_sha.as_deref(),
                        preflight.primary_head_oid.as_deref(),
                        &preflight.chain_label,
                    ) {
                        Err(drift)
                    } else {
                        match execute_ship_issue_authorized(&deployment, &preflight, &request).await
                        {
                            Err(e) => Err(e.to_string()),
                            Ok(api_resp) => {
                                if !api_resp.is_success() {
                                    Err(api_resp
                                        .message()
                                        .map(ToString::to_string)
                                        .unwrap_or_else(|| "Ship workspace failed".to_string()))
                                } else if let Some(data) = api_resp.into_data() {
                                    if let Some(failure) = &data.failed_at {
                                        let files = if failure.conflicted_files.is_empty() {
                                            String::new()
                                        } else {
                                            format!(" ({})", failure.conflicted_files.join(", "))
                                        };
                                        Err(format!(
                                            "Conflict khi rebase lên `{}`: {}{}",
                                            failure.target_branch, failure.message, files
                                        ))
                                    } else {
                                        if request.push && !data.pushed {
                                            partial_warning =
                                                data.push_error.clone().or_else(|| {
                                                    Some("Push remote chưa hoàn tất".to_string())
                                                });
                                        }
                                        Ok(())
                                    }
                                } else {
                                    Ok(())
                                }
                            }
                        }
                    }
                }
            }
        }
        StoredGitConfirmationPayload::MergeWorkspace {
            workspace_id,
            repo_id,
        } => match Workspace::find_by_id(pool, workspace_id).await {
            Err(e) => Err(e.to_string()),
            Ok(None) => Err("Workspace không còn tồn tại.".to_string()),
            Ok(Some(workspace)) => {
                match preflight_merge_workspace(&deployment, &workspace, repo_id).await {
                    Err(e) => Err(e.to_string()),
                    Ok(preflight) => {
                        if let Err(drift) = check_head_drift(
                            row.expected_head_sha.as_deref(),
                            preflight.head_oid.as_deref(),
                            &workspace.branch,
                        ) {
                            Err(drift)
                        } else {
                            execute_merge_workspace_authorized(&deployment, &workspace, &preflight)
                                .await
                                .map_err(|e| e.to_string())
                        }
                    }
                }
            }
        },
        StoredGitConfirmationPayload::PushWorkspace {
            workspace_id,
            repo_id,
            force,
            target,
        } => match Workspace::find_by_id(pool, workspace_id).await {
            Err(e) => Err(e.to_string()),
            Ok(None) => Err("Workspace không còn tồn tại.".to_string()),
            Ok(Some(workspace)) => {
                let req = PushWorkspaceRequest {
                    repo_id,
                    await_approval: false,
                    target,
                };
                match preflight_push_workspace(&deployment, &workspace, &req, force).await {
                    Err(e) => Err(e.to_string()),
                    Ok(preflight) => {
                        if let Err(drift) = check_head_drift(
                            row.expected_head_sha.as_deref(),
                            preflight.head_oid.as_deref(),
                            &preflight.branch_to_push,
                        ) {
                            Err(drift)
                        } else {
                            match deployment.git().push_to_remote(
                                &preflight.push_path,
                                &preflight.branch_to_push,
                                force,
                            ) {
                                Ok(_) => Ok(()),
                                Err(GitServiceError::GitCLI(git::GitCliError::PushRejected(_))) => {
                                    Err("Push bị remote từ chối (non-fast-forward). Cần Force Push hoặc pull/rebase trước.".to_string())
                                }
                                Err(e) => Err(e.to_string()),
                            }
                        }
                    }
                }
            }
        },
        StoredGitConfirmationPayload::ReleaseTag {
            repo_id,
            tag_name,
            push_target_branch,
            annotation_msg,
            expected_head_oid,
            ..
        } => match deployment.repo().get_by_id(pool, repo_id).await {
            Err(e) => Err(e.to_string()),
            Ok(repo) => match execute_release_tag_authorized(
                &deployment,
                &repo,
                &tag_name,
                &annotation_msg,
                &expected_head_oid,
                push_target_branch,
            )
            .await
            {
                Ok(res) => {
                    release_tag_res = Some(res);
                    Ok(())
                }
                Err(e) => Err(e.to_string()),
            },
        },
    };

    if let Err(err_msg) = exec_result {
        let _ = PendingGitConfirmation::requeue_pending_with_error(pool, id, &err_msg).await;
        return Err(ApiError::BadRequest(err_msg));
    }

    if let Some(issue_id) = row.issue_id {
        let _ = DbIssue::set_approval(
            pool,
            issue_id,
            "owner",
            row.expected_head_sha.as_deref(),
            "revision",
        )
        .await?;
    }

    PendingGitConfirmation::mark_approved(pool, id, Utc::now()).await?;

    let msg = partial_warning
        .clone()
        .unwrap_or_else(|| "Đã xác nhận và thực thi thao tác Git thành công.".to_string());

    let deployment_bg = deployment.clone();
    tokio::spawn(deliver_git_confirmation_notification(
        deployment_bg,
        row,
        true,
        partial_warning,
        None,
    ));

    Ok(ResponseJson(ApiResponse::success(
        ConfirmGitConfirmationResponse {
            confirmation_id: id,
            status: PendingGitConfirmationStatus::Approved,
            message: msg,
            release_tag: release_tag_res,
        },
    )))
}

async fn deny_git_confirmation(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
    body: Option<Json<DenyGitConfirmationRequest>>,
) -> Result<ResponseJson<ApiResponse<ConfirmGitConfirmationResponse>>, ApiError> {
    let pool = &deployment.db().pool;
    let Some(row) = PendingGitConfirmation::find_by_id(pool, id).await? else {
        return Err(ApiError::NotFound("Git confirmation not found".into()));
    };

    if row.status != PendingGitConfirmationStatus::Pending {
        return Err(ApiError::BadRequest(
            "Yêu cầu xác nhận này đã được xử lý trước đó.".into(),
        ));
    }

    let reason = body.and_then(|b| b.0.reason);
    PendingGitConfirmation::mark_denied(pool, id, reason.as_deref(), Utc::now()).await?;

    let deployment_bg = deployment.clone();
    tokio::spawn(deliver_git_confirmation_notification(
        deployment_bg,
        row,
        false,
        None,
        reason,
    ));

    Ok(ResponseJson(ApiResponse::success(
        ConfirmGitConfirmationResponse {
            confirmation_id: id,
            status: PendingGitConfirmationStatus::Denied,
            message: "Đã từ chối thao tác Git và báo lại cho Captain.".to_string(),
            release_tag: None,
        },
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn check_head_drift_rejects_mismatched_sha_and_accepts_match() {
        assert!(check_head_drift(Some("abc"), Some("abc"), "feat").is_ok());
        assert!(check_head_drift(None, Some("abc"), "feat").is_ok());
        let err = check_head_drift(Some("abc"), Some("def"), "feat").unwrap_err();
        assert!(err.contains("abc") && err.contains("def"));
    }
}
