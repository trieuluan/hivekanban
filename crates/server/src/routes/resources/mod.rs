//! Inventory and cache-only reclamation. Workspace deletion remains a separate API.
mod disk;
mod mcp;
mod prune;
use crate::{DeploymentImpl, error::ApiError};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::{get, post},
};
use deployment::Deployment;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use services::services::project_config;
use sqlx::SqlitePool;
use std::{
    collections::BTreeMap,
    path::PathBuf,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;
use utils::{response::ApiResponse, worktree_guard};
use uuid::Uuid;
use workspace_manager::WorkspaceManager;

type Response = Result<Json<ApiResponse<Value>>, ApiError>;
fn ok(v: Value) -> Response {
    Ok(Json(ApiResponse::success(v)))
}
pub fn router() -> Router<DeploymentImpl> {
    Router::new()
        .route("/operations/resources", get(inventory))
        .route("/operations/resources/mcp", get(mcp::inventory))
        .route("/operations/resources/mcp/stop", post(mcp::stop))
        .route("/operations/resources/estimate", get(estimate))
        .route("/operations/resources/settings", post(save))
        .route("/operations/resources/{id}/preview", get(preview))
        .route("/operations/resources/{id}/prune", post(prune::apply))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, sqlx::FromRow)]
struct Row {
    id: Uuid,
    project: Option<Uuid>,
    project_name: Option<String>,
    issue: Option<String>,
    status: Option<String>,
    terminal: bool,
    pinned: bool,
    archived: bool,
    running: bool,
    protected: bool,
    #[serde(skip)]
    root: Option<String>,
}
const ROWS: &str = "
    SELECT w.id, w.container_ref root, i.simple_id issue, i.project_id project,
           p.name project_name, ps.name status, coalesce(ps.is_terminal,0) terminal,
           w.pinned, w.archived,
           (w.kind IS NOT NULL
            OR (SELECT count(*) FROM issue_workspaces l WHERE l.workspace_id=w.id)<>1
            OR EXISTS(SELECT 1 FROM workspaces x
                      WHERE x.container_ref=w.container_ref AND x.id<>w.id)) protected,
           EXISTS(SELECT 1 FROM sessions s JOIN execution_processes e ON e.session_id=s.id
                  WHERE s.workspace_id=w.id AND e.status='running') running
    FROM workspaces w
    LEFT JOIN issue_workspaces iw ON iw.workspace_id=w.id
    LEFT JOIN issues i ON i.id=iw.issue_id
    LEFT JOIN projects p ON p.id=i.project_id
    LEFT JOIN project_statuses ps ON ps.id=i.status_id
    WHERE (?1 IS NULL OR w.id=?1)";
impl Row {
    fn path(&self) -> Option<PathBuf> {
        let p = PathBuf::from(self.root.as_ref()?);
        disk::managed(&WorkspaceManager::get_workspace_base_dir(), &p).then_some(p)
    }
    fn reason(&self) -> Option<&'static str> {
        if self.protected || self.project.is_none() {
            Some("protected")
        } else if self.pinned {
            Some("pinned")
        } else if self.running {
            Some("running")
        } else if !self
            .status
            .as_deref()
            .is_some_and(|s| project_config::is_finished_status(s, self.terminal))
        {
            Some("open")
        } else if self.path().is_none() {
            Some("missing")
        } else {
            None
        }
    }
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Policy {
    done: bool,
    cancelled: bool,
    days: u16,
    warn_gib: u16,
    #[serde(default)]
    log_days: u16,
    #[serde(default)]
    browser_days: u16,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            done: false,
            cancelled: false,
            days: 7,
            warn_gib: 20,
            log_days: 0,
            browser_days: 0,
        }
    }
}
impl Policy {
    fn allows(&self, row: &Row) -> bool {
        row.reason().is_none()
            && if project_config::is_cancelled_status_name(
                row.status.as_deref().unwrap_or_default(),
            ) {
                self.cancelled
            } else {
                self.done
                    && project_config::is_done_status_name(
                        row.status.as_deref().unwrap_or_default(),
                    )
            }
    }
}
#[derive(Deserialize)]
struct Settings {
    project: Option<Uuid>,
    policy: Option<Policy>,
}
async fn save(State(d): State<DeploymentImpl>, Json(input): Json<Settings>) -> Response {
    let pool = &d.db().pool;
    let scope = input.project.map_or("global".into(), |id| id.to_string());
    let _lock = prune::LOCK.lock().await;
    if let Some(policy) = input.policy {
        if policy.days > 3650
            || policy.warn_gib == 0
            || policy.log_days > 365
            || policy.browser_days > 365
        {
            return Err(ApiError::BadRequest("Invalid resource settings".into()));
        }
        sqlx::query("INSERT INTO crew_resource_policy(scope,settings) VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET settings=excluded.settings")
   .bind(scope).bind(json!(policy).to_string()).execute(pool).await?;
    } else {
        sqlx::query("DELETE FROM crew_resource_policy WHERE scope=?")
            .bind(scope)
            .execute(pool)
            .await?;
    }
    ok(json!(true))
}
type Policies = BTreeMap<String, Policy>;
async fn policies(pool: &SqlitePool) -> Result<Policies, ApiError> {
    let mut result = Policies::from([("global".into(), Policy::default())]);
    for (scope, data) in
        sqlx::query_as::<_, (String, String)>("SELECT scope,settings FROM crew_resource_policy")
            .fetch_all(pool)
            .await?
    {
        result.insert(
            scope,
            serde_json::from_str(&data).map_err(std::io::Error::other)?,
        );
    }
    Ok(result)
}
#[derive(Serialize, sqlx::FromRow)]
struct Event {
    workspace: Uuid,
    execution: Option<Uuid>,
    resource: String,
    bytes: i64,
    outcome: String,
    automatic: bool,
    created: i64,
}

