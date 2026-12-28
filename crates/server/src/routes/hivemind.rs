mod connection;
pub(super) use connection::key as feedback_key;
pub(super) mod benchmark;
mod replay;
use crate::{DeploymentImpl, error::ApiError};
use axum::{Json, Router, extract::State, routing::get};
use deployment::Deployment;
use executors::plugins;
pub(in crate::routes) use replay::auto;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Row, SqlitePool};
use utils::response::ApiResponse;
use uuid::Uuid;

pub fn router() -> Router<DeploymentImpl> {
    Router::new()
        .route("/hivemind", get(snapshot).post(change))
        .route("/hivemind/replay-models", get(replay_models))
        .route("/hivemind/count", get(pending_count))
}
async fn replay_models(State(d): State<DeploymentImpl>) -> Response {
    let port = d.config().read().await.nine_router.port;
    Ok(Json(ApiResponse::success(json!(
        replay::models(port).await?
    ))))
}
async fn pending_count(State(d): State<DeploymentImpl>) -> Response {
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM hive_changes WHERE state='pending'")
        .fetch_one(&d.db().pool)
        .await?;
    Ok(Json(ApiResponse::success(json!(count))))
}
type Response = Result<Json<ApiResponse<Value>>, ApiError>;
fn invalid() -> ApiError {
    ApiError::BadRequest("Invalid HiveMind action or scope".into())
}
fn stale() -> ApiError {
    ApiError::Conflict("Target changed. Refresh and review the current version.".into())
}
fn catalog() -> Result<Vec<Value>, ApiError> {
    let dir = utils::assets::asset_dir();
    let mut entries = Vec::new();
    for p in plugins::read_plugins(&dir).map_err(|_| stale())? {
        for s in &p.skills {
            if let Ok(base) = plugins::overlay_base(&dir, &p, s) {
                entries.push(json!({"target":format!("{}/{}",p.name,s.name),"version":p.version,"base":base,"enabled":p.enabled&&s.enabled,"boards":s.boards,"roles":s.roles,"clis":s.clis}));
            }
        }
    }
    Ok(entries)
}

