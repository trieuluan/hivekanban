use crate::middleware::signed_ws::SignedWsUpgrade;
use axum::extract::ws::Message;
use futures_util::StreamExt;
use serde_json::{Value, json};
use sqlx::SqliteConnection;
use uuid::Uuid;

// No project data on this channel. Subscribe before the initial invalidation
// so a change during connection setup can't be missed.
pub(crate) async fn stream(ws: SignedWsUpgrade) -> impl axum::response::IntoResponse {
    invalidations(ws, services::services::events::attention_changes()).await
}
pub(crate) async fn invalidations(
    ws: SignedWsUpgrade,
    mut changes: tokio::sync::watch::Receiver<()>,
) -> impl axum::response::IntoResponse {
    ws.on_upgrade(|mut socket| async move {
        changes.mark_changed();
        loop {
            tokio::select! {
                result=changes.changed()=> {
                    if result.is_err(){break}
                    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                    changes.borrow_and_update();
                    if socket.send(Message::Text("refresh".into())).await.is_err(){break}
                }
                incoming=socket.next()=>match incoming {
                    Some(Ok(Message::Ping(p)))=>if socket.send(Message::Pong(p)).await.is_err(){break},
                    Some(Ok(Message::Close(_)))|Some(Err(_))|None=>break,
                    _=>{}
                }
            }
        }
    })
}

#[derive(sqlx::FromRow)]
struct Card {
    id: Uuid,
    project_id: Uuid,
    project_name: String,
    active_workspace: Option<Uuid>,
    simple_id: String,
    title: String,
    name: String,
    metadata: String,
    approved: bool,
    pending_git: bool,
    busy: bool,
    linked: bool,
    workspaces: String,
}

#[derive(serde::Serialize)]
pub(crate) struct OpenCard {
    id: Uuid,
    project: Uuid,
    simple_id: String,
    title: String,
    status: String,
}

pub(super) async fn project(
    pool: &mut SqliteConnection,
    project: Option<Uuid>,
    value: &mut Value,
    mut visit: impl FnMut(OpenCard),
) -> Result<(), sqlx::Error> {
    let cards:Vec<Card>=sqlx::query_as("SELECT i.id,i.project_id,p.name project_name,
      (SELECT w.id FROM issue_workspaces l JOIN workspaces w ON w.id=l.workspace_id WHERE l.issue_id=i.id AND w.archived=0 ORDER BY w.created_at DESC LIMIT 1) active_workspace,i.simple_id,i.title,s.name,i.extension_metadata metadata,
      i.approval_at IS NOT NULL AND i.approval_scope IS NOT NULL approved,
      EXISTS(SELECT 1 FROM pending_git_confirmations g WHERE g.issue_id=i.id AND g.status='pending') pending_git,
      EXISTS(SELECT 1 FROM issue_workspaces l JOIN sessions t ON t.workspace_id=l.workspace_id
         WHERE l.issue_id=i.id AND (EXISTS(SELECT 1 FROM execution_processes e WHERE e.session_id=t.id AND e.status='running' AND e.dropped=0 AND e.run_reason='codingagent')
          OR EXISTS(SELECT 1 FROM session_wakeups u WHERE u.session_id=t.id AND u.status='pending'))) busy,
      EXISTS(SELECT 1 FROM issue_workspaces l WHERE l.issue_id=i.id) linked,
      coalesce((SELECT group_concat(lower(hex(l.workspace_id))) FROM issue_workspaces l JOIN workspaces w ON w.id=l.workspace_id WHERE l.issue_id=i.id AND w.archived=0),'') AS workspaces
      FROM issues i JOIN projects p ON p.id=i.project_id JOIN project_statuses s ON s.id=i.status_id AND s.project_id=i.project_id
      WHERE (?1 IS NULL OR i.project_id=?1) AND NOT s.hidden AND NOT s.is_terminal ORDER BY i.sort_order,i.simple_id")
      .bind(project).fetch_all(pool).await?;
    for c in cards {
        if services::services::project_config::is_finished_status(&c.name, false) {
            continue;
        }
        let key = c.id.to_string();
        let state = value[&key]["continuation"].as_str();
        let meta: Value = serde_json::from_str(&c.metadata).unwrap_or_default();
        let plan = meta
            .pointer("/plan_workflow/status")
            .and_then(Value::as_str);
        let group = if c.pending_git
            || plan == Some("awaiting_approval")
            || meta["hivekanban_approval_proposal"].is_object()
            || meta["hivedeck_approval_proposal"].is_object()
        {
            Some("decision")
        } else if c.busy || c.approved || state == Some("stopped") || plan == Some("captain_review")
        {
            None
        } else if matches!(
            state,
            Some("awaiting_owner" | "blocked" | "turn_failed" | "unconfirmed")
        ) {
            Some("decision")
        } else if super::is_review_status_name(&c.name)
            && !matches!(plan, Some("planning" | "captain_review"))
        {
            Some("review")
        } else if meta["suggestion"] == true && !c.linked && state.is_none() {
            Some("suggestion")
        } else {
            None
        };
        let state_str = state.map(str::to_owned);
        if group.is_some() || !c.workspaces.is_empty() {
            let reason = if c.pending_git {
                "git"
            } else if plan == Some("awaiting_approval") {
                "plan"
            } else if meta["hivekanban_approval_proposal"].is_object()
                || meta["hivedeck_approval_proposal"].is_object()
            {
                "revision"
            } else {
                state_str.as_deref().unwrap_or_default()
            };
            value[&key]["attention"] = json!({
                "plan_revision": if plan == Some("awaiting_approval") { meta.pointer("/plan_workflow/snapshot/revision") } else { None },
                "plan_workspace": if plan == Some("awaiting_approval") { meta.pointer("/plan_workflow/snapshot/workspace") } else { None },
                "reason": reason,
                "project": c.project_id,
                "project_name": c.project_name,
                "workspace": c.active_workspace,
                "id": c.id,
                "simple_id": c.simple_id,
                "title": c.title,
                "group": group,
                "workspaces": c.workspaces.split(',').filter_map(|v| Uuid::parse_str(v).ok()).collect::<Vec<_>>()
            });
        }
        if plan == Some("captain_review") && state_str.as_deref() != Some("stopped") {
            if value[&key].is_null() {
                value[&key] = json!({});
            }
            value[&key]["continuation"] = json!("captain_review");
        }
        visit(OpenCard {
            id: c.id,
            project: c.project_id,
            simple_id: c.simple_id,
            title: c.title,
            status: c.name,
        });
    }
    Ok(())
}
