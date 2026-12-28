//! Git results are system events. Never call the manual interrupt/resume path.
use std::sync::LazyLock;

use axum::{Json, extract::State, response::Json as ResponseJson};
use db::models::{
    execution_process::{ExecutionProcess, ExecutionProcessRunReason, ExecutionProcessStatus},
    pending_git_confirmation::GIT_CONFIRMATION_MARKER,
    workspace::{Workspace, WorkspaceKind},
};
use deployment::Deployment;
use executors::executors::BaseCodingAgent;
use serde::Deserialize;
use services::services::container::{ContainerService, LiveSteerAttempt};
use tokio::sync::broadcast;
use utils::response::ApiResponse;
use uuid::Uuid;

use crate::{DeploymentImpl, error::ApiError};

pub(crate) static WAKE: LazyLock<broadcast::Sender<Uuid>> =
    LazyLock::new(|| broadcast::channel(128).0);

pub(super) fn wake(workspace: Uuid, urgent: bool) {
    tokio::spawn(async move {
        if !urgent {
            tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        }
        let _ = WAKE.send(workspace);
    });
}

#[derive(sqlx::FromRow)]
pub(crate) struct Notice {
    id: Uuid,
    pub(crate) notice_id: Uuid,
    notice: String,
    created_at: chrono::DateTime<chrono::Utc>,
}

pub(crate) async fn pending(
    pool: &sqlx::SqlitePool,
    workspace: Uuid,
    session: Uuid,
    project: Option<Uuid>,
) -> Result<Vec<Notice>, sqlx::Error> {
    sqlx::query_as(
        "SELECT id,notice_id,notice,created_at FROM pending_git_confirmations
        WHERE captain_workspace_id=? AND captain_session_id=? AND notice_id IS NOT NULL
        AND (?3 IS NULL OR project_id IS NULL OR project_id=?3)
        AND status IN ('approved','denied','pending') ORDER BY urgent DESC,created_at,id LIMIT 16",
    )
    .bind(workspace)
    .bind(session)
    .bind(project)
    .fetch_all(pool)
    .await
}

pub(crate) fn message(batch: &[Notice]) -> String {
    let mut text = GIT_CONFIRMATION_MARKER.to_owned();
    for item in batch {
        text.push_str(&format!("\n{}\nConfirmation ID: {}", item.notice, item.id));
    }
    text
}

// Compare the receipt, not just the confirmation: a retry may already have replaced a failure.
pub(crate) async fn ack(
    pool: &sqlx::SqlitePool,
    batch: &[Notice],
) -> Result<Vec<Uuid>, sqlx::Error> {
    let mut received = vec![];
    if batch.is_empty() {
        return Ok(received);
    }
    let mut tx = pool.begin().await?;
    for n in batch {
        let update = sqlx::query(
            "UPDATE pending_git_confirmations SET notice=NULL, notice_id=NULL WHERE id=? AND notice_id=?"
        ).bind(n.id).bind(n.notice_id).execute(&mut *tx).await?;
        if update.rows_affected() == 1 {
            received.push(n.id);
        }
    }
    tx.commit().await?;
    Ok(received)
}

fn native(agent: Option<BaseCodingAgent>) -> bool {
    matches!(
        agent,
        Some(BaseCodingAgent::ClaudeCode | BaseCodingAgent::Codex)
    )
}

fn waiting(entry: &serde_json::Value, id: Uuid) -> bool {
    let kind = &entry["entry_type"];
    if kind["type"] != "tool_use" || kind["status"]["status"] != "success" {
        return false;
    }
    let tool = kind["tool_name"].as_str().unwrap_or_default();
    if !matches!(
        tool.rsplit(':').next(),
        Some("merge_issue" | "push_issue" | "create_release_tag")
    ) {
        return false;
    }
    // Claude returns structured JSON; Codex can wrap it in a text block.
    // Never match arguments, user text or an unrelated tool's output.
    let value = &kind["action_type"]["result"]["value"];
    let parsed;
    let result = if let Some(raw) = value.as_str() {
        let Ok(json) = serde_json::from_str::<serde_json::Value>(raw) else {
            return false;
        };
        parsed = json;
        &parsed
    } else {
        value
    };
    result["status"] == "awaiting_owner_confirmation" && result["confirmation_id"] == id.to_string()
}

pub(crate) async fn try_live(
    deployment: &DeploymentImpl,
    turn: &ExecutionProcess,
    batch: &[Notice],
) -> anyhow::Result<()> {
    let [n] = batch else { return Ok(()) };
    let action = turn.executor_action()?;
    if !native(action.base_executor())
        || action.interactive_config().is_some()
        || turn.started_at > n.created_at
        || deployment
            .approvals()
            .pending_targets()
            .iter()
            .any(|(_, pid, _)| *pid == turn.id)
    {
        return Ok(());
    }
    let Some(store) = deployment.container().get_msg_store_by_id(&turn.id).await else {
        return Ok(());
    };
    if !store
        .latest_activity()
        .is_some_and(|entry| waiting(&entry, n.id))
    {
        return Ok(());
    }
    if matches!(
        deployment
            .container()
            .try_steer_running_process(turn, &message(batch))
            .await?,
        LiveSteerAttempt::DeliveredInPlace
    ) {
        crate::captain_loop::clear_owner_chat_prompt(turn.session_id);
        ack(&deployment.db().pool, batch).await?;
        tracing::info!(execution=%turn.id, confirmation=%n.id,"Captain received Git result in place");
    }
    Ok(())
}

