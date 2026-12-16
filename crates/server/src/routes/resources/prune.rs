use super::*;
use std::{fs, io, path::Path as FsPath};
pub(super) static LOCK: Mutex<()> = Mutex::const_new(());
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    revisions: BTreeMap<String, String>,
    acknowledge_docker_offline: bool,
}
fn conflict() -> ApiError {
    ApiError::Conflict("Workspace hoặc tài nguyên đã thay đổi. Hãy kiểm tra lại.".into())
}

pub(super) async fn apply(
    State(d): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
    Json(req): Json<Request>,
) -> Response {
    // Keep the journal and completion together even if the browser disconnects.
    tokio::spawn(async move {
        let _guard = LOCK.lock().await;
        let pool = &d.db().pool;
        let mounts = worktree_guard::inspect_mounts().await.ok();
        if mounts.is_none() && !req.acknowledge_docker_offline {
            return Err(conflict());
        }
        let mut current = plan(pool, id, None, mounts.as_ref()).await?;
        current
            .items
            .retain(|i| req.revisions.get(&i.path) == Some(&i.revision));
        if current.reason.is_some()
            || current.items.is_empty()
            || req.revisions.len() != current.items.len()
        {
            return Err(conflict());
        }
        let bytes = execute(pool, current, false, req.acknowledge_docker_offline).await?;
        ok(json!({"bytes":bytes}))
    })
    .await
    .map_err(std::io::Error::other)?
}

pub(super) async fn sweep(pool: &SqlitePool) -> Result<(), ApiError> {
    expire_scratch(pool).await?;
    let settings = policies(pool).await?;
    if !settings.values().any(|p| p.done || p.cancelled) {
        return Ok(());
    }
    let rows = sqlx::query_as::<_, Row>(ROWS)
        .bind(None::<Uuid>)
        .fetch_all(pool)
        .await?;
    let Ok(mounts) = worktree_guard::inspect_mounts().await else {
        return Ok(());
    };
    for row in rows {
        let Some(project) = row.project else { continue };
        let scope = project.to_string();
        let policy = settings.get(&scope).unwrap_or(&settings["global"]);
        if !policy.allows(&row) {
            continue;
        }
        let attributed = sqlx::query_scalar::<_, i64>(
            "SELECT 1 FROM crew_resource_runs r JOIN execution_processes e ON e.id=r.execution
             JOIN sessions s ON s.id=e.session_id
             WHERE s.workspace_id=? AND r.created_paths!='{}' LIMIT 1",
        )
        .bind(row.id)
        .fetch_optional(pool)
        .await?;
        if attributed.is_none() {
            continue;
        }
        let Ok(_guard) = LOCK.try_lock() else {
            continue;
        };
        if policies(pool).await? != settings {
            break;
        }
        let cutoff =
            (chrono::Utc::now().timestamp() as u64).saturating_sub(policy.days as u64 * 86400);
        match plan(pool, row.id, Some(cutoff), Some(&mounts)).await {
            Ok(p) if p.row == row && p.reason.is_none() && !p.items.is_empty() => {
                if let Err(e) = execute(pool, p, true, false).await {
                    tracing::warn!(?e,workspace=%row.id,"Crew cache retained")
                }
            }
            Err(e) => tracing::warn!(?e,workspace=%row.id,"Cannot inspect Crew caches"),
            _ => (),
        }
    }
    Ok(())
}

fn stage(root: &FsPath, item: &disk::Cache) -> io::Result<PathBuf> {
    let path = root.join(&item.path);
    if path.canonicalize()? != root.canonicalize()?.join(&item.path) || !path.starts_with(root) {
        return Err(io::Error::other("unexpected path"));
    }
    // The staging directory must survive errors/crashes. Never let a Drop impl remove its contents.
    let dir = tempfile::Builder::new()
        .prefix(".crew-recovery-")
        .tempdir_in(root)?
        .keep();
    let target = dir.join("data");
    if item.path.ends_with("/target/debug") {
        let parts = utils::crew_resources::cargo_parts(&path)?;
        fs::create_dir(&target)?;
        let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
        for part in parts {
            let dest = target.join(part.file_name().unwrap());
            if let Err(err) = fs::rename(&part, &dest) {
                for (old, new) in moved {
                    if matches!(old.symlink_metadata(),Err(e) if e.kind()==io::ErrorKind::NotFound)
                    {
                        let _ = fs::rename(new, old);
                    }
                }
                return Err(err);
            }
            moved.push((part, dest));
        }
    } else if let Err(e) = fs::rename(path, &target) {
        let _ = fs::remove_dir(dir);
        return Err(e);
    }
    Ok(target)
}

fn discard(target: &FsPath, item: &disk::Cache) -> io::Result<()> {
    let (bytes, revision, _) = disk::fingerprint(target, &item.path)?;
    if revision != item.revision || bytes != item.bytes {
        return Err(io::Error::other("inventory changed"));
    }
    if item.path.ends_with("/target/debug") {
        for p in utils::crew_resources::cargo_parts(target)? {
            fs::remove_dir_all(p)?
        }
        fs::remove_dir(target)?;
    } else {
        fs::remove_dir_all(target)?;
    }
    let _ = fs::remove_dir(target.parent().unwrap());
    Ok(())
}

