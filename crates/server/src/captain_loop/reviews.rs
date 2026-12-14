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
}

pub(super) async fn due(pool: &SqlitePool, project: Uuid) -> Result<Vec<Review>, sqlx::Error> {
    sqlx::query_as("SELECT r.* FROM captain_reviews r JOIN issues i ON i.id=r.issue
      JOIN project_statuses ps ON ps.id=i.status_id AND ps.is_terminal=0 AND ps.hidden=0
      WHERE r.notices<2 AND r.due<=unixepoch() AND i.project_id=?1
      AND NOT EXISTS(SELECT 1 FROM remediation_findings f WHERE f.issue=i.id AND f.kind!='PASS')
      AND NOT EXISTS(SELECT 1 FROM issue_workspaces iw JOIN sessions s ON s.workspace_id=iw.workspace_id
        JOIN execution_processes e ON e.session_id=s.id WHERE iw.issue_id=i.id AND e.dropped=0
        AND e.run_reason='codingagent' AND e.status='running')
      AND ((r.reason='crew' AND EXISTS(
        SELECT 1 FROM sessions s JOIN workspaces w ON w.id=s.workspace_id AND w.archived=0
        JOIN issue_workspaces iw ON iw.workspace_id=w.id AND iw.issue_id=i.id
        WHERE s.id=r.source AND NOT EXISTS(SELECT 1 FROM session_wakeups sw WHERE sw.session_id=s.id AND sw.status='pending')
          AND (SELECT e.status FROM execution_processes e WHERE e.session_id=s.id AND e.dropped=0
            AND e.run_reason='codingagent' ORDER BY e.created_at DESC,e.rowid DESC LIMIT 1) IN ('completed','failed')))
      OR (r.reason='dependency' AND EXISTS(
        SELECT 1 FROM issues d JOIN project_statuses dp ON dp.id=d.status_id AND dp.is_terminal=1
        WHERE d.id=r.source AND d.project_id=i.project_id AND (d.parent_issue_id=i.id OR EXISTS(
        SELECT 1 FROM issue_relationships rel WHERE rel.issue_id=d.id AND rel.related_issue_id=i.id AND rel.relationship_type='blocking')))))
      ORDER BY r.due,r.rowid LIMIT 8").bind(project).fetch_all(pool).await
}

pub(super) fn append(message: &mut String, items: &[Review]) {
    if items.is_empty() {
        return;
    }
    message.push_str("\n[Review due] Read get_issue and current board rules. Recheck all blockers, approval, pause and session state. Terminal includes cancellation. For Crew read get_execution and context_status, compare verified checkout against target and check acceptance evidence. Only use context_status.verification for the matching execution with revision_matches=true and passing required checks. If evidence is absent, inspect existing artifacts and use authorized verification. Never accept a plan as a finished implementation. For a dependency review its actual outcome and return to the parent. When all sub-issues of a parent card reach terminal status (`sub_issue_gate.can_enter_review == true`), verify integrated changes on the parent workspace (if any) before moving the parent to review; never move a parent to review while `sub_issue_gate` shows open sub-issues. Take the permitted next action now and verify the result, or record the precise blocker via the existing remediation flow. Skip stale, sleeping or already reviewed work. Never replay an action, infer PASS, bypass preflight or merge from this notice.");
    for r in items {
        let key = if r.reason == "crew" {
            "session_id"
        } else {
            "dependency_issue_id"
        };
        message.push_str(&format!(
            "\nissue={} {key}={} final_reminder={}",
            r.issue,
            r.source,
            r.notices == 1
        ));
    }
}

pub(super) async fn delivered(pool: &SqlitePool, items: &[Review]) -> Result<(), sqlx::Error> {
    if items.is_empty() {
        return Ok(());
    }
    let mut tx = pool.begin().await?;
    for r in items {
        sqlx::query(
            "UPDATE captain_reviews SET notices=notices+1,due=unixepoch()+120
            WHERE issue=? AND reason=? AND source=? AND receipt=? AND notices=?",
        )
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
        let first = due(&pool, p).await.unwrap();
        assert_eq!(first.len(), 1);
        assert!(due(&pool, child).await.unwrap().is_empty());
        delivered(&pool, &first).await.unwrap();
        assert!(due(&pool, p).await.unwrap().is_empty());
        sqlx::query("UPDATE captain_reviews SET due=0")
            .execute(&pool)
            .await
            .unwrap();
        let second = due(&pool, p).await.unwrap();
        assert_eq!(second[0].notices, 1);
        delivered(&pool, &second).await.unwrap();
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
        delivered(&pool, &dep).await.unwrap();
        let renewed = due(&pool, p).await.unwrap();
        assert_eq!(renewed[0].notices, 0);
        assert_ne!(renewed[0].receipt, dep[0].receipt);
        sqlx::query("UPDATE issues SET status_id=project_id WHERE id=?")
            .bind(child)
            .execute(&pool)
            .await
            .unwrap();
        assert!(due(&pool, p).await.unwrap().is_empty());
    }
}
