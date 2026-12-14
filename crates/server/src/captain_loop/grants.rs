//! Collect unconsumed grants and pending Captain work. Only identifiers enter a tick.
//! Free text stays in context_status and remains subject to the Crew gate.
use services::services::remediation::changed_card;
use sqlx::SqlitePool;
use uuid::Uuid;

#[derive(sqlx::FromRow, Debug)]
pub(super) struct Grant {
    pub(super) issue: Uuid,
    code: String,
    version: i64,
    session_id: Uuid,
    notice_count: i64,
    project_captain: Option<Uuid>,
    review: bool,
    preflight: bool,
    synthesis: bool,
}

pub(super) async fn pending(
    pool: &SqlitePool,
    project: Option<Uuid>,
) -> Result<Vec<Grant>, sqlx::Error> {
    // Older decisions did not record a session. Use their most recent run only
    // if it is still attached to the same card. Never guess another checkout.
    let mut rows: Vec<Grant> = sqlx::query_as(
        "WITH work AS (
         SELECT f.issue,f.code,f.grant_session AS target,0 AS review
           FROM remediation_findings f WHERE f.grant_once=1
           AND (f.retry_at IS NULL OR f.retry_at<=datetime('now'))
           AND f.rowid=(SELECT other.rowid FROM remediation_findings other
               WHERE other.issue=f.issue AND other.grant_once=1 AND other.kind!='PASS'
               ORDER BY other.kind IN ('DESIGN_DECISION','EXTERNAL_LIMIT') DESC,other.rowid LIMIT 1)
           AND NOT EXISTS(SELECT 1 FROM remediation_activity a WHERE a.issue=f.issue)
           AND NOT EXISTS(SELECT 1 FROM remediation_findings q WHERE q.issue=f.issue AND q.captain_pending=1)
         UNION ALL
         SELECT issue,code,captain_session,1 FROM remediation_findings WHERE captain_pending=1
         UNION ALL
         SELECT r.issue,r.code,r.review_session,1 FROM remediation_runs r
           JOIN remediation_findings f ON f.issue=r.issue AND f.code=r.code AND f.version=r.finding_version
           JOIN execution_processes e ON e.id=r.execution
           WHERE r.review_session IS NOT NULL AND (e.status='completed' OR (f.recovery=1 AND e.status='failed'))
           AND (f.retry_at IS NULL OR f.retry_at<=datetime('now'))
         )
         SELECT f.issue,f.code,f.version,f.notice_count,s.id AS session_id,work.review, f.strategy='preflight' AS preflight, f.strategy IN ('preflight_blocked','investigation_blocked') AS synthesis,
            (SELECT id FROM workspaces WHERE kind='orchestrator' AND archived=0
             AND captain_project_id=i.project_id ORDER BY created_at DESC LIMIT 1) AS project_captain
         FROM work JOIN remediation_findings f USING(issue,code) JOIN issues i ON i.id=f.issue
         JOIN project_statuses ps ON ps.id=i.status_id
         JOIN sessions s ON s.id=COALESCE(work.target,(
             SELECT e.session_id FROM remediation_runs r JOIN execution_processes e ON e.id=r.execution
             WHERE r.issue=f.issue AND r.code=f.code ORDER BY r.rowid DESC LIMIT 1))
         JOIN issue_workspaces iw ON iw.workspace_id=s.workspace_id AND iw.issue_id=f.issue
         JOIN workspaces w ON w.id=s.workspace_id
         WHERE f.paused=0 AND f.kind!='PASS' AND (f.strategy NOT IN ('preflight_blocked','investigation_blocked') OR (f.notice_count=0 AND f.resolution='' AND f.kind='EXTERNAL_LIMIT' AND f.decision LIKE 'resume:%'))
           AND ps.is_terminal=0 AND ps.hidden=0 AND w.archived=0
           AND (?1 IS NULL OR i.project_id=?1)
           AND (f.notice_count=0 OR (f.notice_count=1 AND julianday(f.notified_at)<=julianday('now','-2 minutes')))
           AND NOT EXISTS(SELECT 1 FROM execution_processes e JOIN sessions t ON t.id=e.session_id
               JOIN issue_workspaces link ON link.workspace_id=t.workspace_id
               WHERE link.issue_id=f.issue AND e.status='running' AND e.run_reason='codingagent' AND e.dropped=0)
         ORDER BY f.issue,work.review DESC,f.rowid")
        .bind(project).fetch_all(pool).await?;
    if project.is_none() {
        rows.retain(|g| {
            !g.project_captain
                .is_some_and(|id| super::active(id).is_some())
        });
    }
    // Match the ledger's first granted finding on each card.
    rows.dedup_by_key(|g| g.issue);
    let settings = services::services::captain_policy::Policy::current().remediation;
    if settings.card_tokens > 0 || settings.crew_tokens > 0 {
        let mut eligible = Vec::new();
        for g in rows {
            // A completed turn must still be reviewed, even when the Crew is capped.
            if g.review
                || !services::services::remediation::usage::card_limited(pool, g.issue, &settings)
                    .await
                    .unwrap_or(true)
            {
                eligible.push(g);
            }
        }
        rows = eligible;
    }
    rows.truncate(8);
    Ok(rows)
}

