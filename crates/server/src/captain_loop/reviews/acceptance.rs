use super::{Decision, SqlitePool, Uuid};
use sqlx::SqliteConnection;

#[derive(sqlx::FromRow, PartialEq)]
struct Candidate {
    project: Uuid,
    workspace: Uuid,
    execution: Uuid,
    turn: Uuid,
    revision: Uuid,
    contract: String,
    root: Option<String>,
    status: String,
}

// Reuse the ready view's hold, wakeup, pause and active Crew exclusions.
// Only a delivered receipt for the latest completed assignment is eligible.
async fn candidate(
    db: &mut SqliteConnection,
    id: Uuid,
    d: &Decision,
) -> Result<Option<Candidate>, sqlx::Error> {
    sqlx::query_as("SELECT r.project,r.workspace,r.execution,a.review_execution turn,r.revision,r.contract,w.container_ref root,ps.name status
      FROM captain_review_state a JOIN issues i ON a.issue=i.id JOIN project_statuses ps ON ps.id=i.status_id
      JOIN execution_processes t ON t.id=a.review_execution AND t.dropped=0
      JOIN sessions cs ON cs.id=t.session_id JOIN workspaces cw ON cw.id=cs.workspace_id
      JOIN sessions s ON s.id=a.source JOIN workspaces w ON w.id=s.workspace_id
      JOIN crew_task_runs r ON r.workspace=w.id AND r.issue=i.id AND r.project=i.project_id
      JOIN execution_processes e ON e.id=r.execution AND e.session_id=s.id
      WHERE i.id=?1 AND a.receipt=?2 AND a.reason='crew' AND a.progress='reviewing' AND a.notices>0
      AND cw.id=?3 AND cw.kind='orchestrator' AND cw.captain_project_id=i.project_id AND cw.archived=0
      AND i.parent_issue_id IS NULL AND i.approval_at IS NULL AND i.approval_scope IS NULL
      AND NOT EXISTS(SELECT 1 FROM issues c WHERE c.parent_issue_id=i.id)
      AND NOT EXISTS(SELECT 1 FROM issue_relationships b WHERE b.related_issue_id=i.id AND b.relationship_type='blocking')
      AND NOT EXISTS(SELECT 1 FROM pending_git_confirmations g WHERE g.issue_id=i.id AND g.status='pending')
      AND NOT EXISTS(SELECT 1 FROM issue_workspaces l WHERE l.issue_id=i.id AND l.workspace_id!=w.id)
      AND NOT EXISTS(SELECT 1 FROM merges m WHERE m.workspace_id=w.id)
      AND NOT EXISTS(SELECT 1 FROM json_each(i.extension_metadata) WHERE key NOT IN ('read_only_criteria','delegation_notes'))
      AND json_type(r.contract,'$.read_only_criteria')='array'
      AND json_extract(r.contract,'$.read_only_criteria')=json_extract(i.extension_metadata,'$.read_only_criteria')
      AND json_extract(r.contract,'$.objective')=i.title AND json_extract(r.contract,'$.description') IS i.description
      AND r.superseded=0 AND r.seq=(SELECT max(seq) FROM crew_task_runs WHERE issue=i.id)
      AND e.dropped=0 AND e.status='completed' AND e.run_reason='codingagent'
      AND e.id=(SELECT x.id FROM execution_processes x JOIN sessions z ON z.id=x.session_id WHERE z.workspace_id=w.id AND x.run_reason='codingagent' ORDER BY x.started_at DESC,x.rowid DESC LIMIT 1)
      AND NOT EXISTS(SELECT 1 FROM execution_process_repo_states h JOIN execution_processes x ON x.id=h.execution_process_id JOIN sessions y ON y.id=x.session_id WHERE y.workspace_id=w.id AND (h.before_head_commit IS NOT h.after_head_commit OR h.merge_commit IS NOT NULL))")
      .bind(id).bind(d.receipt).bind(d.workspace).fetch_optional(db).await
}

async fn coverage(db: &mut SqliteConnection, c: &Candidate) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("WITH required AS (SELECT value,type FROM json_each(?1,'$.read_only_criteria')),
      claims AS (SELECT t.*,e.status,e.dropped,row_number() OVER(PARTITION BY criterion ORDER BY r.seq DESC) n
        FROM crew_task_items t JOIN crew_task_runs r ON r.execution=t.execution
        JOIN execution_processes e ON e.id=r.execution WHERE r.revision=?2 AND r.superseded=0)
      SELECT (SELECT count(*) FROM required) BETWEEN 1 AND 64
        AND (SELECT count(DISTINCT value) FROM required)=(SELECT count(*) FROM required)
        AND NOT EXISTS(SELECT 1 FROM required WHERE type!='text' OR trim(value)='' OR NOT EXISTS(SELECT 1 FROM claims WHERE n=1 AND criterion=value))
        AND NOT EXISTS(SELECT 1 FROM claims WHERE n=1 AND (state!='verified' OR trim(detail)='' OR dropped OR status!='completed'))")
      .bind(&c.contract).bind(c.revision).fetch_one(db).await
}

async fn heads(
    db: &mut SqliteConnection,
    c: &Candidate,
) -> Result<Vec<(String, Option<String>)>, sqlx::Error> {
    sqlx::query_as("SELECT p.name,h.after_head_commit FROM workspace_repos l JOIN repos p ON p.id=l.repo_id
      LEFT JOIN execution_process_repo_states h ON h.repo_id=p.id AND h.execution_process_id=? WHERE l.workspace_id=? ORDER BY p.id")
      .bind(c.execution).bind(c.workspace).fetch_all(db).await
}

pub(super) async fn accept(pool: &SqlitePool, id: Uuid, d: &Decision) -> Result<bool, sqlx::Error> {
    let mut db = pool.acquire().await?;
    let Some(c) = candidate(&mut db, id, d).await? else {
        return sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM captain_acceptances WHERE receipt=? AND issue=? AND captain=? AND summary=?)")
        .bind(d.receipt).bind(id).bind(d.workspace).bind(d.summary.trim()).fetch_one(&mut *db).await;
    };
    if services::services::project_config::is_finished_status(&c.status, false)
        || !coverage(&mut db, &c).await?
    {
        return Ok(false);
    }
    let repos = heads(&mut db, &c).await?;
    drop(db);
    // Never hold SQLite's writer lock during Git I/O.
    let root = c.root.clone();
    let checks = repos.clone();
    if !tokio::task::spawn_blocking(move || {
        let git = git::GitService::new();
        checks.iter().all(|(name, sha)| {
            let (Some(root), Some(sha)) = (&root, sha) else {
                return false;
            };
            let path = std::path::Path::new(root).join(name);
            git.get_head_commit(&path)
                .is_some_and(|h| h.as_oid().to_string() == *sha)
                && git
                    .get_worktree_status(&path)
                    .is_ok_and(|s| s.entries.is_empty())
        })
    })
    .await
    .unwrap_or(false)
    {
        return Ok(false);
    }
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    if candidate(&mut tx, id, d).await?.as_ref() != Some(&c)
        || heads(&mut tx, &c).await? != repos
        || !coverage(&mut tx, &c).await?
    {
        return Ok(false);
    }
    let statuses: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT id,name FROM project_statuses WHERE project_id=? AND hidden=0 AND is_terminal=1",
    )
    .bind(c.project)
    .fetch_all(&mut *tx)
    .await?;
    let mut done = statuses
        .iter()
        .filter(|(_, s)| services::services::project_config::is_done_status_name(s));
    let Some((status, _)) = done.next() else {
        return Ok(false);
    };
    if done.next().is_some() {
        return Ok(false);
    }
    sqlx::query("INSERT INTO captain_acceptances(receipt,issue,captain,turn,execution,summary) VALUES(?,?,?,?,?,?)")
      .bind(d.receipt).bind(id).bind(d.workspace).bind(c.turn).bind(c.execution).bind(d.summary.trim()).execute(&mut *tx).await?;
    sqlx::query("UPDATE issues SET status_id=?,completed_at=datetime('now','subsec'),updated_at=datetime('now','subsec') WHERE id=?")
      .bind(status).bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(true)
}