// Keep logs, prompts and internal notes out of the dashboard.
fn report_summary(raw: Option<String>) -> Option<Value> {
    let report = serde_json::from_str::<Value>(&raw?).ok()?;
    let checks = report["checks"]
        .as_array()?
        .iter()
        .map(|c| {
            json!({
                "directory":c["directory"].as_str().unwrap_or_default(),
                "command":c["command"].as_str().unwrap_or_default(),
                "state":c["state"].as_str().unwrap_or("blocked"),
                "confirmedFailure":c["confirmedFailure"].as_bool()
            })
        })
        .collect::<Vec<_>>();
    let revisions: Vec<_> = report["revision"]
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .collect();
    Some(
        json!({"revision":revisions,"checks":checks,"state":report["state"].as_str(),"partial":report["partial"]==true,
        "reason":report["reason"].as_str().unwrap_or_default()}),
    )
}
#[test]
fn hivemind_report_excludes_logs_and_rejects_invalid_data() {
    assert!(report_summary(Some("invalid".into())).is_none());
    let input = json!({"revision":["snapshot"],"state":"passed","checks":[{"command":"cargo check","log":"private","state":"passed"}],"note":"private"});
    let summary = report_summary(Some(input.to_string())).unwrap();
    assert_eq!(summary["checks"][0]["command"], "cargo check");
    assert!(!summary.to_string().contains("private"));
}
async fn snapshot(State(d): State<DeploymentImpl>) -> Response {
    let pool = &d.db().pool;
    use futures_util::{StreamExt, stream};
    let default_observation: bool =
        sqlx::query_scalar("SELECT observe FROM hive_policy WHERE id=1")
            .fetch_one(pool)
            .await?;
    let projects= sqlx::query("SELECT p.id,p.name,COALESCE(l.enabled,0) enabled, p.orchestrator_prompt,COALESCE(l.sharing,0),l.benchmark_route,
(SELECT COUNT(*) FROM hive_pending_feedback WHERE project=p.id), (SELECT COUNT(*) FROM hive_runs WHERE project=p.id AND feedback_revision IS NOT NULL)+(SELECT COUNT(*) FROM hive_captain_feedback WHERE project=p.id AND feedback_revision IS NOT NULL),(SELECT observe FROM hive_overrides WHERE project=p.id),
 EXISTS(SELECT 1 FROM verification_settings WHERE project_id=p.id),
 (SELECT reason FROM hive_scheduler WHERE project=p.id),
 (SELECT count(*) FROM project_repos pr JOIN hive_trust t ON t.repo=pr.repo_id AND t.granted=1 WHERE pr.project_id=p.id), l.enabled IS NOT NULL
 FROM projects p LEFT JOIN hive_learning l ON l.project=p.id ORDER BY p.name")
.fetch_all(pool).await?.into_iter().map(|r| -> Result<Value,sqlx::Error>{
 Ok(json!({"id":r.try_get::<Uuid,_>(0)?,
"name":r.try_get::<String,_>(1)?,
"enabled":r.try_get::<bool,_>(2)?,
"prompt":r.try_get::<String,_>(3)?,
"learningConfigured":r.try_get::<bool,_>(12)?,"observation":r.try_get::<Option<bool>,_>(8)?,"configured":r.try_get::<bool,_>(9)?,"waiting":r.try_get::<Option<String>,_>(10)?,"trusted":r.try_get::<i64,_>(11)?,
"feedbackSent":r.try_get::<i64,_>(7)?,"feedbackPending":r.try_get::<i64,_>(6)?, "benchmarkRoute":r.try_get::<Option<String>,_>(5)?, "sharing":r.try_get::<bool,_>(4)?}))
 }).collect::<Result<Vec<_>,_>>()?;
    // Inspect a shared repository only once per refresh, with bounded concurrency.
    let identities=sqlx::query_as::<_,(Uuid,String,Option<String>)>(
        "SELECT r.id,r.path,t.identity FROM repos r LEFT JOIN hive_trust t ON t.repo=r.id AND t.granted=1
         WHERE EXISTS(SELECT 1 FROM project_repos pr WHERE pr.repo_id=r.id)"
    ).fetch_all(pool).await?;
    let states = stream::iter(identities)
        .map(|(id, path, saved)| async move {
            (
                id,
                services::services::verification::discovery::trust_state(
                    std::path::Path::new(&path),
                    saved.as_deref(),
                )
                .await,
            )
        })
        .buffer_unordered(4)
        .collect::<std::collections::HashMap<_, _>>()
        .await;
    let repos= sqlx::query("SELECT pr.project_id,r.id,r.display_name,r.setup_script,r.cleanup_script,r.dev_server_script,r.archive_script,r.path FROM project_repos pr JOIN repos r ON r.id=pr.repo_id")
.fetch_all(pool).await?.into_iter().map(|r| -> Result<Value,sqlx::Error>{
 Ok(json!({"project":r.try_get::<Uuid,_>(0)?,
"id":r.try_get::<Uuid,_>(1)?,
"name":r.try_get::<String,_>(2)?,
"setup":r.try_get::<Option<String>,_>(3)?,
"cleanup":r.try_get::<Option<String>,_>(4)?,
"trustState":states.get(&r.try_get::<Uuid,_>(1)?),"path":r.try_get::<String,_>(7)?,"archive":r.try_get::<Option<String>,_>(6)?,"dev":r.try_get::<Option<String>,_>(5)?}))
 }).collect::<Result<Vec<_>,_>>()?;
    let mut checking = Vec::new();
    for id in services::services::verification::checking() {
        if let Some((project,card))=sqlx::query_as::<_,(Uuid,String)>("SELECT i.project_id,i.simple_id FROM execution_processes e JOIN sessions s ON s.id=e.session_id JOIN issue_workspaces w ON w.workspace_id=s.workspace_id JOIN issues i ON i.id=w.issue_id WHERE e.id=? AND e.status='running' AND e.dropped=0").bind(id).fetch_optional(pool).await?{
            checking.push(json!({"id":id,"project":project,"card":card}));
        }
    }
    let runs= sqlx::query("SELECT h.execution,h.project,i.simple_id,h.executor,h.status,h.verdict,h.check_kind,h.revision,h.recorded,h.evidence,(SELECT report FROM hive_observations WHERE execution=h.execution AND project=h.project),(SELECT report FROM verification_reports WHERE execution_id=h.execution) FROM hive_runs h JOIN issues i ON i.id=h.issue AND i.project_id=h.project ORDER BY h.recorded DESC,h.rowid DESC LIMIT 500")
.fetch_all(pool).await?.into_iter().map(|r| -> Result<Value,sqlx::Error>{
 Ok(json!({"id":r.try_get::<Uuid,_>(0)?,
"project":r.try_get::<Uuid,_>(1)?,
"card":r.try_get::<String,_>(2)?,
"executor":r.try_get::<String,_>(3)?,
"status":r.try_get::<String,_>(4)?,
"verdict":r.try_get::<String,_>(5)?,
"check":r.try_get::<String,_>(6)?,
"revision":r.try_get::<i64,_>(7)?,
"time":r.try_get::<String,_>(8)?,
"inheritedReport":r.try_get::<Option<String>,_>(10)?.is_some(),
"observation":report_summary(r.try_get::<Option<String>,_>(11)?.or(r.try_get::<Option<String>,_>(10)?)),"evidence":r.try_get::<String,_>(9)?}))
 }).collect::<Result<Vec<_>,_>>()?;
    let changes= sqlx::query("SELECT id,project,kind,target,base,content,state,updated,basis,(SELECT state FROM hive_benchmark_jobs WHERE change_id=hive_changes.id) FROM hive_changes ORDER BY updated DESC")
.fetch_all(pool).await?.into_iter().map(|r| -> Result<Value,sqlx::Error>{
 Ok(json!({"id":r.try_get::<Uuid,_>(0)?,
"project":r.try_get::<Uuid,_>(1)?,
"kind":r.try_get::<String,_>(2)?,
"target":r.try_get::<String,_>(3)?,
"base":r.try_get::<String,_>(4)?,
"content":r.try_get::<String,_>(5)?,
"state":r.try_get::<String,_>(6)?,
"time":r.try_get::<String,_>(7)?,
"job":r.try_get::<Option<String>,_>(9)?, "basis":r.try_get::<String,_>(8)?}))
 }).collect::<Result<Vec<_>,_>>()?;
    let history = sqlx::query(
        "SELECT change_id,state,recorded FROM hive_history ORDER BY seq DESC LIMIT 500",
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|r| -> Result<Value, sqlx::Error> {
        Ok(json!({"id":r.try_get::<Uuid,_>(0)?,
"state":r.try_get::<String,_>(1)?,
"time":r.try_get::<String,_>(2)?}))
    })
    .collect::<Result<Vec<_>, _>>()?;
    let notes= sqlx::query("SELECT n.project,n.check_kind,m.content FROM hive_notes n LEFT JOIN project_memories m ON m.id=n.memory")
.fetch_all(pool).await?.into_iter().map(|r| -> Result<Value,sqlx::Error>{
 Ok(json!({"project":r.try_get::<Uuid,_>(0)?,
"check":r.try_get::<String,_>(1)?,
"content":r.try_get::<Option<String>,_>(2)?}))
 }).collect::<Result<Vec<_>,_>>()?;
    let port = d.config().read().await.nine_router.port;
    let settings = d.config().read().await.nine_router.clone();
    let caps = connection::capabilities(port).await;
    let managed = settings.allow_management
        && connection::manual().is_none()
        && services::services::nine_router::managed_listener(port)
            .await
            .is_some();
    let replay = replay::catalog(pool).await?;
    let automation = auto::status(pool).await?;
    let benchmarks = benchmark::history(pool).await?;
    Ok(Json(ApiResponse::success(
        json!({"observationDefault":default_observation,"policies":caps.as_ref().map(|v|v["policies"].clone()),"checks":db::models::hivemind::CHECKS,"automation":automation,"replay":replay,"benchmarks":benchmarks,"benchmarkModel":benchmark::route(port),"managedRouter":managed,"routerReady":managed||caps.is_some(),"feedbackReady":caps.as_ref().is_some_and(|v|v["feedback"]==true),"keyReady":feedback_key(port).is_some(),"canShare":managed || connection::manual().is_some(),"projects":projects,"repos":repos,"checking":checking,"runs":runs,"notes":notes,"changes":changes,"history":history,"skills":catalog()?}),
    )))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Action {
    ConnectRouter,
    Trust {
        repos: Vec<(Uuid, String)>,
        sharing: bool,
        model: Option<String>,
    },
    Observation {
        project: Uuid,
        enabled: Option<bool>,
        grant: bool,
        revoke: bool,
        repos: Vec<Uuid>,
    },
    FullAuto {
        #[serde(default)]
        projects: Vec<Uuid>,
        project: Uuid,
        config: Option<auto::Config>,
    },
    Replay {
        input: replay::Input,
    },
    AutoBenchmark {
        project: Uuid,
        route: Option<String>,
    },
    Benchmark {
        id: Uuid,
    },
    Sharing {
        #[serde(default)]
        projects: Vec<Uuid>,
        project: Uuid,
        enabled: bool,
    },
    Learning {
        project: Uuid,
        enabled: bool,
    },
    Verify {
        id: Uuid,
        revision: i64,
        check: String,
        verdict: String,
    },
    Revoke {
        project: Uuid,
        check: String,
    },
    Propose {
        project: Uuid,
        kind: String,
        target: String,
        base: String,
        content: String,
    },
    Decide {
        id: Uuid,
        from: String,
        to: String,
        edit: Option<String>,
    },
}

async fn change(State(d): State<DeploymentImpl>, Json(input): Json<Action>) -> Response {
    let pool = &d.db().pool;
    match input {
        Action::Observation {
            project,
            enabled,
            grant,
            revoke,
            repos,
        } => {
            let port = d.config().read().await.nine_router.port;
            services::services::verification::discovery::configure(
                pool, project, enabled, grant, revoke, repos, port,
            )
            .await
            .map_err(|_| {
                ApiError::BadRequest("Check the repository path and trust settings.".into())
            })?;
            if grant || revoke {
                services::services::verification::scope::reconcile(pool)
                    .await
                    .map_err(|_| invalid())?;
            }
        }
        Action::Trust {
            repos,
            sharing,
            model,
        } => {
            let settings = d.config().read().await.nine_router.clone();
            if sharing || model.is_some() {
                connection::connect(&settings, false, sharing).await?;
                if let Some(name) = &model
                    && (!name.starts_with("auto/")
                        || !replay::models(settings.port).await?.contains(name))
                {
                    return Err(invalid());
                }
            }
            services::services::verification::scope::authorize(
                pool,
                repos,
                sharing,
                model,
                settings.port,
            )
            .await
            .map_err(|_| invalid())?;
        }
        Action::ConnectRouter => {
            let settings = d.config().read().await.nine_router.clone();
            connection::connect(&settings, true, false).await?;
        }
        Action::FullAuto {
            project,
            config,
            projects,
        } => {
            let settings = d.config().read().await.nine_router.clone();
            if config.as_ref().is_some_and(|c| c.remote())
                && settings.allow_management
                && services::services::nine_router::managed_listener(settings.port)
                    .await
                    .is_some()
            {
                connection::connect(&settings, true, false).await?;
            }
            auto::configure(pool, project, projects, config, settings.port).await?
        }
        Action::Replay { input } => {
            let port = d.config().read().await.nine_router.port;
            replay::run(pool, input, port).await?
        }
        Action::AutoBenchmark { project, route } => {
            if route.is_some()
                && route != benchmark::route(d.config().read().await.nine_router.port)
            {
                return Err(stale());
            }
            if sqlx::query(
                "UPDATE hive_learning SET benchmark_route=? WHERE project=? AND enabled=1",
            )
            .bind(route)
            .bind(project)
            .execute(pool)
            .await?
            .rows_affected()
                != 1
            {
                return Err(invalid());
            }
        }
        Action::Benchmark { id } => {
            let port = d.config().read().await.nine_router.port;
            benchmark::manual(pool, id, port).await?;
        }
        Action::Sharing {
            project,
            enabled,
            projects,
        } => {
            if enabled {
                let settings = d.config().read().await.nine_router.clone();
                connection::connect(&settings, true, true).await?;
            }
            let mut tx = pool.begin().await?;
            for target in std::iter::once(project).chain(projects) {
                if enabled {
                    sqlx::query("INSERT INTO hive_learning(project,enabled,sharing) VALUES(?,1,1) ON CONFLICT(project) DO UPDATE SET enabled=1,sharing=1").bind(target).execute(&mut *tx).await?;
                } else {
                    sqlx::query("UPDATE hive_learning SET sharing=0 WHERE project=?")
                        .bind(target)
                        .execute(&mut *tx)
                        .await?;
                }
            }
            tx.commit().await?;
        }
        Action::Learning { project, enabled } => {
            sqlx::query("INSERT INTO hive_learning(project,enabled) VALUES(?,?) ON CONFLICT(project) DO UPDATE SET enabled=excluded.enabled,sharing=sharing AND excluded.enabled").bind(project).bind(enabled).execute(pool).await?;
        }
        Action::Verify {
            id,
            revision,
            check,
            verdict,
        } => {
            if !db::models::hivemind::record(pool, id, revision, &check, &verdict, "owner").await? {
                return Err(stale());
            }
        }
        Action::Revoke { project, check } => {
            sqlx::query("DELETE FROM project_memories WHERE source='distilled' AND id=(SELECT memory FROM hive_notes WHERE project=? AND check_kind=?)").bind(project).bind(check).execute(pool).await?;
        }
        Action::Propose {
            project,
            kind,
            target,
            base,
            content,
        } => {
            if content.trim().is_empty()
                || content.len() > 8192
                || content.contains('\0')
                || target.len() > 180
                || base.len() > 65536
            {
                return Err(invalid());
            }
            validate_target(pool, project, &kind, &target, &base).await?;
            sqlx::query(
                "INSERT INTO hive_changes(id,project,kind,target,base,content) VALUES(?,?,?,?,?,?)",
            )
            .bind(Uuid::new_v4())
            .bind(project)
            .bind(kind)
            .bind(target)
            .bind(base)
            .bind(content)
            .execute(pool)
            .await?;
        }
        Action::Decide { id, from, to, edit } => decide(pool, id, &from, &to, edit).await?,
    }
    Ok(Json(ApiResponse::success(json!(true))))
}

async fn validate_target(
    pool: &SqlitePool,
    project: Uuid,
    kind: &str,
    target: &str,
    base: &str,
) -> Result<(), ApiError> {
    match kind {
        "setup" | "cleanup" | "dev" => {
            let repo = Uuid::parse_str(target).map_err(|_| invalid())?;
            let current:Option<String>=sqlx::query_scalar("SELECT CASE ? WHEN 'setup' THEN r.setup_script WHEN 'dev' THEN r.dev_server_script ELSE r.cleanup_script END FROM repos r JOIN project_repos pr ON r.id=pr.repo_id WHERE pr.project_id=? AND r.id=?").bind(kind).bind(project).bind(repo).fetch_one(pool).await?;
            if current.unwrap_or_default() != base {
                return Err(stale());
            }
        }
        "prompt" if target == "Captain" => {
            let current: String =
                sqlx::query_scalar("SELECT orchestrator_prompt FROM projects WHERE id=?")
                    .bind(project)
                    .fetch_one(pool)
                    .await?;
            if current != base {
                return Err(stale());
            }
        }
        "overlay" => {
            if !catalog()?.iter().any(|s| {
                s["target"] == target
                    && s["base"] == base
                    && s["enabled"] == true
                    && s["boards"]
                        .as_array()
                        .is_some_and(|boards| boards.is_empty() || boards.contains(&json!(project)))
            }) {
                return Err(stale());
            }
        }
        "skill"
            if base.is_empty() && plugins::valid_name(target) && target.starts_with("learned-") =>
        {
            if catalog()?.iter().any(|s| {
                s["target"]
                    .as_str()
                    .and_then(|t| t.split_once('/'))
                    .is_some_and(|(_, key)| key == target)
            }) {
                return Err(stale());
            }
        }
        _ => return Err(invalid()),
    }
    Ok(())
}

async fn decide(
    pool: &SqlitePool,
    id: Uuid,
    from: &str,
    to: &str,
    edit: Option<String>,
) -> Result<(), ApiError> {
    let (project, kind, target, base, content): (Uuid, String, String, String, String) =
        sqlx::query_as(
            "SELECT project,kind,target,base,content FROM hive_changes WHERE id=? AND state=?",
        )
        .bind(id)
        .bind(from)
        .fetch_optional(pool)
        .await?
        .ok_or_else(stale)?;
    let content = match edit {
        Some(text)
            if from == "pending"
                && to == "active"
                && !text.trim().is_empty()
                && text.len() <= 8192
                && !text.contains('\0') =>
        {
            text
        }
        Some(_) => return Err(invalid()),
        None => content,
    };
    let managed = matches!(kind.as_str(), "overlay" | "skill");
    if !(matches!(
        (from, to),
        ("pending", "active" | "rejected") | ("active", "reverted")
    ) || managed
        && matches!(
            (from, to),
            ("active", "disabled") | ("disabled", "active" | "reverted")
        ))
    {
        return Err(invalid());
    }
    if to == "active" {
        validate_target(pool, project, &kind, &target, &base).await?
    }
    let mut tx = pool.begin().await?;
    let res = sqlx::query(
        "UPDATE hive_changes SET state=?,content=?,updated=datetime('now','subsec') WHERE id=? AND state=?",
    )
    .bind(to)
    .bind(&content)
    .bind(id)
    .bind(from)
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        if e.as_database_error()
            .is_some_and(|d| d.is_unique_violation())
        {
            stale()
        } else {
            e.into()
        }
    })?;
    if res.rows_affected() != 1 {
        return Err(stale());
    }
    if kind == "prompt" && to != "rejected" {
        let (previous, next) = if to == "active" {
            (&base, &content)
        } else {
            (&content, &base)
        };
        if sqlx::query(
            "UPDATE projects SET orchestrator_prompt=? WHERE id=? AND orchestrator_prompt=?",
        )
        .bind(next)
        .bind(project)
        .bind(previous)
        .execute(&mut *tx)
        .await?
        .rows_affected()
            != 1
        {
            return Err(stale());
        }
    }
    if matches!(kind.as_str(), "setup" | "cleanup" | "dev") && to != "rejected" {
        let (previous, next) = if to == "active" {
            (&base, &content)
        } else {
            (&content, &base)
        };
        let repo = Uuid::parse_str(&target).map_err(|_| invalid())?;
        let query = match kind.as_str() {
            "setup" => {
                "UPDATE repos SET setup_script=NULLIF(?,''),updated_at=datetime('now','subsec') WHERE id=? AND COALESCE(setup_script,'')=?"
            }
            "cleanup" => {
                "UPDATE repos SET cleanup_script=NULLIF(?,''),updated_at=datetime('now','subsec') WHERE id=? AND COALESCE(cleanup_script,'')=?"
            }
            _ => {
                "UPDATE repos SET dev_server_script=NULLIF(?,''),updated_at=datetime('now','subsec') WHERE id=? AND COALESCE(dev_server_script,'')=?"
            }
        };
        let linked: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM project_repos WHERE project_id=? AND repo_id=?)",
        )
        .bind(project)
        .bind(repo)
        .fetch_one(&mut *tx)
        .await?;
        if !linked
            || sqlx::query(query)
                .bind(next)
                .bind(repo)
                .bind(previous)
                .execute(&mut *tx)
                .await?
                .rows_affected()
                != 1
        {
            return Err(stale());
        }
    }
    tx.commit().await?;
    Ok(())
}

