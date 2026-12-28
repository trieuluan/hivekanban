use super::{discovery::identity, *};
type Repository = (Uuid, String);

async fn repositories(pool: &SqlitePool, project: Uuid) -> Result<Vec<Repository>> {
    Ok(sqlx::query_as("SELECT r.id,r.path FROM project_repos p JOIN repos r ON p.repo_id=r.id WHERE p.project_id=? ORDER BY r.id").bind(project).fetch_all(pool).await?)
}

// Scope confirmation is tied to the displayed repository set. A batch never
// expands to projects added while the confirmation is open.
pub async fn authorize(
    pool: &SqlitePool,
    mut selection: Vec<Repository>,
    sharing: bool,
    model: Option<String>,
    port: u16,
) -> Result<()> {
    ensure!(!selection.is_empty(), "Empty scope");
    selection.sort();
    selection.dedup();
    let mut checked = vec![];
    for (repo, path) in selection {
        checked.push((repo, identity(Path::new(&path)).await?, path));
    }
    let mut tx = pool.begin().await?;
    for (repo, key, path) in checked {
        let updated=sqlx::query("INSERT INTO hive_trust(repo,identity,granted) SELECT id,?,1 FROM repos WHERE id=? AND path=? ON CONFLICT(repo) DO UPDATE SET identity=excluded.identity,granted=1,changed=unixepoch()").bind(key).bind(repo).bind(path).execute(&mut *tx).await?;
        ensure!(updated.rows_affected() == 1, "Repository changed");
        sqlx::query("INSERT INTO hive_scope(repo,sharing,model,port) VALUES(?,?,?,?) ON CONFLICT(repo) DO UPDATE SET sharing=max(sharing,excluded.sharing),model=coalesce(excluded.model,model),port=CASE WHEN excluded.model IS NULL AND excluded.sharing=0 THEN hive_scope.port ELSE excluded.port END").bind(repo).bind(sharing).bind(&model).bind(i64::from(port)).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO hive_policy_history(version,snapshot) SELECT version,json_object('repo',hex(?),'sharing',?,'model',?) FROM hive_policy").bind(repo).bind(sharing).bind(&model).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    reconcile(pool).await
}

async fn trusted(pool: &SqlitePool, project: Uuid) -> Result<Vec<Repository>> {
    let repos = repositories(pool, project).await?;
    ensure!(!repos.is_empty(), "Empty scope");
    for (repo, path) in &repos {
        let fingerprint:String=sqlx::query_scalar("SELECT identity FROM hive_trust JOIN hive_scope USING(repo) WHERE repo=? AND granted=1").bind(repo).fetch_one(pool).await?;
        ensure!(
            identity(Path::new(path)).await? == fingerprint,
            "Repository changed"
        );
    }
    Ok(repos)
}

pub async fn valid(pool: &SqlitePool, project: Uuid, grant: Uuid) -> bool {
    let inherited = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM hive_inherited WHERE project=? AND grant_id=?)",
    )
    .bind(project)
    .bind(grant)
    .fetch_one(pool)
    .await;
    match inherited {
        Ok(false) => true,
        Ok(true) => {
            if trusted(pool, project).await.is_err() {
                return false;
            }
            sqlx::query_scalar::<_,bool>(
                "SELECT EXISTS(SELECT 1 FROM hive_auto a WHERE a.project=? AND a.grant_id=?
                 AND NOT EXISTS(SELECT 1 FROM project_repos r LEFT JOIN hive_scope s ON s.repo=r.repo_id
                 WHERE r.project_id=a.project AND (s.model IS NOT a.model OR s.port IS NOT a.port)))"
            ).bind(project).bind(grant).fetch_one(pool).await.unwrap_or(false)
        }
        Err(_) => false,
    }
}

pub async fn can_share(pool: &SqlitePool, project: Uuid, port: u16) -> bool {
    match sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM hive_inherited WHERE project=? AND shared=1)").bind(project).fetch_one(pool).await {
        Ok(false)=>true,
        Err(_)=>false,
        Ok(true)=> trusted(pool,project).await.is_ok() && sqlx::query_scalar::<_,bool>(
            "SELECT NOT EXISTS(SELECT 1 FROM project_repos r LEFT JOIN hive_scope s ON s.repo=r.repo_id
             WHERE r.project_id=? AND (s.sharing IS NOT 1 OR s.port IS NOT ?))"
        ).bind(project).bind(i64::from(port)).fetch_one(pool).await.unwrap_or(false),
    }
}

