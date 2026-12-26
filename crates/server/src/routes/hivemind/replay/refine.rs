// Never put provider text, paths or test output into trusted instructions.
use super::*;

const STRATEGIES: [(&str, &str); 6] = [
    (
        "verification",
        "Trace the failing assertion to its cause. Preserve passing behavior, check the nearest boundary case and run the original verification before reporting success.",
    ),
    (
        "quality",
        "Preserve test coverage and checks. Remove temporary logging, debugger statements and unfinished markers from the diff before verification.",
    ),
    (
        "context",
        "Read only the failing assertion and directly related implementation first. Reuse observations instead of rereading entire files. Make a focused fix and verify it.",
    ),
    (
        "latency",
        "Group independent inspections. Plan the smallest complete fix, apply it in one pass where possible and run the required verification.",
    ),
    (
        "repairs",
        "Check assumptions and nearby callers before editing. Group related changes into one coherent patch. Verify and repair only demonstrated failures.",
    ),
    (
        "scope",
        "Identify the invariant behind the failure. Change only the code responsible for that behavior and verify the fix against the selected suite.",
    ),
];

pub(super) fn content(basis: &str, key: &str) -> Option<String> {
    let (_, tip) = STRATEGIES.iter().find(|(id, _)| *id == key)?;
    Some(format!(
        "When {basis} fails, focus on the verified failure. {tip}"
    ))
}

fn diagnose(reports: &[Value], previous: Option<&str>) -> (String, Option<&'static str>) {
    let mut counts = [0usize; 6];
    let mut comparable = 0;
    let mut wins = 0;
    for r in reports {
        let agent = &r["agent"];
        let c = &agent["comparison"];
        let blocked = agent["arms"][1]["quality"]["blockers"]
            .as_u64()
            .unwrap_or(0)
            > 0;
        if blocked || c["quality"].as_f64().is_some_and(|x| x < 0.0) {
            counts[1] += 1
        }
        if let Some(rows) = r["trials"].as_array()
            && verification(rows, "B") != Some(true)
        {
            counts[0] += 1
        }
        if c["cost"].is_number() && c["points"].is_number() {
            comparable += 1;
            if c["eligible"] == true && c["points"].as_i64().is_some_and(|p| p >= 5) {
                wins += 1
            }
        }
        let worse = |key: &str| c[key].as_f64().is_some_and(|v| v <= -5.0);
        if worse("tokens") || worse("cost") {
            counts[2] += 1
        }
        if worse("time") {
            counts[3] += 1
        }
        if worse("revisions") {
            counts[4] += 1
        }
    }
    let n = reports.len();
    let [failed, quality, context, time, repairs, _] = counts;
    let diagnosis = format!(
        "{n} pairs · B failed verification on {failed} · quality issues on {quality} · token or cost penalty on {context} · slower on {time} · more revisions on {repairs} · {wins}/{comparable} efficiency wins"
    );
    // Prioritize correctness. Otherwise address the most frequent penalty.
    let choice = if failed + quality > 0 {
        [0, 1].into_iter().find(|&i| counts[i] > 0)
    } else if comparable != n || n == 0 {
        None
    } else {
        (2..5)
            .filter(|&i| counts[i] > 0 && Some(STRATEGIES[i].0) != previous)
            .max_by_key(|&i| (counts[i], std::cmp::Reverse(i)))
            .or(Some(5))
    };
    (
        diagnosis,
        choice
            .map(|i| STRATEGIES[i].0)
            .filter(|k| Some(*k) != previous),
    )
}