pub(super) fn prompt(base: &str, grants: &[Grant]) -> String {
    if grants.is_empty() {
        return base.to_owned();
    }
    let mut body = base.to_owned();
    if grants
        .iter()
        .any(|g| !g.synthesis && !g.review && !g.preflight)
    {
        body = format!(
            "{base}\n\n[Owner remediation grants] Before routine board checks, read context_status for each Crew session below. Inspect context_status.environment for registered repository and checkout differences. Resolve setup within the saved scope, without inventing requirements or copying credentials. Recheck code, version, grant_once=true, not paused, idle and first in queue. Ignore stale notices. Use run_session_prompt once on that exact session within the saved decision scope. design is read-only even if a note requests more. Do not infer permission to access external systems, deploy, merge or bypass guards. When strategy is set, follow the current recovery strategy on the designated session. Never repeat an Owner request for the same boundary. No duplicate run.\n"
        );
    }
    for g in grants
        .iter()
        .filter(|g| !g.synthesis && !g.review && !g.preflight)
    {
        body.push_str(&format!(
            "session_id={} code={} version={}\n",
            g.session_id, g.code, g.version
        ));
    }
    if grants.iter().any(|g| g.preflight) {
        body.push_str("\n[Captain preflight] Read context_status. Only if this exact grant is still in preflight, investigate setup yourself read-only. Compare repository and checkout, verify an approved isolation plan and configuration path. No external actions or secrets. Do not dispatch Crew during preflight. Report EXTERNAL_LIMIT with review_version, environment_ready and proof (test, result pass, approach, checks with distinct runtime, target, isolation, cleanup observations) for verified setup, setup_incomplete with not_run proof and error_code if unfinished, waiting_external with not_run proof and error_code EXTERNAL_DEPENDENCY for a confirmed outside dependency, or scope_expansion with changed evidence and a brief only for new authority. Recheck status before dispatch.\n");
        for g in grants.iter().filter(|g| g.preflight) {
            body.push_str(&format!(
                "session_id={} code={} version={}\n",
                g.session_id, g.code, g.version
            ));
        }
    }
    if grants.iter().any(|g| !g.synthesis && g.review) {
        body.push_str("\n[Captain review, no grant] Recheck context_status. If captain_pending, investigate this in-scope technical question yourself read-only. If phase=reviewing, review the completed run. When local_remaining is non-null supply review_version and verified milestone (environment_ready, change_ready, test_advanced or blocked) with FIXABLE_BUG or EVIDENCE_GAP. Check context_status.environment before escalation. A missing checkout file is not a missing project configuration. Keep the approved boundary and do not require a new account or workspace by default. After a spent external turn, finish permitted read-only checks yourself. Report EXTERNAL_LIMIT and review_version with setup_incomplete and not_run proof (test, approach, error_code) if unfinished. Skip methods listed in tried_approaches. Stop at zero checks_remaining. Use waiting_external only for confirmed external dependencies with not_run proof and error_code EXTERNAL_DEPENDENCY. If recovery=true include proof (test, result pass/fail/not_run, approach, error_code). Use blocked for a stall, quota for unavailable executor, workspace_broken only for checkout failure or waiting_external for a transient dependency. On a scheduled recheck inspect only already permitted evidence. Never replay external actions. For verified PASS include fresh passing acceptance proof, omit milestone. Process exit alone is insufficient. For genuinely expanded scope use milestone scope_expansion with new evidence and an Owner brief. Leave local_stopped silent during automated reviews. A new explicit Owner request may use can_propose_scope and next_action to request approval only. Report the conclusion via remediation_report on this same code now. Ignore stale notices. Do not launch Crew or assume Owner permission.\n");
        for g in grants.iter().filter(|g| !g.synthesis && g.review) {
            body.push_str(&format!(
                "session_id={} code={} version={}\n",
                g.session_id, g.code, g.version
            ));
        }
    }
    for g in grants.iter().filter(|g| g.synthesis) {
        body.push_str(&format!("\n[Final synthesis only] session_id={} code={} version={}. Read context_status once. If still stopped with no resolution, follow next_action now. Use existing facts only. State the cause, safest concrete alternative and exact evidence needed. No new probes, retries, Crew, service changes or renewed approval for the same scope. Use remediation_await_evidence (flat fields, see next_action) unless a proven alternative or genuinely new authority applies.\n",g.session_id,g.code,g.version));
    }
    body
}

