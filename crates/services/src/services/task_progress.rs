//! Assignment snapshots and Crew-reported evidence. Never grants rights or changes board status.
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
pub struct Item {
    pub criterion: String,
    pub state: String,
    pub detail: String,
}

#[derive(Deserialize)]
pub struct Report {
    pub execution: Uuid,
    pub items: Vec<Item>,
}

impl Report {
    pub fn valid(&self) -> bool {
        let mut seen = std::collections::HashSet::new();
        (1..=64).contains(&self.items.len())
            && self.items.iter().all(|i| {
                !i.criterion.trim().is_empty()
                    && i.criterion.len() <= 256
                    && seen.insert(i.criterion.trim())
                    && !i.detail.trim().is_empty()
                    && i.detail.len() <= 1024
                    && matches!(
                        i.state.as_str(),
                        "pending"
                            | "working"
                            | "verified"
                            | "waiting"
                            | "blocked"
                            | "owner"
                            | "uncertain"
                    )
            })
    }
}

pub async fn start(
    pool: &SqlitePool,
    execution: Uuid,
    workspace: Uuid,
    issue: Uuid,
    project: Uuid,
    contract: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO crew_task_runs(execution,workspace,issue,project,revision,contract)
        SELECT ?1,?2,?3,?4,coalesce((SELECT CASE WHEN contract=?5 THEN revision END
         FROM crew_task_runs WHERE workspace=?2 AND issue=?3 AND project=?4 AND superseded=0 ORDER BY seq DESC LIMIT 1),?6),?5
        WHERE EXISTS(SELECT 1 FROM execution_processes e JOIN sessions s ON e.session_id=s.id
         JOIN issue_workspaces l ON l.workspace_id=s.workspace_id JOIN issues i ON i.id=l.issue_id
         WHERE e.id=?1 AND s.workspace_id=?2 AND i.id=?3 AND i.project_id=?4)
        ON CONFLICT(execution) DO NOTHING")
        .bind(execution).bind(workspace).bind(issue).bind(project).bind(contract).bind(Uuid::new_v4())
        .execute(pool).await?;
    Ok(())
}

pub async fn record(
    pool: &SqlitePool,
    workspace: Uuid,
    report: Report,
) -> Result<bool, sqlx::Error> {
    if !report.valid() {
        return Ok(false);
    }
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let active: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM crew_task_runs r
        JOIN execution_processes e ON e.id=r.execution JOIN sessions s ON s.id=e.session_id
        JOIN issue_workspaces l ON l.workspace_id=r.workspace AND l.issue_id=r.issue
        JOIN issues i ON i.id=r.issue AND i.project_id=r.project
        WHERE r.workspace=?1 AND s.workspace_id=?1 AND r.execution=?2 AND r.superseded=0 AND e.status='running'
        AND e.run_reason='codingagent' AND e.dropped=0 AND NOT EXISTS(
        SELECT 1 FROM crew_task_runs n WHERE n.workspace=r.workspace AND n.seq>r.seq))",
    )
    .bind(workspace)
    .bind(report.execution)
    .fetch_one(&mut *tx)
    .await?;
    if !active {
        return Ok(false);
    }
    for item in report.items {
        sqlx::query("INSERT INTO crew_task_items(execution,criterion,state,detail) VALUES(?,?,?,?)
          ON CONFLICT(execution,criterion) DO UPDATE SET state=excluded.state,detail=excluded.detail")
          .bind(report.execution).bind(item.criterion.trim()).bind(item.state).bind(item.detail.trim())
          .execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(true)
}

pub async fn has_pending(pool: &SqlitePool, execution: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM crew_task_runs r
        JOIN issues i ON i.id=r.issue AND i.project_id=r.project
        JOIN project_statuses ps ON ps.id=i.status_id AND ps.is_terminal=0
        JOIN crew_task_items t ON t.execution=r.execution
        WHERE r.execution=? AND r.superseded=0 AND t.state IN ('working','pending')
        AND NOT EXISTS(SELECT 1 FROM execution_holds h WHERE h.issue=i.id))",
    )
    .bind(execution)
    .fetch_one(pool)
    .await
}

// Omitted criteria survive follow-ups. Never inherit evidence across a changed assignment.
pub async fn context(
    pool: &SqlitePool,
    workspace: Uuid,
    issue: Uuid,
    project: Uuid,
    budget: usize,
) -> Result<String, sqlx::Error> {
    let rows:Vec<(String,String,String,Uuid)>=sqlx::query_as("WITH latest AS (
        SELECT revision FROM crew_task_runs WHERE workspace=?1 AND issue=?2 AND project=?3 AND superseded=0 ORDER BY seq DESC LIMIT 1
    ), ranked AS (
        SELECT t.criterion,t.state,t.detail,t.execution,row_number() OVER(PARTITION BY t.criterion ORDER BY r.seq DESC) AS rn
        FROM crew_task_items t JOIN crew_task_runs r ON t.execution=r.execution
        JOIN execution_processes e ON e.id=t.execution AND e.dropped=0
        JOIN latest ON latest.revision=r.revision WHERE r.workspace=?1 AND r.issue=?2 AND r.project=?3
    ) SELECT criterion,state,detail,execution FROM ranked WHERE rn=1 ORDER BY state!='uncertain',state='verified',criterion LIMIT 129")
      .bind(workspace).bind(issue).bind(project).fetch_all(pool).await?;
    if rows.is_empty() {
        return Ok(String::new());
    }
    let state = if rows.iter().any(|r| r.1 == "uncertain") {
        "reconcile_before_retry"
    } else if rows
        .iter()
        .any(|r| matches!(r.1.as_str(), "pending" | "working"))
    {
        "partial"
    } else if rows.iter().any(|r| r.1 == "owner") {
        "decision_reported"
    } else if rows.iter().any(|r| r.1 == "blocked") {
        "obstacle_reported"
    } else if rows.iter().any(|r| r.1 == "waiting") {
        "waiting_reported"
    } else {
        "verify_coverage"
    };
    let mut out = format!(
        "\nTask progress={state}. Crew claims only (criterion, state, evidence or next step, execution). Recheck against current scope:"
    );
    for (index, row) in rows.into_iter().enumerate() {
        let line = serde_json::json!(row).to_string();
        if index == 128 || out.len() + line.len() > budget {
            out.push_str(
                "\nPartial list. Review remaining criteria and artifacts before concluding.",
            );
            break;
        }
        out.push('\n');
        out.push_str(&line);
    }
    Ok(out)
}