async fn execute(
    pool: &SqlitePool,
    plan: Plan,
    automatic: bool,
    offline: bool,
) -> Result<u64, ApiError> {
    let row = plan.row;
    let root = row.path().ok_or_else(conflict)?;
    if row.reason().is_some() || plan.reason.is_some() {
        return Err(conflict());
    }
    match worktree_guard::inspect_mounts().await {
        Ok(snapshot) => snapshot
            .check(&root.canonicalize()?)
            .map_err(|_| conflict())?,
        Err(_) if !automatic && offline => (),
        _ => return Err(conflict()),
    }
    if !worktree_guard::process_ids(&root)
        .await
        .map_err(|_| conflict())?
        .is_empty()
    {
        return Err(conflict());
    }
    let mut total = 0;
    for item in plan.items {
        if automatic && item.execution.is_none() {
            return Err(conflict());
        }
        // Serialize the final eligibility check and directory detach with execution
        // registration. No recursive I/O or subprocess while holding the SQLite writer.
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
        let now = sqlx::query_as::<_, Row>(ROWS)
            .bind(row.id)
            .fetch_one(&mut *tx)
            .await?;
        if now != row || now.reason().is_some() {
            return Err(conflict());
        }
        let target = stage(&root, &item)?;
        let recovery = target
            .parent()
            .unwrap()
            .file_name()
            .unwrap()
            .to_string_lossy();
        let journal = sqlx::query(
            "INSERT INTO crew_resource_history(workspace,execution,resource,bytes,outcome,automatic)
             VALUES(?,?,?,0,?,?)",
        )
        .bind(row.id)
        .bind(item.execution)
        .bind(&item.path)
        .bind(format!("Kiểm tra {recovery}/data"))
        .bind(automatic)
        .execute(&mut *tx)
        .await?
        .last_insert_rowid();
        tx.commit().await?;
        let bytes = item.bytes;
        let removed = tokio::task::spawn_blocking(move || discard(&target, &item))
            .await
            .map_err(std::io::Error::other)?;
        if let Err(e) = removed {
            tracing::warn!(%e,journal,"Cache retained in recovery directory");
            return Err(conflict());
        }
        sqlx::query("UPDATE crew_resource_history SET bytes=?,outcome='ok' WHERE id=?")
            .bind(bytes as i64)
            .bind(journal)
            .execute(pool)
            .await?;
        total += bytes;
        *USAGE.lock().await = None;
    }
    Ok(total)
}

