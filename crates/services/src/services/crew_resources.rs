//! Take a lightweight directory census, without reading file bodies or holding a DB connection.
use sqlx::SqlitePool;
use std::path::PathBuf;
use utils::crew_resources::{Roots, roots};
use uuid::Uuid;

async fn census(pool: &SqlitePool, id: Uuid, end: bool) -> anyhow::Result<()> {
    let before = if end {
        let Some(raw) = sqlx::query_scalar::<_, String>(
            "SELECT before_paths FROM crew_resource_runs WHERE execution=? AND created_paths IS NULL",
        )
        .bind(id)
        .fetch_optional(pool)
        .await? else { return Ok(()) };
        serde_json::from_str::<Roots>(&raw)?
    } else {
        Roots::new()
    };
    let dirs=sqlx::query_as::<_,(String,String)>("SELECT w.container_ref,r.name
        FROM execution_processes e JOIN sessions s ON s.id=e.session_id
        JOIN workspaces w ON w.id=s.workspace_id
        JOIN workspace_repos wr ON wr.workspace_id=w.id JOIN repos r ON r.id=wr.repo_id
        WHERE e.id=? AND w.kind IS NULL AND w.container_ref IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM execution_processes other JOIN sessions os ON os.id=other.session_id
        WHERE os.workspace_id=w.id AND other.id!=e.id
        AND (other.status='running' OR other.completed_at >= e.started_at))").bind(id).fetch_all(pool).await?;
    if dirs.is_empty() {
        return Ok(());
    }
    let found = tokio::task::spawn_blocking(move || -> std::io::Result<Roots> {
        let mut paths = Roots::new();
        for (base, name) in dirs {
            let repo = PathBuf::from(&base).join(&name);
            if repo.parent() != Some(std::path::Path::new(&base))
                || !repo.symlink_metadata()?.is_dir()
                || !repo.join(".git").symlink_metadata()?.is_file()
            {
                continue;
            }
            let found = if end {
                roots(&repo)?
            } else {
                utils::crew_resources::baseline(&repo)?
            };
            for (key, identity) in found {
                let k = format!("{name}/{key}");
                if !before.contains_key(&k) {
                    if end {
                        if let Ok((_, revision, _)) =
                            utils::crew_resources::fingerprint(&repo.join(&key), &key)
                        {
                            paths.insert(k, revision);
                        }
                    } else {
                        paths.insert(k, identity);
                    }
                }
            }
        }
        Ok(paths)
    })
    .await??;
    let sql = if end {
        "UPDATE crew_resource_runs SET created_paths=? WHERE execution=? AND created_paths IS NULL"
    } else {
        "INSERT OR IGNORE INTO crew_resource_runs(before_paths,execution) VALUES(?,?)"
    };
    sqlx::query(sql)
        .bind(serde_json::to_string(&found)?)
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}
pub async fn record(pool: &SqlitePool, id: Uuid, end: bool) {
    if let Err(err) = census(pool, id, end).await {
        tracing::debug!(%id,%err,"Crew cache attribution unavailable");
    }
}

pub fn retained_root() -> PathBuf {
    utils::path::get_hivekanban_home_dir().join("crew-retained")
}

// Retention is explicitly opt-in and covers scratch only. Never move the
// shared Workbench profile or the JSONL streams used to replay chat history.
pub async fn retain_scratch(pool: &SqlitePool, id: Uuid) -> anyhow::Result<()> {
    let Some((workspace,raw))=sqlx::query_as::<_,(Uuid,String)>(
        "SELECT s.workspace_id,p.settings FROM execution_processes e JOIN sessions s ON s.id=e.session_id
         LEFT JOIN issue_workspaces iw ON iw.workspace_id=s.workspace_id
         LEFT JOIN issues i ON i.id=iw.issue_id JOIN crew_resource_policy p
         ON p.scope='global' OR replace(p.scope,'-','')=lower(hex(i.project_id))
         WHERE e.id=? ORDER BY (p.scope='global') LIMIT 1")
        .bind(id).fetch_optional(pool).await? else{return Ok(())};
    let policy: serde_json::Value = serde_json::from_str(&raw)?;
    let source = utils::path::get_hivekanban_home_dir()
        .join("crew-tmp")
        .join(id.to_string());
    if !source.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Ok(());
    }
    for (kind, field) in [("logs", "log_days"), ("chrome", "browser_days")] {
        let Some(days) = policy[field].as_i64().filter(|v| (1..=365).contains(v)) else {
            continue;
        };
        let path = source.join(kind);
        let Ok(meta) = path.symlink_metadata() else {
            continue;
        };
        if !meta.is_dir() {
            continue;
        }
        let parent = retained_root().join(id.to_string());
        let mut builder = tokio::fs::DirBuilder::new();
        #[cfg(unix)]
        builder.mode(0o700);
        builder.recursive(true).create(&parent).await?;
        if !retained_root().symlink_metadata()?.is_dir() || !parent.symlink_metadata()?.is_dir() {
            continue;
        }
        let dest = parent.join(kind);
        if dest.symlink_metadata().is_ok() {
            continue;
        }
        sqlx::query(
            "INSERT OR IGNORE INTO crew_resource_leases(execution,workspace,kind,identity,expires)
          VALUES(?,?,?,?,unixepoch()+?)",
        )
        .bind(id)
        .bind(workspace)
        .bind(kind)
        .bind(utils::crew_resources::identity(&meta))
        .bind(days * 86400)
        .execute(pool)
        .await?;
        tokio::fs::rename(path, dest).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[tokio::test]
    async fn only_new_caches_are_attributed_even_when_manifest_appears_late() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql("CREATE TABLE execution_processes(id BLOB PRIMARY KEY, session_id, status, started_at, completed_at);
            CREATE TABLE sessions(id, workspace_id);
            CREATE TABLE workspaces(id, kind, container_ref);
            CREATE TABLE workspace_repos(workspace_id, repo_id);
            CREATE TABLE repos(id, name);
            INSERT INTO sessions VALUES (1,1);
            INSERT INTO workspace_repos VALUES (1,1);
            INSERT INTO repos VALUES (1,'repo');").execute(&pool).await.unwrap();
        sqlx::raw_sql(include_str!(
            "../../../db/migrations/20261216000014_crew_resources.sql"
        ))
        .execute(&pool)
        .await
        .unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("repo");
        fs::create_dir_all(repo.join(".next/cache")).unwrap();
        fs::write(repo.join(".git"), "").unwrap();
        fs::write(repo.join(".next/cache/old.js"), "old").unwrap();
        let id = Uuid::new_v4();
        sqlx::query("INSERT INTO workspaces VALUES (1,NULL,?)")
            .bind(tmp.path().to_str().unwrap())
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO execution_processes VALUES (?,1,'running',1,NULL)")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        census(&pool, id, false).await.unwrap();
        fs::write(repo.join("package.json"), "{}").unwrap();
        fs::create_dir_all(repo.join("node_modules/.vite")).unwrap();
        fs::write(repo.join("node_modules/.vite/new.js"), "new").unwrap();
        census(&pool, id, true).await.unwrap();
        let json: String = sqlx::query_scalar("SELECT created_paths FROM crew_resource_runs")
            .fetch_one(&pool)
            .await
            .unwrap();
        let paths: Roots = serde_json::from_str(&json).unwrap();
        assert_eq!(paths.len(), 1);
        assert!(paths.contains_key("repo/node_modules/.vite"));
    }
}
