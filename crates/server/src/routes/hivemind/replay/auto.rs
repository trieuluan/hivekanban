// Full-auto accepts only generated templates and validated model-authored review steps.
// A replay never writes to a checkout and a manual replay cannot vote.
use super::*;
#[path = "author.rs"]
pub(super) mod author;
#[path = "recovery.rs"]
mod recovery;
#[path = "refine.rs"]
mod refine;
use db::models::hivemind::{CHECKS, guidance};
use deployment::Deployment;
use std::time::Duration;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::routes::hivemind) struct Config {
    route: String,
    model: String,
    consent: bool,
    #[serde(default)]
    model_review: bool,
}
impl Config {
    pub(in crate::routes::hivemind) fn remote(&self) -> bool {
        self.route != "ollama" && self.consent
    }
}
pub(in crate::routes::hivemind) async fn configure(
    pool: &SqlitePool,
    project: Uuid,
    projects: Vec<Uuid>,
    config: Option<Config>,
    port: u16,
) -> Result<(), ApiError> {
    let mut targets = vec![project];
    targets.extend(projects);
    let Some(c) = config else {
        let mut tx = pool.begin().await?;
        for project in targets {
            sqlx::query("DELETE FROM hive_auto WHERE project=?")
                .bind(project)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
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
        "codex" | "hiverouter" if models(port).await?.contains(&c.model) => port,
        _ => return Err(invalid()),
    };
    if c.route == "codex" {
        agent::cli_image()?;
    }
    let mut tx = pool.begin().await?;
    for project in targets {
        sqlx::query("INSERT INTO hive_learning(project,enabled) VALUES(?,1) ON CONFLICT(project) DO UPDATE SET enabled=1").bind(project).execute(&mut *tx).await?;
        let result = sqlx::query(
            "INSERT OR IGNORE INTO hive_auto(project,grant_id,route,model,port,model_review)
       SELECT project,?,?,?,?,? FROM hive_learning WHERE project=? AND enabled=1",
        )
        .bind(Uuid::new_v4())
        .bind(&c.route)
        .bind(&c.model)
        .bind(i64::from(endpoint))
        .bind(c.model_review)
        .bind(project)
        .execute(&mut *tx)
        .await?;
        if result.rows_affected() != 1 {
            return Err(stale());
        }
    }
    tx.commit().await?;
    Ok(())
}

pub(in crate::routes::hivemind) async fn status(pool: &SqlitePool) -> Result<Value, ApiError> {
    let settings=sqlx::query_as::<_,(Uuid,String,String,i64,Option<i64>,bool,Option<i64>)>("SELECT project,route,model,
        (SELECT count(*) FROM hive_auto_trials t WHERE t.project=a.project AND t.budgeted=1 AND t.started>unixepoch()-86400),
        (SELECT min(started)+86400 FROM hive_auto_trials t WHERE t.project=a.project AND t.budgeted=1 AND t.started>unixepoch()-86400),a.model_review,
        (SELECT max(started)+86400 FROM hive_model_reviews m WHERE m.project=a.project AND m.started>unixepoch()-86400) FROM hive_auto a")
        .fetch_all(pool).await?.into_iter().map(|(project,route,model,used,available,enabled,review_slot)|json!({ "project":project,"route":route,"model":model,"used":used,"limit":5,"nextSlot":available,"modelReview":enabled,"reviewSlot":review_slot})).collect::<Vec<_>>();
    let results=sqlx::query_as::<_,(Uuid,Option<String>,i64,i64,Option<String>)>("SELECT c.id,d.reason,
        coalesce(d.samples,sum(CASE WHEN t.outcome IN ('win','tie','loss') THEN 1 ELSE 0 END)),
        coalesce(d.wins,sum(CASE WHEN t.outcome='win' THEN 1 ELSE 0 END)),
        (SELECT outcome FROM hive_auto_trials WHERE change_id=c.id AND grant_id=a.grant_id ORDER BY rowid DESC LIMIT 1)
        FROM hive_changes c LEFT JOIN hive_auto a ON a.project=c.project LEFT JOIN hive_auto_decisions d ON d.change_id=c.id
        LEFT JOIN hive_auto_trials t ON t.change_id=c.id AND t.grant_id=a.grant_id
        WHERE d.change_id IS NOT NULL OR (a.project IS NOT NULL AND c.basis<>'' AND c.state='pending') GROUP BY c.id")
        .fetch_all(pool).await?.into_iter().map(|(id,reason,samples,wins,last)|json!({"id":id,"reason":reason,"samples":samples,"wins":wins,"last":last})).collect::<Vec<_>>();
    let trials=sqlx::query_as::<_,(Uuid,String,String,String,Option<String>,String,bool,Option<i64>)>("SELECT t.project,i.simple_id,t.outcome,t.stage,t.test_path,t.diagnostic,t.budgeted,f.depth FROM hive_auto_trials t LEFT JOIN hive_refinements f ON f.child=t.change_id JOIN issues i ON i.id=t.issue ORDER BY t.rowid DESC LIMIT 100")
        .fetch_all(pool).await?.into_iter().map(|(project,card,outcome,stage,test,reason,budgeted,depth)|json!({"project":project,"card":card,"outcome":outcome,"stage":stage,"test":test,"reason":reason,"budgeted":budgeted,"revision":depth})).collect::<Vec<_>>();
    let reviews=sqlx::query_as::<_,(Uuid,Uuid,String,String,Option<String>,Option<String>)>("SELECT project,parent,model,status,rationale,metrics FROM hive_model_reviews ORDER BY started DESC")
        .fetch_all(pool).await?.into_iter().map(|(project,parent,model,status,rationale,metrics)|json!({"project":project,"parent":parent,"model":model,"status":status,"analysis":rationale,"metrics":metrics.and_then(|s|serde_json::from_str::<Value>(&s).ok())})).collect::<Vec<_>>();
    let refinements=sqlx::query_as::<_,(Uuid,Option<Uuid>,i64,Option<String>,String)>("SELECT parent,child,depth,strategy,diagnosis FROM hive_refinements ORDER BY rowid DESC")
        .fetch_all(pool).await?.into_iter().map(|(parent,child,depth,strategy,diagnosis)|json!({"parent":parent,"child":child,"depth":depth,"strategy":strategy,"diagnosis":diagnosis})).collect::<Vec<_>>();
    Ok(
        json!({"reviews":reviews,"refinements":refinements,"trials":trials,"settings":settings,"results":results,"cli":agent::cli_image().is_ok()}),
    )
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
    strategy: Option<String>,
    #[sqlx(default)]
    plan: Option<String>,
}
impl Job {
    fn safe(&self) -> bool {
        CHECKS.contains(&self.basis.as_str())
            && match self.strategy.as_deref() {
                Some("model") => {
                    self.plan
                        .as_deref()
                        .and_then(|plan| author::render(&self.basis, plan))
                        .as_deref()
                        == Some(&self.content)
                }
                Some(key) => {
                    refine::content(&self.basis, key).as_deref() == Some(self.content.as_str())
                }
                None => self.content == guidance(&self.basis),
            }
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

fn discover(card: &Card, cli: bool) -> Option<Vec<Selection>> {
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
            && ["js", "mjs", "cjs", "py", "ts", "jsx", "tsx", "css", "html"]
                .iter()
                .any(|ext| name.ends_with(&format!(".{ext}")))
        {
            files.push(name.to_string());
        }
    }
    let choices = tests
        .into_iter()
        .filter_map(|(runtime, test)| {
            check(runtime, &test).ok()?;
            let mut files = files.clone();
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
            Some(Selection {
                runtime: runtime.into(),
                test,
                files,
            })
        })
        .collect::<Vec<_>>();
    (!choices.is_empty()).then_some(choices)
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
    if report["agent"]["arms"].as_array().is_some_and(|arms| {
        arms.iter()
            .any(|v| v["arm"] == "B" && v["quality"]["blockers"].as_u64().unwrap_or_default() > 0)
    }) {
        return Some("loss");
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
    let (n,wins,losses,models,eligible,better,points):(i64,i64,i64,i64,i64,i64,i64)=sqlx::query_as(
        "SELECT count(*),coalesce(sum(t.outcome='win'),0),coalesce(sum(t.outcome='loss'),0),count(DISTINCT t.model),
         count(CASE WHEN json_extract(r.report,'$.agent.comparison.eligible')=1
             AND json_extract(r.report,'$.agent.arms[0].arm')='A'
             AND json_extract(r.report,'$.agent.arms[1].arm')='B'
             AND (SELECT count(DISTINCT json_extract(j.value,'$.arm')) FROM json_each(r.report,'$.trials') j
                WHERE json_extract(j.value,'$.task')='Verification' AND json_extract(j.value,'$.status')='Passed'
                AND json_extract(j.value,'$.arm') IN ('A','B'))=2 THEN 1 END),
         count(CASE WHEN json_extract(r.report,'$.agent.comparison.points')>=5 THEN 1 END),
         coalesce(sum(json_extract(r.report,'$.agent.comparison.points')),0)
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
    } else if wins == 0 && eligible == n && better * 2 > n && points >= 5 * n {
        ("active", "More efficient with equal verification")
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

pub(super) async fn reserve(
    pool: &SqlitePool,
    id: Uuid,
    calls: usize,
    arm: &str,
) -> Result<(), ApiError> {
    let res=sqlx::query("UPDATE hive_auto_trials SET budgeted=1,stage=?1,requests=requests+1,
        calls_a=calls_a+(?2='A'),calls_b=calls_b+(?2='B'),touched=unixepoch(),started=CASE WHEN budgeted=0 THEN unixepoch() ELSE started END
        WHERE id=?3 AND outcome='running' AND requests=?4 AND ?2 IN ('A','B')
        AND EXISTS(SELECT 1 FROM hive_auto a WHERE a.grant_id=hive_auto_trials.grant_id
          AND CASE WHEN a.route='codex' THEN requests<80 AND (CASE ?2 WHEN 'A' THEN calls_a ELSE calls_b END)<40 ELSE requests<10 END)
        AND (budgeted=1 OR (?4=0 AND (SELECT COUNT(*) FROM hive_auto_trials t WHERE t.project=hive_auto_trials.project AND t.budgeted=1 AND t.started>unixepoch()-86400)<5))")
        .bind(format!("Arm {arm} · request {}",calls+1)).bind(arm).bind(id).bind(calls as i64).execute(pool).await?;
    if res.rows_affected() != 1 {
        return Err(error("Replay stopped or budget exhausted."));
    }
    Ok(())
}

fn message(err: &ApiError) -> String {
    match err {
        ApiError::BadRequest(s) => s.chars().filter(|c| !c.is_control()).take(180).collect(),
        ApiError::Conflict(_) => "Replay inputs or consent changed.".into(),
        _ => "Internal replay error.".into(),
    }
}

struct Selection {
    runtime: String,
    test: String,
    files: Vec<String>,
}
async fn preflight(
    card: &Card,
    selection: &Selection,
    cli: bool,
) -> Result<std::collections::BTreeMap<String, String>, ApiError> {
    let (image, cmd) = check(&selection.runtime, &selection.test)?;
    let mut signature = String::new();
    for (commit, expected) in [(&card.result, true), (&card.baseline, false)] {
        let (path, id, reference, test) = (
            card.path.clone(),
            commit.clone(),
            card.result.clone(),
            selection.test.clone(),
        );
        let archive =
            blocking(move || snapshot::archive(&path, &id, &reference, &test, None)).await?;
        if expected {
            let rows = sandbox::evaluate(image, archive, &Scripts::default(), &cmd, 0, "Reference")
                .await?;
            if verification(&rows, "Reference") != Some(true) {
                return Err(error("Reference test did not pass."));
            }
        } else {
            signature = probe(image, archive, &cmd, cli).await?;
        }
    }
    if !cli {
        return Ok(Default::default());
    }
    let (path, before, after, test, files) = (
        card.path.clone(),
        card.baseline.clone(),
        card.result.clone(),
        selection.test.clone(),
        selection.files.clone(),
    );
    let (workspace, archive) = blocking(move || {
        let workspace = dependencies::collect(&path, &before, &after, &test, &files)?;
        let archive = dependencies::archive(&workspace)?;
        Ok((workspace, archive))
    })
    .await?;
    if probe(image, archive, &cmd, true).await? != signature {
        return Err(error(
            "CLI dependency check differs from the original snapshot.",
        ));
    }
    Ok(workspace)
}

async fn probe(
    image: &str,
    archive: std::fs::File,
    cmd: &str,
    cli: bool,
) -> Result<String, ApiError> {
    // Compare only bounded local summaries. Never persist test output.
    let mut summary = String::new();
    let command = if cli {
        format!(
            "{cmd} >/tmp/tap 2>&1\nstatus=$?\ngrep -E '^# (pass|fail|tests) [0-9]+$|^not ok |Cannot find module|ENOENT|ERR_MODULE_NOT_FOUND' /tmp/tap | head -c 2048\nexit \"$status\""
        )
    } else {
        cmd.into()
    };
    let rows = sandbox::evaluate_capture(
        image,
        archive,
        &Scripts::default(),
        &command,
        0,
        "Original",
        Some(&mut summary),
    )
    .await?;
    match verification(&rows, "Original") {
        Some(false) => Ok(summary),
        Some(true) => Err(error("Original already passes.")),
        None => Err(error("Baseline did not produce a test verdict.")),
    }
}

async fn attempt(
    pool: &SqlitePool,
    job: &Job,
    id: Uuid,
    card: Card,
    choices: Vec<Selection>,
) -> Result<(Uuid, Value), ApiError> {
    let cli = job.route == "codex";
    let mut diagnostics = vec![];
    for selection in choices.into_iter().take(12) {
        let test = &selection.test;
        sqlx::query("UPDATE hive_auto_trials SET stage='Preflight',test_path=? WHERE id=?")
            .bind(test)
            .bind(id)
            .execute(pool)
            .await?;
        let workspace = match preflight(&card, &selection, cli).await {
            Ok(files) => files,
            Err(e) => {
                diagnostics.push(format!("{test} · {}", message(&e)));
                sqlx::query("UPDATE hive_auto_trials SET diagnostic=? WHERE id=?")
                    .bind(diagnostics.join(" | "))
                    .bind(id)
                    .execute(pool)
                    .await?;
                continue;
            }
        };
        let options = agent::Options {
            route: if job.route == "ollama" {
                "ollama"
            } else {
                "hiverouter"
            }
            .into(),
            model: job.model.clone(),
            files: selection.files,
            consent: true,
            diagnostics: false,
            codex: cli,
        };
        let input = Input {
            trial: Some(id),
            workspace,
            project: job.project,
            grant: Some(job.grant_id),
            repo: card.repo,
            execution: Some(card.execution),
            issue: Some(card.issue),
            change: Some(job.id),
            runtime: selection.runtime,
            test: selection.test,
            source: String::new(),
            port: 0,
            lifecycle: false,
            agent: Some(options),
        };
        sqlx::query("UPDATE hive_auto_trials SET stage='Agent setup' WHERE id=?")
            .bind(id)
            .execute(pool)
            .await?;
        return execute(pool, input, job.port as u16).await;
    }
    Err(error("No eligible test. Trying another task."))
}
async fn candidates(pool: &SqlitePool, job: &Job) -> Result<Vec<Card>, ApiError> {
    // A model-authored plan must generalize beyond its training examples.
    let cards=sqlx::query_as::<_,Card>("SELECT s.repo,s.execution,s.issue,s.baseline,s.result,r.path FROM hive_replay_sources s JOIN repos r ON r.id=s.repo
        LEFT JOIN hive_runs h ON h.execution=s.execution
        WHERE s.project=? AND NOT EXISTS(SELECT 1 FROM hive_auto_trials t WHERE t.grant_id=? AND t.change_id=? AND (t.issue=s.issue OR t.reference=s.result))
        AND (?=0 OR NOT EXISTS(SELECT 1 FROM hive_auto_trials old WHERE old.project=s.project AND old.budgeted=1 AND (old.issue=s.issue OR old.reference=s.result)))
        ORDER BY (h.check_kind=?) DESC,s.recorded DESC LIMIT 100")
        .bind(job.project).bind(job.grant_id).bind(job.id).bind(job.strategy.as_deref()==Some("model")).bind(&job.basis).fetch_all(pool).await?;
    Ok(cards)
}

async fn tick(pool: &SqlitePool, port: u16) -> Result<(), ApiError> {
    let Ok(_slot) = benchmark::SLOT.try_acquire() else {
        return Ok(());
    };
    if !super::super::connection::ready(pool, port, None).await {
        return Ok(());
    }
    if let Err(err) = refine::queue(pool, port).await {
        tracing::warn!(?err, "HiveMind refinement deferred");
    }
    let Some(job)=sqlx::query_as::<_,Job>("SELECT a.project,a.grant_id,a.route,a.model,a.port,c.id,c.kind,c.target,c.base,c.content,c.basis,f.strategy,m.plan
        FROM hive_auto a JOIN hive_changes c ON c.project=a.project LEFT JOIN hive_refinements f ON f.child=c.id
        LEFT JOIN hive_model_reviews m ON m.parent=f.parent AND m.status='used'
        WHERE (f.strategy IS NOT 'model' OR a.model_review=1) AND c.state='pending' AND c.basis<>'' AND c.kind IN ('skill','overlay') AND a.next_at<=unixepoch()
        AND (SELECT count(DISTINCT issue) FROM hive_runs WHERE project=c.project AND check_kind=c.basis AND verdict='fail')>=2
        AND NOT EXISTS(SELECT 1 FROM hive_changes x WHERE x.project=c.project AND x.kind=c.kind AND x.target=c.target AND x.state IN ('active','disabled'))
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
    if !super::super::connection::ready(
        pool,
        port,
        (job.route != "ollama").then_some(job.model.as_str()),
    )
    .await
    {
        sqlx::query("INSERT INTO hive_scheduler(project,reason) VALUES(?,'Waiting for fresh quota') ON CONFLICT(project) DO UPDATE SET reason=excluded.reason,checked=unixepoch()").bind(job.project).execute(pool).await?;
        return Ok(());
    }
    sqlx::query("DELETE FROM hive_scheduler WHERE project=?")
        .bind(job.project)
        .execute(pool)
        .await?;
    if let Some((id, card, test)) = recovery::claim(pool, &job).await? {
        let cli = job.route == "codex";
        let (card, choices) = blocking(move || {
            let mut choices = discover(&card, cli).unwrap_or_default();
            choices.retain(|s| s.test == test);
            Ok((card, choices))
        })
        .await?;
        return complete(pool, &job, id, card, choices).await;
    }
    let exhausted: bool = sqlx::query_scalar(
        "SELECT count(*)>=5 FROM hive_auto_trials WHERE project=? AND budgeted=1 AND started>unixepoch()-86400",
    )
    .bind(job.project)
    .fetch_one(pool)
    .await?;
    if exhausted {
        return Ok(());
    }
    let cards = candidates(pool, &job).await?;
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
                .and_then(|mut choices| {
                    choices.retain(|s| family.is_none_or(|r| s.runtime == r));
                    (!choices.is_empty()).then_some(choices)
                })
                .map(|s| (c, s))
        }))
    })
    .await?
    else {
        return Ok(());
    };
    let id = Uuid::new_v4();
    let res=sqlx::query("INSERT OR IGNORE INTO hive_auto_trials(id,project,grant_id,change_id,issue,reference,budgeted)
        SELECT ?,project,grant_id,?,?,?,0 FROM hive_auto WHERE grant_id=? AND
        (SELECT count(*) FROM hive_auto_trials WHERE project=hive_auto.project AND budgeted=1 AND started>unixepoch()-86400)<5")
        .bind(id).bind(job.id).bind(card.issue).bind(&card.result).bind(job.grant_id).execute(pool).await?;
    if res.rows_affected() == 0 {
        return Ok(());
    }
    complete(pool, &job, id, card, selection).await
}

// Commit report and vote together so a restart cannot orphan a completed pair.
pub(super) async fn record(
    conn: &mut sqlx::SqliteConnection,
    id: Uuid,
    replay: Uuid,
    report: &Value,
) -> Result<(), ApiError> {
    let verdict = score(report);
    let res=sqlx::query("UPDATE hive_auto_trials SET outcome=?,replay=?,model=?,checkpoint=NULL,touched=unixepoch(),
        diagnostic=trim(diagnostic || ' | ' || ?, ' |') WHERE id=? AND outcome='running' AND replay IS NULL AND budgeted=1
        AND EXISTS(SELECT 1 FROM hive_auto WHERE grant_id=hive_auto_trials.grant_id)")
        .bind(verdict.unwrap_or("inconclusive")).bind(replay).bind(report["model"].as_str())
        .bind(if verdict.is_some(){""}else{"No comparable verification verdicts."}).bind(id).execute(conn).await?;
    if res.rows_affected() != 1 {
        return Err(stale());
    }
    Ok(())
}

async fn complete(
    pool: &SqlitePool,
    job: &Job,
    id: Uuid,
    card: Card,
    selection: Vec<Selection>,
) -> Result<(), ApiError> {
    let mut retry = false;
    if let Err(e) = attempt(pool, job, id, card, selection).await {
        let detail = message(&e);
        retry = recovery::transient(&detail);
        sqlx::query("UPDATE hive_auto_trials SET outcome=CASE WHEN ? AND recoveries<2 AND budgeted=1 THEN 'interrupted' ELSE 'skipped' END,
            touched=unixepoch(),diagnostic=trim(diagnostic || ' | ' || ?, ' |') WHERE id=? AND outcome='running'")
            .bind(retry).bind(detail).bind(id).execute(pool).await?;
    }
    sqlx::query("UPDATE hive_auto SET next_at=unixepoch()+? WHERE grant_id=?")
        .bind(if retry { 16 } else { 5 })
        .bind(job.grant_id)
        .execute(pool)
        .await?;
    validate_target(pool, job.project, &job.kind, &job.target, &job.base).await?;
    finish(pool, job).await?;
    Ok(())
}

async fn recover_stale(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    // A crash before inference must release the unique card/reference keys.
    // Re-select these cards through normal preflight and budget checks.
    sqlx::query(
        "DELETE FROM hive_auto_trials WHERE outcome IN ('running','interrupted')
        AND budgeted=0 AND requests=0 AND replay IS NULL AND checkpoint IS NULL
        AND coalesce(touched,started)<unixepoch()-3600",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "UPDATE hive_auto_trials SET outcome='interrupted' WHERE outcome='running'
        AND budgeted=1 AND coalesce(touched,started)<unixepoch()-3600",
    )
    .execute(pool)
    .await?;
    Ok(())
}

pub(in crate::routes) fn start(d: crate::DeploymentImpl) {
    tokio::spawn(async move {
        let pool = &d.db().pool;
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let port = d.config().read().await.nine_router.port;
            if let Err(err) = recover_stale(pool).await {
                tracing::warn!(?err, "HiveMind stale trial recovery deferred");
                continue;
            }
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
            strategy: None,
            plan: None,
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
        job.strategy = Some("context".into());
        assert!(!job.safe());
        job.content = refine::content(&job.basis, "context").unwrap();
        assert!(job.safe());
        job.content.push_str(" arbitrary");
        assert!(!job.safe());
        job.strategy = Some("unknown".into());
        assert!(!job.safe());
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
        let mut blocked = report("Exit 1", "Passed");
        blocked["agent"]["arms"] = json!([{"arm":"B","quality":{"blockers":1}}]);
        assert_eq!(score(&blocked), Some("loss"));
        let mut r = report("Exit 1", "Passed");
        r["agent"]["baseline"][0]["status"] = json!("Passed");
        assert_eq!(score(&r), None);
    }
}

#[cfg(test)]
mod preflight_tests {
    use super::*;

    #[tokio::test]
    async fn reserve_only_once_on_first_inference() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        sqlx::raw_sql("PRAGMA foreign_keys=OFF; INSERT INTO hive_auto(project,grant_id,route,model,port) VALUES(1,1,'codex','test',1234);").execute(&pool).await.unwrap();
        let mut ids = vec![];
        for n in 0..7 {
            let id = Uuid::new_v4();
            ids.push(id);
            sqlx::query("INSERT INTO hive_auto_trials(id,project,grant_id,change_id,issue,reference,budgeted) VALUES(?,1,1,1,?,?,0)").bind(id).bind(n).bind(n.to_string()).execute(&pool).await.unwrap();
        }
        for id in &ids[1..6] {
            reserve(&pool, *id, 0, "A").await.unwrap();
        }
        reserve(&pool, ids[1], 1, "B").await.unwrap();
        assert!(reserve(&pool, ids[6], 0, "A").await.is_err());
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT sum(budgeted) FROM hive_auto_trials")
                .fetch_one(&pool)
                .await
                .unwrap(),
            5
        );
        sqlx::query("DELETE FROM hive_auto")
            .execute(&pool)
            .await
            .unwrap();
        assert!(reserve(&pool, ids[1], 2, "B").await.is_err());
    }

    #[tokio::test]
    #[ignore = "requires the pinned Node Docker image"]
    async fn test_selection_uses_second_test_and_baseline_dependencies() {
        let dir = tempfile::tempdir().unwrap();
        let repo = git2::Repository::init(dir.path()).unwrap();
        let commit = |after: bool| {
            let mut tree = repo.treebuilder(None).unwrap();
            for (name, text) in [
                (
                    "app.js",
                    if after {
                        "module.exports=1"
                    } else {
                        "module.exports=0"
                    },
                ),
                ("index.html", if after { "after" } else { "before" }),
                ("dep.js", "module.exports=require('./nested')"),
                ("nested.js", "module.exports=1"),
                ("a.test.js", if after { "process.exit(0)" } else { "" }),
                (
                    "b.test.js",
                    if after {
                        "require('fs').readFileSync(require('path').join(__dirname,'index.html'));if(require('./app')!==require('./dep'))process.exit(1)"
                    } else {
                        ""
                    },
                ),
            ] {
                tree.insert(name, repo.blob(text.as_bytes()).unwrap(), 0o100644)
                    .unwrap();
            }
            let sig = git2::Signature::now("Test", "test@example.org").unwrap();
            repo.commit(
                None,
                &sig,
                &sig,
                "test",
                &repo.find_tree(tree.write().unwrap()).unwrap(),
                &[],
            )
            .unwrap()
            .to_string()
        };
        let card = Card {
            repo: Uuid::new_v4(),
            execution: Uuid::new_v4(),
            issue: Uuid::new_v4(),
            baseline: commit(false),
            result: commit(true),
            path: dir.path().to_string_lossy().into_owned(),
        };
        let choices = discover(&card, true).unwrap();
        assert_eq!(choices.len(), 2);
        assert!(preflight(&card, &choices[0], true).await.is_err());
        let files = preflight(&card, &choices[1], true).await.unwrap();
        assert_eq!(files["index.html"], "before");
        assert_eq!(files["app.js"], "module.exports=0");
        assert!(files.contains_key("nested.js"));
        assert!(!files.contains_key("a.test.js"));
    }
}

// A deterministic control: seeded votes, production decision and exposure paths.
#[cfg(test)]
mod decision_control {
    use super::*;
    #[tokio::test]
    async fn promotes_only_at_five_then_reverts_after_two_exposed_failures() {
        exercise(true, [0; 5], true).await;
    }
    #[tokio::test]
    async fn efficient_ties_activate_and_rollback_after_two_exposed_failures() {
        exercise(false, [10, 10, 5, 0, 0], true).await;
    }
    #[tokio::test]
    async fn no_activation_on_outliers_or_insufficient_average() {
        exercise(false, [40, 40, 0, 0, 0], false).await;
        exercise(false, [5, 5, 5, 0, 0], false).await;
    }
    #[tokio::test]
    async fn stale_preflight_releases_only_unpaid_cards() {
        let (pool, _) = exercise(false, [0; 5], false).await;
        sqlx::query(
            "UPDATE hive_auto_trials SET outcome='running', replay=NULL,
            started=unixepoch()-3601, budgeted=(rowid=3), requests=(rowid=3),
            touched=CASE WHEN rowid=2 THEN unixepoch() END WHERE rowid<=3",
        )
        .execute(&pool)
        .await
        .unwrap();
        recover_stale(&pool).await.unwrap();
        let rows: Vec<(i64, String)> = sqlx::query_as(
            "SELECT rowid,outcome FROM hive_auto_trials WHERE rowid<=3 ORDER BY rowid",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(rows, vec![(2, "running".into()), (3, "interrupted".into())]);
    }
    #[tokio::test]
    async fn interrupted_pair_keeps_slot_and_one_vote() {
        let (pool, mut job) = exercise(false, [0; 5], false).await;
        job.id = sqlx::query_scalar("SELECT child FROM hive_refinements")
            .fetch_one(&pool)
            .await
            .unwrap();
        let (id,started):(Uuid,i64)=sqlx::query_as("UPDATE hive_auto_trials SET change_id=?,test_path='a.test.js',outcome='interrupted',replay=NULL,requests=12,calls_a=9,calls_b=3,checkpoint='saved' WHERE rowid=1 RETURNING id,started").bind(job.id).fetch_one(&pool).await.unwrap();
        let (claimed, _, test) = recovery::claim(&pool, &job).await.unwrap().unwrap();
        assert_eq!(claimed, id);
        assert_eq!(test, "a.test.js");
        assert!(recovery::claim(&pool, &job).await.unwrap().is_none());
        assert!(reserve(&pool, id, 0, "B").await.is_err());
        reserve(&pool, id, 12, "B").await.unwrap();
        assert!(reserve(&pool, id, 12, "B").await.is_err());
        let row: (i64, i64, i64, i64, String) = sqlx::query_as(
            "SELECT started,requests,calls_a,calls_b,checkpoint FROM hive_auto_trials WHERE id=?",
        )
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(row, (started, 13, 9, 4, "saved".to_owned()));
        assert_eq!(status(&pool).await.unwrap()["settings"][0]["used"], 5);
        sqlx::query(
            "UPDATE hive_auto_trials SET outcome='interrupted',touched=unixepoch()-20 WHERE id=?",
        )
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
        assert!(recovery::claim(&pool, &job).await.unwrap().is_some());
        sqlx::query(
            "UPDATE hive_auto_trials SET outcome='interrupted',touched=unixepoch()-20 WHERE id=?",
        )
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
        assert!(recovery::claim(&pool, &job).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn report_and_vote_are_idempotent_after_restart() {
        let (pool, _) = exercise(false, [0; 5], false).await;
        let (id, report): (Uuid, String) =
            sqlx::query_as("SELECT id,report FROM hive_replays LIMIT 1")
                .fetch_one(&pool)
                .await
                .unwrap();
        let report: Value = serde_json::from_str(&report).unwrap();
        sqlx::query("UPDATE hive_auto_trials SET outcome='running',replay=NULL,checkpoint='done' WHERE id=?").bind(id).execute(&pool).await.unwrap();
        let mut tx = pool.begin().await.unwrap();
        record(&mut tx, id, id, &report).await.unwrap();
        tx.rollback().await.unwrap();
        let mut tx = pool.begin().await.unwrap();
        record(&mut tx, id, id, &report).await.unwrap();
        assert!(record(&mut tx, id, id, &report).await.is_err());
        tx.commit().await.unwrap();
        let row: (String, Uuid, Option<String>) =
            sqlx::query_as("SELECT outcome,replay,checkpoint FROM hive_auto_trials WHERE id=?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(row, ("tie".to_owned(), id, None));
    }

    #[tokio::test]
    async fn recovery_excludes_expired_slots_and_revoked_grants() {
        let (pool, job) = exercise(false, [0; 5], false).await;
        sqlx::query("UPDATE hive_auto_trials SET outcome='interrupted',requests=1,replay=NULL,test_path='x.test.js',started=unixepoch()-86400").execute(&pool).await.unwrap();
        assert!(recovery::claim(&pool, &job).await.unwrap().is_none());
        sqlx::query("UPDATE hive_auto_trials SET started=unixepoch(),calls_a=40,requests=40")
            .execute(&pool)
            .await
            .unwrap();
        let (id, _, _) = recovery::claim(&pool, &job).await.unwrap().unwrap();
        assert!(reserve(&pool, id, 40, "A").await.is_err());
        sqlx::query("DELETE FROM hive_auto")
            .execute(&pool)
            .await
            .unwrap();
        assert!(recovery::claim(&pool, &job).await.unwrap().is_none());
        assert!(reserve(&pool, id, 40, "B").await.is_err());
    }
    async fn exercise(test_win: bool, points: [i64; 5], activate: bool) -> (SqlitePool, Job) {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        let project = Uuid::new_v4();
        let job = Job {
            project,
            grant_id: Uuid::new_v4(),
            route: "codex".into(),
            model: "control".into(),
            port: 1234,
            id: Uuid::new_v4(),
            kind: "skill".into(),
            target: "learned-npm-test-review".into(),
            base: String::new(),
            basis: "npm test".into(),
            strategy: None,
            plan: None,
            content: guidance("npm test"),
        };
        for query in [
            "INSERT INTO projects(id,name,key) VALUES(?1,'Control','CTR')",
            "INSERT INTO hive_learning(project,enabled) VALUES(?1,1)",
            "INSERT INTO project_statuses(id,project_id,name,color) VALUES(?1,?1,'Review','#abcdef')",
            "INSERT INTO repos(id,name,display_name,path) VALUES(?1,'fixture','fixture','/tmp/fixture')",
            "INSERT INTO project_repos(id,project_id,repo_id) VALUES(?1,?1,?1)",
        ] {
            sqlx::query(query)
                .bind(project)
                .execute(&pool)
                .await
                .unwrap();
        }
        sqlx::query("INSERT INTO hive_auto(project,grant_id,route,model,port) VALUES(?,?,'codex','control',1234)").bind(project).bind(job.grant_id).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO hive_changes(id,project,kind,target,base,content,basis) VALUES(?,?,'skill',?,'',?,'npm test')").bind(job.id).bind(project).bind(&job.target).bind(&job.content).execute(&pool).await.unwrap();
        for n in 1..=7 {
            let id = Uuid::new_v4();
            sqlx::query("INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title) VALUES(?1,?2,?3,'CTR-'||?3,?2,'fixture')").bind(id).bind(project).bind(n).execute(&pool).await.unwrap();
            for q in [
                "INSERT INTO workspaces(id,branch) VALUES(?1,hex(?1))",
                "INSERT INTO sessions(id,workspace_id,created_at,updated_at) VALUES(?1,?1,datetime('now'),datetime('now'))",
                "INSERT INTO issue_workspaces(id,issue_id,workspace_id) VALUES(?1,?1,?1)",
                "INSERT INTO execution_processes(id,session_id,run_reason,executor_action,status,started_at,created_at,updated_at) VALUES(?1,?1,'codingagent','{}','running',datetime('now'),datetime('now'),datetime('now'))",
            ] {
                sqlx::query(q).bind(id).execute(&pool).await.unwrap();
            }
            db::models::hivemind::expose(&pool, id, project, &job.target)
                .await
                .unwrap();
            sqlx::query("UPDATE execution_processes SET status='completed' WHERE id=?")
                .bind(id)
                .execute(&pool)
                .await
                .unwrap();
            if n <= 2 || n > 5 {
                sqlx::query(
                    "UPDATE hive_runs SET verdict='fail',check_kind='npm test' WHERE execution=?",
                )
                .bind(id)
                .execute(&pool)
                .await
                .unwrap();
            }
            if n <= 5 {
                let reference = format!("{n:040x}");
                sqlx::query("INSERT INTO execution_process_repo_states(id,execution_process_id,repo_id,before_head_commit,after_head_commit,created_at,updated_at) VALUES(?1,?1,?2,?3,?4,datetime('now'),datetime('now'))").bind(id).bind(project).bind("0".repeat(40)).bind(&reference).execute(&pool).await.unwrap();
                let report = json!({"automatic":true,"mode":"Agent A/B","agent":{"baseline":[{"arm":"Original","task":"Verification","status":"Exit 1"}],"arms":[{"arm":"A"},{"arm":"B"}],"comparison":{"eligible":true,"cost":-10.0,"points":points[n as usize-1]}},"trials":[{"arm":"A","task":"Verification","status":"Passed"},{"arm":"B","task":"Verification","status":"Passed"}]});
                sqlx::query("INSERT INTO hive_replays(id,project,repo,execution,change_id,report) VALUES(?1,?2,?2,?1,?3,?4)").bind(id).bind(project).bind(job.id).bind(report.to_string()).execute(&pool).await.unwrap();
                sqlx::query("INSERT INTO hive_auto_trials(id,project,grant_id,change_id,issue,reference,outcome,model,replay) VALUES(?1,?2,?3,?4,?1,?5,?6,'control',?1)").bind(id).bind(project).bind(job.grant_id).bind(job.id).bind(reference).bind(if test_win && n==1{"win"}else{"tie"}).execute(&pool).await.unwrap();
                assert_eq!(finish(&pool, &job).await.unwrap(), n == 5);
            }
            let state: String = sqlx::query_scalar("SELECT state FROM hive_changes WHERE id=?")
                .bind(job.id)
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(
                state,
                match n {
                    1..=4 => "pending",
                    _ if !activate => "rejected",
                    5 | 6 => "active",
                    _ => "reverted",
                }
            );
            assert_eq!(
                db::models::hivemind::active_skills(&pool, project)
                    .await
                    .unwrap()
                    .len(),
                usize::from(activate && matches!(n, 5 | 6))
            );
        }
        refine::queue(&pool, 1234).await.unwrap();
        refine::queue(&pool, 1234).await.unwrap();
        let children:Vec<(Uuid,String,String)>=sqlx::query_as("SELECT c.id,c.content,f.strategy FROM hive_refinements f JOIN hive_changes c ON f.child=c.id WHERE f.parent=? AND c.state='pending'")
            .bind(job.id).fetch_all(&pool).await.unwrap();
        if activate {
            assert!(children.is_empty(), "never refine a rollback");
        } else {
            assert_eq!(children.len(), 1);
            let (child, text, strategy) = &children[0];
            assert_eq!(strategy, "context");
            assert_eq!(*text, refine::content("npm test", strategy).unwrap());
            let trials: i64 =
                sqlx::query_scalar("SELECT count(*) FROM hive_auto_trials WHERE change_id=?")
                    .bind(child)
                    .fetch_one(&pool)
                    .await
                    .unwrap();
            assert_eq!(trials, 0);
        }
        (pool, job)
    }

    #[tokio::test]
    async fn review_reservations_fail_closed_and_recheck_the_grant() {
        let (pool, job) = exercise(false, [0; 5], false).await;
        sqlx::query("DELETE FROM hive_changes WHERE state='pending'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(!author::reserve_review(&pool, &job).await.unwrap());
        sqlx::query("UPDATE hive_auto SET model_review=1")
            .execute(&pool)
            .await
            .unwrap();
        assert!(
            !author::reserve_review(&pool, &job).await.unwrap(),
            "full replay budget"
        );
        sqlx::query("UPDATE hive_auto_trials SET started=started-86400")
            .execute(&pool)
            .await
            .unwrap();
        assert!(author::reserve_review(&pool, &job).await.unwrap());
        assert!(!author::reserve_review(&pool, &job).await.unwrap());
        sqlx::query("DELETE FROM hive_auto")
            .execute(&pool)
            .await
            .unwrap();
        let snapshot = status(&pool).await.unwrap();
        assert_eq!(snapshot["reviews"][0]["status"], "cancelled");
        refine::queue(&pool, 1234).await.unwrap();
        assert!(snapshot["refinements"].as_array().unwrap().is_empty());
    }

    #[tokio::test]
    async fn drafted_steps_require_exact_content_and_independent_votes() {
        let (pool, mut job) = exercise(false, [0; 5], false).await;
        sqlx::query("DELETE FROM hive_changes WHERE state='pending'")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE hive_auto SET model_review=1")
            .execute(&pool)
            .await
            .unwrap();
        let plan=json!([{"when":"Before editing","action":"compare","focus":"related call sites","limit":3},
            {"when":"After verification","action":"review","focus":"validation results","limit":2}]).to_string();
        sqlx::query("INSERT INTO hive_model_reviews(parent,project,grant_id,status,model,rationale,plan) VALUES(?,?,?,'ready','test','never inject this',?)")
        .bind(job.id).bind(job.project).bind(job.grant_id).bind(&plan).execute(&pool).await.unwrap();
        refine::queue(&pool, 1234).await.unwrap();
        let (id,text,key):(Uuid,String,String)=sqlx::query_as("SELECT c.id,c.content,f.strategy FROM hive_refinements f JOIN hive_changes c ON f.child=c.id").fetch_one(&pool).await.unwrap();
        assert_eq!(key, "model");
        assert!(!text.contains("never inject this"));
        job.id = id;
        job.content = text;
        job.strategy = Some(key);
        assert!(!job.safe());
        assert!(candidates(&pool, &job).await.unwrap().is_empty());
        sqlx::query("UPDATE hive_auto_trials SET budgeted=0 WHERE rowid=(SELECT min(rowid) FROM hive_auto_trials)").execute(&pool).await.unwrap();
        assert_eq!(
            candidates(&pool, &job).await.unwrap().len(),
            1,
            "local preflight is not a holdout vote"
        );
        job.plan = Some(plan);
        assert!(job.safe());
        assert!(!finish(&pool, &job).await.unwrap());
        job.content.push_str(" custom");
        assert!(!job.safe());
    }

    #[tokio::test]
    async fn owner_rejection_ends_refinement() {
        let (pool, _) = exercise(false, [0; 5], false).await;
        let child: Uuid = sqlx::query_scalar("SELECT child FROM hive_refinements")
            .fetch_one(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE hive_changes SET state='rejected' WHERE id=?")
            .bind(child)
            .execute(&pool)
            .await
            .unwrap();
        refine::queue(&pool, 1234).await.unwrap();
        let total: i64 = sqlx::query_scalar("SELECT count(*) FROM hive_changes")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(total, 2, "owner rejection ends the chain");
    }

    #[tokio::test]
    async fn fresh_votes_per_revision_and_hard_stop_after_two() {
        let (pool, mut job) = exercise(false, [0; 5], false).await;
        // The original five reservations still fill this project's rolling budget.
        tick(&pool, 1234).await.unwrap();
        let snapshot = status(&pool).await.unwrap();
        assert_eq!(snapshot["settings"][0]["used"], 5);
        assert!(snapshot["settings"][0]["nextSlot"].is_number());
        assert_eq!(snapshot["trials"].as_array().unwrap().len(), 5);
        let initial = job.id;
        for expected in ["context", "scope"] {
            let (id, strategy): (Uuid, String) =
                sqlx::query_as("SELECT child,strategy FROM hive_refinements WHERE parent=?")
                    .bind(job.id)
                    .fetch_one(&pool)
                    .await
                    .unwrap();
            assert_eq!(strategy, expected);
            job.id = id;
            job.content = refine::content(&job.basis, &strategy).unwrap();
            job.strategy = Some(strategy);
            assert!(!finish(&pool, &job).await.unwrap());
            // Model a later round with independent test IDs and the same observed penalties.
            sqlx::query("INSERT INTO hive_replays(id,project,repo,execution,change_id,report)
                SELECT randomblob(16),project,repo,execution,?,report FROM hive_replays WHERE change_id=?")
                .bind(id).bind(initial).execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO hive_auto_trials(id,project,grant_id,change_id,issue,reference,outcome,model,replay)
                SELECT randomblob(16),t.project,t.grant_id,r.change_id,t.issue,t.reference,t.outcome,t.model,r.id
                FROM hive_auto_trials t JOIN hive_replays r ON r.execution=t.issue AND r.change_id=? WHERE t.change_id=?")
                .bind(id).bind(initial).execute(&pool).await.unwrap();
            assert!(finish(&pool, &job).await.unwrap());
            refine::queue(&pool, 1234).await.unwrap();
        }
        let (child, note): (Option<Uuid>, String) =
            sqlx::query_as("SELECT child,diagnosis FROM hive_refinements WHERE parent=?")
                .bind(job.id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(child.is_none());
        assert!(note.contains("Two-revision limit"));
    }
}