static USAGE: Mutex<Option<(Instant, Value)>> = Mutex::const_new(None);
async fn inventory(State(d): State<DeploymentImpl>) -> Response {
    let pool = &d.db().pool;
    let rows = sqlx::query_as::<_, Row>(ROWS)
        .bind(None::<Uuid>)
        .fetch_all(pool)
        .await?;
    let events = sqlx::query_as::<_, Event>(
        "SELECT workspace,execution,resource,bytes,outcome,automatic,created
         FROM crew_resource_history ORDER BY id DESC LIMIT 30",
    )
    .fetch_all(pool)
    .await?;
    let mut cache = USAGE.lock().await;
    if cache
        .as_ref()
        .is_none_or(|(at, _)| at.elapsed() > Duration::from_secs(60))
    {
        let workspaces = rows.clone();
        let usage = tokio::task::spawn_blocking(move || {
            let mut sizes = BTreeMap::new();
            for w in workspaces {
                if let Some(p) = w.path() {
                    sizes.insert(w.id, disk::usage(&p));
                }
            }
            let assets = utils::assets::asset_dir();
            let scratch = utils::path::get_hivekanban_home_dir().join("crew-tmp");
            let retained = services::services::crew_resources::retained_root();
            json!({
                "sizes": sizes,
                "sessions": disk::usage(&assets.join("sessions")).bytes,
                "profiles": disk::usage(&assets.join("browser-profiles")).bytes,
                "scratch": disk::usage(&scratch).bytes + disk::usage(&retained).bytes,
                "measured": chrono::Utc::now().timestamp()
            })
        })
        .await
        .map_err(std::io::Error::other)?;
        *cache = Some((Instant::now(), usage));
    }
    let usage = cache.as_ref().unwrap().1.clone();
    drop(cache);
    ok(json!({"rows":rows,"usage":usage,"history":events,"policies":policies(pool).await?}))
}

