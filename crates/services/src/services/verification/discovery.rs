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

pub async fn configure(
    pool: &SqlitePool,
    project: Uuid,
    enabled: Option<bool>,
    grant: bool,
    revoke: bool,
    mut expected: Vec<Uuid>,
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
            continue;
        };
        observed = Some(version);
        for path in diff.split_terminator('\0') {
            if let Some((dir, cmd)) = detect(&work, path) {
                jobs.insert((version, *repo_id, work.clone(), dir, cmd), path.to_owned());
            }
        }
    }
    let Some(mut version) = observed else {
        return Ok(());
    };
    // Current and future projects inherit only the previously authorized local scope.
    // An existing disabled row always wins. Never infer remote grants.
    sqlx::query("INSERT OR IGNORE INTO hive_learning(project,enabled) SELECT ?1,1 WHERE NOT EXISTS(SELECT 1 FROM project_repos r LEFT JOIN hive_trust t ON t.repo=r.repo_id WHERE r.project_id=?1 AND coalesce(t.granted,0)=0)").bind(project).execute(pool).await?;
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
            Ok((true, _)) => "passed",
            Ok((false, _)) => "failed",
            Err(_) => "blocked",
        };
        checks.push(json!({"repo":repo_id,"directory":dir.strip_prefix(&root)?,"command":cmd,"state":state,"source":"manifest"}));
    }
    ensure!(
        snapshot(pool, ctx, &config, true).await?.revision == snap.revision,
        "Changed during observation"
    );
    let report = json!({"revision":snap.revision,"checks":checks,"reason":if checks.is_empty(){"No trusted test detected"}else{""}});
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
