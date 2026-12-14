//! Only a reviewed, completed reservation can release another local turn.
use super::*;

fn normalize(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn expansion(f: &Finding, r: &Report, changed: bool) -> Result<String> {
    Ok(if changed {
        let options = sanitize_brief(
            r.brief
                .clone()
                .context("Explain the new permission or boundary in the brief")?,
        )?;
        let original = normalize(f.decision.trim_start_matches("resume:"));
        if ((f.recovery || f.local_remaining.is_none())
            && !options
                .options
                .iter()
                .any(|o| o.action == "resume" && !o.scope.trim().is_empty()))
            || options
                .options
                .iter()
                .any(|o| o.action == "resume" && normalize(&o.scope) == original)
        {
            String::new()
        } else {
            serde_json::to_string(&options)?
        }
    } else {
        String::new()
    })
}

// Setup reports never reserve a process. Only an existing, unspent grant
// can advance to dispatch. A change of scope cancels that grant.
pub(super) async fn preflight(
    pool: &SqlitePool,
    session: &Session,
    issue: Uuid,
    f: &Finding,
    r: &Report,
) -> Result<Value> {
    ensure!(
        f.kind == "EXTERNAL_LIMIT"
            && r.kind == "EXTERNAL_LIMIT"
            && f.decision.starts_with("resume:")
            && f.local_remaining.is_none()
            && !f.paused
            && f.phase.is_none()
            && f.grant_session == Some(session.id)
            && r.review_version == Some(f.version),
        "Read context_status and report EXTERNAL_LIMIT with the reserved session and review_version"
    );
    let evidence = validate_report(r)?;
    let changed = normalize(&evidence) != normalize(&f.evidence);
    let waiting = match r.milestone.as_deref() {
        Some("environment_ready") if r.brief.is_none() => {
            recovery::proof(r)?;
            ensure!(
                changed && r.proof.as_ref().is_some_and(|p| p.result == "pass"),
                "Provide new setup evidence and passing local check proof"
            );
            false
        }
        Some("scope_expansion") => false,
        Some("waiting_external") if r.brief.is_none() && r.proof.is_none() => true,
        _ => anyhow::bail!(
            "Use environment_ready with passing proof, waiting_external without a brief, or scope_expansion for new authority"
        ),
    };
    let asking = r.milestone.as_deref() == Some("scope_expansion");
    let brief = expansion(f, r, asking && changed)?;
    ensure!(
        !asking || !brief.is_empty(),
        "Keep the reserved grant for unchanged scope"
    );
    let blocked = waiting && f.checks >= 2;
    let strategy = if blocked {
        "preflight_blocked"
    } else if waiting {
        "preflight"
    } else {
        ""
    };
    let result=sqlx::query("UPDATE remediation_findings SET version=version+1,evidence=?,strategy=?,
        retry_at=CASE WHEN ? THEN datetime('now',CASE checks WHEN 0 THEN '+15 minutes' ELSE '+1 hour' END) END,
        checks=CASE WHEN ? THEN min(checks+1,2) ELSE 0 END,notice_count=?,notified_at=NULL,
        brief=CASE WHEN ? THEN ? ELSE brief END,decision=CASE WHEN ? THEN '' ELSE decision END,
        grant_once=CASE WHEN ? THEN 0 ELSE grant_once END, report_session=?
        WHERE issue=? AND code=? AND version=? AND grant_session=? AND grant_once=1 AND paused=0
        AND (?=0 OR (strategy='preflight' AND (retry_at IS NULL OR retry_at<=datetime('now'))))
        AND NOT EXISTS(SELECT 1 FROM remediation_activity WHERE issue=?)")
        .bind(evidence).bind(strategy).bind(waiting && !blocked).bind(waiting).bind(if blocked {2}else{0})
        .bind(asking).bind(brief).bind(asking).bind(asking).bind(session.id)
        .bind(issue).bind(&f.code).bind(f.version).bind(session.id).bind(waiting).bind(issue).execute(pool).await?;
    if result.rows_affected() == 1 {
        changed_card(issue);
    } else {
        ensure!(waiting, "Preflight changed. Read context_status again");
    }
    status(pool, session.workspace_id).await
}

pub(super) async fn review(
    pool: &SqlitePool,
    session: &Session,
    issue: Uuid,
    f: &Finding,
    r: &Report,
    evidence: &str,
) -> Result<Value> {
    ensure!(
        f.phase.as_deref() == Some("reviewing")
            && f.grant_session == Some(session.id)
            && f.decision.starts_with("resume:")
            && !f.paused
            && !f.grant_once
            && r.review_version == Some(f.version),
        "Read context_status. Review the current completed local turn on its original session with review_version."
    );
    let stage = match r.milestone.as_deref() {
        Some("environment_ready") => 1,
        Some("change_ready") => 2,
        Some("test_advanced") => 3,
        Some("waiting_external") if r.brief.is_none() => 0,
        Some("quota" | "workspace_broken") if f.recovery => 0,
        Some("blocked" | "scope_expansion") | None => 0,
        _ => anyhow::bail!("Invalid local milestone"),
    };
    let escalation = matches!(r.kind.as_str(), "DESIGN_DECISION" | "EXTERNAL_LIMIT");
    let requested = r.milestone.as_deref() == Some("scope_expansion");
    ensure!(
        !requested || escalation,
        "Scope expansion requires an Owner finding"
    );
    let passed = r.kind == "PASS";
    ensure!(
        !passed || r.milestone.is_none(),
        "PASS requires a verified result, not a milestone"
    );
    let changed = normalize(evidence) != normalize(&f.evidence);
    let brief = expansion(f, r, requested && changed)?;
    let policy = Policy::read()?;
    let milestone = r.milestone.as_deref().unwrap_or("");
    let proof = recovery::proof(r)?;
    let after = if f.recovery {
        recovery::tree(pool, session).await.ok()
    } else {
        None
    };
    let (before,completed,due):(Option<String>,bool,bool)=sqlx::query_as("SELECT r.before_tree,e.status='completed',f.retry_at IS NULL OR f.retry_at<=datetime('now') FROM remediation_runs r
        JOIN execution_processes e ON e.id=r.execution JOIN remediation_findings f USING(issue,code)
        WHERE r.issue=? AND r.code=? AND r.finding_version=? AND r.reserved_grant=1 AND r.review_session=? AND r.local_outcome IS NULL
        AND e.session_id=? AND (e.status='completed' OR (e.status='failed' AND f.recovery=1))")
        .bind(issue).bind(&f.code).bind(f.version).bind(session.id).bind(session.id).fetch_one(pool).await?;
    // A fresh status read during the delay may lead to another identical
    // report. Acknowledge the existing schedule without spending a check.
    if !due
        && !changed
        && r.kind == "EXTERNAL_LIMIT"
        && milestone == "waiting_external"
        && f.strategy == "waiting_external"
        && r.proof.is_none()
    {
        return status(pool, session.workspace_id).await;
    }
    let tested = r.proof.as_ref().is_some_and(|p| p.result == "pass");
    let early_resolution = f.strategy == "waiting_external"
        && f.local_remaining.is_none()
        && changed
        && (!brief.is_empty() || (passed && tested));
    ensure!(
        due || early_resolution,
        "Only new acceptance proof or a changed permission boundary can resolve a wait early"
    );
    ensure!(
        !passed || (completed && ((!f.recovery && f.retry_at.is_none()) || (tested && changed))),
        "Verified progress and passing test required"
    );
    let terminal = passed || !brief.is_empty();
    // A one-shot grant cannot be replayed. A duplicate scope request goes
    // through the same bounded, read-only Captain review as a setup blocker.
    let waiting = !terminal
        && (milestone == "waiting_external" || (requested && f.local_remaining.is_none()));
    let room = f.local_remaining.unwrap_or_default() > 0;
    // A reworded explanation cannot turn the same failing test on the same tree into progress.
    let repeated: bool = if let Some(p) = r.proof.as_ref() {
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM remediation_runs WHERE issue=? AND code=? AND local_outcome IS NOT NULL AND proof IS NOT NULL
            AND after_tree IS ? AND lower(trim(json_extract(proof,'$.test')))=lower(trim(?))
            AND json_extract(proof,'$.result')=? AND json_extract(proof,'$.error_code') IS ?)")
            .bind(issue).bind(&f.code).bind(&after).bind(&p.test).bind(&p.result).bind(&p.error_code).fetch_one(pool).await?
    } else {
        false
    };
    ensure!(
        !passed || !f.recovery || !repeated || before != after,
        "Supply new acceptance evidence instead of repeating a result"
    );
    let progress = !repeated
        && completed
        && !escalation
        && r.brief.is_none()
        && stage > f.local_stage
        && changed
        && (!f.recovery
            || match stage {
                1 => proof.is_some(),
                2 => before.is_some() && after.is_some() && before != after,
                3 => tested,
                _ => false,
            });
    let stalls = if progress || terminal {
        0
    } else {
        f.stalls + 1
    };
    let quota = milestone == "quota";
    let clean = milestone == "workspace_broken";
    let recover = f.recovery
        && room
        && !terminal
        && !waiting
        && !requested
        && r.brief.is_none()
        && (!escalation || quota || clean)
        && !progress;
    let mut next = !terminal && room && progress;
    let mut strategy = "";
    let mut worker = session.id;
    let mut dest = None;
    if recover {
        if clean {
            if policy.remediation.clean_workspace
                && after.is_some()
                && serde_json::from_str::<Vec<String>>(&f.permitted_targets)?
                    .iter()
                    .any(|s| s == "clean_workspace")
            {
                dest = session.executor.clone();
            }
        } else if stalls >= 2 || quota || f.recovery_limit == 2 {
            dest = recovery::fallback(pool, session, f, &policy, quota).await?;
        }
        if !clean && !quota {
            next = true;
            strategy = if stalls == 1 { "fresh" } else { "independent" };
        }
    }
    let mut tx = pool.begin().await?;
    if waiting && f.checks < 2 {
        // Defer the review itself. It carries no grant and cannot replay a mutation.
        let n=sqlx::query("UPDATE remediation_findings SET checks=checks+1,strategy='waiting_external',retry_at=datetime('now',CASE checks WHEN 0 THEN '+15 minutes' ELSE '+1 hour' END),version=version+1,notice_count=0,notified_at=NULL,evidence=? WHERE issue=? AND code=? AND version=? AND grant_session=? AND paused=0")
            .bind(evidence).bind(issue).bind(&f.code).bind(f.version).bind(session.id).execute(&mut *tx).await?;
        ensure!(n.rows_affected() == 1, "Review changed");
        let n=sqlx::query("UPDATE remediation_runs SET finding_version=finding_version+1 WHERE issue=? AND code=? AND finding_version=? AND review_session=? AND local_outcome IS NULL")
            .bind(issue).bind(&f.code).bind(f.version).bind(session.id).execute(&mut *tx).await?;
        ensure!(n.rows_affected() == 1, "Run changed");
        tx.commit().await?;
        changed_card(issue);
        return status(pool, session.workspace_id).await;
    }
    if let Some(dest) = dest
        && let Some(id) = recovery::transfer(&mut tx, session, issue, &dest, clean, &policy).await?
    {
        worker = id;
        strategy = if clean { "clean_workspace" } else { "switch" };
        next = true;
    }
    let stopped = !terminal && !next;
    if stopped && (waiting || f.retry_at.is_some()) {
        strategy = "external_blocked";
    }

    let outcome = if terminal {
        r.kind.as_str()
    } else if progress {
        milestone
    } else if waiting {
        "waiting_external"
    } else if quota {
        "quota"
    } else if clean {
        "workspace_broken"
    } else {
        "blocked"
    };
    let run=sqlx::query("UPDATE remediation_runs SET local_outcome=?,proof=?,after_tree=? WHERE issue=? AND code=? AND finding_version=?
        AND reserved_grant=1 AND review_session=? AND local_outcome IS NULL")
        .bind(outcome).bind(proof).bind(after).bind(issue).bind(&f.code).bind(f.version).bind(session.id).execute(&mut *tx).await?;
    ensure!(run.rows_affected() == 1, "No matching completed local turn");
    let updated=sqlx::query("UPDATE remediation_findings SET version=version+1, evidence=?,brief=?,kind=?,grant_once=?,paused=?,
        local_stage=?,local_remaining=?,notice_count=0,notified_at=NULL,report_session=?,grant_session=?,strategy=?,stalls=?,retry_at=NULL,
        recovery=CASE WHEN ? THEN 0 ELSE recovery END,decision=CASE WHEN ? THEN '' ELSE decision END
        WHERE issue=? AND code=? AND version=? AND grant_session=? AND paused=0 AND grant_once=0")
        .bind(evidence).bind(brief).bind(if terminal {&r.kind}else{&f.kind}).bind(next).bind(stopped)
        .bind(if progress {stage}else{f.local_stage}).bind(if terminal {None}else{f.local_remaining})
        .bind(worker).bind(worker).bind(strategy).bind(stalls).bind(terminal).bind(terminal).bind(issue).bind(&f.code).bind(f.version).bind(session.id).execute(&mut *tx).await?;
    ensure!(updated.rows_affected() == 1, "Local decision changed");
    tx.commit().await?;
    changed_card(issue);
    status(pool, session.workspace_id).await
}

#[cfg(test)]
mod tests {
    use super::super::tests::{action, finding, fixture};
    use super::*;
    async fn start() -> (SqlitePool, Session) {
        let (pool, id) = fixture().await;
        let s = Session::find_by_id(&pool, id).await.unwrap().unwrap();
        report_for_session(&pool, &s, finding("EXTERNAL_LIMIT"))
            .await
            .unwrap();
        let decision = |action: &str| {
            serde_json::from_value(json!({"action":action,"code":"missing-quote","note":"isolated offline fixture","remember":false,"version":1,"selection":{"locale":"en","local_scope":true}})).unwrap()
        };
        assert!(decide(&pool, id, decision("design")).await.is_err());
        decide(&pool, id, decision("resume")).await.unwrap();
        (pool, s)
    }
    async fn run(pool: &SqlitePool, s: &Session) -> i64 {
        let exec = Uuid::new_v4();
        let launch = prepare(pool, s, exec, &action("CODEX"), false)
            .await
            .unwrap()
            .unwrap();
        let ExecutorActionType::CodingAgentFollowUpRequest(req) = launch.typ else {
            panic!()
        };
        assert!(
            req.prompt.contains("LOCAL ONLY") && req.prompt.contains("isolated offline fixture")
        );
        sqlx::query("INSERT INTO execution_processes(id,session_id,status,completed_at) VALUES(?,?,'completed',datetime('now'))").bind(exec).bind(s.id).execute(pool).await.unwrap();
        open(pool, s.id).await.unwrap()[0].version
    }
    fn progress(version: i64, stage: &str) -> Report {
        let mut r = finding("EVIDENCE_GAP");
        r.review_version = Some(version);
        r.milestone = Some(stage.into());
        r.evidence = format!("isolated fixture check {version}");
        r
    }
    #[tokio::test]
    async fn scope_is_bounded_and_replay_safe() {
        let (pool, s) = start().await;
        let exec = Uuid::new_v4();
        prepare(&pool, &s, exec, &action("CODEX"), false)
            .await
            .unwrap();
        release_unstarted(&pool, exec).await.unwrap();
        for (i, stage) in ["environment_ready", "change_ready", "test_advanced"]
            .into_iter()
            .enumerate()
        {
            let version = run(&pool, &s).await;
            assert!(
                report_for_session(&pool, &s, progress(version - 1, stage))
                    .await
                    .is_err()
            );
            let state = report_for_session(&pool, &s, progress(version, stage))
                .await
                .unwrap();
            assert!(
                report_for_session(&pool, &s, progress(version, stage))
                    .await
                    .is_err()
            );
            let f = &state["items"][0];
            assert_eq!(f["grant_once"], i < 2);
            assert_eq!(f["local_remaining"], 2 - i);
            assert_eq!(f["local_stopped"], i == 2);
            assert_eq!(f["waiting"], false);
        }
        assert!(
            prepare(&pool, &s, Uuid::new_v4(), &action("CODEX"), false)
                .await
                .is_err()
        );
        assert!(guard(&pool, s.id).await.is_err());
    }
    #[tokio::test]
    async fn reworded_same_milestone_parks_without_prompt() {
        let (pool, s) = start().await;
        for granted in [true, false] {
            let v = run(&pool, &s).await;
            let state = report_for_session(&pool, &s, progress(v, "environment_ready"))
                .await
                .unwrap();
            assert_eq!(state["items"][0]["grant_once"], granted);
            assert_eq!(state["items"][0]["waiting"], false);
        }
        assert!(report(&pool, s.id, finding("PASS")).await.is_err());
    }
    #[tokio::test]
    async fn repeated_approval_request_is_passive() {
        let (pool, s) = start().await;
        let v = run(&pool, &s).await;
        let mut r = finding("DESIGN_DECISION");
        r.review_version = Some(v);
        r.evidence = "Still missing the fixture".into();
        r.milestone = Some("scope_expansion".into());
        r.brief=Some(serde_json::from_value(json!({"locale":"en","title":"Please retry","options":[{"label":"Hold","action":"pause"},{"label":"Retry","action":"resume","scope":"Isolated   offline fixture"}]})).unwrap());
        let state = report_for_session(&pool, &s, r).await.unwrap();
        assert_eq!(state["items"][0]["waiting"], false);
        assert_eq!(state["items"][0]["local_stopped"], true);
    }
    #[tokio::test]
    async fn verified_pass_closes_scope() {
        let (pool, s) = start().await;
        let v = run(&pool, &s).await;
        let mut r = finding("PASS");
        r.review_version = Some(v);
        r.evidence = "Targeted tests passed".into();
        report_for_session(&pool, &s, r).await.unwrap();
        guard(&pool, s.id).await.unwrap();
    }
    #[tokio::test]
    async fn only_new_scope_requires_an_owner_decision() {
        let (pool, s) = start().await;
        let v = run(&pool, &s).await;
        let mut r = finding("DESIGN_DECISION");
        r.review_version = Some(v);
        r.evidence = "Required package is not in the local cache".into();
        r.milestone = Some("scope_expansion".into());
        r.brief=Some(serde_json::from_value(json!({"locale":"en","title":"Need network access","options":[{"label":"Hold","action":"pause"},{"label":"Read docs","action":"design"}]})).unwrap());
        let state = report_for_session(&pool, &s, r).await.unwrap();
        assert_eq!(state["items"][0]["waiting"], true);
        assert_eq!(state["items"][0]["grant_once"], false);
        assert!(state["items"][0]["local_remaining"].is_null());
    }

    #[tokio::test]
    async fn one_shot_setup_requires_new_authority_before_asking_again() {
        for (scope, waiting) in [
            ("  Check   local setup ", false),
            ("Use a shared service", true),
        ] {
            let (pool, id) = fixture().await;
            let s = Session::find_by_id(&pool, id).await.unwrap().unwrap();
            report_for_session(&pool, &s, finding("EXTERNAL_LIMIT"))
                .await
                .unwrap();
            decide(&pool,id,serde_json::from_value(json!({"action":"resume","code":"missing-quote","note":"check local setup","remember":false,"version":1})).unwrap()).await.unwrap();
            super::super::tests::ready(&pool, &s).await.unwrap();
            let exec = Uuid::new_v4();
            prepare(&pool, &s, exec, &action("CODEX"), false)
                .await
                .unwrap();
            sqlx::query("INSERT INTO execution_processes(id,session_id,status,completed_at) VALUES(?,?,'completed',datetime('now'))").bind(exec).bind(id).execute(&pool).await.unwrap();
            let v = open(&pool, id).await.unwrap()[0].version;
            assert!(
                report_for_session(&pool, &s, finding("EXTERNAL_LIMIT"))
                    .await
                    .is_err()
            );
            let mut r = finding("EXTERNAL_LIMIT");
            r.evidence = "Only the shared service is configured".into();
            r.review_version = Some(v);
            r.milestone = Some("scope_expansion".into());
            r.brief=Some(serde_json::from_value(json!({"locale":"en","title":"Environment","options":[{"label":"Hold","action":"pause"},{"label":"Continue","action":"resume","scope":scope}]})).unwrap());
            let state = report_for_session(&pool, &s, r).await.unwrap();
            let item = &state["items"][0];
            assert_eq!(item["waiting"], waiting);
            assert_eq!(item["grant_once"], false);
            assert_eq!(item["retry_at"].is_null(), waiting);
            assert!(
                prepare(&pool, &s, Uuid::new_v4(), &action("CODEX"), false)
                    .await
                    .is_err()
            );
        }
    }

    async fn reserved() -> (SqlitePool, Session) {
        let (pool, id) = fixture().await;
        let s = Session::find_by_id(&pool, id).await.unwrap().unwrap();
        report_for_session(&pool, &s, finding("EXTERNAL_LIMIT"))
            .await
            .unwrap();
        decide(&pool,id,serde_json::from_value(json!({"action":"resume","code":"missing-quote","note":"one check","remember":false,"version":1})).unwrap()).await.unwrap();
        (pool, s)
    }
    #[tokio::test]
    async fn preflight_preserves_one_dispatch_and_accepts_new_proof_early() {
        let (pool, s) = reserved().await;
        let mut r = progress(2, "environment_ready");
        r.kind = "EXTERNAL_LIMIT".into();
        assert!(report_for_session(&pool, &s, r).await.is_err());
        assert!(
            prepare(&pool, &s, Uuid::new_v4(), &action("CODEX"), false)
                .await
                .is_err()
        );
        let mut wait = progress(2, "waiting_external");
        wait.kind = "EXTERNAL_LIMIT".into();
        let result = report_for_session(&pool, &s, wait).await.unwrap();
        assert_eq!(result["runs"], 0);
        assert_eq!(result["items"][0]["grant_once"], true);
        assert!(result["items"][0]["retry_at"].is_string());
        let mut stale = progress(2, "waiting_external");
        stale.kind = "EXTERNAL_LIMIT".into();
        assert!(report_for_session(&pool, &s, stale).await.is_err());
        let state = super::super::tests::ready(&pool, &s).await.unwrap();
        assert_eq!(state["runs"], 0);
        assert!(state["items"][0]["retry_at"].is_null());
        assert_eq!(state["items"][0]["strategy"], "");
        let exec = Uuid::new_v4();
        prepare(&pool, &s, exec, &action("CODEX"), false)
            .await
            .unwrap();
        assert!(
            prepare(&pool, &s, Uuid::new_v4(), &action("CODEX"), false)
                .await
                .is_err()
        );
        sqlx::query("INSERT INTO execution_processes(id,session_id,status,completed_at) VALUES(?,?,'completed',datetime('now'))").bind(exec).bind(s.id).execute(&pool).await.unwrap();
        let mut wait = progress(5, "waiting_external");
        wait.kind = "EXTERNAL_LIMIT".into();
        report_for_session(&pool, &s, wait).await.unwrap();
        assert!(super::super::tests::ready(&pool, &s).await.is_err());
        let mut pass = finding("PASS");
        pass.review_version = Some(6);
        pass.proof = Some(Proof {
            test: "verified result".into(),
            result: "pass".into(),
            approach: "inspect existing evidence".into(),
            error_code: None,
        });
        let state = report_for_session(&pool, &s, pass).await.unwrap();
        assert_eq!(state["runs"], 1);
        assert_eq!(state["items"], json!([]));
    }

    #[tokio::test]
    async fn preflight_scope_change_releases_only_to_owner() {
        let (pool, s) = reserved().await;
        let mut r = progress(2, "scope_expansion");
        r.kind = "EXTERNAL_LIMIT".into();
        r.brief=Some(serde_json::from_value(json!({"locale":"en","title":"Setup access","options":[{"label":"Stop","action":"pause"},{"label":"Allow","action":"resume","scope":"Use shared service"}]})).unwrap());
        let state = report_for_session(&pool, &s, r).await.unwrap();
        assert_eq!(state["items"][0]["waiting"], true);
        assert_eq!(state["items"][0]["grant_once"], false);
        assert!(
            prepare(&pool, &s, Uuid::new_v4(), &action("CODEX"), false)
                .await
                .is_err()
        );
    }
    #[tokio::test]
    async fn preflight_stops_polling_without_spending_or_overriding_pause() {
        let (pool, s) = reserved().await;
        for v in 2..5 {
            let mut wait = progress(v, "waiting_external");
            wait.kind = "EXTERNAL_LIMIT".into();
            report_for_session(&pool, &s, wait).await.unwrap();
            sqlx::query("UPDATE remediation_findings SET retry_at=datetime('now','-1 second') WHERE retry_at IS NOT NULL").execute(&pool).await.unwrap();
        }
        let state = status(&pool, s.workspace_id).await.unwrap();
        assert_eq!(state["items"][0]["strategy"], "preflight_blocked");
        assert_eq!(state["items"][0]["grant_once"], true);
        assert_eq!(state["runs"], 0);
        decide(&pool,s.id,serde_json::from_value(json!({"action":"pause","code":"missing-quote","note":"stop","remember":false,"version":5})).unwrap()).await.unwrap();
        assert!(super::super::tests::ready(&pool, &s).await.is_err());
        assert!(
            prepare(&pool, &s, Uuid::new_v4(), &action("CODEX"), false)
                .await
                .is_err()
        );
    }
    #[tokio::test]
    async fn temporary_external_limit_defers_even_a_single_grant_without_replay() {
        let (pool, id) = fixture().await;
        let s = Session::find_by_id(&pool, id).await.unwrap().unwrap();
        report_for_session(&pool, &s, finding("EXTERNAL_LIMIT"))
            .await
            .unwrap();
        decide(&pool,id,serde_json::from_value(json!({"action":"resume","code":"missing-quote","note":"one check","remember":false,"version":1})).unwrap()).await.unwrap();
        super::super::tests::ready(&pool, &s).await.unwrap();
        let exec = Uuid::new_v4();
        prepare(&pool, &s, exec, &action("CODEX"), false)
            .await
            .unwrap();
        sqlx::query("INSERT INTO execution_processes(id,session_id,status,completed_at) VALUES(?,?,'completed',datetime('now'))").bind(exec).bind(id).execute(&pool).await.unwrap();
        for i in 0..3 {
            let v = open(&pool, id).await.unwrap()[0].version;
            let mut r = progress(v, "waiting_external");
            r.kind = "EXTERNAL_LIMIT".into();
            if i == 0 {
                let mut stale = finding("EXTERNAL_LIMIT");
                stale.review_version = Some(v - 1);
                assert!(report_for_session(&pool, &s, stale).await.is_err());
                r.milestone = None;
            }
            let state = report_for_session(&pool, &s, r).await.unwrap();
            assert_eq!(state["items"][0]["local_stopped"], i == 2);
            assert_eq!(state["items"][0]["waiting"], false);
            if i == 0 {
                let mut duplicate = progress(v, "waiting_external");
                duplicate.kind = "EXTERNAL_LIMIT".into();
                duplicate.review_version = Some(v + 1);
                let again = report_for_session(&pool, &s, duplicate).await.unwrap();
                assert_eq!(again["items"][0], state["items"][0]);
            }
            assert!(
                prepare(&pool, &s, Uuid::new_v4(), &action("CODEX"), false)
                    .await
                    .is_err()
            );
            sqlx::query("UPDATE remediation_findings SET retry_at=datetime('now','-1 second') WHERE retry_at IS NOT NULL").execute(&pool).await.unwrap();
        }
        assert!(guard(&pool, id).await.is_err());
    }

    async fn adaptive() -> (SqlitePool, Session) {
        let (pool, id) = fixture().await;
        let s = Session::find_by_id(&pool, id).await.unwrap().unwrap();
        report_for_session(&pool, &s, finding("DESIGN_DECISION"))
            .await
            .unwrap();
        let approve = |turns| {
            serde_json::from_value(json!({"action":"resume","code":"missing-quote","note":"isolated offline fixture","remember":false,"version":1,"selection":{"locale":"en","local_scope":true,"recovery":true,"recovery_policy":{"turns":turns,"clean_workspace":false,"fallback":[]}}})).unwrap()
        };
        assert!(decide(&pool, id, approve(1)).await.is_err());
        decide(&pool, id, approve(3)).await.unwrap();
        (pool, s)
    }

    #[tokio::test]
    async fn stalled_work_changes_strategy_and_stops_without_bouncing_to_owner() {
        let (pool, s) = adaptive().await;
        for (i, expected) in ["fresh", "independent", ""].iter().enumerate() {
            let id = Uuid::new_v4();
            let launch = prepare(&pool, &s, id, &action("CODEX"), false)
                .await
                .unwrap()
                .unwrap();
            if i > 0 {
                let ExecutorActionType::CodingAgentInitialRequest(req) = launch.typ else {
                    panic!("context not reset")
                };
                assert!(
                    req.prompt.contains("Previous attempts")
                        && req.prompt.contains("Test")
                        && req.prompt.contains("LOCAL ONLY")
                );
            }
            let status = if i == 0 { "failed" } else { "completed" };
            sqlx::query("INSERT INTO execution_processes(id,session_id,status,completed_at) VALUES(?,?,?,datetime('now'))").bind(id).bind(s.id).bind(status).execute(&pool).await.unwrap();
            let v = open(&pool, s.id).await.unwrap()[0].version;
            let state = report_for_session(&pool, &s, progress(v, "change_ready"))
                .await
                .unwrap();
            let f = &state["items"][0];
            assert_eq!(f["strategy"], *expected);
            assert_eq!(f["stalls"], i + 1);
            assert_eq!(f["local_remaining"], 2 - i);
            assert_eq!(f["waiting"], false);
            assert_eq!(f["local_stopped"], i == 2);
            assert!(
                report_for_session(&pool, &s, progress(v, "blocked"))
                    .await
                    .is_err()
            );
        }
        assert!(guard(&pool, s.id).await.is_err());
    }

    #[tokio::test]
    async fn deferral_is_versioned_bounded_and_never_grants_a_turn() {
        let (pool, s) = adaptive().await;
        let mut v = run(&pool, &s).await;
        for i in 1..=3 {
            let state = report_for_session(&pool, &s, progress(v, "waiting_external"))
                .await
                .unwrap();
            let item = &state["items"][0];
            assert_eq!(item["grant_once"], false);
            assert_eq!(item["waiting"], false);
            assert_eq!(item["local_remaining"], 2);
            assert_eq!(item["local_stopped"], i == 3);
            v = item["version"].as_i64().unwrap();
            assert!(
                report_for_session(&pool, &s, progress(v, "blocked"))
                    .await
                    .is_err()
            );
            sqlx::query("UPDATE remediation_findings SET retry_at=datetime('now','-1 second')")
                .execute(&pool)
                .await
                .unwrap();
        }
    }

    #[tokio::test]
    async fn repeated_proof_and_unverified_pass_do_not_advance() {
        let (pool, s) = adaptive().await;
        let proof = || Proof {
            test: "test_only".into(),
            result: "fail".into(),
            approach: "fixture".into(),
            error_code: Some("E42".into()),
        };
        let v = run(&pool, &s).await;
        let mut r = progress(v, "environment_ready");
        r.proof = Some(proof());
        report_for_session(&pool, &s, r).await.unwrap();
        let v = run(&pool, &s).await;
        let mut bad = finding("PASS");
        bad.review_version = Some(v);
        bad.proof = Some(proof());
        assert!(report_for_session(&pool, &s, bad).await.is_err());
        let mut r = progress(v, "test_advanced");
        r.proof = Some(proof());
        let state = report_for_session(&pool, &s, r).await.unwrap();
        assert_eq!(state["items"][0]["local_stage"], 1);
        assert_eq!(state["items"][0]["strategy"], "fresh");
    }
}