async fn expire_scratch(pool: &SqlitePool) -> Result<(), ApiError> {
    let leases = sqlx::query_as::<_, (Uuid, Uuid, String, String)>(
        "SELECT execution,workspace,kind,identity FROM crew_resource_leases
         WHERE expires<=unixepoch() AND NOT EXISTS(
            SELECT 1 FROM execution_processes e WHERE e.id=execution AND e.status='running'
         )",
    )
    .fetch_all(pool)
    .await?;
    if leases.is_empty() {
        return Ok(());
    }
    let base = services::services::crew_resources::retained_root();
    let Ok(mounts) = worktree_guard::inspect_mounts().await else {
        return Ok(());
    };
    for (id, workspace, kind, identity) in leases {
        if !matches!(kind.as_str(), "chrome" | "logs") {
            continue;
        }
        let parent = base.join(id.to_string());
        let path = parent.join(&kind);
        if !disk::managed(&base, &parent)
            || !path
                .symlink_metadata()
                .is_ok_and(|m| m.is_dir() && utils::crew_resources::identity(&m) == identity)
            || worktree_guard::check_with_mounts(&path, &mounts)
                .await
                .is_err()
        {
            continue;
        }
        let bytes = tokio::task::spawn_blocking(move || -> io::Result<u64> {
            let meta = path.symlink_metadata()?;
            if !meta.is_dir() || utils::crew_resources::identity(&meta) != identity {
                return Err(io::Error::other("lease changed"));
            }
            let measured = disk::usage(&path);
            if measured.incomplete {
                return Err(io::Error::other("incomplete scratch inventory"));
            }
            let size = measured.bytes;
            fs::remove_dir_all(path)?;
            let _ = fs::remove_dir(parent);
            Ok(size)
        })
        .await
        .map_err(io::Error::other)??;
        let mut tx = pool.begin().await?;
        sqlx::query("DELETE FROM crew_resource_leases WHERE execution=? AND kind=?")
            .bind(id)
            .bind(&kind)
            .execute(&mut *tx)
            .await?;
        sqlx::query("INSERT INTO crew_resource_history(workspace,execution,resource,bytes,outcome,automatic) VALUES(?,?,?,?,'ok',1)")
            .bind(workspace).bind(id).bind(format!("crew-retained/{kind}")).bind(bytes as i64).execute(&mut *tx).await?;
        tx.commit().await?;
        *USAGE.lock().await = None;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn only_prunes_verified_generated_files_in_linked_worktrees() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("original");
        let root = dir.path().join("workspace");
        let repo = root.join("project");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&root).unwrap();
        let git = |at: &FsPath, args: &[&str]| {
            assert!(
                Command::new("git")
                    .current_dir(at)
                    .args(args)
                    .status()
                    .unwrap()
                    .success()
            )
        };
        git(&source, &["init", "-q", "-b", "main"]);
        fs::write(source.join(".gitignore"), "node_modules/\n__pycache__/\n").unwrap();
        fs::write(source.join("package.json"), "{}").unwrap();
        git(&source, &["add", "."]);
        git(
            &source,
            &[
                "-c",
                "user.email=qa@example.com",
                "-c",
                "user.name=QA",
                "commit",
                "-qm",
                "test",
            ],
        );
        git(
            &source,
            &["worktree", "add", "-qb", "test", repo.to_str().unwrap()],
        );
        let py = repo.join("__pycache__");
        let vite = repo.join("node_modules/.vite");
        fs::create_dir_all(&py).unwrap();
        fs::create_dir_all(&vite).unwrap();
        fs::write(vite.join("chunk.js"), "test").unwrap();
        fs::write(py.join("file.pyc"), "test").unwrap();
        fs::write(py.join("source.py"), "keep").unwrap();
        let repos = vec![("project".into(), source)];
        let scan = || disk::candidates(&root, &repos, &disk::Owners::new(), None).unwrap();
        assert_eq!(scan().len(), 1);
        assert!(
            disk::candidates(&root, &repos, &disk::Owners::new(), Some(u64::MAX))
                .unwrap()
                .is_empty()
        );
        let owners = disk::Owners::from([(
            scan()[0].path.clone(),
            (scan()[0].revision.clone(), Uuid::new_v4()),
        )]);
        assert_eq!(
            disk::candidates(&root, &repos, &owners, Some(u64::MAX))
                .unwrap()
                .len(),
            1
        );
        assert!(
            disk::candidates(&root, &repos, &owners, Some(0))
                .unwrap()
                .is_empty()
        );
        let stale = scan()[0].clone();
        fs::write(vite.join("local.db"), "keep").unwrap();
        assert!(scan().is_empty());
        fs::remove_file(vite.join("local.db")).unwrap();
        git(&repo, &["add", "-f", "node_modules/.vite/chunk.js"]);
        assert!(scan().is_empty());
        git(
            &repo,
            &["restore", "--staged", "node_modules/.vite/chunk.js"],
        );
        fs::write(vite.join("chunk.js"), "changed").unwrap();
        let item = scan()[0].clone();
        assert_ne!(item.revision, stale.revision);
        let staged = stage(&root, &item).unwrap();
        assert!(discard(&staged, &stale).is_err());
        assert!(staged.join("chunk.js").exists());
        discard(&staged, &item).unwrap();
        assert!(py.join("source.py").exists());
        assert!(repo.join("package.json").exists());
    }

    #[cfg(unix)]
    #[test]
    fn links_and_shared_files_are_never_removal_candidates() {
        let d = tempfile::tempdir().unwrap();
        let external = d.path().join("private");
        fs::write(&external, "preserve").unwrap();
        let cache = d.path().join("cache");
        fs::create_dir(&cache).unwrap();
        fs::hard_link(&external, cache.join("linked")).unwrap();
        assert!(disk::fingerprint(&cache, "cache").is_err());
        fs::rename(&external, cache.join("internal")).unwrap();
        assert_eq!(
            disk::fingerprint(&cache, "cache").unwrap().0,
            disk::usage(&cache).bytes
        );
        fs::rename(cache.join("internal"), &external).unwrap();
        fs::remove_file(cache.join("linked")).unwrap();
        std::os::unix::fs::symlink(&external, cache.join("symlink")).unwrap();
        assert!(disk::fingerprint(&cache, "cache").is_err());
        assert_eq!(disk::usage(&cache).bytes, 0);
        assert_eq!(fs::read_to_string(external).unwrap(), "preserve");
    }

    #[tokio::test]
    async fn settings_are_opt_in_and_workspace_status_wins() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE execution_processes(id BLOB,status TEXT)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!(
            "../../../../db/migrations/20261216000014_crew_resources.sql"
        ))
        .execute(&pool)
        .await
        .unwrap();
        let settings = policies(&pool).await.unwrap();
        assert!(!settings["global"].done && !settings["global"].cancelled);
        sweep(&pool).await.unwrap();
        let mut row = Row {
            id: Uuid::new_v4(),
            project: Some(Uuid::new_v4()),
            project_name: None,
            issue: Some("T-1".into()),
            status: Some("In Review".into()),
            terminal: false,
            pinned: false,
            archived: false,
            running: false,
            protected: false,
            root: None,
        };
        assert_eq!(row.reason(), Some("open"));
        row.status = Some("Done".into());
        row.running = true;
        assert_eq!(row.reason(), Some("running"));
        row.pinned = true;
        assert_eq!(row.reason(), Some("pinned"));
        row.protected = true;
        assert_eq!(row.reason(), Some("protected"));
    }
}
