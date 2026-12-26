mod agent;
pub(in crate::routes) mod auto;
mod dependencies;
mod metrics;
pub(super) mod provider;
pub(super) use provider::models;
mod edit;
mod sandbox;
mod snapshot;
use super::{
    ApiError, SqlitePool, Uuid, Value, benchmark, invalid, json, plugins, stale, validate_target,
};
use sandbox::Scripts;
use serde::Deserialize;
use sha2::{Digest, Sha256};
fn error(s: &str) -> ApiError {
    ApiError::BadRequest(s.into())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Input {
    #[serde(skip)]
    grant: Option<Uuid>,
    #[serde(skip)]
    trial: Option<Uuid>,
    #[serde(skip)]
    workspace: std::collections::BTreeMap<String, String>,
    agent: Option<agent::Options>,
    project: Uuid,
    repo: Uuid,
    execution: Option<Uuid>,
    issue: Option<Uuid>,
    change: Option<Uuid>,
    runtime: String,
    test: String,
    source: String,
    port: u16,
    lifecycle: bool,
}

pub(super) async fn catalog(pool: &SqlitePool) -> Result<Value, ApiError> {
    let sources=sqlx::query_as::<_,(Uuid,Uuid,Uuid,Uuid,String,String,String,String)>(
        "SELECT project,repo,execution,issue,card,title,baseline,result FROM hive_replay_sources ORDER BY recorded DESC LIMIT 500")
        .fetch_all(pool).await?.into_iter().map(|(project,repo,execution,issue,card,title,before,after)|json!({ "project":project,"repo":repo,"execution":execution,"issue":issue,"card":card,"title":title,"before":before,"after":after })).collect::<Vec<_>>();
    let history = sqlx::query_as::<_, (Uuid, Uuid, String, String, Option<i64>)>(
        "SELECT r.id,r.project,r.created,r.report,f.depth FROM hive_replays r LEFT JOIN hive_refinements f ON f.child=r.change_id ORDER BY r.created DESC LIMIT 100",
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .filter_map(|(id, project, time, report, revision)| {
        let report = serde_json::from_str::<Value>(&report).ok()?;
        Some(json!({"id":id,"project":project,"time":time,"report":report,"revision":revision}))
    })
    .collect::<Vec<_>>();
    Ok(
        json!({"sources":sources,"history":history,"localModel":edit::local().map(|(_,model)|model)}),
    )
}

#[derive(sqlx::FromRow, PartialEq)]
struct Repo {
    path: String,
    setup: String,
    cleanup: String,
    dev: String,
    archive: String,
}
async fn repository(pool: &SqlitePool, input: &Input) -> Result<Repo, ApiError> {
    sqlx::query_as(
        "SELECT r.path,coalesce(r.setup_script,'') setup,coalesce(r.cleanup_script,'') cleanup,
        coalesce(r.dev_server_script,'') dev,coalesce(r.archive_script,'') archive FROM repos r
        JOIN project_repos pr ON pr.repo_id=r.id WHERE r.id=? AND pr.project_id=?",
    )
    .bind(input.repo)
    .bind(input.project)
    .fetch_optional(pool)
    .await?
    .ok_or_else(stale)
}

#[derive(sqlx::FromRow, PartialEq)]
struct Proposal {
    kind: String,
    target: String,
    base: String,
    content: String,
}
async fn proposal(pool: &SqlitePool, input: &Input) -> Result<Option<Proposal>, ApiError> {
    if let Some(grant) = input.grant {
        let allowed: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM hive_auto WHERE project=? AND grant_id=?)",
        )
        .bind(input.project)
        .bind(grant)
        .fetch_one(pool)
        .await?;
        if !allowed {
            return Err(stale());
        }
    }
    let Some(id) = input.change else {
        return Ok(None);
    };
    let p:Proposal=sqlx::query_as("SELECT kind,target,base,content FROM hive_changes WHERE id=? AND project=? AND state='pending'")
        .bind(id).bind(input.project).fetch_optional(pool).await?.ok_or_else(stale)?;
    validate_target(pool, input.project, &p.kind, &p.target, &p.base).await?;
    Ok(Some(p))
}

#[derive(sqlx::FromRow, PartialEq)]
struct Source {
    card: String,
    title: String,
    baseline: String,
    result: String,
}
async fn task(pool: &SqlitePool, input: &Input) -> Result<Source, ApiError> {
    sqlx::query_as("SELECT card,title,baseline,result FROM hive_replay_sources WHERE project=? AND repo=? AND execution=? AND issue=?")
        .bind(input.project).bind(input.repo).bind(input.execution).bind(input.issue)
        .fetch_optional(pool).await?.ok_or_else(stale)
}