pub async fn reconcile(pool: &SqlitePool) -> Result<()> {
    let projects:Vec<Uuid>=sqlx::query_scalar("SELECT project FROM hive_inherited WHERE revoked=0 OR shared=1 UNION SELECT project_id FROM project_repos JOIN hive_scope ON repo_id=repo").fetch_all(pool).await?;
    for project in projects {
        let Ok(repos) = trusted(pool, project).await else {
            let mut tx = pool.begin().await?;
            sqlx::query("DELETE FROM hive_auto WHERE project=? AND grant_id IN (SELECT grant_id FROM hive_inherited WHERE project=?)").bind(project).bind(project).execute(&mut *tx).await?;
            sqlx::query("UPDATE hive_learning SET sharing=0 WHERE project=? AND EXISTS(SELECT 1 FROM hive_inherited WHERE project=? AND shared=1)").bind(project).bind(project).execute(&mut *tx).await?;
            tx.commit().await?;
            continue;
        };
        let mut tx = pool.begin().await?;
        let current:Vec<Repository>=sqlx::query_as("SELECT r.id,r.path FROM project_repos p JOIN repos r ON p.repo_id=r.id WHERE p.project_id=? ORDER BY r.id").bind(project).fetch_all(&mut *tx).await?;
        if current != repos {
            continue;
        }
        let rows:Vec<(bool,Option<String>,i64)>=sqlx::query_as("SELECT s.sharing,s.model,s.port FROM hive_scope s JOIN project_repos p ON s.repo=p.repo_id JOIN hive_trust t ON t.repo=s.repo WHERE p.project_id=? AND t.granted=1").bind(project).fetch_all(&mut *tx).await?;
        if rows.len() != repos.len() {
            continue;
        }
        let shared = rows.iter().all(|r| r.0);
        let inserted = sqlx::query(
            "INSERT OR IGNORE INTO hive_learning(project,enabled,sharing) VALUES(?,1,?)",
        )
        .bind(project)
        .bind(shared)
        .execute(&mut *tx)
        .await?
        .rows_affected()
            > 0;
        let grant = Uuid::new_v4();
        let (_, model, port) = &rows[0];
        if model.is_some() && rows.iter().all(|r| r.1 == *model && r.2 == *port) {
            sqlx::query("INSERT OR IGNORE INTO hive_auto(project,grant_id,route,model,port) SELECT project,?,'hiverouter',?,? FROM hive_learning WHERE project=? AND enabled=1 AND NOT EXISTS(SELECT 1 FROM hive_inherited h WHERE h.project=hive_learning.project AND h.revoked=1)").bind(grant).bind(model).bind(port).bind(project).execute(&mut *tx).await?;
        }
        sqlx::query("INSERT INTO hive_inherited(project,shared,grant_id) VALUES(?1,?2,(SELECT grant_id FROM hive_auto WHERE project=?1 AND grant_id=?3)) ON CONFLICT(project) DO UPDATE SET grant_id=excluded.grant_id WHERE excluded.grant_id IS NOT NULL").bind(project).bind(inserted&&shared).bind(grant).execute(&mut *tx).await?;
        tx.commit().await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn inheritance_and_revocation() -> Result<()> {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await?;
        sqlx::migrate!("../db/migrations").run(&pool).await?;
        let tmp = tempfile::tempdir()?;
        let path = tmp.path().canonicalize()?;
        git(&path, &["init", "-q"]).await?;
        let repo = Uuid::new_v4();
        sqlx::query("INSERT INTO repos(id,path,name,display_name) VALUES(?,?,'sample','sample')")
            .bind(repo)
            .bind(path.to_str())
            .execute(&pool)
            .await?;
        for n in 0..7 {
            let project = Uuid::new_v4();
            sqlx::query("INSERT INTO projects(id,key,name) VALUES(?,?,?)")
                .bind(project)
                .bind(format!("P{n}"))
                .bind(format!("P{n}"))
                .execute(&pool)
                .await?;
            sqlx::query("INSERT INTO project_repos(id,project_id,repo_id) VALUES(?,?,?)")
                .bind(Uuid::new_v4())
                .bind(project)
                .bind(repo)
                .execute(&pool)
                .await?;
            if n == 0 {
                authorize(
                    &pool,
                    vec![(repo, path.to_string_lossy().into_owned())],
                    true,
                    Some("auto/fixture".into()),
                    1234,
                )
                .await?;
            }
            if n == 1 {
                sqlx::query("INSERT INTO hive_learning(project,enabled) VALUES(?,0)")
                    .bind(project)
                    .execute(&pool)
                    .await?;
            }
        }
        reconcile(&pool).await?;
        reconcile(&pool).await?;
        let count = || {
            sqlx::query_scalar::<_, i64>("SELECT COUNT(DISTINCT grant_id) FROM hive_auto")
                .fetch_one(&pool)
        };
        assert_eq!(count().await?, 6);
        let (project, grant, port): (Uuid, Uuid, i64) =
            sqlx::query_as("SELECT project,grant_id,port FROM hive_auto LIMIT 1")
                .fetch_one(&pool)
                .await?;
        assert!(valid(&pool, project, grant).await);
        sqlx::query("UPDATE hive_scope SET port=port+1")
            .execute(&pool)
            .await?;
        assert!(!valid(&pool, project, grant).await);
        sqlx::query("UPDATE hive_scope SET port=?")
            .bind(port)
            .execute(&pool)
            .await?;
        assert!(valid(&pool, project, grant).await);
        sqlx::query("DELETE FROM hive_auto WHERE project=(SELECT project FROM hive_auto LIMIT 1)")
            .execute(&pool)
            .await?;
        reconcile(&pool).await?;
        assert_eq!(count().await?, 5);
        git(&path, &["remote", "add", "origin", "file:///other"]).await?;
        reconcile(&pool).await?;
        assert_eq!(count().await?, 0);
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT SUM(sharing) FROM hive_learning")
                .fetch_one(&pool)
                .await?,
            0
        );
        assert!(
            !sqlx::query_scalar::<_, bool>("SELECT auto_confirm_owner_git_push FROM repos")
                .fetch_one(&pool)
                .await?
        );
        Ok(())
    }
}
