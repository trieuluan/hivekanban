// Observation is separate from mandatory gates, repair, and Git operations.
use super::*;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub(super) async fn identity(dir: &Path) -> Result<String> {
    let root = dir.canonicalize()?;
    ensure!(
        root == dir
            && Path::new(&git(dir, &["rev-parse", "--show-toplevel"]).await?).canonicalize()?
                == root,
        "Repository moved"
    );
    let common = PathBuf::from(
        git(
            dir,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )
        .await?,
    )
    .canonicalize()?;
    ensure!(
        common == root.join(".git") && !common.is_symlink(),
        "Expected primary repository"
    );
    let remotes = git(dir, &["remote", "-v"]).await?;
    Ok(format!(
        "{:x}",
        Sha256::digest(format!("{}\0{remotes}", root.display()))
    ))
}

/// Mirror the execution-time identity check without exposing Git remotes to the UI.
/// A missing checkout is different from an existing folder without Git metadata.
pub async fn trust_state(dir: &Path, granted: Option<&str>) -> &'static str {
    if !dir.is_dir() {
        return "unavailable";
    }
    if let Err(error) = dir.join(".git").symlink_metadata() {
        return if error.kind() == std::io::ErrorKind::NotFound {
            "no_git"
        } else {
            "unavailable"
        };
    }
    match identity(dir).await {
        Err(_) => "unavailable",
        Ok(key) => match granted {
            None => "pending",
            Some(saved) if key == saved => "trusted",
            Some(_) => "changed",
        },
    }
}

