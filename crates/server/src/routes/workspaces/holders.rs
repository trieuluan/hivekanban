//! Manual recovery is separate from workspace deletion and never accepts a PID.
use super::core::still_finished;
use crate::{DeploymentImpl, error::ApiError};
use axum::{Extension, Json, extract::State};
use db::models::workspace::Workspace;
use deployment::Deployment;
use serde::Deserialize;
use serde_json::{Value, json};
use utils::response::ApiResponse;
use uuid::Uuid;
type Response = Result<Json<ApiResponse<Value>>, ApiError>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Stop {
    ticket: Uuid,
}

fn changed() -> ApiError {
    ApiError::Conflict("Workspace or process changed. Refresh the preview.".into())
}

async fn eligible(d: &DeploymentImpl, w: &Workspace) -> Result<(), ApiError> {
    if !still_finished(&d.db().pool, w, None).await? {
        return Err(changed());
    }
    Ok(())
}

pub(super) async fn list(
    State(d): State<DeploymentImpl>,
    Extension(w): Extension<Workspace>,
) -> Response {
    eligible(&d, &w).await?;
    #[cfg(target_os = "macos")]
    return mac::list(&d, &w).await;
    #[cfg(not(target_os = "macos"))]
    Ok(Json(ApiResponse::success(
        json!({"supported":false,"items":[]}),
    )))
}

pub(super) async fn stop(
    State(d): State<DeploymentImpl>,
    Extension(w): Extension<Workspace>,
    Json(body): Json<Stop>,
) -> Response {
    #[cfg(target_os = "macos")]
    return mac::stop(&d, &w, body.ticket).await;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (body.ticket, d, w);
        Err(changed())
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use services::services::orphan::{Verified, verify};
    use std::{
        collections::HashMap,
        sync::LazyLock,
        time::{Duration, Instant},
    };
    use tokio::sync::Mutex;
    use utils::orphan::Table;
    struct Ticket {
        issued: Instant,
        workspace: Uuid,
        process: Verified,
    }
    static TICKETS: LazyLock<Mutex<HashMap<Uuid, Ticket>>> = LazyLock::new(Default::default);
    const TTL: Duration = Duration::from_secs(90);

    pub(super) async fn list(d: &DeploymentImpl, w: &Workspace) -> Response {
        let root = w.container_ref.as_deref().ok_or_else(changed)?;
        let pids = utils::worktree_guard::process_ids(std::path::Path::new(root))
            .await
            .map_err(|_| changed())?;
        let table = Table::read().await.map_err(|_| changed())?;
        let mut items = vec![];
        let mut pending = Vec::new();
        for pid in pids {
            let Some(p) = table.get(pid as i32) else {
                continue;
            };
            let mut row = json!({"pid":pid,"name":p.name,"started":p.start,"group":p.group});
            if let Some(process) = verify(&d.db().pool, w, &table, p.pid)
                .await
                .map_err(|_| changed())?
            {
                let key = Uuid::new_v4();
                row["ticket"] = json!(key);
                row["command"] = json!(process.group.summary());
                pending.push((key, process));
            }
            items.push(row);
        }
        let mut tickets = TICKETS.lock().await;
        tickets.retain(|_, v| v.issued.elapsed() < TTL);
        if tickets.len() + pending.len() > 1024 {
            tickets.clear();
        }
        for (key, process) in pending {
            tickets.insert(
                key,
                Ticket {
                    issued: Instant::now(),
                    workspace: w.id,
                    process,
                },
            );
        }
        Ok(Json(ApiResponse::success(
            json!({"supported":true,"items":items}),
        )))
    }

    pub(super) async fn stop(d: &DeploymentImpl, w: &Workspace, key: Uuid) -> Response {
        let ticket = TICKETS.lock().await.remove(&key).ok_or_else(changed)?;
        if ticket.workspace != w.id || ticket.issued.elapsed() >= TTL {
            return Err(changed());
        }
        eligible(d, w).await?;
        let stopped = ticket
            .process
            .stop(&d.db().pool, w)
            .await
            .map_err(|_| changed())?;
        if !stopped {
            return Err(changed());
        }
        tracing::info!(workspace=%w.id,pid=ticket.process.group.leader.pid,"Stopped verified orphan group");
        Ok(Json(ApiResponse::success(json!({"stopped":true}))))
    }
}