#[derive(Deserialize)]
pub(super) struct Collect {
    workspace: Uuid,
    project: Uuid,
}

// Headed sessions can be sitting at a permission prompt. Return results through
// the next Captain board read instead of synthesizing terminal input.
pub(super) async fn collect(
    State(deployment): State<DeploymentImpl>,
    Json(req): Json<Collect>,
) -> Result<ResponseJson<ApiResponse<Vec<String>>>, ApiError> {
    let pool = &deployment.db().pool;
    let mut results = vec![];
    if crate::captain_loop::active(req.workspace).is_some() {
        return Ok(ResponseJson(ApiResponse::success(results)));
    }
    if let Some(ws) = Workspace::find_by_id(pool, req.workspace).await?
        && ws.kind == Some(WorkspaceKind::Orchestrator)
        && !ws.archived
        && Workspace::captain_project_id(pool, ws.id)
            .await?
            .is_none_or(|id| id == req.project)
        && let Some(turn) = ExecutionProcess::find_latest_by_workspace_and_run_reason(
            pool,
            ws.id,
            &ExecutionProcessRunReason::CodingAgent,
        )
        .await?
        && turn.status == ExecutionProcessStatus::Running
        && turn
            .executor_action()
            .ok()
            .and_then(|a| a.base_executor())
            .is_some_and(|a| a.is_headed())
    {
        let batch = pending(pool, ws.id, turn.session_id, Some(req.project)).await?;
        // Only one of two concurrent list_issues calls may consume each receipt.
        let received = ack(pool, &batch).await?;
        results.extend(
            batch
                .into_iter()
                .filter(|n| received.contains(&n.id))
                .map(|n| format!("{} {}", n.id, n.notice)),
        );
    }
    Ok(ResponseJson(ApiResponse::success(results)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn all_executors_only_protocol_steering_is_automatic() {
        use BaseCodingAgent::*;
        for agent in [
            ClaudeCode,
            Codex,
            ClaudeCodeHeaded,
            OpencodeHeaded,
            Amp,
            CursorAgent,
            Gemini,
            Opencode,
            QwenCode,
            Copilot,
            Droid,
            Antigravity,
            MimoCode,
        ] {
            assert_eq!(
                native(Some(agent)),
                agent.supports_captain()
                    && !agent.is_headed()
                    && agent.steer_mode() == executors::executors::SteerMode::NativeMidTurn,
                "{agent:?}"
            );
        }
        assert!(!native(None));
    }
    #[test]
    fn match_only_successful_git_result_for_this_confirmation() {
        let id = Uuid::new_v4();
        let output = json!({"status":"awaiting_owner_confirmation","confirmation_id":id});
        let mut entry = json!({"entry_type":{"type":"tool_use","tool_name":"mcp:hivekanban:merge_issue","status":{"status":"success"},"action_type":{"arguments":output,"result":{"value":output}}}});
        assert!(waiting(&entry, id));
        assert!(!waiting(&entry, Uuid::new_v4()));
        entry["entry_type"]["action_type"]["result"]["value"] = json!(output.to_string());
        assert!(waiting(&entry, id));
        entry["entry_type"]["tool_name"] = json!("list_issues");
        assert!(!waiting(&entry, id));
        entry["entry_type"]["tool_name"] = json!("push_issue");
        entry["entry_type"]["action_type"]["result"] = json!(null);
        assert!(!waiting(&entry, id));
    }
    #[tokio::test]
    async fn priority_session_isolation_and_stale_ack() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE pending_git_confirmations(id BLOB, captain_workspace_id BLOB,captain_session_id BLOB, project_id BLOB,created_at TEXT, status TEXT,notice_id BLOB,notice TEXT,urgent INTEGER)").execute(&pool).await.unwrap();
        let ws = Uuid::new_v4();
        let sid = Uuid::new_v4();
        for (session, urgent, text) in [
            (sid, 0, "success"),
            (sid, 1, "failed"),
            (Uuid::new_v4(), 1, "other"),
        ] {
            sqlx::query("INSERT INTO pending_git_confirmations VALUES(randomblob(16),?,?,NULL,datetime('now'),'approved',randomblob(16),?,?)").bind(ws).bind(session).bind(text).bind(urgent).execute(&pool).await.unwrap();
        }
        sqlx::query("UPDATE pending_git_confirmations SET project_id=randomblob(16)")
            .execute(&pool)
            .await
            .unwrap();
        assert!(
            pending(&pool, ws, sid, Some(Uuid::new_v4()))
                .await
                .unwrap()
                .is_empty()
        );
        let batch = pending(&pool, ws, sid, None).await.unwrap();
        assert_eq!(batch.len(), 2);
        assert_eq!(batch[0].notice, "failed");
        assert!(crate::captain_loop::is_system_or_tick_prompt(&message(
            &batch
        )));
        sqlx::query("UPDATE pending_git_confirmations SET notice_id=randomblob(16),notice='retry' WHERE notice='failed'").execute(&pool).await.unwrap();
        assert_eq!(ack(&pool, &batch).await.unwrap(), vec![batch[1].id]);
        assert!(ack(&pool, &batch).await.unwrap().is_empty());
        assert_eq!(
            pending(&pool, ws, sid, None).await.unwrap()[0].notice,
            "retry"
        );
    }
}
