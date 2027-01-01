//! Correlate an orphan with one terminal command in one completed execution.
//! A PID, working directory or elapsed time alone never grants permission.
use anyhow::{Context, Result, ensure};
use db::models::workspace::Workspace;
use sqlx::SqlitePool;
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, BufReader},
    time::sleep,
};
use utils::orphan::{Group, Table};
use uuid::Uuid;

#[derive(Clone, PartialEq, Eq)]
pub struct Verified {
    pub group: Group,
    run: Uuid,
    workspace: Uuid,
    branch: String,
}

async fn evidence(pool: &SqlitePool, ws: &Workspace, group: &Group) -> Result<Option<Uuid>> {
    let rows = sqlx::query_as::<_, (Uuid, Uuid)>(
        "SELECT e.id, s.id
         FROM execution_processes e JOIN sessions s ON e.session_id = s.id
         WHERE s.workspace_id = ? AND e.run_reason = 'codingagent'
           AND e.status IN ('completed', 'failed', 'killed')
           AND ? BETWEEN unixepoch(e.started_at) AND unixepoch(e.completed_at)
           AND unixepoch(e.completed_at) <= unixepoch() - 5
           AND EXISTS (
               SELECT 1 FROM workspace_repos wr JOIN repos r ON r.id = wr.repo_id
               WHERE wr.workspace_id = s.workspace_id AND r.name = ?
           )
         LIMIT 2",
    )
    .bind(ws.id)
    .bind(group.leader.start)
    .bind(group.cwd.file_name().and_then(|v| v.to_str()))
    .fetch_all(pool)
    .await?;
    let [(run, session)] = rows.as_slice() else {
        return Ok(None);
    };
    let path = utils::execution_logs::process_log_file_path(*session, *run);
    if !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return Ok(None);
    }
    let log = tokio::fs::File::open(path).await?;
    let mut lines = BufReader::new(log.take(64 * 1024 * 1024)).lines();
    while let Some(line) = lines.next_line().await? {
        if !line.contains("commandExecution") || !line.contains("item/started") {
            continue;
        }
        if let Ok(utils::log_msg::LogMsg::Stdout(text)) = serde_json::from_str(&line)
            && let Ok(event) = serde_json::from_str(&text)
            && group.recorded(&event)
        {
            return Ok(Some(*run));
        }
    }
    Ok(None)
}

async fn idle(pool: &SqlitePool, ws: &Workspace) -> Result<bool> {
    Ok(sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(
            SELECT 1 FROM workspaces w
            WHERE w.id = ? AND w.container_ref = ? AND w.branch = ?
              AND w.pinned = 0 AND w.kind IS NULL
              AND NOT EXISTS (
                  SELECT 1 FROM execution_processes e JOIN sessions s ON s.id = e.session_id
                  WHERE s.workspace_id = w.id AND e.status = 'running'
              )
        )",
    )
    .bind(ws.id)
    .bind(&ws.container_ref)
    .bind(&ws.branch)
    .fetch_one(pool)
    .await?)
}

fn root(ws: &Workspace) -> Result<PathBuf> {
    let root = Path::new(ws.container_ref.as_deref().context("No worktree")?);
    ensure!(
        root.is_absolute() && root.symlink_metadata()?.is_dir(),
        "Not a worktree"
    );
    Ok(root.canonicalize()?)
}

pub async fn verify(
    pool: &SqlitePool,
    ws: &Workspace,
    table: &Table,
    pid: i32,
) -> Result<Option<Verified>> {
    let Some(p) = table.get(pid) else {
        return Ok(None);
    };
    let Some(group) = Group::inspect(table, p, &root(ws)?).await else {
        return Ok(None);
    };
    let Some(run) = evidence(pool, ws, &group).await? else {
        return Ok(None);
    };
    if !idle(pool, ws).await? {
        return Ok(None);
    }
    Ok(Some(Verified {
        group,
        run,
        workspace: ws.id,
        branch: ws.branch.clone(),
    }))
}

impl Verified {
    pub async fn stop(&self, pool: &SqlitePool, ws: &Workspace) -> Result<bool> {
        let table = Table::read().await?;
        let Some(fresh) = verify(pool, ws, &table, self.group.leader.pid).await? else {
            return Ok(false);
        };
        if fresh != *self {
            return Ok(false);
        }
        self.group.terminate().await
    }
}

// Only abandoned polling of this execution's disposable logs is automatic.
// User terminals, detached services and ambiguous commands require separate action.
async fn sweep(pool: &SqlitePool, run: Uuid) -> Result<()> {
    let row = sqlx::query_as::<_, (Uuid, i64, i64)>(
        "SELECT s.workspace_id, unixepoch(e.started_at), unixepoch(e.completed_at)
         FROM execution_processes e JOIN sessions s ON e.session_id = s.id
         WHERE e.id = ? AND e.run_reason = 'codingagent'
           AND e.status IN ('completed', 'failed', 'killed') AND e.completed_at IS NOT NULL",
    )
    .bind(run)
    .fetch_optional(pool)
    .await?;
    let Some((id, start, end)) = row else {
        return Ok(());
    };
    let Some(ws) = Workspace::find_by_id(pool, id).await? else {
        return Ok(());
    };
    if !idle(pool, &ws).await?
        || utils::path::get_hivekanban_home_dir()
            .join("crew-tmp")
            .join(run.to_string())
            .try_exists()?
    {
        return Ok(());
    }
    let table = Table::read().await?;
    for p in table.candidates().filter(|p| {
        (start..=end).contains(&p.start) && matches!(p.name.as_str(), "zsh" | "sh" | "bash")
    }) {
        if let Some(v) = verify(pool, &ws, &table, p.pid).await?
            && v.run == run
            && v.group.scratch_wait()
            && v.stop(pool, &ws).await?
        {
            tracing::info!(%run,pid=p.pid,"Stopped orphaned QA log wait");
        }
    }
    Ok(())
}

pub fn after_exit(pool: &SqlitePool, run: Uuid) {
    let pool = pool.clone();
    tokio::spawn(async move {
        sleep(Duration::from_secs(6)).await;
        if let Err(err) = sweep(&pool, run).await {
            tracing::debug!(%err,%run,"Skipped orphan cleanup");
        }
    });
}
