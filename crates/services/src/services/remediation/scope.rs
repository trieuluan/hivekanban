//! Only a reviewed, completed reservation can release another local turn.
use super::*;

fn normalize(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub(super) async fn expansion(
    pool: &SqlitePool,
    issue: Uuid,
    f: &Finding,
    r: &Report,
    changed: bool,
) -> Result<String> {
    Ok(if changed {
        let options = localized::for_issue(
            pool,
            issue,
            r.brief
                .clone()
                .context("Explain the new permission or boundary in the brief")?,
        )
        .await?;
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

pub(super) async fn archive(
    conn: &mut sqlx::SqliteConnection,
    issue: Uuid,
    code: &str,
    version: i64,
    include_evidence: bool,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO remediation_scope_history(issue,code,version,evidence,offline_setup)
         SELECT issue,code,version,evidence,offline_setup FROM remediation_findings
         WHERE issue=? AND code=? AND version=? AND (? OR offline_setup!='')",
    )
    .bind(issue)
    .bind(code)
    .bind(version)
    .bind(include_evidence)
    .execute(conn)
    .await?;
    Ok(())
}

// A reviewed run is immutable. This transition can only create an Owner hold.
pub(super) async fn propose_after_stop(
    pool: &SqlitePool,
    session: &Session,
    issue: Uuid,
    f: &Finding,
    r: &Report,
) -> Result<Value> {
    ensure!(
        f.proposable
            && f.grant_session == Some(session.id)
            && r.review_version == Some(f.version)
            && r.milestone.as_deref() == Some("scope_expansion")
            && matches!(r.kind.as_str(), "EXTERNAL_LIMIT" | "DESIGN_DECISION"),
        "Turn closed. Read context_status. Only can_propose_scope allows a new scope_expansion on the original session and current version."
    );
    let evidence = validate_report(r)?;
    ensure!(
        normalize(&evidence) != normalize(&f.evidence),
        "Explain the new evidence for a different permission boundary"
    );
    let brief = expansion(pool, issue, f, r, true).await?;
    ensure!(!brief.is_empty(), "Do not repeat a previous scope");
    let options: DecisionBrief = serde_json::from_str(&brief)?;
    let choice = options
        .options
        .iter()
        .find(|o| o.action == "resume")
        .context("Specify the new scope")?;
    ensure!(
        options.locale.is_some()
            && options.options.len() == 2
            && options.options.iter().any(|o| o.action == "pause")
            && choice.scope.len() <= 1800,
        "Supply a localized brief with one new resume scope (up to 1800 bytes) and pause"
    );
    let plan = resolution::expansion(f, r, &brief).await?;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    // Renewal wraps an earlier grant. Compare with its original text too.
    let prior: Vec<String> = sqlx::query_scalar(
        "SELECT decision FROM remediation_decisions WHERE issue=? AND code=? AND decision LIKE 'resume: %'",
    ).bind(issue).bind(&f.code).fetch_all(&mut *tx).await?;
    let proposed = normalize(&choice.scope);
    ensure!(
        !prior
            .iter()
            .any(|d| normalize(d.trim_start_matches("resume:")) == proposed),
        "Do not repeat an earlier approved scope"
    );
    archive(&mut tx, issue, &f.code, f.version, true).await?;
    // Recheck every admission condition under the write lock. Treat any
    // expansion as external so even a design report cannot skip preflight.
    let changed = sqlx::query(
        "UPDATE remediation_findings SET kind='EXTERNAL_LIMIT', version=version+1,
         evidence=?, brief=?, resolution=?, decision='', strategy='', paused=0, local_remaining=NULL,
         recovery=0, local_stage=0, stalls=0, permitted_targets='[]', notice_count=0,
         notified_at=NULL, preparation='', offline_setup='', checks=0
         WHERE issue=? AND code=? AND version=? AND grant_session=?
         AND EXISTS (SELECT 1 FROM remediation_proposable p WHERE p.issue=remediation_findings.issue
             AND p.code=remediation_findings.code AND p.version=remediation_findings.version)",
    )
    .bind(evidence)
    .bind(brief)
    .bind(plan)
    .bind(issue)
    .bind(&f.code)
    .bind(f.version)
    .bind(session.id)
    .execute(&mut *tx)
    .await?;
    ensure!(
        changed.rows_affected() == 1,
        "Local stop changed. Refresh the decision."
    );
    tx.commit().await?;
    changed_card(issue);
    status(pool, session.workspace_id).await
}

// Bind the observations to the linked checkout. Direct-folder sessions have no
// linked tree and remain bound to their original session and expiry.
pub(super) async fn checkout(pool: &SqlitePool, s: &Session) -> Result<Value> {
    let repos =
        db::models::workspace_repo::WorkspaceRepo::find_repos_for_workspace(pool, s.workspace_id)
            .await?;
    if repos.iter().all(|r| r.is_direct_folder()) {
        return Ok(Value::Null);
    }
    Ok(json!(recovery::tree(pool, s).await?))
}

pub(super) fn validate_checks(checks: &SetupChecks) -> Result<()> {
    let mut seen = std::collections::HashSet::new();
    for fact in [
        &checks.runtime,
        &checks.isolation,
        &checks.target,
        &checks.cleanup,
    ] {
        let clean = normalize(&sanitize_text(fact, 320)?);
        ensure!(
            clean.len() >= 8 && seen.insert(clean),
            "Supply distinct runtime, isolation, target and cleanup observations"
        );
    }
    Ok(())
}

// Bounded read-only investigation works on either side of dispatch. The
// reservation bit is intentionally never touched, including on legacy waits.
pub(super) async fn investigate(
    pool: &SqlitePool,
    session: &Session,
    issue: Uuid,
    f: &Finding,
    r: &Report,
) -> Result<Value> {
    let spent = f.phase.as_deref() == Some("reviewing") && !f.grant_once;
    ensure!(
        f.kind == "EXTERNAL_LIMIT"
            && (spent || (f.preflight() && f.phase.is_none()))
            && !f.paused
            && !f.recovery
            && f.local_remaining.is_none()
            && f.decision.starts_with("resume:")
            && f.grant_session == Some(session.id)
            && r.review_version == Some(f.version)
            && r.kind == "EXTERNAL_LIMIT"
            && r.brief.is_none(),
        "Recheck the approved session and version"
    );
    let evidence = validate_report(r)?;
    recovery::proof(r)?;
    let p = r.proof.as_ref().context("Provide investigation evidence")?;
    ensure!(
        p.result == "not_run" && p.error_code.as_ref().is_some_and(|e| !e.trim().is_empty()),
        "Describe the missing check and stable blocker code"
    );
    // Changing the error label does not make the same approach new.
    let key = normalize(&p.approach);
    let missing_tool = p.error_code.as_deref() == Some("TOOL_UNAVAILABLE");
    let mut tx = pool.begin().await?;
    let result=sqlx::query("INSERT INTO remediation_investigations(issue,code,decision_id,approach,missing_tool)
 SELECT issue,code,id,?,? FROM remediation_decisions WHERE issue=? AND code=? AND decision=? ORDER BY rowid DESC LIMIT 1
 ON CONFLICT(decision_id,approach) DO UPDATE SET missing_tool=1 WHERE excluded.missing_tool=1")
 .bind(key).bind(missing_tool).bind(issue).bind(&f.code).bind(&f.decision).execute(&mut *tx).await?;
    let stop = missing_tool || result.rows_affected() == 0 || f.stalls >= 2;
    let strategy = match (spent, stop) {
        (true, true) => "investigation_blocked",
        (true, false) => "investigating",
        (false, true) => "preflight_blocked",
        (false, false) => "preflight",
    };
    let updated=sqlx::query("UPDATE remediation_findings SET evidence=?,strategy=?,stalls=stalls+1,version=version+1,notice_count=?,notified_at=NULL,retry_at=NULL WHERE issue=? AND code=? AND version=? AND grant_session=? AND paused=0 AND strategy NOT IN ('preflight_blocked','investigation_blocked')")
 .bind(evidence).bind(strategy).bind(0).bind(issue).bind(&f.code).bind(f.version).bind(session.id).execute(&mut *tx).await?;
    ensure!(
        updated.rows_affected() == 1,
        "Investigation stopped or changed. Supply a resolution instead of repeating."
    );
    if spent {
        let n=sqlx::query("UPDATE remediation_runs SET finding_version=finding_version+1 WHERE issue=? AND code=? AND finding_version=? AND reserved_grant=1 AND review_session=? AND local_outcome IS NULL AND execution IN (SELECT id FROM execution_processes WHERE session_id=? AND status='completed')").bind(issue).bind(&f.code).bind(f.version).bind(session.id).bind(session.id).execute(&mut *tx).await?;
        ensure!(n.rows_affected() == 1, "No matching completed reservation");
    }
    tx.commit().await?;
    changed_card(issue);
    status(pool, session.workspace_id).await
}

fn confirmed_dependency(r: &Report) -> Result<()> {
    ensure!(
        r.proof.as_ref().is_some_and(
            |p| p.result == "not_run" && p.error_code.as_deref() == Some("EXTERNAL_DEPENDENCY")
        ),
        "Confirm external dependency with not_run proof and error_code EXTERNAL_DEPENDENCY. For unfinished checks use setup_incomplete with a distinct approach."
    );
    Ok(())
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
    let mut receipt = String::new();
    let waiting = match r.milestone.as_deref() {
        Some("environment_ready") if r.brief.is_none() => {
            recovery::proof(r)?;
            ensure!(
                changed && r.proof.as_ref().is_some_and(|p| p.result == "pass"),
                "Provide new setup evidence and passing local check proof"
            );
            let proof = r.proof.as_ref().context("Missing proof")?;
            let checks=proof.checks.as_ref().context("Static review alone cannot release a turn. Provide proof.checks with observed runtime, target, isolation and cleanup, or report setup_incomplete.")?;

            let tree = checkout(pool, session).await?;
            let mut expires = offline::expiry(
                &f.offline_setup,
                &proof.test,
                &tree,
                chrono::Utc::now().timestamp(),
            )?;
            let mut identity = Value::Null;
            if proof.test == "runtime-inspection" || f.inspection.is_some() {
                let observation: Value =
                    serde_json::from_str(f.inspection.as_deref().context("Missing inspection")?)?;
                let until = observation["started"].as_i64().unwrap_or_default() + 600;
                ensure!(
                    proof.test == "runtime-inspection"
                        && observation["state"] == "observed"
                        && observation["data"]["checkout"] == tree
                        && until > chrono::Utc::now().timestamp(),
                    "Inspection failed, stale or changed. Supply new observations."
                );
                if let Some(raw) = f.runtime_profile.as_deref() {
                    let profile: Value = serde_json::from_str(raw)?;
                    let mut entry = observation.clone();
                    entry["expires"] = json!(until);
                    ensure!(
                        inspection::reason(&entry, &profile) != "TARGET_CHANGED",
                        "TARGET_CHANGED: review the new discovery snapshot"
                    );
                }
                inspection::verify_identity(&observation)
                    .await
                    .context("TARGET_CHANGED: refresh runtime discovery")?;
                identity = observation;
                expires = expires.min(until);
            }
            receipt = serde_json::to_string(
                &json!({"checkout":tree,"checks":checks,"expires":expires,"inspection":identity}),
            )?;
            false
        }
        Some("scope_expansion") => false,
        Some("waiting_external") if r.brief.is_none() => {
            recovery::proof(r)?;
            confirmed_dependency(r)?;
            true
        }
        _ => anyhow::bail!(
            "Use environment_ready with passing proof, waiting_external without a brief, or scope_expansion for new authority"
        ),
    };
    let asking = r.milestone.as_deref() == Some("scope_expansion");
    let brief = expansion(pool, issue, f, r, asking && changed).await?;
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
    let plan = if asking {
        resolution::expansion(f, r, &brief).await?
    } else {
        String::new()
    };
    let result=sqlx::query("UPDATE remediation_findings SET resolution=?,version=version+1,evidence=?,strategy=?,preparation=?,
        retry_at=CASE WHEN ? THEN datetime('now',CASE checks WHEN 0 THEN '+15 minutes' ELSE '+1 hour' END) END,
        checks=CASE WHEN ? THEN min(checks+1,2) ELSE 0 END,notice_count=?,notified_at=NULL,
        brief=CASE WHEN ? THEN ? ELSE brief END,decision=CASE WHEN ? THEN '' ELSE decision END,
        grant_once=CASE WHEN ? THEN 0 ELSE grant_once END, report_session=?
        WHERE issue=? AND code=? AND version=? AND grant_session=? AND grant_once=1 AND paused=0
        AND (?=0 OR (strategy='preflight' AND (retry_at IS NULL OR retry_at<=datetime('now'))))
        AND NOT EXISTS(SELECT 1 FROM remediation_activity WHERE issue=?)")
        .bind(plan).bind(evidence).bind(strategy).bind(receipt).bind(waiting && !blocked).bind(waiting).bind(0)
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
        !passed || f.strategy != "offline_renewal",
        "A static review cannot establish runtime acceptance. Report blocked with remaining evidence or request a distinct scope."
    );
    ensure!(
        !passed || r.milestone.is_none(),
        "PASS requires a verified result, not a milestone"
    );
    let changed = normalize(evidence) != normalize(&f.evidence);
    let brief = expansion(pool, issue, f, r, requested && changed).await?;
    let plan = if !brief.is_empty() {
        resolution::expansion(f, r, &brief).await?
    } else {
        String::new()
    };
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
    ensure!(
        f.strategy != "investigation_blocked" || passed || !brief.is_empty(),
        "Investigation stopped. Only submit scope_expansion with changed evidence and a distinct resume scope, or park once with remediation_await_evidence."
    );
    if milestone == "waiting_external" && f.kind == "EXTERNAL_LIMIT" && f.local_remaining.is_none()
    {
        confirmed_dependency(r)?;
    }
    let tested = r.proof.as_ref().is_some_and(|p| p.result == "pass");
    if passed
        && f.kind == "EXTERNAL_LIMIT"
        && (f.local_remaining.is_none() || f.strategy == "offline_renewal")
    {
        ensure!(
            tested && changed && r.proof.as_ref().is_some_and(|p| p.checks.is_none()),
            "Require fresh acceptance proof, not setup or exit status"
        );
    }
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
    let updated=sqlx::query("UPDATE remediation_findings SET resolution=?,version=version+1, evidence=?,brief=?,kind=?,grant_once=?,paused=?,
        local_stage=?,local_remaining=?,notice_count=0,notified_at=NULL,report_session=?,grant_session=?,strategy=?,stalls=?,retry_at=NULL,
        recovery=CASE WHEN ? THEN 0 ELSE recovery END,decision=CASE WHEN ? THEN '' ELSE decision END
        WHERE issue=? AND code=? AND version=? AND grant_session=? AND paused=0 AND grant_once=0")
        .bind(plan).bind(evidence).bind(brief).bind(if terminal {&r.kind}else{&f.kind}).bind(next).bind(stopped)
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
    async fn static_review_and_expired_setup_never_spend_a_turn() {
        let (pool, s) = reserved().await;
        let mut r = progress(2, "environment_ready");
        r.kind = "EXTERNAL_LIMIT".into();
        r.proof = Some(Proof {
            result: "pass".into(),
            error_code: None,
            ..dependency()
        });
        assert!(report_for_session(&pool, &s, r).await.is_err());
        super::super::tests::ready(&pool, &s).await.unwrap();
        sqlx::query(
            "UPDATE remediation_findings SET preparation=json_set(preparation,'$.expires',0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        assert!(
            prepare(&pool, &s, Uuid::new_v4(), &action("CODEX"), false)
                .await
                .is_err()
        );
        let f = open(&pool, s.id).await.unwrap().remove(0);
        assert!(f.preflight() && f.grant_once);
    }

    fn dependency() -> Proof {
        Proof {
            result: "not_run".into(),
            error_code: Some("EXTERNAL_DEPENDENCY".into()),
            test: "check local service".into(),
            approach: "inspect local mounts".into(),
            checks: None,
        }
    }

    #[tokio::test]
    async fn legacy_wait_accepts_read_only_investigation_without_replay() {
        let (pool, s) = reserved().await;
        super::super::tests::ready(&pool, &s).await.unwrap();
        let exec = Uuid::new_v4();
        prepare(&pool, &s, exec, &action("CODEX"), false)
            .await
            .unwrap();
        sqlx::query("INSERT INTO execution_processes(id,session_id,status,completed_at) VALUES(?,?,'completed',datetime('now'))").bind(exec).bind(s.id).execute(&pool).await.unwrap();
        sqlx::query("UPDATE remediation_runs SET finding_version=77, preparation=''")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE remediation_findings SET version=77, checks=2, preparation='',strategy='waiting_external',retry_at=datetime('now','+1 hour')").execute(&pool).await.unwrap();
        let mut wait = progress(77, "waiting_external");
        wait.kind = "EXTERNAL_LIMIT".into();
        assert!(report_for_session(&pool, &s, wait).await.is_err());
        let mut r = progress(77, "setup_incomplete");
        r.kind = "EXTERNAL_LIMIT".into();
        r.proof = Some(Proof {
            error_code: Some("UNVERIFIED_RUNTIME".into()),
            ..dependency()
        });
        let state = report_for_session(&pool, &s, r).await.unwrap();
        let item = &state["items"][0];
        assert_eq!(item["strategy"], "investigating");
        assert_eq!(item["version"], 78);
        assert_eq!(item["phase"], "reviewing");
        assert_eq!(item["grant_once"], false);
        assert!(item["retry_at"].is_null());
        assert!(
            prepare(&pool, &s, Uuid::new_v4(), &action("CODEX"), false)
                .await
                .is_err()
        );
    }
    #[tokio::test]
    async fn three_methods_park_until_new_setup_evidence() {
        let (pool, s) = reserved().await;
        for i in 0..3 {
            let mut r = progress(i + 2, "setup_incomplete");
            r.kind = "EXTERNAL_LIMIT".into();
            r.proof = Some(Proof {
                approach: format!("method {i}"),
                error_code: Some("LOCAL".into()),
                ..dependency()
            });
            let state = report_for_session(&pool, &s, r).await.unwrap();
            let item = &state["items"][0];
            assert_eq!(item["checks_remaining"], 2 - i);
            assert_eq!(item["local_stopped"], i == 2);
            assert_eq!(item["waiting"], false);
        }
        let state = super::super::tests::ready(&pool, &s).await.unwrap();
        assert_eq!(state["items"][0]["strategy"], "");
        assert_eq!(state["runs"], 0);
    }

    async fn review_source(pool: &SqlitePool, id: Uuid) -> tempfile::TempDir {
        use crate::services::verification::git;
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        git(dir, &["init", "-b", "main"]).await.unwrap();
        std::fs::write(dir.join("compose.yaml"), "services: {}").unwrap();
        git(dir, &["add", "compose.yaml"]).await.unwrap();
        git(
            dir,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.org",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-m",
                "fixture",
            ],
        )
        .await
        .unwrap();
        git(dir, &["worktree", "add", "-b", "worker", "crew"])
            .await
            .unwrap();
        sqlx::query("UPDATE workspaces SET container_ref=? WHERE id=?")
            .bind(dir.to_str())
            .bind(id)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO repos(id,name,path,display_name) VALUES(?,'crew',?,'repo')")
            .bind(id)
            .bind(dir.to_str())
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO workspace_repos(id,repo_id,workspace_id,target_branch) VALUES(?1,?1,?1,'main')").bind(id).execute(pool).await.unwrap();
        temp
    }
    #[tokio::test]
    async fn source_review_rejects_missing_unsafe_and_untracked_paths() {
        let (pool, s) = reserved().await;
        let tmp = review_source(&pool, s.id).await;
        std::fs::write(tmp.path().join("crew/untracked.md"), "private").unwrap();
        for path in [
            "../compose.yaml",
            "/absolute.rs",
            "*.yaml",
            ".env",
            "untracked.md",
            "unknown.md",
            "--help.rs",
        ] {
            assert!(
                resolution::source_blob(&pool, s.workspace_id, path)
                    .await
                    .is_err()
            );
        }
        assert!(
            resolution::source_blob(&pool, s.workspace_id, "compose.yaml")
                .await
                .is_ok()
        );
    }
    fn renewal(version: i64) -> Decision {
        serde_json::from_value(json!({"action":"renew_offline","code":"missing-quote","note":"","remember":false,"version":version,"selection":{"locale":"vi"}})).unwrap()
    }

    async fn check_owner_renewal(pool: &SqlitePool, s: &Session, version: i64) {
        let id = s.id;
        let mut forged = renewal(version);
        forged.note = "Use broker".into();
        assert!(decide(pool, id, forged).await.is_err());
        let mut chat = renewal(version);
        chat.selection.as_mut().unwrap().from_chat = true;
        assert!(decide(pool, id, chat).await.is_err());
        let other = Uuid::new_v4();
        sqlx::query("INSERT INTO sessions(id,workspace_id) VALUES(?,?)")
            .bind(other)
            .bind(id)
            .execute(pool)
            .await
            .unwrap();
        assert!(decide(pool, other, renewal(version)).await.is_err());
        sqlx::query(
            "INSERT INTO execution_processes(id,session_id,status) VALUES(?1,?1,'running')",
        )
        .bind(other)
        .execute(pool)
        .await
        .unwrap();
        assert!(!open(pool, id).await.unwrap()[0].renewable);
        assert!(decide(pool, id, renewal(version)).await.is_err());
        sqlx::query("UPDATE execution_processes SET status='completed' WHERE id=?")
            .bind(other)
            .execute(pool)
            .await
            .unwrap();
        let captain = super::super::tests::test_captain(pool, id).await;
        let rows = proposals::inbox(pool, captain).await.unwrap();
        assert_eq!(rows[0]["finding"]["can_renew_offline"], true);
        let mut from_captain = renewal(version);
        from_captain.selection.as_mut().unwrap().captain = Some(captain);
        let (a, b) = tokio::join!(
            decide(pool, id, from_captain),
            decide(pool, id, renewal(version))
        );
        assert_ne!(a.is_ok(), b.is_ok(), "{a:?} {b:?}");
        let item = &a.or(b).unwrap()["items"][0];
        assert_eq!(item["version"], version + 1);
        assert_eq!(item["local_remaining"], 1);
        assert_eq!(item["grant_once"], true);
        assert_eq!(item["recovery"], false);
        assert_eq!(item["can_renew_offline"], false);
        assert_eq!(item["attempts"], 1);
        assert!(item["phase"].is_null());
        assert!(decide(pool, id, renewal(version + 1)).await.is_err());
        let archived:i64=sqlx::query_scalar("SELECT count(*) FROM remediation_runs WHERE local_outcome='renewed_offline' AND json_extract(renewal_resolution,'$.cause')='isolation'").fetch_one(pool).await.unwrap();
        assert_eq!(archived, 1);
        let exec = Uuid::new_v4();
        let launch = prepare(pool, s, exec, &action("CODEX"), false)
            .await
            .unwrap()
            .unwrap();
        let ExecutorActionType::CodingAgentFollowUpRequest(req) = launch.typ else {
            panic!()
        };
        assert!(req.prompt.contains("LOCAL ONLY") && req.prompt.contains("one check"));
        assert!(req.prompt.contains("Check original mount mapping"));
        assert!(req.prompt.contains("compose.yaml"));
        assert!(!req.prompt.contains("Wait for worker"));
        assert!(req.prompt.contains("never authorization"));
        assert!(req.prompt.contains("shared data"));
        assert!(!req.prompt.contains("A verified restore source exists"));
        assert!(!req.prompt.starts_with("repair"));
        sqlx::query("INSERT INTO execution_processes(id,session_id,status,completed_at) VALUES(?,?,'completed',datetime('now'))").bind(exec).bind(id).execute(pool).await.unwrap();
        let current = open(pool, id).await.unwrap().remove(0);
        assert_eq!(current.local_remaining, Some(0));
        assert!(!current.grant_once && !current.renewable);
        assert!(
            prepare(pool, s, Uuid::new_v4(), &action("CODEX"), false)
                .await
                .is_err()
        );
        let mut pass = finding("PASS");
        pass.review_version = Some(current.version);
        assert!(report_for_session(pool, s, pass).await.is_err());
        check_closed_renewal(pool, s, current.version, exec, other, captain).await;
    }

    fn request(v: i64, scope: &str) -> Report {
        let mut r = finding("DESIGN_DECISION");
        r.review_version = Some(v);
        r.milestone = Some("scope_expansion".into());
        r.evidence = "The fixture has no current shared runtime observations".into();
        r.brief = Some(serde_json::from_value(json!({"locale":"en","title":"Runtime evidence","options":[{"label":"Pause","action":"pause"},{"label":"Inspect","action":"resume","scope":scope}]})).unwrap());
        r
    }

    #[tokio::test]
    async fn stopped_scope_requires_a_reviewed_run_and_respects_owner_pause() {
        let (pool, s) = start().await;
        let v = run(&pool, &s).await;
        report_for_session(&pool, &s, progress(v, "blocked"))
            .await
            .unwrap();
        let scope = "Inspect a new runtime";
        for (disable, restore) in [
            (
                "UPDATE execution_processes SET dropped=1",
                "UPDATE execution_processes SET dropped=0",
            ),
            (
                "UPDATE workspaces SET archived=1",
                "UPDATE workspaces SET archived=0",
            ),
            (
                "UPDATE project_statuses SET is_terminal=1",
                "UPDATE project_statuses SET is_terminal=0",
            ),
            (
                "UPDATE remediation_runs SET local_outcome=NULL",
                "UPDATE remediation_runs SET local_outcome='blocked'",
            ),
        ] {
            sqlx::query(disable).execute(&pool).await.unwrap();
            assert!(!open(&pool, s.id).await.unwrap()[0].proposable);
            assert!(
                report_for_session(&pool, &s, request(v + 1, scope))
                    .await
                    .is_err()
            );
            sqlx::query(restore).execute(&pool).await.unwrap();
        }
        let mut proposal = request(v + 1, scope);
        proposal.kind = "EXTERNAL_LIMIT".into();
        report_for_session(&pool, &s, proposal).await.unwrap();
        let pause = serde_json::from_value(json!({"action":"pause","code":"missing-quote","version":v+2,"note":"Keep paused","remember":false})).unwrap();
        let paused = decide(&pool, s.id, pause).await.unwrap();
        assert_eq!(paused["items"][0]["owner_paused"], true);
        assert_eq!(paused["items"][0]["can_propose_scope"], false);
        assert!(
            report_for_session(&pool, &s, request(v + 3, "Another runtime"))
                .await
                .is_err()
        );
        assert!(
            prepare(&pool, &s, Uuid::new_v4(), &action("CODEX"), false)
                .await
                .is_err()
        );
    }

    async fn check_closed_renewal(
        pool: &SqlitePool,
        s: &Session,
        review: i64,
        exec: Uuid,
        other: Uuid,
        captain: Uuid,
    ) {
        let id = s.id;
        // Reproduce a verified setup followed by a spent offline renewal.
        sqlx::query(r#"UPDATE remediation_findings SET offline_setup='{"state":"verified","revision":"abc1234","expires":4102444800}'"#).execute(pool).await.unwrap();
        let state = report_for_session(pool, s, progress(review, "blocked"))
            .await
            .unwrap();
        let stopped = &state["items"][0];
        assert_eq!(stopped["can_propose_scope"], true);
        assert_eq!(stopped["local_stopped"], true);
        let version = stopped["version"].as_i64().unwrap();
        let scope = "Chỉ đọc số liệu tổng hợp. Không đọc secrets, env, log thô. Không gọi broker.";
        let other_session = Session::find_by_id(pool, other).await.unwrap().unwrap();
        assert!(
            report_for_session(pool, &other_session, request(version, scope))
                .await
                .is_err()
        );
        let mut unchanged = request(version, scope);
        unchanged.evidence = stopped["evidence"].as_str().unwrap().into();
        let mut no_pause = request(version, scope);
        no_pause.brief.as_mut().unwrap().options.remove(0);
        for bad in [
            unchanged,
            no_pause,
            request(version - 1, scope),
            request(version, " ONE   CHECK "),
            request(version, "restart runner"),
            progress(version, "blocked"),
            finding("PASS"),
        ] {
            assert!(report_for_session(pool, s, bad).await.is_err());
        }
        let (a, b) = tokio::join!(
            report_for_session(pool, s, request(version, scope)),
            report_for_session(pool, s, request(version, scope))
        );
        assert_ne!(a.is_ok(), b.is_ok(), "{a:?} {b:?}");
        let held = &a.or(b).unwrap()["items"][0];
        assert_eq!(held["waiting"], true);
        assert_eq!(held["kind"], "EXTERNAL_LIMIT");
        assert_eq!(held["grant_once"], false);
        assert_eq!(held["version"], version + 1);
        assert_eq!(held["attempts"], stopped["attempts"]);
        assert_eq!(held["previous_offline_setup"]["revision"], "abc1234");
        assert!(held["offline_setup"].is_null() && held["local_remaining"].is_null());
        assert!(
            prepare(pool, s, Uuid::new_v4(), &action("CODEX"), false)
                .await
                .is_err()
        );
        let rows = proposals::inbox(pool, captain).await.unwrap();
        assert_eq!(rows[0]["finding"]["waiting"], true);
        assert_eq!(
            rows[0]["finding"]["brief"]["options"][1]["scope"],
            scope_wording(scope).as_ref()
        );
        let approval = |v| {
            serde_json::from_value(json!({"action":"resume","code":"missing-quote","version":v,"note":scope,"remember":false,"selection":{"captain":captain,"locale":"en","option_id":"opt-2"}})).unwrap()
        };
        assert!(decide(pool, id, approval(version)).await.is_err());
        let approved = decide(pool, id, approval(version + 1)).await.unwrap();
        let item = &approved["items"][0];
        assert_eq!(item["strategy"], "preflight");
        assert_eq!(item["previous_offline_setup"]["historical_only"], true);
        assert!(item["offline_setup"].is_null());
        assert!(
            prepare(pool, s, Uuid::new_v4(), &action("CODEX"), false)
                .await
                .is_err()
        );
        assert!(decide(pool, id, approval(version + 1)).await.is_err());
        let outcome: String =
            sqlx::query_scalar("SELECT local_outcome FROM remediation_runs WHERE execution=?")
                .bind(exec)
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(outcome, "blocked");
    }

    #[tokio::test]
    async fn repeated_setup_investigation_stops_without_reissuing_grants() {
        for (spent, legacy, renew) in [
            (false, false, false),
            (true, false, false),
            (false, true, false),
            (true, true, false),
            (true, false, true),
            (true, true, true),
        ] {
            let (pool, s) = reserved().await;
            if spent {
                super::super::tests::ready(&pool, &s).await.unwrap();
                let exec = Uuid::new_v4();
                prepare(&pool, &s, exec, &action("CODEX"), false)
                    .await
                    .unwrap();
                sqlx::query("INSERT INTO execution_processes(id,session_id,status,completed_at) VALUES(?,?,'completed',datetime('now'))").bind(exec).bind(s.id).execute(&pool).await.unwrap();
            }
            for i in 0..2 {
                let f = open(&pool, s.id).await.unwrap().remove(0);
                let mut r = progress(f.version, "setup_incomplete");
                r.kind = "EXTERNAL_LIMIT".into();
                r.proof = Some(Proof {
                    error_code: Some(format!("LOCAL_UNKNOWN_{i}")),
                    ..dependency()
                });
                let state = report_for_session(&pool, &s, r).await.unwrap();
                let item = &state["items"][0];
                assert_eq!(item["grant_once"], !spent);
                assert_eq!(item["tried_approaches"], json!(["inspect local mounts"]));
                assert_eq!(item["checks_remaining"], if i == 0 { 2 } else { 0 });
                assert_eq!(
                    item["strategy"].as_str().unwrap().ends_with("_blocked"),
                    i == 1
                );
                assert!(
                    prepare(&pool, &s, Uuid::new_v4(), &action("CODEX"), false)
                        .await
                        .is_err()
                );
            }
            let f = open(&pool, s.id).await.unwrap().remove(0);
            assert!(!f.renewable);
            assert!(decide(&pool, s.id, renewal(f.version)).await.is_err());
            let _source = if renew {
                Some(review_source(&pool, s.id).await)
            } else {
                None
            };
            let park = |v| {
                let mut r = progress(v, "await_evidence");
                r.kind = "EXTERNAL_LIMIT".into();
                r.proof = None;
                r.resolution=Some(serde_json::from_value(json!({"cause":"isolation","next_step":"Wait for worker and PostgreSQL aggregates","wake_when":"A verified restore source exists",
                "offline_review":renew.then(||json!({"question":"Check original mount mapping","path":"compose.yaml"}))})).unwrap());
                r
            };
            assert!(
                report_for_session(&pool, &s, park(f.version - 1))
                    .await
                    .is_err()
            );
            let mut final_report = park(f.version);
            if spent {
                let mut missing = park(f.version);
                missing.resolution = None;
                assert!(
                    report_for_session(&pool, &s, missing)
                        .await
                        .unwrap_err()
                        .to_string()
                        .contains("remediation_await_evidence")
                );
                final_report.evidence =
                    serde_json::to_string(&final_report.resolution.take().unwrap()).unwrap();
            }
            let state = report_for_session(&pool, &s, final_report).await.unwrap();
            assert_eq!(state["items"][0]["resolution"]["cause"], "isolation");
            assert_eq!(
                state["items"][0]["next_action"]
                    .as_str()
                    .unwrap()
                    .contains("environment_ready"),
                !spent
            );
            assert_eq!(state["items"][0]["grant_once"], !spent);
            assert!(
                report_for_session(&pool, &s, park(f.version))
                    .await
                    .is_err()
            );
            assert!(
                prepare(&pool, &s, Uuid::new_v4(), &action("CODEX"), false)
                    .await
                    .is_err()
            );
            assert_eq!(state["items"][0]["can_renew_offline"], renew);
            if spent && !renew {
                assert_eq!(state["items"][0]["offline_hold"], "AWAITING_NEW_EVIDENCE");
                assert!(decide(&pool, s.id, renewal(f.version)).await.is_err());
            }
            if renew && legacy {
                // An already-consumed source cannot be reissued with a reworded question.
                sqlx::query("UPDATE remediation_runs SET renewal_resolution=(SELECT resolution FROM remediation_findings)").execute(&pool).await.unwrap();
                assert!(!open(&pool, s.id).await.unwrap()[0].renewable);
                assert!(decide(&pool, s.id, renewal(f.version)).await.is_err());
                sqlx::query("UPDATE remediation_runs SET renewal_resolution=NULL")
                    .execute(&pool)
                    .await
                    .unwrap();
                decide(&pool, s.id, renewal(f.version)).await.unwrap();
                // Simulate a checkout disappearing between approval and launch.
                drop(_source);
                assert!(
                    prepare(&pool, &s, Uuid::new_v4(), &action("CODEX"), false)
                        .await
                        .unwrap_err()
                        .to_string()
                        .contains("TARGET_CHANGED")
                );
                let current = open(&pool, s.id).await.unwrap().remove(0);
                assert!(current.paused && !current.grant_once && current.attempts == 1);
                continue;
            }
            if renew {
                check_owner_renewal(&pool, &s, f.version).await;
                continue;
            }
            let request = |scope: &str| {
                let mut r = progress(f.version, "scope_expansion");
                r.kind = "EXTERNAL_LIMIT".into();
                r.evidence = "New permission needed for separate local fixture".into();
                r.resolution=Some(serde_json::from_value(json!({"cause":"permission","next_step":"Use a separate fixture","wake_when":"Owner authorizes fixture creation"})).unwrap());
                r.brief=Some(serde_json::from_value(json!({"locale":"en","title":"New boundary","options":[{"label":"Pause","action":"pause"},{"label":"Allow","action":"resume","scope":scope}]})).unwrap());
                if legacy {
                    r.kind = "DESIGN_DECISION".into();
                    r.resolution = None;
                }
                r
            };
            assert!(
                report_for_session(&pool, &s, request("Restart runner"))
                    .await
                    .is_err()
            );
            let mut stale = request("Create an isolated fixture");
            stale.review_version = Some(f.version - 1);
            assert!(report_for_session(&pool, &s, stale).await.is_err());
            let mut duplicate = request("Create an isolated fixture");
            duplicate.evidence = f.evidence.clone();
            assert!(report_for_session(&pool, &s, duplicate).await.is_err());
            let changed = report_for_session(&pool, &s, request("Create an isolated fixture"))
                .await
                .unwrap();
            assert_eq!(changed["items"][0]["kind"], "EXTERNAL_LIMIT");
            assert_eq!(changed["items"][0]["resolution"]["cause"], "permission");
            assert_eq!(changed["items"][0]["waiting"], true);
            assert_eq!(changed["items"][0]["grant_once"], false);
            assert!(
                report_for_session(&pool, &s, request("Create an isolated fixture"))
                    .await
                    .is_err()
            );
        }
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
        assert!(report_for_session(&pool, &s, wait).await.is_err());
        let mut wait = progress(2, "waiting_external");
        wait.kind = "EXTERNAL_LIMIT".into();
        wait.proof = Some(dependency());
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
        wait.proof = Some(dependency());
        wait.kind = "EXTERNAL_LIMIT".into();
        report_for_session(&pool, &s, wait).await.unwrap();
        assert!(super::super::tests::ready(&pool, &s).await.is_err());
        let mut pass = finding("PASS");
        pass.review_version = Some(6);
        pass.proof = Some(Proof {
            checks: None,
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
            wait.proof = Some(dependency());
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
    async fn external_stop_allows_only_distinct_owner_proposal() {
        let (pool, id) = fixture().await;
        let s = Session::find_by_id(&pool, id).await.unwrap().unwrap();
        report_for_session(&pool, &s, finding("DESIGN_DECISION"))
            .await
            .unwrap();
        decide(&pool,id,serde_json::from_value(json!({"action":"resume","code":"missing-quote","note":"Only bridge","remember":false,"version":1})).unwrap()).await.unwrap();
        assert_eq!(
            status(&pool, id).await.unwrap()["items"][0]["coordination"],
            "dispatch"
        );
        let exec = Uuid::new_v4();
        prepare(&pool, &s, exec, &action("CODEX"), false)
            .await
            .unwrap();
        assert_eq!(
            status(&pool, id).await.unwrap()["items"][0]["coordination"],
            "dispatching"
        );
        sqlx::query("INSERT INTO execution_processes(id,session_id,status) VALUES(?,?,'running')")
            .bind(exec)
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            status(&pool, id).await.unwrap()["items"][0]["coordination"],
            "dispatched"
        );
        sqlx::query("UPDATE execution_processes SET status='completed',completed_at=datetime('now') WHERE id=?").bind(exec).execute(&pool).await.unwrap();
        assert_eq!(
            status(&pool, id).await.unwrap()["items"][0]["coordination"],
            "review"
        );
        for i in 0..3 {
            let v = open(&pool, id).await.unwrap()[0].version;
            let mut r = progress(v, "waiting_external");
            r.kind = "EXTERNAL_LIMIT".into();
            r.proof = Some(dependency());
            let state = report_for_session(&pool, &s, r).await.unwrap();
            let item = &state["items"][0];
            assert_eq!(item["can_propose_scope"], i == 2);
            assert_eq!(
                item["coordination"],
                if i == 2 {
                    "external_blocked"
                } else {
                    "scheduled"
                }
            );
            sqlx::query("UPDATE remediation_findings SET retry_at=datetime('now','-1 second') WHERE retry_at IS NOT NULL").execute(&pool).await.unwrap();
        }
        let v = open(&pool, id).await.unwrap()[0].version;
        let scope = "Inspect an isolated loopback relay";
        for invalid in [request(v - 1, scope), request(v, "Only bridge")] {
            assert!(report_for_session(&pool, &s, invalid).await.is_err());
        }
        let state = report_for_session(&pool, &s, request(v, scope))
            .await
            .unwrap();
        let item = &state["items"][0];
        assert_eq!(item["coordination"], "awaiting_owner");
        assert_eq!(item["waiting"], true);
        assert_eq!(item["grant_once"], false);
        assert!(
            prepare(&pool, &s, Uuid::new_v4(), &action("CODEX"), false)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn unavailable_tool_parks_reserved_grant_even_on_repeated_method() {
        for repeated in [false, true] {
            let (pool, s) = reserved().await;
            for v in if repeated { 2..=3 } else { 2..=2 } {
                let mut r = progress(v, "setup_incomplete");
                r.kind = "EXTERNAL_LIMIT".into();
                let missing = !repeated || v == 3;
                r.proof = Some(Proof {
                    error_code: Some(if missing { "TOOL_UNAVAILABLE" } else { "LOCAL" }.into()),
                    ..dependency()
                });
                let state = report_for_session(&pool, &s, r).await.unwrap();
                let item = &state["items"][0];
                assert_eq!(
                    item["coordination"],
                    if missing { "missing_tool" } else { "preflight" }
                );
                assert_eq!(item["grant_once"], true);
                assert_eq!(item["waiting"], false);
                assert_eq!(item["can_propose_scope"], false);
            }
            assert!(
                prepare(&pool, &s, Uuid::new_v4(), &action("CODEX"), false)
                    .await
                    .is_err()
            );
        }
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
                assert!(report_for_session(&pool, &s, r).await.is_err());
                r = progress(v, "waiting_external");
                r.kind = "EXTERNAL_LIMIT".into();
            }
            r.proof = Some(dependency());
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
            checks: None,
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
