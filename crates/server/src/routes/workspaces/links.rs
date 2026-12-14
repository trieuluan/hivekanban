use axum::{
    Extension, Json, Router,
    extract::{Path as AxumPath, State},
    middleware::from_fn_with_state,
    response::Json as ResponseJson,
    routing::{delete, post},
};
use db::models::{issue::Issue, issue_workspace::IssueWorkspace, workspace::Workspace};
use deployment::Deployment;
use serde::Deserialize;
use utils::response::ApiResponse;
use uuid::Uuid;

use crate::{DeploymentImpl, error::ApiError, middleware::load_workspace_middleware};

#[derive(Debug, Deserialize)]
pub struct LinkWorkspaceRequest {
    pub project_id: Uuid,
    pub issue_id: Uuid,
}

pub async fn link_workspace(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Json(payload): Json<LinkWorkspaceRequest>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    let issue = Issue::find_by_id(&deployment.db().pool, payload.issue_id).await?;
    if issue.as_ref().map(|i| i.project_id) != Some(payload.project_id) {
        return Err(ApiError::BadRequest(
            "issue does not belong to the claimed project".to_string(),
        ));
    }

    if let Some(issue) = issue
        && super::origin::parse(&issue.extension_metadata)?.is_some()
    {
        let linked: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM issue_workspaces WHERE issue_id=? AND workspace_id=?)",
        )
        .bind(issue.id)
        .bind(workspace.id)
        .fetch_one(&deployment.db().pool)
        .await?;
        if !linked {
            return Err(ApiError::BadRequest(
                "Start a fresh workspace from the split issue to resolve its base".into(),
            ));
        }
    }
    // Persist the link locally. This is what makes the kanban board show the
    // workspace under its card in local-only mode.
    IssueWorkspace::link(&deployment.db().pool, payload.issue_id, workspace.id).await?;

    Ok(ResponseJson(ApiResponse::success(())))
}

pub async fn unlink_workspace(
    AxumPath(workspace_id): AxumPath<uuid::Uuid>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    IssueWorkspace::unlink_by_workspace(&deployment.db().pool, workspace_id).await?;
    Ok(ResponseJson(ApiResponse::success(())))
}

pub fn router(deployment: &DeploymentImpl) -> Router<DeploymentImpl> {
    let post_router = Router::new()
        .route("/", post(link_workspace))
        .layer(from_fn_with_state(
            deployment.clone(),
            load_workspace_middleware,
        ));

    let delete_router = Router::new().route("/", delete(unlink_workspace));

    post_router.merge(delete_router)
}