// A receipt is useful only on the original loopback port, for one unambiguous
// request, and only while the project still permits sharing.
pub(super) fn start_feedback(d: DeploymentImpl) {
    let app = d.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(300)).await;
            let config = app.config().read().await.nine_router.clone();
            if connection::manual().is_none() {
                services::services::nine_router::idle::refresh(
                    &app.db().pool,
                    &config,
                    app.config(),
                )
                .await;
            }
        }
    });
    tokio::spawn(async move {
        let Ok(client) = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(5))
            .build()
        else {
            return;
        };
        let pool = &d.db().pool;
        if let Err(error) = db::models::hivemind::backfill(pool).await {
            tracing::warn!(%error,"Crew verification recovery deferred");
        }
        loop {
            if let Err(error) = services::services::verification::scope::reconcile(pool).await {
                tracing::warn!(%error,"HiveMind trust reconciliation deferred");
            }
            let settings = d.config().read().await.nine_router.clone();
            let port = settings.port;
            if connection::manual().is_none() && (feedback_key(port).is_some() || sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM hive_learning WHERE sharing=1) OR EXISTS(SELECT 1 FROM hive_auto WHERE route!='ollama')").fetch_one(pool).await.unwrap_or(false)){
               let _=connection::connect(&settings,false,false).await;
            }
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
            let Some(key) = feedback_key(port) else {
                continue;
            };
            let _ = sqlx::query("DELETE FROM hive_receipts WHERE execution IN (SELECT execution FROM hive_receipts WHERE created<unixepoch()-604800)")
                .execute(pool)
                .await;
            let Ok(Some((id, request, revision, verdict, evidence, role, project))) =
                sqlx::query_as::<_, (Uuid, String, i64, String, String, String, Uuid)>(
                    "SELECT o.execution,o.request,o.revision,o.verdict,o.evidence,o.role,o.project
                 FROM hive_pending_feedback o JOIN hive_feedback_target r USING(request,execution)
                 JOIN hive_learning l ON l.project=o.project
                 WHERE l.sharing=1 AND l.enabled=1 AND r.port=? AND o.due<=unixepoch()
                 ORDER BY o.due LIMIT 1",
                )
                .bind(i64::from(port))
                .fetch_optional(pool)
                .await
            else {
                continue;
            };
            // Older routers reject role metadata as malformed. Keep the
            // queued revision until the managed router has been updated.
            if !connection::capabilities(port)
                .await
                .is_some_and(|caps| caps["roleFeedback"] == true && caps["feedback"] == true)
            {
                continue;
            }
            if !services::services::verification::scope::can_share(pool, project, port).await {
                let _=sqlx::query("UPDATE hive_pending_feedback SET due=unixepoch()+60 WHERE execution=? AND revision=?").bind(id).bind(revision).execute(pool).await;
                continue;
            }
            let captain = role == "captain";
            let phase = if captain { "review" } else { "implementation" };
            let payload = json!({"eventId":id,"requestId":request,"revision":revision,"verdict":verdict,"phase":phase,"evidenceKind":evidence,"role":role});
            let result = client
                .post(format!("http://127.0.0.1:{port}/api/routing/feedback/v1"))
                .bearer_auth(&key)
                .json(&payload)
                .send()
                .await;
            if result.as_ref().is_ok_and(|r| r.status().is_success()) {
                let _ = sqlx::query(if captain {
                    "UPDATE hive_captain_feedback SET feedback_revision=? WHERE execution=? AND revision=?"
                } else {
                    "UPDATE hive_runs SET feedback_revision=? WHERE execution=? AND revision=?"
                })
                .bind(revision)
                .bind(id)
                .bind(revision)
                .execute(pool)
                .await;
            }
            let retry = result.is_err()
                || result.as_ref().is_ok_and(|r| {
                    r.status().is_server_error()
                        || matches!(r.status().as_u16(), 401 | 403 | 408 | 429)
                });
            let query = if captain && retry {
                "UPDATE hive_captain_feedback SET due=unixepoch()+30*(1<<MIN(attempts,7)),attempts=attempts+1 WHERE execution=? AND revision=?"
            } else if captain && result.as_ref().is_ok_and(|r| r.status().is_success()) {
                continue;
            } else if captain {
                "DELETE FROM hive_captain_feedback WHERE execution=? AND revision=?"
            } else if retry {
                "UPDATE hive_outbox SET due=unixepoch()+30*(1<<MIN(attempts,7)),attempts=attempts+1 WHERE execution=? AND revision=?"
            } else {
                "DELETE FROM hive_outbox WHERE execution=? AND revision=?"
            };
            let _ = sqlx::query(query)
                .bind(id)
                .bind(revision)
                .execute(pool)
                .await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn hivemind_approvals_respect_edits_and_reject_stale_replays() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        let id = Uuid::new_v4();
        for query in [
            "INSERT INTO projects(id,name,key) VALUES(?,'HiveMind','TEST')",
            "INSERT INTO hive_changes(id,project,kind,target,base,content) VALUES(?1,?1,'prompt','Captain','','Draft')",
            "INSERT INTO repos(id,name,path,display_name) VALUES(?,'repo','/demo','demo')",
            "INSERT INTO project_repos(id,project_id,repo_id) VALUES(?1,?1,?1)",
        ] {
            sqlx::query(query).bind(id).execute(&pool).await.unwrap();
        }
        decide(&pool, id, "pending", "active", Some("Approved".into()))
            .await
            .unwrap();
        assert!(decide(&pool, id, "pending", "active", None).await.is_err());
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT orchestrator_prompt FROM projects WHERE id=?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap(),
            "Approved"
        );
        sqlx::query("UPDATE projects SET orchestrator_prompt='Manual' WHERE id=?")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        assert!(decide(&pool, id, "active", "reverted", None).await.is_err());
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT state FROM hive_changes WHERE id=?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap(),
            "active"
        );
        let script = Uuid::new_v4();
        sqlx::query("INSERT INTO hive_changes(id,project,kind,target,base,content) VALUES(?,?,'setup',?,'','echo example')").bind(script).bind(id).bind(id.to_string()).execute(&pool).await.unwrap();
        decide(&pool, script, "pending", "active", None)
            .await
            .unwrap();
        decide(&pool, script, "active", "reverted", None)
            .await
            .unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, Option<String>>("SELECT setup_script FROM repos WHERE id=?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap(),
            None
        );
    }
}
