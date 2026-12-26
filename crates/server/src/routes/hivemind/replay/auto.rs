// Full-auto only changes project guidance generated from the fixed review template.
// A replay never writes to a checkout and a manual replay cannot vote.
use super::*;
use db::models::hivemind::{CHECKS, guidance};
use deployment::Deployment;
use std::time::Duration;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::routes::hivemind) struct Config {
    route: String,
    model: String,
    consent: bool,
}
pub(in crate::routes::hivemind) async fn configure(
    pool: &SqlitePool,
    project: Uuid,
    config: Option<Config>,
    port: u16,
) -> Result<(), ApiError> {
    let Some(c) = config else {
        sqlx::query("DELETE FROM hive_auto WHERE project=?")
            .bind(project)
            .execute(pool)
            .await?;
        return Ok(());
    };
    if !c.consent {
        return Err(invalid());
    }
    let endpoint = match c.route.as_str() {
        "ollama" => {
            edit::local()
                .filter(|(_, m)| *m == c.model)
                .ok_or_else(invalid)?
                .0
        }
        "codex" | "hiverouter"
            if !c.model.starts_with("auto/")
                && c.model != "auto"
                && models(port).await?.contains(&c.model) =>
        {
            port
        }
        _ => return Err(invalid()),
    };
    if c.route == "codex" {
        agent::cli_image()?;
    }
    let result = sqlx::query(
        "INSERT OR IGNORE INTO hive_auto(project,grant_id,route,model,port)
       SELECT project,?,?,?,? FROM hive_learning WHERE project=? AND enabled=1",
    )
    .bind(Uuid::new_v4())
    .bind(c.route)
    .bind(c.model)
    .bind(i64::from(endpoint))
    .bind(project)
    .execute(pool)
    .await?;
    if result.rows_affected() != 1 {
        return Err(stale());
    }
    Ok(())
}