pub(super) async fn sent(pool: &SqlitePool, grants: &[Grant]) -> Result<(), sqlx::Error> {
    for g in grants {
        let result=sqlx::query("UPDATE remediation_findings SET notice_count=notice_count+1,notified_at=datetime('now')
           WHERE issue=? AND code=? AND version=? AND notice_count=?")
            .bind(g.issue).bind(&g.code).bind(g.version).bind(g.notice_count).execute(pool).await?;
        if result.rows_affected() == 1 {
            changed_card(g.issue);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use services::services::remediation::{self, Decision, Report};

    #[tokio::test]
    async fn grants_wake_the_right_captain_once_then_remind_only_if_still_pending() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        let id = Uuid::new_v4();
        let session = Uuid::new_v4();
        for q in [
            "INSERT INTO projects(id,name,key) VALUES(?,'Dispatch','DSP')",
            "INSERT INTO project_statuses(id,project_id,name,color) VALUES(?1,?1,'Working','#888888')",
            "INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title) VALUES(?1,?1,1,'DSP-1',?1,'Test')",
            "INSERT INTO workspaces(id,branch) VALUES(?,'demo')",
            "INSERT INTO issue_workspaces(id,issue_id,workspace_id) VALUES(?1,?1,?1)",
        ] {
            sqlx::query(q).bind(id).execute(&pool).await.unwrap();
        }
        sqlx::query("INSERT INTO sessions(id,workspace_id) VALUES(?,?)")
            .bind(session)
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        let crew = db::models::session::Session::find_by_id(&pool, session)
            .await
            .unwrap()
            .unwrap();
        let review = |kind: &str, evidence: &str| Report {
            code: "triage".into(),
            kind: kind.into(),
            baseline: String::new(),
            evidence: evidence.into(),
            brief: None,
            proof: None,
            resolution: None,
            review_version: None,
            milestone: None,
        };
        remediation::report_for_session(
            &pool,
            &crew,
            review("CAPTAIN_REVIEW", "check local policy"),
        )
        .await
        .unwrap();
        let work = pending(&pool, Some(id)).await.unwrap();
        assert_eq!(work.len(), 1);
        let message = prompt("tick", &work);
        assert!(
            message.contains("Captain review, no grant") && !message.contains("run_session_prompt")
        );
        sent(&pool, &work).await.unwrap();
        assert!(pending(&pool, Some(id)).await.unwrap().is_empty());
        remediation::report_for_session(
            &pool,
            &crew,
            review("PASS", "existing test verified policy"),
        )
        .await
        .unwrap();
        assert!(pending(&pool, Some(id)).await.unwrap().is_empty());
        // A completed Crew run still needs a report after a long Captain outage.
        remediation::report_for_session(&pool, &crew, review("FIXABLE_BUG", "reproduced defect"))
            .await
            .unwrap();
        sqlx::query("INSERT INTO remediation_runs(execution,issue,code,kind,fresh,finding_version,review_session)
          SELECT ?,issue,code,kind,0,version,? FROM remediation_findings WHERE code='triage'")
            .bind(id).bind(session).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO execution_processes(id,session_id,status,completed_at) VALUES(?,?,'completed',datetime('now','-1 hour'))")
            .bind(id).bind(session).execute(&pool).await.unwrap();
        let finished = pending(&pool, Some(id)).await.unwrap();
        assert_eq!(finished.len(), 1);
        assert!(finished[0].review);
        assert_eq!(finished[0].session_id, session);
        remediation::report_for_session(&pool, &crew, review("PASS", "checks passed"))
            .await
            .unwrap();
        assert!(pending(&pool, Some(id)).await.unwrap().is_empty());
        let mut events = remediation::subscribe();
        remediation::report(
            &pool,
            id,
            Report {
                code: "demo".into(),
                kind: "EXTERNAL_LIMIT".into(),
                baseline: "abc1234".into(),
                evidence: "evidence".into(),
                brief: None,
                proof: None,
                resolution: None,
                review_version: None,
                milestone: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(events.try_recv().unwrap(), id);
        assert!(pending(&pool, None).await.unwrap().is_empty());
        let decision = |action: &str, version| Decision {
            action: action.into(),
            code: "demo".into(),
            note: "private note".into(),
            selection: None,
            remember: false,
            version,
        };
        remediation::decide(&pool, session, decision("design", 1))
            .await
            .unwrap();
        assert_eq!(events.try_recv().unwrap(), id);
        assert!(
            pending(&pool, Some(Uuid::new_v4()))
                .await
                .unwrap()
                .is_empty()
        );
        let list = pending(&pool, Some(id)).await.unwrap();
        assert_eq!(list.len(), 1);
        let msg = prompt("tick", &list);
        assert!(
            msg.contains(&session.to_string())
                && msg.contains("version=2")
                && !msg.contains("private note")
        );
        sent(&pool, &list).await.unwrap();
        sent(&pool, &list).await.unwrap();
        assert!(pending(&pool, None).await.unwrap().is_empty());
        sqlx::query("UPDATE remediation_findings SET notified_at=datetime('now','-3 minutes')")
            .execute(&pool)
            .await
            .unwrap();
        let reminder = pending(&pool, None).await.unwrap();
        assert_eq!(reminder.len(), 1);
        sent(&pool, &reminder).await.unwrap();
        sqlx::query("UPDATE remediation_findings SET notified_at=datetime('now','-3 minutes')")
            .execute(&pool)
            .await
            .unwrap();
        assert!(pending(&pool, None).await.unwrap().is_empty());
        remediation::decide(&pool, session, decision("pause", 2))
            .await
            .unwrap();
        sent(&pool, &list).await.unwrap();
        assert!(pending(&pool, None).await.unwrap().is_empty());
        remediation::decide(&pool, session, decision("resume", 3))
            .await
            .unwrap();
        let list = pending(&pool, None).await.unwrap();
        assert_eq!(list.len(), 1);
        let msg = prompt("tick", &list);
        assert!(msg.contains("Captain preflight") && !msg.contains("run_session_prompt"));
        sqlx::query(
            "UPDATE remediation_findings SET strategy='preflight_blocked' WHERE grant_once=1",
        )
        .execute(&pool)
        .await
        .unwrap();
        let final_list = pending(&pool, None).await.unwrap();
        let text = prompt("tick", &final_list);
        assert!(text.contains("Final synthesis only") && !text.contains("run_session_prompt"));
        sent(&pool, &final_list).await.unwrap();
        sqlx::query("UPDATE remediation_findings SET notified_at=datetime('now','-10 minutes')")
            .execute(&pool)
            .await
            .unwrap();
        assert!(pending(&pool, None).await.unwrap().is_empty());
        sqlx::query("UPDATE remediation_findings SET strategy='preflight',notice_count=0 WHERE grant_once=1").execute(&pool).await.unwrap();
        sqlx::query("UPDATE remediation_findings SET retry_at=datetime('now','+10 minutes') WHERE grant_once=1").execute(&pool).await.unwrap();
        assert!(pending(&pool, None).await.unwrap().is_empty());
        sqlx::query("UPDATE remediation_findings SET retry_at=NULL")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE workspaces SET archived=1")
            .execute(&pool)
            .await
            .unwrap();
        assert!(pending(&pool, None).await.unwrap().is_empty());
    }
}
