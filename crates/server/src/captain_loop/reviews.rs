// Review requests survive a Captain restart. A notice is never an execution grant.
use sqlx::SqlitePool;
use uuid::Uuid;

#[derive(sqlx::FromRow)]
pub(super) struct Review {
    pub(super) issue: Uuid,
    source: Uuid,
    reason: String,
    receipt: Uuid,
    notices: i64,
    project_id: Uuid,
    card: String,
    evidence: Option<String>,
    goal: Option<String>,
    turn_status: Option<String>,
}

pub(super) async fn due(pool: &SqlitePool, project: Uuid) -> Result<Vec<Review>, sqlx::Error> {
    sqlx::query_as(
        "SELECT * FROM captain_review_state WHERE project_id=?1 AND due<=unixepoch()
      AND progress IN ('queued','recheck','overdue') ORDER BY due,seq LIMIT 8",
    )
    .bind(project)
    .fetch_all(pool)
    .await
}

pub(super) fn append(message: &mut String, items: &[Review]) {
    if items.is_empty() {
        return;
    }
    message.push_str("\n[Review due] Review changed evidence and current permissions. Check direct children, existing workspaces, plans, approvals and pending wakeups. Choose a useful in-scope action, including separate prerequisite planning if missing. A held parent execution stays held. Respect pauses. Cancellation, a completed plan or process exit never proves acceptance. Verify matching revisions, required checks and integration. Continue until Crew has a scheduled or running action, a verified result ready for review, or a concrete blocker. Reuse verified local evidence after checking its revision. The local target is discovered automatically and its disposable database is gone. Never request manual registration. Local results do not prove a broker operation or authorize any external action. Never wait for that database to reappear. Finish independent work in scope. If blocked, state the exact missing effect or dependency and what event resumes work, in the Owner’s language. Do not replay effects or duplicate requests.\n");
    for r in items {
        let key = match r.reason.as_str() {
            "crew" | "obstacle" => "session_id",
            "child" | "unassigned" => "child_issue_id",
            _ => "dependency_issue_id",
        };
        message.push_str(&format!(
            "\ncard={} issue={} {key}={} local_result={} current_goal={} previous_turn={} final_reminder={}",
            r.card,r.issue,r.source,
            r.evidence.as_deref().unwrap_or("none"),
            r.goal.as_deref().unwrap_or("none"),
            r.turn_status.as_deref().unwrap_or("none"),
            r.notices == 1
        ));
    }
}

// Acquire only immediately before launching. A crash before delivery expires
// the lease. A newer receipt is independent of this attempt.
pub(super) async fn claim(pool: &SqlitePool, items: &mut Vec<Review>) -> Result<(), sqlx::Error> {
    if items.is_empty() {
        return Ok(());
    }
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let mut accepted = Vec::new();
    for item in items.drain(..) {
        let receipt = Uuid::new_v4();
        let result=sqlx::query("UPDATE captain_reviews SET receipt=?,due=unixepoch()+120 WHERE issue=? AND reason=? AND source=? AND receipt=? AND notices=? AND due<=unixepoch() AND EXISTS(SELECT 1 FROM captain_review_state a WHERE a.receipt=captain_reviews.receipt AND a.issue=captain_reviews.issue AND a.project_id=? AND a.progress IN ('queued','recheck','overdue'))")
        .bind(receipt).bind(item.issue).bind(&item.reason).bind(item.source).bind(item.receipt).bind(item.notices).bind(item.project_id).execute(&mut *tx).await?;
        if result.rows_affected() == 1 {
            accepted.push(Review { receipt, ..item });
        }
    }
    tx.commit().await?;
    *items = accepted;
    Ok(())
}