pub(in crate::routes::hivemind) async fn status(pool: &SqlitePool) -> Result<Value, ApiError> {
    let settings=sqlx::query_as::<_,(Uuid,String,String,i64)>("SELECT project,route,model,
        (SELECT count(*) FROM hive_auto_trials t WHERE t.project=a.project AND t.started>unixepoch()-86400) FROM hive_auto a")
        .fetch_all(pool).await?.into_iter().map(|(project,route,model,used)|json!({ "project":project,"route":route,"model":model,"used":used})).collect::<Vec<_>>();
    let results=sqlx::query_as::<_,(Uuid,Option<String>,i64,i64,Option<String>)>("SELECT c.id,d.reason,
        coalesce(d.samples,sum(CASE WHEN t.outcome IN ('win','tie','loss') THEN 1 ELSE 0 END)),
        coalesce(d.wins,sum(CASE WHEN t.outcome='win' THEN 1 ELSE 0 END)),
        (SELECT outcome FROM hive_auto_trials WHERE change_id=c.id AND grant_id=a.grant_id ORDER BY rowid DESC LIMIT 1)
        FROM hive_changes c LEFT JOIN hive_auto a ON a.project=c.project LEFT JOIN hive_auto_decisions d ON d.change_id=c.id
        LEFT JOIN hive_auto_trials t ON t.change_id=c.id AND t.grant_id=a.grant_id
        WHERE d.change_id IS NOT NULL OR (a.project IS NOT NULL AND c.basis<>'' AND c.state='pending') GROUP BY c.id")
        .fetch_all(pool).await?.into_iter().map(|(id,reason,samples,wins,last)|json!({"id":id,"reason":reason,"samples":samples,"wins":wins,"last":last})).collect::<Vec<_>>();
    Ok(json!({"settings":settings,"results":results,"cli":agent::cli_image().is_ok()}))
}

#[derive(sqlx::FromRow)]
struct Job {
    project: Uuid,
    grant_id: Uuid,
    route: String,
    model: String,
    port: i64,
    id: Uuid,
    kind: String,
    target: String,
    base: String,
    content: String,
    basis: String,
}
impl Job {
    fn safe(&self) -> bool {
        CHECKS.contains(&self.basis.as_str())
            && self.content == guidance(&self.basis)
            && match self.kind.as_str() {
                "skill" => {
                    self.base.is_empty()
                        && self.target
                            == format!(
                                "learned-{}-review",
                                self.basis.to_lowercase().replace(' ', "-")
                            )
                }
                "overlay" => !self.base.is_empty(),
                _ => false,
            }
    }
}

#[derive(sqlx::FromRow)]
struct Card {
    repo: Uuid,
    execution: Uuid,
    issue: Uuid,
    baseline: String,
    result: String,
    path: String,
}

fn discover(card: &Card, cli: bool) -> Option<(String, String, Vec<String>)> {
    let repo = git2::Repository::open(&card.path).ok()?;
    let tree = |id: &str| {
        repo.find_commit(git2::Oid::from_str(id).ok()?)
            .ok()?
            .tree()
            .ok()
    };
    let diff = repo
        .diff_tree_to_tree(
            Some(&tree(&card.baseline)?),
            Some(&tree(&card.result)?),
            None,
        )
        .ok()?;
    let mut tests = vec![];
    let mut files = vec![];
    for delta in diff.deltas().take(128) {
        let file = delta.new_file();
        let name = file.path()?.to_str()?;
        if !snapshot::permitted(name) || name.split('/').any(|s| s.starts_with('.')) {
            continue;
        }
        let short = name.rsplit('/').next()?;
        if short.ends_with(".test.js")
            || short.ends_with(".test.cjs")
            || short.ends_with(".test.mjs")
        {
            tests.push(("node", name.to_string()));
        } else if !cli && short.starts_with("test_") && short.ends_with(".py") {
            tests.push(("python", name.to_string()));
        } else if delta.status() == git2::Delta::Modified
            && !short.contains(".test.")
            && !short.contains(".spec.")
            && ["js", "mjs", "cjs", "py", "ts", "jsx", "tsx", "css"]
                .iter()
                .any(|ext| name.ends_with(&format!(".{ext}")))
        {
            files.push(name.to_string());
        }
    }
    let (runtime, test) = tests.into_iter().find(|(rt, t)| check(rt, t).is_ok())?;
    files.retain(|p| p.ends_with(".py") == (runtime == "python"));
    agent::validate(&files, &test).ok()?;
    let mut size = 0;
    for f in &files {
        let source = if cli {
            snapshot::full(&card.path, &card.baseline, f)
        } else {
            snapshot::excerpt(&card.path, &card.baseline, &card.result, f)
        }
        .ok()?;
        size += source.len();
    }
    if size > if cli { 1500000 } else { 32768 } {
        return None;
    }
    Some((runtime.into(), test, files))
}

fn verification(rows: &[Value], arm: &str) -> Option<bool> {
    let row = rows
        .iter()
        .find(|r| r["arm"] == arm && r["task"] == "Verification")?;
    match row["status"].as_str()? {
        "Passed" => Some(true),
        "Exit 1" => Some(false),
        _ => None,
    }
}
fn score(report: &Value) -> Option<&'static str> {
    let rows = report["trials"].as_array()?;
    if report["mode"] != "Agent A/B"
        || verification(report["agent"]["baseline"].as_array()?, "Original")?
    {
        return None;
    }
    match (verification(rows, "A")?, verification(rows, "B")) {
        (false, Some(true)) => Some("win"),
        (true, Some(false) | None) => Some("loss"),
        (_, Some(_)) => Some("tie"),
        _ => None,
    }
}

async fn finish(pool: &SqlitePool, job: &Job) -> Result<bool, ApiError> {
    if !job.safe() {
        return Err(invalid());
    }
    // Only aggregate surviving, linked reports from this exact grant.
    let mut tx = pool.begin().await?;
    let (n,wins,losses,models):(i64,i64,i64,i64)=sqlx::query_as(
        "SELECT count(*),coalesce(sum(t.outcome='win'),0),coalesce(sum(t.outcome='loss'),0),count(DISTINCT t.model)
         FROM hive_auto_trials t JOIN hive_replays r ON t.replay=r.id AND r.change_id=t.change_id
         JOIN hive_replay_sources s ON s.execution=r.execution AND s.issue=t.issue AND s.repo=r.repo AND s.project=t.project AND s.result=t.reference
         WHERE t.grant_id=? AND t.change_id=? AND t.outcome IN ('win','tie','loss')")
        .bind(job.grant_id).bind(job.id).fetch_one(&mut *tx).await?;
    if losses == 0 && n < 5 && models <= 1 {
        return Ok(false);
    }
    let (state, reason) = if losses > 0 {
        ("rejected", "Regression")
    } else if models != 1 {
        ("rejected", "Model changed")
    } else if wins == 0 {
        ("rejected", "No improvement")
    } else {
        ("active", "Improved without regressions")
    };

    let res=sqlx::query("UPDATE hive_changes SET state=?,updated=datetime('now','subsec')
        WHERE id=? AND project=? AND state='pending' AND kind=? AND target=? AND base=? AND content=? AND basis=?
        AND EXISTS(SELECT 1 FROM hive_auto WHERE project=hive_changes.project AND grant_id=?)
        AND (SELECT count(DISTINCT issue) FROM hive_runs WHERE project=hive_changes.project AND check_kind=hive_changes.basis AND verdict='fail')>=2")
        .bind(state).bind(job.id).bind(job.project).bind(&job.kind).bind(&job.target).bind(&job.base).bind(&job.content).bind(&job.basis).bind(job.grant_id)
        .execute(&mut *tx).await?;
    if res.rows_affected() != 1 {
        return Err(stale());
    }
    sqlx::query("INSERT INTO hive_auto_decisions(change_id,activation,reason,wins,samples) SELECT ?,MAX(seq),?,?,? FROM hive_history WHERE change_id=? AND state='active'")
        .bind(job.id).bind(reason).bind(wins).bind(n).bind(job.id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(true)
}

async fn attempt(
    pool: &SqlitePool,
    job: &Job,
    card: Card,
    selection: (String, String, Vec<String>),
) -> Result<(Uuid, Value), ApiError> {
    let (runtime, test, files) = selection;
    let (image, cmd) = check(&runtime, &test)?;
    let (path, id, check_file) = (card.path, card.result, test.clone());
    let archive = blocking(move || snapshot::archive(&path, &id, &id, &check_file, None)).await?;
    let rows = sandbox::evaluate(image, archive, &Scripts::default(), &cmd, 0, "Reference").await?;
    if verification(&rows, "Reference") != Some(true) {
        return Err(invalid());
    }
    let options = agent::Options {
        route: if job.route == "ollama" {
            "ollama"
        } else {
            "hiverouter"
        }
        .into(),
        model: job.model.clone(),
        files,
        consent: true,
        diagnostics: false,
        codex: job.route == "codex",
    };
    let input = Input {
        project: job.project,
        grant: Some(job.grant_id),
        repo: card.repo,
        execution: Some(card.execution),
        issue: Some(card.issue),
        change: Some(job.id),
        runtime,
        test,
        source: String::new(),
        port: 0,
        lifecycle: false,
        agent: Some(options),
    };
    execute(pool, input, job.port as u16).await
}

async fn tick(pool: &SqlitePool, port: u16) -> Result<(), ApiError> {
    let Ok(_slot) = benchmark::SLOT.try_acquire() else {
        return Ok(());
    };
    let Some(job)=sqlx::query_as::<_,Job>("SELECT a.project,a.grant_id,a.route,a.model,a.port,c.id,c.kind,c.target,c.base,c.content,c.basis
        FROM hive_auto a JOIN hive_changes c ON c.project=a.project
        WHERE c.state='pending' AND c.basis<>'' AND c.kind IN ('skill','overlay') AND a.next_at<=unixepoch()
        ORDER BY a.next_at,coalesce((SELECT checked_at FROM hive_auto_scans WHERE change_id=c.id),0),c.created LIMIT 1")
        .fetch_optional(pool).await? else{return Ok(())};
    sqlx::query("UPDATE hive_auto SET next_at=unixepoch()+120 WHERE grant_id=?")
        .bind(job.grant_id)
        .execute(pool)
        .await?;
    sqlx::query(
        "INSERT OR REPLACE INTO hive_auto_scans(change_id,checked_at) VALUES(?,unixepoch())",
    )
    .bind(job.id)
    .execute(pool)
    .await?;
    if !job.safe()
        || (job.route == "ollama" && edit::local() != Some((job.port as u16, job.model.clone())))
        || (job.route != "ollama" && i64::from(port) != job.port)
    {
        return Ok(());
    }
    validate_target(pool, job.project, &job.kind, &job.target, &job.base).await?;
    if finish(pool, &job).await? {
        return Ok(());
    }
    let exhausted: bool = sqlx::query_scalar(
        "SELECT count(*)>=5 FROM hive_auto_trials WHERE project=? AND started>unixepoch()-86400",
    )
    .bind(job.project)
    .fetch_one(pool)
    .await?;
    if exhausted {
        return Ok(());
    }
    let cards=sqlx::query_as::<_,Card>("SELECT s.repo,s.execution,s.issue,s.baseline,s.result,r.path FROM hive_replay_sources s JOIN repos r ON r.id=s.repo
        LEFT JOIN hive_runs h ON h.execution=s.execution
        WHERE s.project=? AND NOT EXISTS(SELECT 1 FROM hive_auto_trials t WHERE t.grant_id=? AND t.change_id=? AND (t.issue=s.issue OR t.reference=s.result))
        ORDER BY (h.check_kind=?) DESC,s.recorded DESC LIMIT 100")
        .bind(job.project).bind(job.grant_id).bind(job.id).bind(&job.basis).fetch_all(pool).await?;
    let cli = job.route == "codex";
    let family = if job.basis.contains("pytest") {
        Some("python")
    } else if job.basis.contains("npm") {
        Some("node")
    } else if job.basis.starts_with("cargo") {
        return Ok(());
    } else {
        None
    };
    let Some((card, selection)) = blocking(move || {
        Ok(cards.into_iter().find_map(|c| {
            discover(&c, cli)
                .filter(|s| family.is_none_or(|r| s.0 == r))
                .map(|s| (c, s))
        }))
    })
    .await?
    else {
        return Ok(());
    };
    let id = Uuid::new_v4();
    let res=sqlx::query("INSERT OR IGNORE INTO hive_auto_trials(id,project,grant_id,change_id,issue,reference)
        SELECT ?,project,grant_id,?,?,? FROM hive_auto WHERE grant_id=? AND
        (SELECT count(*) FROM hive_auto_trials WHERE project=hive_auto.project AND started>unixepoch()-86400)<5")
        .bind(id).bind(job.id).bind(card.issue).bind(&card.result).bind(job.grant_id).execute(pool).await?;
    if res.rows_affected() == 0 {
        return Ok(());
    }
    let (outcome, replay, model) = match attempt(pool, &job, card, selection).await {
        Ok((replay, report)) => (
            score(&report).unwrap_or("inconclusive"),
            Some(replay),
            report["model"].as_str().map(str::to_owned),
        ),
        Err(_) => ("skipped", None, None),
    };
    sqlx::query(
        "UPDATE hive_auto_trials SET outcome=?,replay=?,model=? WHERE id=? AND outcome='running'",
    )
    .bind(outcome)
    .bind(replay)
    .bind(model)
    .bind(id)
    .execute(pool)
    .await?;
    sqlx::query("UPDATE hive_auto SET next_at=unixepoch()+5 WHERE grant_id=?")
        .bind(job.grant_id)
        .execute(pool)
        .await?;
    validate_target(pool, job.project, &job.kind, &job.target, &job.base).await?;
    finish(pool, &job).await?;
    Ok(())
}

pub(in crate::routes) fn start(d: crate::DeploymentImpl) {
    tokio::spawn(async move {
        let pool = &d.db().pool;
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let port = d.config().read().await.nine_router.port;
            let _=sqlx::query("UPDATE hive_auto_trials SET outcome='interrupted' WHERE outcome='running' AND started<unixepoch()-3600").execute(pool).await;
            if let Err(err) = tick(pool, port).await {
                tracing::warn!(?err, "HiveMind auto evaluation deferred");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_built_in_guidance_can_be_promoted() {
        let mut job = Job {
            project: Uuid::new_v4(),
            grant_id: Uuid::new_v4(),
            route: "ollama".into(),
            model: "fixture".into(),
            port: 1234,
            id: Uuid::new_v4(),
            kind: "skill".into(),
            target: "learned-npm-test-review".into(),
            base: String::new(),
            content: guidance("npm test"),
            basis: "npm test".into(),
        };
        assert!(job.safe());
        job.content.push_str(" custom instruction");
        assert!(!job.safe());
        job.content = guidance("npm test");
        for kind in ["prompt", "setup", "dev", "cleanup"] {
            job.kind = kind.into();
            assert!(!job.safe())
        }
        job.kind = "overlay".into();
        job.base = "pinned".into();
        assert!(job.safe());
        job.basis.clear();
        assert!(!job.safe());
    }
    #[test]
    fn automatic_scoring_requires_a_failing_original_and_real_verification() {
        let test =
            |arm: &str, status: &str| json!({"task":"Verification","arm":arm,"status":status});
        let report = |a: &str, b: &str| json!({"mode":"Agent A/B","agent":{"baseline":[test("Original","Exit 1")]},"trials":[test("A",a),test("B",b)]});
        assert_eq!(score(&report("Exit 1", "Passed")), Some("win"));
        assert_eq!(score(&report("Passed", "Exit 1")), Some("loss"));
        assert_eq!(score(&report("Passed", "Blocked")), Some("loss"));
        assert_eq!(score(&report("Passed", "Passed")), Some("tie"));
        assert_eq!(score(&report("Blocked", "Passed")), None);
        let mut r = report("Exit 1", "Passed");
        r["agent"]["baseline"][0]["status"] = json!("Passed");
        assert_eq!(score(&r), None);
    }
}
