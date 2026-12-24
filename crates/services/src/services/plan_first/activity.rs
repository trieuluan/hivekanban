//! Plan activity is independent of revision snapshots and never grants approval.
use super::*;
use sqlx::SqliteConnection;

#[derive(Serialize, sqlx::FromRow)]
pub struct Event {
    execution: Uuid,
    actor: String,
    action: String,
    reason: String,
    occurred_at: String,
}

pub async fn recent(pool: &SqlitePool, issue: Uuid) -> sqlx::Result<Vec<Event>> {
    sqlx::query_as("SELECT execution,actor,action,reason,occurred_at FROM plan_activity WHERE issue=? ORDER BY id DESC LIMIT 20")
        .bind(issue).fetch_all(pool).await
}

pub(super) async fn replan(
    conn: &mut SqliteConnection,
    issue: Uuid,
    execution: Uuid,
    actor: &str,
    reason: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO plan_activity(issue,execution,action,actor,reason) VALUES(?,?,'replan',?,?)",
    )
    .bind(issue)
    .bind(execution)
    .bind(actor)
    .bind(reason.chars().take(500).collect::<String>())
    .execute(conn)
    .await?;
    Ok(())
}

// Never prevent a stop if activity recording fails.
pub async fn stop_request(
    pool: &SqlitePool,
    workspace: Option<Uuid>,
    execution: Option<Uuid>,
    actor: &str,
    reason: &str,
) {
    if let Err(error)=sqlx::query("INSERT INTO plan_activity(issue,execution,action,actor,reason)
        SELECT i.id,e.id,'stop_requested',?,? FROM execution_processes e
        JOIN sessions s ON s.id=e.session_id JOIN issue_workspaces l ON l.workspace_id=s.workspace_id
        JOIN issues i ON i.id=l.issue_id
        WHERE (s.workspace_id=? OR e.id=?) AND e.run_reason='codingagent'
          AND e.status='running' AND e.dropped=0 AND i.completed_at IS NULL
          AND json_extract(i.extension_metadata,'$.plan_workflow.enabled')=1
          AND json_extract(i.extension_metadata,'$.plan_workflow.status') IN ('planning','captain_review','awaiting_approval')")
        .bind(actor).bind(reason.chars().take(500).collect::<String>()).bind(workspace).bind(execution).execute(pool).await {
        tracing::warn!(%error,"Could not record plan stop request");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn stop_request_and_outcome_are_distinct_and_scoped() -> Result<()> {
        let (pool, id) = super::super::super::remediation::tests::fixture().await;
        sqlx::query("UPDATE issues SET extension_metadata=?")
            .bind(json!({"plan_workflow":{"enabled":true,"status":"planning"}}).to_string())
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO execution_processes(id,session_id,run_reason,status) VALUES(?1,?1,'codingagent','running')").bind(id).execute(&pool).await?;
        stop_request(&pool, None, Some(Uuid::new_v4()), "mcp", "execution_stop").await;
        stop_request(&pool, Some(id), None, "owner_ui", "workspace_stop").await;
        assert_eq!(recent(&pool, id).await?.len(), 1);
        sqlx::query("UPDATE execution_processes SET status='killed'")
            .execute(&pool)
            .await?;
        stop_request(&pool, None, Some(id), "mcp", "execution_stop").await;
        let events = recent(&pool, id).await?;
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].action, "killed");
        assert_eq!(events[1].actor, "owner_ui");
        assert_eq!(events[1].execution, events[0].execution);
        Ok(())
    }
}