#[derive(Serialize)]
struct Plan {
    row: Row,
    reason: Option<&'static str>,
    containers: Vec<String>,
    pids: Vec<u32>,
    ports: Vec<u16>,
    docker_unknown: bool,
    items: Vec<disk::Cache>,
}
async fn plan(
    pool: &SqlitePool,
    id: Uuid,
    cutoff: Option<u64>,
    mounts: Option<&worktree_guard::Mounts>,
) -> Result<Plan, ApiError> {
    let row = sqlx::query_as::<_, Row>(ROWS)
        .bind(id)
        .fetch_one(pool)
        .await?;
    let mut result = Plan {
        reason: row.reason(),
        row,
        containers: vec![],
        pids: vec![],
        ports: vec![],
        docker_unknown: mounts.is_none(),
        items: vec![],
    };
    let Some(root) = result.row.path() else {
        return Ok(result);
    };
    if let Some(snapshot) = mounts {
        result.containers = snapshot
            .containers(&root.canonicalize()?)
            .into_iter()
            .map(str::to_owned)
            .collect();
        if !result.containers.is_empty() {
            result.reason = Some("mounted")
        }
    }
    if cutoff.is_some() && result.reason.is_some() {
        return Ok(result);
    }
    match worktree_guard::process_ids(&root).await {
        Ok(pids) if !pids.is_empty() => {
            result.ports = worktree_guard::listening_ports(&pids).await;
            result.pids = pids;
            result.reason = Some("busy")
        }
        Err(_) => result.reason = Some("unverified"),
        _ => (),
    }
    if result.reason.is_some() {
        return Ok(result);
    }
    if !super::workspaces::lineage::find_active_child_workspaces(pool, id)
        .await?
        .is_empty()
    {
        result.reason = Some("children");
        return Ok(result);
    }
    let repos = sqlx::query_as::<_, (String, String)>(
        "SELECT r.name,r.path FROM repos r JOIN workspace_repos wr ON wr.repo_id=r.id
         WHERE wr.workspace_id=?",
    )
    .bind(id)
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|(name, p)| (name, PathBuf::from(p)))
    .collect::<Vec<_>>();
    let mut owners = disk::Owners::new();
    let runs = sqlx::query_as::<_, (Uuid, String)>(
        "SELECT e.id,c.created_paths FROM crew_resource_runs c
         JOIN execution_processes e ON e.id=c.execution JOIN sessions s ON s.id=e.session_id
         WHERE s.workspace_id=? AND e.status IN ('completed','failed','killed')
         AND c.created_paths IS NOT NULL ORDER BY e.created_at",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;
    for (exec, raw) in runs {
        let paths: utils::crew_resources::Roots =
            serde_json::from_str(&raw).map_err(std::io::Error::other)?;
        for (path, revision) in paths {
            owners.insert(path, (revision, exec));
        }
    }
    result.items =
        tokio::task::spawn_blocking(move || disk::candidates(&root, &repos, &owners, cutoff))
            .await
            .map_err(std::io::Error::other)??;
    Ok(result)
}
// Explicit, single-flight survey. Reuse one Docker snapshot across projects.
// A preview is always repeated at deletion time.
static SURVEY: Mutex<()> = Mutex::const_new(());
async fn estimate(State(d): State<DeploymentImpl>) -> Response {
    let _survey = SURVEY
        .try_lock()
        .map_err(|_| ApiError::Conflict("Đang đo cache".into()))?;
    let pool = &d.db().pool;
    let rows = sqlx::query_as::<_, Row>(ROWS)
        .bind(None::<Uuid>)
        .fetch_all(pool)
        .await?;
    let mounts = worktree_guard::inspect_mounts().await.ok();
    let mut sizes = BTreeMap::new();
    let mut skipped = 0;
    for row in rows {
        if row.reason().is_some() {
            continue;
        }
        let _lock = prune::LOCK.lock().await;
        match plan(pool, row.id, None, mounts.as_ref()).await {
            Ok(p) if p.reason.is_none() => {
                sizes.insert(row.id, p.items.iter().map(|c| c.bytes).sum::<u64>());
            }
            _ => skipped += 1,
        }
    }
    ok(json!({"sizes":sizes,"skipped":skipped,"docker_unknown":mounts.is_none()}))
}

async fn preview(State(d): State<DeploymentImpl>, Path(id): Path<Uuid>) -> Response {
    let _guard = prune::LOCK.lock().await;
    let mounts = worktree_guard::inspect_mounts().await.ok();
    let pool = &d.db().pool;
    let mut detail = json!(plan(pool, id, None, mounts.as_ref()).await?);
    let runs = sqlx::query_as::<_, (Uuid, Uuid, String)>(
        "SELECT e.id,e.session_id,e.status FROM execution_processes e
         JOIN sessions s ON s.id=e.session_id WHERE s.workspace_id=?
         ORDER BY e.created_at DESC LIMIT 20",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;
    detail["runs"] = tokio::task::spawn_blocking(move || {
        let scratch = utils::path::get_hivekanban_home_dir().join("crew-tmp");
        let retained = services::services::crew_resources::retained_root();
        Value::Array(runs.into_iter().map(|(exec,session,status)|{
            let log=utils::execution_logs::process_log_file_path(session,exec);
            let temp=disk::usage(&scratch.join(exec.to_string())).bytes
                +disk::usage(&retained.join(exec.to_string())).bytes;
            json!({"execution":exec,"status":status,"log":disk::usage(&log).bytes,"temp":temp})
        }).collect())
    })
    .await
    .map_err(std::io::Error::other)?;
    ok(detail)
}

pub fn spawn(d: DeploymentImpl, shutdown: tokio_util::sync::CancellationToken) {
    tokio::spawn(async move {
        let mut changes = services::services::events::operations_changes();
        let mut interval = tokio::time::interval(Duration::from_secs(1800));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {_=shutdown.cancelled()=>break,_=interval.tick()=>(),_=changes.changed()=>()}
            tokio::select! {_=shutdown.cancelled()=>break,_=tokio::time::sleep(Duration::from_secs(30))=>()}
            if let Err(e) = prune::sweep(&d.db().pool).await {
                tracing::warn!(?e, "Resource sweep failed")
            }
        }
    });
}