fn check(runtime: &str, test: &str) -> Result<(&'static str, String), ApiError> {
    if test.len() > 512
        || !test
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-/".contains(&b))
        || test.starts_with('/')
        || test.split('/').any(|p| p == "..")
    {
        return Err(invalid());
    }
    let (image, cmd) = match runtime {
        "node" => (sandbox::NODE, "node --test"),
        "python" => (benchmark::IMAGE, "python -m unittest"),
        _ => return Err(invalid()),
    };
    Ok((
        image,
        if test.is_empty() {
            String::new()
        } else {
            format!("{cmd} ./{test}")
        },
    ))
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, ApiError> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|_| invalid())?
}
pub(super) async fn run(pool: &SqlitePool, input: Input, router_port: u16) -> Result<(), ApiError> {
    let _slot = benchmark::SLOT
        .try_acquire()
        .map_err(|_| error("Another benchmark is running."))?;
    execute(pool, input, router_port).await.map(|_| ())
}
async fn execute(
    pool: &SqlitePool,
    input: Input,
    router_port: u16,
) -> Result<(Uuid, Value), ApiError> {
    let (image, command) = check(&input.runtime, &input.test)?;
    let repo = repository(pool, &input).await?;
    let change = proposal(pool, &input).await?;
    let path = repo.path.clone();
    let source = if input.execution.is_some() {
        task(pool, &input).await?
    } else {
        if input.issue.is_some() || !input.lifecycle {
            return Err(invalid());
        }
        let head = blocking(move || snapshot::head(&path)).await?;
        Source {
            card: "HEAD".into(),
            title: "".into(),
            baseline: head.clone(),
            result: head,
        }
    };
    let mut scripts = Scripts::default();
    if input.lifecycle {
        scripts = Scripts {
            setup: repo.setup.clone(),
            dev: repo.dev.clone(),
            cleanup: repo.cleanup.clone(),
            archive: repo.archive.clone(),
        };
    }
    let mut candidate = scripts.clone();
    let mut guidance = None;
    let mut agent_prompts = vec![];
    let mut agent_report = Value::Null;
    if input.agent.is_some() {
        if input.execution.is_none() || input.test.is_empty() || !input.source.is_empty() {
            return Err(invalid());
        }
        if change.is_none() {
            agent_prompts.push(String::new());
        }
    }
    let mut mode = "Recorded commits";
    let mut model = None;
    let mut commits = [source.baseline.clone(), source.result.clone()];
    let mut arms = 2;
    if !agent_prompts.is_empty() {
        arms = 1;
        mode = "Agent workflow";
    }
    if let Some(p) = &change {
        match p.kind.as_str() {
            "setup" | "dev" | "cleanup" => {
                if input.agent.is_some() || p.target != input.repo.to_string() || !input.lifecycle {
                    return Err(invalid());
                }
                match p.kind.as_str() {
                    "setup" => candidate.setup = p.content.clone(),
                    "dev" => candidate.dev = p.content.clone(),
                    _ => candidate.cleanup = p.content.clone(),
                }
                commits[0] = source.result.clone();
                mode = "Script proposal";
            }
            "prompt" | "skill" | "overlay" => {
                if input.execution.is_none()
                    || (input.agent.is_none() && input.source.is_empty())
                    || input.source == input.test
                {
                    return Err(invalid());
                }
                let baseline = if p.kind == "overlay" {
                    let (plugin, skill) = p.target.split_once('/').ok_or_else(invalid)?;
                    plugins::read_plugin_skill_content(&utils::assets::asset_dir(), plugin, skill)
                        .map_err(|_| stale())?
                        .content
                } else {
                    p.base.clone()
                };
                let revised = if p.kind == "overlay" {
                    format!("{baseline}\n\n{}", p.content)
                } else {
                    p.content.clone()
                };
                if baseline.len().max(revised.len()) > 16384 {
                    return Err(invalid());
                }
                if input.agent.is_some() {
                    agent_prompts = vec![baseline, revised];
                    mode = "Agent A/B";
                    commits[1] = source.baseline.clone();
                } else {
                    let (port, name) = edit::local()
                        .ok_or_else(|| error("Choose a local Ollama model for task edits."))?;
                    let path = repo.path.clone();
                    let (before, after, file) = (
                        source.baseline.clone(),
                        source.result.clone(),
                        input.source.clone(),
                    );
                    let snippet =
                        blocking(move || snapshot::context(&path, &before, &after, &file)).await?;
                    model = Some(name);
                    guidance = Some((port, [baseline, revised], snippet));
                    commits[1] = source.baseline.clone();
                    mode = "Guidance replay";
                }
            }
            _ => return Err(invalid()),
        }
    } else if input.execution.is_none() {
        mode = "Lifecycle dry run";
        arms = 1;
    }
    if input.test.is_empty()
        && (mode == "Recorded commits"
            || guidance.is_some()
            || [
                &candidate.setup,
                &candidate.dev,
                &candidate.cleanup,
                &candidate.archive,
            ]
            .iter()
            .all(|v| v.trim().is_empty()))
    {
        return Err(error(
            "Choose a tracked test file or a configured lifecycle script.",
        ));
    }
    // Guard the selected test against accidental edits by setup or dev scripts.
    // check() restricts test to relative ASCII paths without shell syntax.
    let command = if command.is_empty() {
        command
    } else {
        let (path, reference, test) =
            (repo.path.clone(), source.result.clone(), input.test.clone());
        let hash = blocking(move || snapshot::test_digest(&path, &reference, &test)).await?;
        format!(
            "echo '{hash}  ./{}' | /bin/busybox sha256sum -c - || exit 83\n{command}",
            input.test
        )
    };
    let mut trials = vec![];
    if let Some(options) = &input.agent {
        let workflow = agent::Workflow {
            pool,
            input: &input,
            repo: &repo,
            task: &source,
            change: &change,
            image,
            command: &command,
            scripts: &scripts,
        };
        let (rows, agent, resolved) = workflow
            .execute(router_port, options, &agent_prompts)
            .await?;
        trials = rows;
        agent_report = agent;
        model = Some(resolved);
    } else {
        for idx in 0..arms {
            let arm = ["A", "B"][idx];
            let script = if idx == 0 { &scripts } else { &candidate };
            let mut edit = None;
            if let Some((port, text, snippet)) = &guidance {
                if proposal(pool, &input).await? != change {
                    return Err(stale());
                }
                let start = std::time::Instant::now();
                edit = edit::generate(
                    *port,
                    model.as_deref().ok_or_else(invalid)?,
                    &text[idx],
                    &source.title,
                    snippet,
                )
                .await?;
                trials.push(json!({"arm":arm,"task":"Generate edit","passed":edit.is_some(),"status":if edit.is_some(){"Applied"}else{"Invalid edit"},"ms":start.elapsed().as_millis() as u64}));
                if edit.is_none() {
                    for label in ["Setup", "Dev server", "Verification", "Cleanup", "Archive"] {
                        trials.push(
                        json!({"arm":arm,"task":label,"passed":false,"status":"Blocked","ms":0}),
                    );
                    }
                    continue;
                }
            }
            let (path, id, reference, test, file) = (
                repo.path.clone(),
                commits[idx].clone(),
                source.result.clone(),
                input.test.clone(),
                input.source.clone(),
            );
            let archive = blocking(move || {
                snapshot::archive(
                    &path,
                    &id,
                    &reference,
                    &test,
                    edit.as_ref()
                        .map(|e| (file.as_str(), e.find.as_str(), e.replace.as_str())),
                )
            })
            .await?;
            trials.extend(
                sandbox::evaluate(image, archive, script, &command, input.port, arm).await?,
            );
        }
    }
    if repository(pool, &input).await? != repo
        || proposal(pool, &input).await? != change
        || (input.execution.is_some() && task(pool, &input).await? != source)
    {
        return Err(stale());
    }
    let fingerprint = change
        .as_ref()
        .map(|p| format!("{:x}", Sha256::digest(p.content.as_bytes())));
    let replay_id = Uuid::new_v4();
    let report = json!({"automatic":input.grant.is_some(),"agent":agent_report,"repo":input.repo,"mode":mode,"card":source.card,"commits":&commits[..arms],"reference":source.result,"image":image,"test":input.test,"model":model,"port":input.port,"source":input.source,"lifecycle":input.lifecycle,"proposal":change.as_ref().map(|p|&p.kind),"digest":fingerprint,"trials":trials});
    let mut tx = pool.begin().await?;
    let res=sqlx::query("INSERT INTO hive_replays(id,project,repo,execution,change_id,report)
        SELECT ?,?,?,?,?,? WHERE ? IS NULL OR EXISTS(SELECT 1 FROM hive_changes WHERE id=? AND state='pending' AND content=?)")
        .bind(replay_id).bind(input.project).bind(input.repo).bind(input.execution).bind(input.change).bind(report.to_string())
        .bind(input.change).bind(input.change).bind(change.map(|p|p.content)).execute(&mut *tx).await?;
    if res.rows_affected() != 1 {
        return Err(stale());
    }
    if let Some(id) = input.trial {
        auto::record(&mut tx, id, replay_id, &report).await?;
    }
    tx.commit().await?;
    Ok((replay_id, report))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_only_accepts_relative_paths_and_known_runtimes() {
        for name in [
            "/tmp/test",
            "../test",
            "x;echo",
            "test\nfalse",
            "a/../b",
            "$(id)",
        ] {
            assert!(check("node", name).is_err());
        }
        assert!(check("shell", "main.js").is_err());
        assert_eq!(
            check("python", "tests/test_lib.py").unwrap().1,
            "python -m unittest ./tests/test_lib.py"
        );
    }

    fn fixture() -> (tempfile::TempDir, String, String) {
        let dir = tempfile::tempdir().unwrap();
        let repo = git2::Repository::init(dir.path()).unwrap();
        let commit = |code: &str, check: &str| {
            let mut builder = repo.treebuilder(None).unwrap();
            for (name, data, mode) in [
                ("lib.js", code, 0o100644),
                ("example.test.js", check, 0o100644),
                (".env", "ignored", 0o100644),
                ("link", "/etc/passwd", 0o120000),
            ] {
                builder
                    .insert(name, repo.blob(data.as_bytes()).unwrap(), mode)
                    .unwrap();
            }
            let tree = repo.find_tree(builder.write().unwrap()).unwrap();
            let sig = git2::Signature::now("Test", "test@example.org").unwrap();
            repo.commit(None, &sig, &sig, "fixture", &tree, &[])
                .unwrap()
                .to_string()
        };
        let a = commit("module.exports=false", "process.exit(0)");
        let b = commit(
            "module.exports=true",
            "if (!require('./lib.js')) process.exit(1)",
        );
        (dir, a, b)
    }

    #[test]
    fn codex_adds_only_absent_files_in_the_archive() {
        let (dir, a, b) = fixture();
        let build = |name: &str| {
            snapshot::archive_files(
                dir.path().to_str().unwrap(),
                &a,
                &b,
                "example.test.js",
                &[],
                &[(name, "new")],
            )
        };
        for path in [
            "lib.js",
            "example.test.js",
            "lib.js/child.js",
            "../outside.js",
        ] {
            assert!(build(path).is_err());
        }
        let out = tempfile::tempdir().unwrap();
        tar::Archive::new(build("src/helper.js").unwrap())
            .unpack(out.path())
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(out.path().join("src/helper.js")).unwrap(),
            "new"
        );
        assert!(!dir.path().join("src/helper.js").exists());
    }

    #[test]
    fn replay_uses_reference_test_without_copying_uncommitted_files_or_links() {
        let (dir, a, b) = fixture();
        std::fs::write(dir.path().join("lib.js"), "working copy").unwrap();
        let file = snapshot::archive(
            dir.path().to_str().unwrap(),
            &a,
            &b,
            "example.test.js",
            None,
        )
        .unwrap();
        let out = tempfile::tempdir().unwrap();
        tar::Archive::new(file).unpack(out.path()).unwrap();
        assert_eq!(
            std::fs::read_to_string(out.path().join("lib.js")).unwrap(),
            "module.exports=false"
        );
        assert!(
            std::fs::read_to_string(out.path().join("example.test.js"))
                .unwrap()
                .contains("require")
        );
        assert_eq!(std::fs::read_dir(out.path()).unwrap().count(), 2);
    }

    #[tokio::test]
    #[ignore = "requires the pinned Node image and local Docker"]
    async fn replay_real_container_separates_arms_and_cleans_up_after_failure() {
        let (dir, a, b) = fixture();
        let scripts=Scripts{setup:"test ! -e /work/state && test ! -e .git && test ! -e /var/run/docker.sock && test ! -e .env && touch state".into(),dev:String::new(),cleanup:"test -f state && rm state".into(),archive:"test ! -e state".into()};
        for (commit, expected) in [(&a, false), (&b, true)] {
            let (image, cmd) = check("node", "example.test.js").unwrap();
            let file = snapshot::archive(
                dir.path().to_str().unwrap(),
                commit,
                &b,
                "example.test.js",
                None,
            )
            .unwrap();
            let rows = sandbox::evaluate(image, file, &scripts, &cmd, 0, "A")
                .await
                .unwrap();
            assert_eq!(rows[0]["status"], "Passed");
            assert_eq!(rows[2]["passed"], expected);
            assert_eq!(rows[3]["status"], "Passed");
            assert_eq!(rows[4]["status"], "Passed");
        }
    }
}