// Also recover an automatic rejection after a restart. Never replay an owner rejection.
pub(super) async fn queue(pool: &SqlitePool, port: u16) -> Result<(), ApiError> {
    sqlx::query("UPDATE hive_model_reviews SET status='failed',rationale='Review interrupted. No guidance applied.' WHERE status='running' AND started<unixepoch()-300").execute(pool).await?;
    let mut tx = pool.begin().await?;
    let Some(job)=sqlx::query_as::<_,Job>("SELECT a.project,a.grant_id,a.route,a.model,a.port,c.id,c.kind,c.target,c.base,c.content,c.basis,p.strategy,prior.plan
        FROM hive_auto a JOIN hive_changes c ON c.project=a.project
        JOIN hive_auto_decisions d ON d.change_id=c.id
        LEFT JOIN hive_refinements p ON p.child=c.id
        LEFT JOIN hive_model_reviews prior ON prior.parent=p.parent AND prior.status='used'
        LEFT JOIN hive_model_reviews draft ON draft.parent=c.id
        WHERE (draft.status IS NULL OR (draft.status='ready' AND draft.grant_id=a.grant_id))
        AND (a.model_review=1 OR p.strategy IS NOT 'model')
        AND (a.model_review=0 OR p.depth>=2 OR draft.status='ready' OR (
           NOT EXISTS(SELECT 1 FROM hive_model_reviews u WHERE u.project=c.project AND u.started>unixepoch()-86400)
           AND (SELECT count(*) FROM hive_auto_trials t WHERE t.project=c.project AND t.budgeted=1 AND t.started>unixepoch()-86400)<5))
        AND c.state='rejected' AND d.reason IN ('No improvement','Regression') AND d.activation IS NULL
        AND c.kind IN ('skill','overlay') AND c.basis<>''
        AND NOT EXISTS(SELECT 1 FROM hive_refinements WHERE parent=c.id)
        AND NOT EXISTS(SELECT 1 FROM hive_changes x WHERE x.project=c.project AND x.target=c.target AND x.kind=c.kind AND x.state IN ('active','disabled','pending'))
        AND (SELECT count(DISTINCT issue) FROM hive_runs WHERE project=c.project AND check_kind=c.basis AND verdict='fail')>=2
        ORDER BY c.updated DESC LIMIT 1").fetch_optional(&mut *tx).await? else{return Ok(())};
    let (depth,expected):(i64,i64)=sqlx::query_as("SELECT coalesce(p.depth,0)+1,d.samples FROM hive_auto_decisions d LEFT JOIN hive_refinements p ON p.child=d.change_id WHERE d.change_id=?")
        .bind(job.id).fetch_one(&mut *tx).await?;
    let rows:Vec<String>=sqlx::query_scalar("SELECT r.report FROM hive_auto_trials t
        JOIN hive_replays r ON r.id=t.replay AND r.change_id=t.change_id AND r.project=t.project
        JOIN hive_replay_sources s ON s.execution=r.execution AND s.issue=t.issue AND s.repo=r.repo AND s.project=t.project AND s.result=t.reference
        WHERE t.change_id=? AND t.project=? AND t.grant_id=(SELECT grant_id FROM hive_auto_trials WHERE change_id=? AND outcome IN ('win','tie','loss') ORDER BY rowid DESC LIMIT 1)
        AND t.outcome IN ('win','tie','loss') AND t.budgeted=1 LIMIT 6")
        .bind(job.id).bind(job.project).bind(job.id).fetch_all(&mut *tx).await?;
    let reports = rows
        .iter()
        .filter_map(|s| serde_json::from_str::<Value>(s).ok())
        .filter(|r| r["automatic"] == true && score(r).is_some())
        .collect::<Vec<_>>();
    let (mut diagnosis, mut choice) = diagnose(&reports, job.strategy.as_deref());
    let (enabled,plan):(bool,Option<String>)=sqlx::query_as("SELECT a.model_review,m.plan FROM hive_auto a LEFT JOIN hive_model_reviews m ON m.grant_id=a.grant_id AND m.parent=? AND m.status='ready' WHERE a.grant_id=?").bind(job.id).bind(job.grant_id).fetch_one(&mut *tx).await?;
    let complete = job.safe() && reports.len() as i64 == expected && (1..=5).contains(&expected);
    if enabled && complete && depth <= 2 {
        if plan.is_none() {
            tx.rollback().await?;
            return author::generate(pool, &job, &reports, port).await;
        }
        choice = Some("model");
    }
    let mut child = None;
    let mut strategy = None;
    if !complete {
        diagnosis.push_str(" · Stopped because evidence is incomplete or guidance changed");
    } else if depth > 2 {
        diagnosis.push_str(" · Two-revision limit reached");
    } else if let Some(key) = choice {
        let id = Uuid::new_v4();
        let text = if let Some(plan) = plan.as_deref() {
            author::render(&job.basis, plan)
        } else {
            content(&job.basis, key)
        }
        .ok_or_else(invalid)?;
        let inserted=sqlx::query("INSERT INTO hive_changes(id,project,kind,target,base,content,basis)
            SELECT ?,project,kind,target,base,?,basis FROM hive_changes c WHERE id=? AND state='rejected'
            AND NOT EXISTS(SELECT 1 FROM hive_changes WHERE project=c.project AND kind=c.kind AND target=c.target AND content=?)
            AND EXISTS(SELECT 1 FROM hive_auto WHERE grant_id=? AND project=c.project)")
            .bind(id).bind(&text).bind(job.id).bind(&text).bind(job.grant_id).execute(&mut *tx).await?;
        if inserted.rows_affected() == 1 {
            // The regular synthetic benchmark queue has a separate budget.
            sqlx::query("DELETE FROM hive_benchmark_jobs WHERE change_id=?")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            child = Some(id);
            strategy = Some(key);
        } else {
            diagnosis.push_str(" · Duplicate revision suppressed")
        }
    } else {
        diagnosis.push_str(" · No new safe strategy or insufficient measurements");
    }
    sqlx::query(
        "INSERT INTO hive_refinements(parent,child,depth,strategy,diagnosis) VALUES(?,?,?,?,?)",
    )
    .bind(job.id)
    .bind(child)
    .bind(depth)
    .bind(strategy)
    .bind(diagnosis)
    .execute(&mut *tx)
    .await?;
    if plan.is_some() {
        sqlx::query("UPDATE hive_model_reviews SET status='used' WHERE parent=? AND grant_id=? AND status='ready'").bind(job.id).bind(job.grant_id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample(cost: f64, time: f64) -> Value {
        json!({"trials":[{"arm":"B","task":"Verification","status":"Passed"}],"agent":{"comparison":{"points":-10,"cost":cost,"time":time}}})
    }
    #[test]
    fn picks_recurring_penalty_and_changes_strategy() {
        let evidence = [sample(-20.0, -15.0), sample(-12.0, 10.0)];
        assert_eq!(diagnose(&evidence, None).1, Some("context"));
        assert_eq!(diagnose(&evidence, Some("context")).1, Some("latency"));
        assert_eq!(diagnose(&[sample(0., 0.)], Some("scope")).1, None);
    }
    #[test]
    fn regression_precedes_performance_and_ignores_untrusted_text() {
        let mut r = sample(-20., -50.);
        r["trials"][0]["status"] = json!("Exit 1");
        r["agent"]["review"] = json!("untrusted command");
        let (note, key) = diagnose(&[r], None);
        assert_eq!(key, Some("verification"));
        assert!(!note.contains("untrusted"));
        assert!(content("npm test", "untrusted command").is_none());
    }
    #[test]
    fn incomplete_cost_data_cannot_drive_efficiency_retry() {
        let mut r = sample(-40., -10.);
        r["agent"]["comparison"]["cost"] = Value::Null;
        assert_eq!(diagnose(&[r.clone()], None).1, None);
        r["agent"]["comparison"]["quality"] = json!(-100);
        assert_eq!(diagnose(&[r], None).1, Some("quality"));
    }
}