pub(super) async fn delivered(
    pool: &SqlitePool,
    items: &[Review],
    execution: Uuid,
) -> Result<(), sqlx::Error> {
    if items.is_empty() {
        return Ok(());
    }
    let mut tx = pool.begin().await?;
    for r in items {
        sqlx::query(
            "UPDATE captain_reviews SET notices=notices+1,review_execution=?,due=unixepoch()+120
            WHERE issue=? AND reason=? AND source=? AND receipt=? AND notices=?",
        )
        .bind(execution)
        .bind(r.issue)
        .bind(&r.reason)
        .bind(r.source)
        .bind(r.receipt)
        .bind(r.notices)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn durable_review_is_bounded_and_reopens_only_for_new_events() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        let p = Uuid::new_v4();
        let child = Uuid::new_v4();
        for q in [
            "INSERT INTO projects(id,name,key) VALUES(?,'Test','TST')",
            "INSERT INTO project_statuses(id,project_id,name,color) VALUES(?1,?1,'Working','#888888')",
            "INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title) VALUES(?1,?1,1,'TST-1',?1,'Parent')",
            "INSERT INTO workspaces(id,branch) VALUES(?,'demo')",
            "INSERT INTO issue_workspaces(id,issue_id,workspace_id) VALUES(?1,?1,?1)",
            "INSERT INTO sessions(id,workspace_id) VALUES(?1,?1)",
            "INSERT INTO execution_processes(id,session_id,status,run_reason) VALUES(?1,?1,'running','codingagent')",
        ] {
            sqlx::query(q).bind(p).execute(&pool).await.unwrap();
        }
        sqlx::query("UPDATE execution_processes SET status='failed'")
            .execute(&pool)
            .await
            .unwrap();
        let mut first = due(&pool, p).await.unwrap();
        let mut concurrent = due(&pool, p).await.unwrap();
        claim(&pool, &mut first).await.unwrap();
        claim(&pool, &mut concurrent).await.unwrap();
        assert!(concurrent.is_empty());
        assert!(due(&pool, p).await.unwrap().is_empty());
        assert_eq!(first.len(), 1);
        assert!(due(&pool, child).await.unwrap().is_empty());
        delivered(&pool, &first, p).await.unwrap();
        assert!(due(&pool, p).await.unwrap().is_empty());
        sqlx::query("UPDATE captain_reviews SET due=0")
            .execute(&pool)
            .await
            .unwrap();
        let second = due(&pool, p).await.unwrap();
        assert_eq!(second[0].notices, 1);
        delivered(&pool, &second, p).await.unwrap();
        sqlx::query("UPDATE captain_reviews SET due=0")
            .execute(&pool)
            .await
            .unwrap();
        assert!(due(&pool, p).await.unwrap().is_empty());
        for q in [
            "INSERT INTO project_statuses(id,project_id,name,color,is_terminal) VALUES(?2,?1,'Cancelled','#888888',1)",
            "INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title,parent_issue_id) VALUES(?2,?1,2,'TST-2',?1,'Child',?1)",
            "UPDATE issues SET status_id=?2 WHERE id=?2 AND project_id=?1",
        ] {
            sqlx::query(q)
                .bind(p)
                .bind(child)
                .execute(&pool)
                .await
                .unwrap();
        }
        sqlx::query("INSERT INTO remediation_findings(issue,code,kind,evidence,baseline,version,strategy,grant_session,grant_once,resolution)
            VALUES(?1,'setup','EXTERNAL_LIMIT','e','head',1,'preflight_blocked',?1,1,json_object('cause','setup'))").bind(p).execute(&pool).await.unwrap();
        let dep = due(&pool, p).await.unwrap();
        assert_eq!(dep[0].source, child);
        sqlx::query("UPDATE issues SET status_id=project_id WHERE id=?")
            .bind(child)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE issues SET status_id=id WHERE id=?")
            .bind(child)
            .execute(&pool)
            .await
            .unwrap();
        delivered(&pool, &dep, p).await.unwrap();
        let renewed = due(&pool, p).await.unwrap();
        assert_eq!(renewed[0].notices, 0);
        assert_ne!(renewed[0].receipt, dep[0].receipt);
        sqlx::query("UPDATE issues SET status_id=project_id WHERE id=?")
            .bind(child)
            .execute(&pool)
            .await
            .unwrap();
        assert!(due(&pool, p).await.unwrap().is_empty());
        sqlx::query("UPDATE issues SET extension_metadata=json_object('plan_workflow',json_object('status','awaiting_approval')) WHERE id=?")
            .bind(child).execute(&pool).await.unwrap();
        let mut plan = due(&pool, p).await.unwrap();
        assert_eq!(plan.len(), 1);
        assert_eq!(plan[0].reason, "child");
        claim(&pool, &mut plan).await.unwrap();
        let turn = Uuid::new_v4();
        sqlx::query("INSERT INTO execution_processes(id,session_id,status,run_reason) VALUES(?1,?2,'running','codingagent')").bind(turn).bind(p).execute(&pool).await.unwrap();
        delivered(&pool, &plan, turn).await.unwrap();
        sqlx::query("UPDATE captain_reviews SET due=0")
            .execute(&pool)
            .await
            .unwrap();
        assert!(due(&pool, p).await.unwrap().is_empty());
        sqlx::query("UPDATE execution_processes SET status='failed' WHERE id=?")
            .bind(turn)
            .execute(&pool)
            .await
            .unwrap();
        let mut retry = due(&pool, p).await.unwrap();
        assert_eq!(retry.len(), 1);
        assert_eq!(retry[0].notices, 1);
        claim(&pool, &mut retry).await.unwrap();
        delivered(&pool, &retry, turn).await.unwrap();
        sqlx::query("UPDATE captain_reviews SET due=0")
            .execute(&pool)
            .await
            .unwrap();
        assert!(due(&pool, p).await.unwrap().is_empty());
        assert_eq!(
            sqlx::query_scalar::<_, String>(
                "SELECT progress FROM captain_review_state WHERE reason='child'"
            )
            .fetch_one(&pool)
            .await
            .unwrap(),
            "turn_failed"
        );
        sqlx::query("UPDATE issues SET extension_metadata=json_object('plan_workflow',json_object('status','approved')) WHERE id=?").bind(child).execute(&pool).await.unwrap();
        let mut pending = due(&pool, p).await.unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].notices, 0);
        assert!(pending[0].turn_status.is_none());
        sqlx::query("UPDATE remediation_findings SET paused=1")
            .execute(&pool)
            .await
            .unwrap();
        claim(&pool, &mut pending).await.unwrap();
        assert!(pending.is_empty());
        sqlx::query("UPDATE issues SET status_id=id WHERE id=?")
            .bind(child)
            .execute(&pool)
            .await
            .unwrap();
        assert!(due(&pool, p).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn assignment_requires_a_process_and_archive_retires_intent() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        let p = Uuid::new_v4();
        let child = Uuid::new_v4();
        for sql in [
            "INSERT INTO projects(id,name,key) VALUES(?1,'Test','TST')",
            "INSERT INTO project_statuses(id,project_id,name,color) VALUES(?1,?1,'Working','#888888')",
            "INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title) VALUES(?1,?1,1,'TST-1',?1,'Parent')",
            "INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title,parent_issue_id,extension_metadata) VALUES(?2,?1,2,'TST-2',?1,'Child',?1,json_object('agent_child',1))",
            "INSERT INTO workspaces(id,branch,kind,captain_project_id) VALUES(?1,'watch','orchestrator',?1)",
            "INSERT INTO captain_loop_intent VALUES(?1,?1,randomblob(16),'test','watch')",
            "INSERT INTO workspaces(id,branch) VALUES(?2,'crew')",
            "INSERT INTO issue_workspaces(id,issue_id,workspace_id) VALUES(?2,?2,?2)",
            "INSERT INTO sessions(id,workspace_id) VALUES(?2,?2)",
            "UPDATE captain_reviews SET due=0 WHERE issue=?1",
        ] {
            let mut q = sqlx::query(sql).bind(p);
            if sql.contains("?2") {
                q = q.bind(child);
            }
            q.execute(&pool).await.unwrap();
        }
        assert_eq!(due(&pool, p).await.unwrap()[0].reason, "unassigned");
        sqlx::query("INSERT INTO execution_processes(id,session_id,status,run_reason) VALUES(?1,?1,'running','codingagent')").bind(child).execute(&pool).await.unwrap();
        assert!(due(&pool, p).await.unwrap().is_empty());
        sqlx::query("UPDATE workspaces SET archived=1 WHERE id=?")
            .bind(p)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM captain_loop_intent")
                .fetch_one(&pool)
                .await
                .unwrap(),
            0
        );
    }

    #[tokio::test]
    #[ignore = "Read-only board snapshot for the pinned parent and Crew"]
    async fn live_continuation() {
        use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
        let source = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(std::env::var("HD_BOARD_READONLY").unwrap())
                    .read_only(true),
            )
            .await
            .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("snapshot.sqlite");
        sqlx::query("VACUUM INTO ?")
            .bind(db.to_str().unwrap())
            .execute(&source)
            .await
            .unwrap();
        source.close().await;
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(SqliteConnectOptions::new().filename(db))
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        let (project,parent,child):(Uuid,Uuid,Uuid)=sqlx::query_as("SELECT p.project_id,p.id,c.id FROM issues p JOIN issues c ON c.parent_issue_id=p.id WHERE p.simple_id='BOTT-132' AND c.simple_id='BOTT-133'").fetch_one(&pool).await.unwrap();
        // Rehearse delivery even when the live watcher already consumed this event.
        sqlx::query("UPDATE captain_reviews SET notices=0,due=0,review_execution=NULL WHERE issue=? AND source=?")
            .bind(parent).bind(child).execute(&pool).await.unwrap();
        let mut items = due(&pool, project).await.unwrap();
        items.retain(|r| r.issue == parent && r.source == child);
        assert_eq!(items.len(), 1);
        let mut prompt = String::new();
        append(&mut prompt, &items);
        assert!(prompt.contains("local_result=verified current_goal=schema"));
        let turn:Uuid=sqlx::query_scalar("SELECT e.id FROM execution_processes e JOIN sessions s ON s.id=e.session_id JOIN workspaces w ON w.id=s.workspace_id WHERE w.captain_project_id=? AND e.status='completed' ORDER BY e.rowid DESC LIMIT 1").bind(project).fetch_one(&pool).await.unwrap();
        claim(&pool, &mut items).await.unwrap();
        delivered(&pool, &items, turn).await.unwrap();
        sqlx::query("UPDATE captain_reviews SET due=0 WHERE issue=?")
            .bind(parent)
            .execute(&pool)
            .await
            .unwrap();
        assert!(
            !due(&pool, project)
                .await
                .unwrap()
                .iter()
                .any(|r| r.issue == parent)
        );
        let state: String = sqlx::query_scalar(
            "SELECT progress FROM captain_review_state WHERE issue=? AND source=?",
        )
        .bind(parent)
        .bind(child)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(state, "schema_only");
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT goal FROM active_task_goals WHERE issue=?")
                .bind(parent)
                .fetch_one(&pool)
                .await
                .unwrap(),
            "schema"
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM plan_runs WHERE issue=?")
                .bind(child)
                .fetch_one(&pool)
                .await
                .unwrap(),
            1
        );
        sqlx::query("UPDATE issues SET status_id=(SELECT id FROM project_statuses WHERE project_id=? AND name='Done') WHERE id=?")
            .bind(project).bind(child).execute(&pool).await.unwrap();
        sqlx::query("UPDATE captain_reviews SET due=0 WHERE issue=?")
            .bind(parent)
            .execute(&pool)
            .await
            .unwrap();
        let after = due(&pool, project).await.unwrap();
        assert!(after.iter().any(|r| r.issue == parent
            && r.source == child
            && r.reason == "dependency"
            && r.evidence.as_deref() == Some("verified")));
        pool.close().await;
    }
}