pub async fn configure(
    pool: &SqlitePool,
    project: Uuid,
    enabled: Option<bool>,
    grant: bool,
    revoke: bool,
    mut expected: Vec<Uuid>,
    port: u16,
) -> Result<()> {
    let repos:Vec<(Uuid,String)>=sqlx::query_as("SELECT r.id,r.path FROM repos r JOIN project_repos p ON r.id=p.repo_id WHERE p.project_id=? ORDER BY r.id").bind(project).fetch_all(pool).await?;
    ensure!(!repos.is_empty(), "Missing repository");
    expected.sort();
    ensure!(
        !(grant && revoke) && expected == repos.iter().map(|(id, _)| *id).collect::<Vec<_>>(),
        "Repository selection changed"
    );
    let mut scopes = vec![];
    if grant {
        ensure!(enabled == Some(true), "Expected explicit confirmation");
        for (id, path) in &repos {
            scopes.push((*id, identity(Path::new(path)).await?));
        }
    }
    let mut tx = pool.begin().await?;
    let current:Vec<(Uuid,String)>=sqlx::query_as("SELECT r.id,r.path FROM repos r JOIN project_repos p ON r.id=p.repo_id WHERE p.project_id=? ORDER BY r.id").bind(project).fetch_all(&mut *tx).await?;
    ensure!(repos == current, "Repository selection changed");
    if revoke {
        sqlx::query("DELETE FROM hive_scope WHERE repo IN (SELECT repo_id FROM project_repos WHERE project_id=?)").bind(project).execute(&mut *tx).await?;
        ensure!(
            enabled == Some(false),
            "Revocation must disable observation"
        );
        sqlx::query("UPDATE hive_trust SET granted=0,changed=unixepoch() WHERE repo IN (SELECT repo_id FROM project_repos WHERE project_id=?)").bind(project).execute(&mut *tx).await?;
    }
    for (id, key) in scopes {
        sqlx::query("INSERT INTO hive_trust(repo,identity,granted) VALUES(?,?,1) ON CONFLICT(repo) DO UPDATE SET identity=excluded.identity,granted=1,changed=unixepoch()").bind(id).bind(key).execute(&mut *tx).await?;
        // A local grant covers future projects on this exact checkout only.
        sqlx::query("INSERT OR IGNORE INTO hive_scope(repo,sharing,model,port) VALUES(?,0,NULL,?)")
            .bind(id)
            .bind(i64::from(port))
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("INSERT INTO hive_overrides(project,observe) VALUES(?,?) ON CONFLICT(project) DO UPDATE SET observe=excluded.observe,revision=revision+1").bind(project).bind(enabled).execute(&mut *tx).await?;
    if grant {
        sqlx::query("INSERT OR IGNORE INTO hive_learning(project,enabled) VALUES(?,1)")
            .bind(project)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("INSERT INTO hive_policy_history(project,version,snapshot) SELECT project,revision,json_object('observe',observe,'confirmed',?,'revoked',?) FROM hive_overrides WHERE project=?").bind(grant).bind(revoke).bind(project).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

async fn allowed(
    pool: &SqlitePool,
    project: Uuid,
    repo: Uuid,
    dir: &Path,
    work: &Path,
) -> Result<i64> {
    let (key,version):(String,i64)=sqlx::query_as("SELECT t.identity,coalesce(o.revision,p.version) FROM hive_trust t JOIN project_repos r ON r.repo_id=t.repo JOIN hive_policy p LEFT JOIN hive_overrides o ON o.project=r.project_id LEFT JOIN hive_learning l ON l.project=r.project_id WHERE t.granted=1 AND t.repo=? AND r.project_id=? AND coalesce(o.observe,p.observe)=1 AND coalesce(l.enabled,1)=1 AND NOT EXISTS(SELECT 1 FROM verification_settings WHERE project_id=r.project_id)").bind(repo).bind(project).fetch_one(pool).await?;
    ensure!(identity(dir).await? == key, "Repository identity changed");
    let common = PathBuf::from(
        git(
            work,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )
        .await?,
    )
    .canonicalize()?;
    ensure!(common == dir.join(".git"), "Wrong worktree");
    Ok(version)
}

fn file(dir: &Path, name: &str) -> bool {
    let path = dir.join(name);
    !path.is_symlink() && path.is_file()
}
fn detect(root: &Path, changed: &str) -> Option<(PathBuf, &'static str)> {
    let relative = Path::new(changed);
    if relative
        .components()
        .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return None;
    }
    let mut dir = root.to_owned();
    for part in relative.parent()?.components() {
        dir.push(part);
        if dir.is_symlink() || dir.join(".git").exists() {
            return None;
        }
    }
    loop {
        if file(&dir, "Cargo.toml") && Check::Rust.matches(changed) {
            return Some((dir, "cargo test --offline --locked"));
        }
        if file(&dir, "pubspec.yaml") && changed.ends_with(".dart") && dir.join("test").is_dir() {
            return Some((dir, "flutter test --no-pub"));
        }
        if Check::Python.matches(changed)
            && (file(&dir, "pytest.ini")
                || file(&dir, "pyproject.toml")
                || dir.join("tests").is_dir())
        {
            return Some((dir, "python3 -m pytest -q"));
        }
        if file(&dir, "package.json") && Check::Web.matches(changed) {
            let pkg: Value =
                serde_json::from_slice(&std::fs::read(dir.join("package.json")).ok()?).ok()?;
            let pnpm = pkg["packageManager"]
                .as_str()
                .is_some_and(|m| m.starts_with("pnpm@"))
                || dir
                    .ancestors()
                    .take_while(|p| p.starts_with(root))
                    .any(|p| file(p, "pnpm-lock.yaml"));
            let scripts = &pkg["scripts"];
            if scripts["test"]
                .as_str()
                .is_some_and(|s| !s.trim().is_empty() && !s.contains("no test specified"))
            {
                return Some((dir, if pnpm { "pnpm test" } else { "npm test" }));
            }
            if scripts["check"].is_string() {
                return Some((
                    dir,
                    if pnpm {
                        "pnpm run check"
                    } else {
                        "npm run check"
                    },
                ));
            }
            return None;
        }
        if dir == root || !dir.pop() {
            return None;
        }
    }
}

// Never let an automatically discovered test add generated files to a Crew commit.
// Export the pending tree through a private index without the checkout's .git file.
async fn export_tree(work: &Path, tree: &str) -> Result<tempfile::TempDir> {
    let tmp = tempfile::tempdir()?;
    let index = tmp.path().join("index");
    let src = tmp.path().join("src");
    std::fs::create_dir(&src)?;
    git_index(work, &["read-tree", tree], Some(&index)).await?;
    let prefix = format!("--prefix={}/", src.to_str().context("Scratch path")?);
    git_index(work, &["checkout-index", "--all", &prefix], Some(&index)).await?;
    Ok(tmp)
}

pub async fn observe(pool: &SqlitePool, ctx: &ExecutionContext) -> Result<()> {
    if ctx.workspace.ephemeral || ctx.workspace.archived || ctx.workspace.kind.is_some() {
        return Ok(());
    }
    let id = ctx.execution_process.id;
    let Some(project):Option<Uuid>=sqlx::query_scalar("SELECT i.project_id FROM issues i JOIN issue_workspaces w ON i.id=w.issue_id WHERE w.workspace_id=? AND EXISTS(SELECT 1 FROM project_repos r JOIN hive_trust t ON t.repo=r.repo_id AND t.granted=1 WHERE r.project_id=i.project_id) AND NOT EXISTS(SELECT 1 FROM verification_settings WHERE project_id=i.project_id)").bind(ctx.workspace.id).fetch_optional(pool).await? else{return Ok(())};
    let config = Config::default();
    let snap = snapshot(pool, ctx, &config, true).await?;
    let root = Path::new(
        ctx.workspace
            .container_ref
            .as_deref()
            .context("workspace")?,
    )
    .canonicalize()?;
    let mut jobs = BTreeMap::new();
    let mut observed = None;
    let mut partial = false;
    for (repo_id, tree) in &snap.trees {
        let repo = ctx
            .repos
            .iter()
            .find(|r| r.id == *repo_id)
            .context("repo")?;
        let work = root.join(&repo.name);
        let base = snap
            .revision
            .iter()
            .find(|r| r.starts_with(&repo_id.to_string()))
            .and_then(|r| r.split_whitespace().nth(2))
            .context("base")?;
        let diff = git(&work, &["diff", "--name-only", "-z", base, tree, "--"]).await?;
        if diff.is_empty() {
            continue;
        }
        let Ok(version) = allowed(pool, project, *repo_id, &repo.path, &work).await else {
            partial = true;
            continue;
        };
        observed = Some(version);
        let before = jobs.len();
        for path in diff.split_terminator('\0') {
            if let Some((dir, cmd)) = detect(&work, path) {
                jobs.insert((version, *repo_id, work.clone(), dir, cmd), path.to_owned());
            }
        }
        partial |= jobs.len() == before;
    }
    let Some(mut version) = observed else {
        return Ok(());
    };
    // Current and future projects inherit only the previously authorized local scope.
    // An existing disabled row always wins. Never infer remote grants.
    sqlx::query("INSERT OR IGNORE INTO hive_learning(project,enabled) SELECT ?1,1 WHERE NOT EXISTS(SELECT 1 FROM project_repos r LEFT JOIN hive_trust t ON t.repo=r.repo_id WHERE r.project_id=?1 AND coalesce(t.granted,0)=0)").bind(project).execute(pool).await?;
    let _checking = Checking::start(id);
    let mut checks = vec![];

    static SLOT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let _permit = timeout(Duration::from_secs(config.seconds), SLOT.acquire()).await??;
    let start = std::time::Instant::now();
    for ((v, repo_id, work, dir, cmd), changed) in jobs {
        let repo = ctx.repos.iter().find(|r| r.id == repo_id).context("repo")?;
        ensure!(
            allowed(pool, project, repo_id, &repo.path, &work).await? == v
                && dir.canonicalize()? == dir,
            "Policy changed"
        );
        version = v;
        let remaining = config.seconds.saturating_sub(start.elapsed().as_secs());
        if remaining == 0 {
            anyhow::bail!("Observation deadline expired");
        }
        let (bin, args) = cmd.split_once(' ').context("command")?;
        ensure!(
            !ExecutionProcess::was_stopped(pool, id).await
                && detect(&work, &changed).is_some_and(|(path, name)| path == dir && name == cmd),
            "Command changed"
        );
        let tree = &snap
            .trees
            .iter()
            .find(|(id, _)| *id == repo_id)
            .context("Snapshot")?
            .1;
        let scratch = export_tree(&work, tree).await?;
        let src = scratch.path().join("src").canonicalize()?;
        let isolated = src.join(dir.strip_prefix(&work)?);
        ensure!(
            isolated.canonicalize()? == isolated
                && detect(&src, &changed) == Some((isolated.clone(), cmd)),
            "Snapshot changed"
        );
        ensure!(
            allowed(pool, project, repo_id, &repo.path, &work).await? == v
                && !ExecutionProcess::was_stopped(pool, id).await,
            "Policy changed"
        );
        let state = match run_command(pool, id, &isolated, bin, args, remaining, true).await {
            Ok((true, _, _)) => "passed",
            Ok((false, _, _)) => "failed",
            Err(_) => "blocked",
        };
        checks.push(json!({"repo":repo_id,"directory":dir.strip_prefix(&root)?,"command":cmd,"state":state,"source":"manifest","confirmedFailure":state=="failed"}));
    }
    ensure!(
        snapshot(pool, ctx, &config, true).await?.revision == snap.revision,
        "Changed during observation"
    );
    let report = json!({"partial":partial,"revision":snap.revision,"checks":checks,"reason":if checks.is_empty(){"No trusted test detected"}else{""}});
    sqlx::query(
        "INSERT OR IGNORE INTO hive_observations(execution,project,version,report) VALUES(?,?,?,?)",
    )
    .bind(id)
    .bind(project)
    .bind(version)
    .bind(report.to_string())
    .execute(pool)
    .await?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "requires local npm and Git"]
    async fn inherited_check_runs_in_copy_without_git_access() -> Result<()> {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        let id = Uuid::new_v4();
        for q in [
            "INSERT INTO projects(id,name,key) VALUES(?,'Verification','VER')",
            "INSERT INTO project_statuses(id,project_id,name,color) VALUES(?1,?1,'In Review','#888888')",
            "INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title) VALUES(?1,?1,1,'VER-1',?1,'Test')",
            "INSERT INTO workspaces(id,branch) VALUES(?,'demo')",
            "INSERT INTO issue_workspaces(id,issue_id,workspace_id) VALUES(?1,?1,?1)",
            "INSERT INTO sessions(id,workspace_id,created_at,updated_at) VALUES(?1,?1,datetime('now'),datetime('now'))",
            "INSERT INTO execution_processes(id,session_id,run_reason,executor_action,status,started_at,created_at,updated_at)
             VALUES(?1,?1,'codingagent','{}','running',datetime('now'),datetime('now'),datetime('now'))",
        ] {
            sqlx::query(q).bind(id).execute(&pool).await.unwrap();
        }

        let tmp = tempfile::tempdir()?;
        let root = tmp.path().canonicalize()?;
        let repo = root.join("primary");
        let checkout = root.join("demo");
        std::fs::create_dir(&repo)?;
        git(&repo, &["init", "-b", "main"]).await?;
        git(
            &repo,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.org",
                "commit",
                "--no-gpg-sign",
                "--allow-empty",
                "-m",
                "base",
            ],
        )
        .await?;
        git(&repo, &["worktree", "add", "-b", "demo", "../demo"]).await?;
        std::fs::write(
            checkout.join("package.json"),
            r#"{"scripts":{"test":"node check.js"}}"#,
        )?;
        std::fs::write(
            checkout.join("check.js"),
            "const fs=require('fs'); if(fs.existsSync('.git'))process.exit(1);fs.writeFileSync('generated','ok')",
        )?;
        sqlx::query("UPDATE workspaces SET container_ref=?")
            .bind(root.to_str())
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO repos(id,path,name,display_name) VALUES(?,?,'demo','demo')")
            .bind(id)
            .bind(repo.to_str())
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO workspace_repos(id,workspace_id,repo_id,target_branch) VALUES(?1,?1,?1,'main')").bind(id).execute(&pool).await?;
        super::super::scope::authorize(
            &pool,
            vec![(id, repo.to_string_lossy().into_owned())],
            false,
            None,
            1234,
        )
        .await?;
        sqlx::query("INSERT INTO project_repos(id,project_id,repo_id) VALUES(?1,?1,?1)")
            .bind(id)
            .execute(&pool)
            .await?;
        super::super::scope::reconcile(&pool).await?;
        let ctx = ExecutionProcess::load_context(&pool, id).await?;
        observe(&pool, &ctx).await?;
        let report: String =
            sqlx::query_scalar("SELECT report FROM hive_observations WHERE execution=?")
                .bind(id)
                .fetch_one(&pool)
                .await?;
        let report: Value = serde_json::from_str(&report)?;
        assert_eq!(report["checks"][0]["command"], "npm test");
        assert_eq!(report["checks"][0]["state"], "passed");
        assert!(!checkout.join("generated").exists());
        sqlx::query("UPDATE execution_processes SET status='completed' WHERE id=?")
            .bind(id)
            .execute(&pool)
            .await?;
        sqlx::query("UPDATE hive_learning SET sharing=1")
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO hive_receipts(execution,request,model,port) VALUES(?1,'first','demo',1234),(?1,'next','demo',1234)").bind(id).execute(&pool).await?;
        db::models::hivemind::backfill(&pool).await?;
        db::models::hivemind::observe(&pool, id).await?;
        let stored: (String, i64, String) =
            sqlx::query_as("SELECT verdict,revision,check_kind FROM hive_runs WHERE execution=?")
                .bind(id)
                .fetch_one(&pool)
                .await?;
        assert_eq!(stored, ("pass".into(), 1, "npm test".into()));
        assert_eq!(sqlx::query_scalar::<_,i64>("SELECT count(*) FROM hive_pending_feedback WHERE role='crew' AND verdict='pass' AND revision=1").fetch_one(&pool).await?,1);
        assert!(db::models::hivemind::record(&pool, id, 1, "npm test", "unknown", "owner").await?);
        db::models::hivemind::backfill(&pool).await?;
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT verdict FROM hive_runs WHERE execution=?")
                .bind(id)
                .fetch_one(&pool)
                .await?,
            "unknown"
        );
        assert!(
            git(&checkout, &["diff", "--cached", "--name-only"])
                .await?
                .is_empty()
        );
        Ok(())
    }
    #[tokio::test]
    async fn trust_tracks_git_identity() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().canonicalize()?;
        assert_eq!(
            trust_state(&root.join("missing"), None).await,
            "unavailable"
        );
        assert_eq!(trust_state(&root, None).await, "no_git");
        git(&root, &["init", "-q"]).await?;
        assert_eq!(trust_state(&root, None).await, "pending");
        let saved = identity(&root).await?;
        assert_eq!(trust_state(&root, Some(&saved)).await, "trusted");
        git(&root, &["remote", "add", "origin", "file:///new"]).await?;
        assert_eq!(trust_state(&root, Some(&saved)).await, "changed");
        Ok(())
    }
    #[tokio::test]
    async fn isolated_pending_tree() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let path = tmp.path();
        git(path, &["init", "-q"]).await?;
        std::fs::write(path.join("demo"), "original")?;
        git(path, &["add", "demo"]).await?;
        std::fs::write(path.join("demo"), "new")?;
        let tree = pending_tree(path).await?;
        let copy = export_tree(path, &tree).await?;
        let test = copy.path().join("src/demo");
        assert_eq!(std::fs::read_to_string(&test)?, "new");
        std::fs::write(test, "generated")?;
        assert_eq!(std::fs::read_to_string(path.join("demo"))?, "new");
        assert_eq!(git(path, &["show", ":demo"]).await?, "original");
        Ok(())
    }
    #[test]
    fn nearest_manifest_and_boundaries() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let child = root.join("ui");
        std::fs::create_dir_all(&child).unwrap();
        std::fs::write(
            child.join("package.json"),
            r#"{"scripts":{"test":"vitest"}}"#,
        )
        .unwrap();
        assert_eq!(detect(&root, "ui/main.ts").unwrap().1, "npm test");
        assert!(detect(&root, "../main.ts").is_none());
        std::fs::write(root.join("pnpm-lock.yaml"), "").unwrap();
        assert_eq!(detect(&root, "ui/main.ts").unwrap().1, "pnpm test");
        std::fs::write(child.join("Cargo.toml"), "").unwrap();
        assert_eq!(
            detect(&root, "ui/lib.rs").unwrap().1,
            "cargo test --offline --locked"
        );
        std::fs::create_dir(child.join(".git")).unwrap();
        assert!(detect(&root, "ui/lib.rs").is_none());
        std::fs::remove_dir_all(root).unwrap();
    }
}
