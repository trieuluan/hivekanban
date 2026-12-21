//! Read models for the desktop operations views. Authority stays with board and workspace services.
use super::local_kanban;
use crate::{DeploymentImpl, error::ApiError, middleware::signed_ws::SignedWsUpgrade};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::get,
};
use db::models::issue_workspace::IssueWorkspace;
use deployment::Deployment;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use services::services::remediation::meter;
use services::services::{events, pipelines, project_config};
use sqlx::{Row, SqlitePool};
use utils::{path::pipelines_dir, response::ApiResponse};
use uuid::Uuid;

pub fn router() -> Router<DeploymentImpl> {
    Router::new()
        .route("/operations/stream/ws", get(stream))
        .route("/operations/mission", get(mission))
        .route("/operations/models", get(models))
        .route(
            "/operations/pricing",
            get(prices).put(edit_price).post(reprice),
        )
        .route("/operations/memories", get(memories))
        .route("/operations/issues/{id}", get(history))
        .route("/operations/workspaces/{id}", get(inspect))
        .route("/operations/playbooks/{id}", get(playbook).put(save))
}
async fn stream(ws: SignedWsUpgrade) -> impl axum::response::IntoResponse {
    local_kanban::attention::invalidations(ws, events::operations_changes()).await
}
type Response = Result<Json<ApiResponse<Value>>, ApiError>;
fn ok(v: Value) -> Response {
    Ok(Json(ApiResponse::success(v)))
}

async fn mission(State(d): State<DeploymentImpl>) -> Response {
    ok(board(&d.db().pool).await?)
}
#[derive(sqlx::FromRow, Serialize)]
struct ProjectCount {
    id: Uuid,
    name: String,
    total: i64,
}

async fn board(pool: &SqlitePool) -> Result<Value, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let mut cards = Vec::new();
    let reviews =
        local_kanban::attention_with_cards(&mut tx, None, |card| cards.push(card)).await?;
    let projects: Vec<ProjectCount> = sqlx::query_as(
        "SELECT p.id,p.name,count(i.id) total FROM projects p
 LEFT JOIN issues i ON i.project_id=p.id GROUP BY p.id ORDER BY p.name COLLATE NOCASE",
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(json!({"projects":projects,"cards":cards,"reviews":reviews}))
}

#[derive(sqlx::FromRow, Serialize)]
struct MemoryHealth {
    id: Uuid,
    project_id: Option<Uuid>,
    slug: String,
    inject_mode: String,
    possibly_clipped: bool,
    source: String,
    updated_at: chrono::DateTime<chrono::Utc>,
}

// Do not expose memory bodies across projects.
async fn memories(State(d): State<DeploymentImpl>) -> Response {
    let rows: Vec<MemoryHealth> = sqlx::query_as(
        "SELECT id,project_id,slug,inject_mode,possibly_clipped,source,updated_at
 FROM project_memories WHERE status='active' ORDER BY possibly_clipped DESC,updated_at DESC",
    )
    .fetch_all(&d.db().pool)
    .await?;
    ok(json!(rows))
}

async fn prices(State(d): State<DeploymentImpl>) -> Response {
    ok(meter::pricing::status(&d.db().pool).await?)
}
async fn edit_price(
    State(d): State<DeploymentImpl>,
    Json(edit): Json<meter::pricing::Edit>,
) -> Response {
    tokio::task::spawn_blocking(move || meter::pricing::edit(edit))
        .await
        .map_err(std::io::Error::other)?
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    prices(State(d)).await
}
async fn reprice(State(d): State<DeploymentImpl>) -> Response {
    tokio::task::spawn_blocking(meter::pricing::refresh)
        .await
        .map_err(std::io::Error::other)??;
    let changed = meter::recalculate(&d.db().pool, true).await?;
    ok(json!({"changed":changed}))
}

async fn models(State(d): State<DeploymentImpl>) -> Response {
    ok(json!(measure(&d.db().pool).await?))
}
#[derive(sqlx::FromRow, Serialize)]
struct Measurement {
    execution: Uuid,
    executor: Option<String>,
    project: Option<String>,
    issue: Option<String>,
    role: String,
    route: String,
    provider: Option<String>,
    basis: String,
    billing: String,
    cache_read: Option<i64>,
    billed: Option<f64>,
    savings: Option<f64>,
    requests: i64,
    priced_requests: i64,
    hour: i64,
    model: Option<String>,
    source: Option<String>,
    runs: i64,
    measured: i64,
    priced: i64,
    cost: Option<f64>,
    input: Option<i64>,
    output: Option<i64>,
    cache_write: Option<i64>,
}
async fn measure(pool: &SqlitePool) -> Result<Vec<Measurement>, sqlx::Error> {
    // Buckets relative to the same rolling window as usage::recent, including missing telemetry.
    // Group within an execution only. A fallback can produce several models.
    // Join exactly one issue, never fan out a single Captain turn across cards.
    sqlx::query_as("SELECT e.id execution,s.executor,
       p.name project,i.simple_id issue,
       CASE WHEN w.kind='orchestrator' THEN 'Captain' ELSE 'Crew' END role,
       (unixepoch('now')-unixepoch(e.started_at))/3600 hour,
       nullif(trim(CASE WHEN a.execution IS NULL THEN u.model ELSE a.model END),'') model,
       u.source,coalesce(a.route,'unknown') route,a.provider,coalesce(a.basis,CASE WHEN u.cost IS NOT NULL THEN 'historical' ELSE 'legacy' END) basis,
       coalesce(a.billing,'unknown') billing,
       1 runs, max(u.execution IS NOT NULL) measured,
       CASE WHEN a.execution IS NULL THEN u.cost IS NOT NULL ELSE count(a.estimate)=count(*) END priced,
       CASE WHEN a.execution IS NULL THEN u.cost ELSE sum(a.estimate) END cost,
       sum(a.billed) billed,sum(a.savings) savings,
       count(CASE WHEN a.source='proxy' THEN 1 END) requests,
       count(CASE WHEN a.source='proxy' THEN a.estimate END) priced_requests,
       CASE WHEN a.execution IS NULL THEN u.input ELSE sum(a.input) END input,
       CASE WHEN a.execution IS NULL THEN u.output ELSE sum(a.output) END output,
       CASE WHEN a.execution IS NULL THEN u.cache_read ELSE sum(a.cache_read) END cache_read,
       CASE WHEN a.execution IS NULL THEN u.cache_write ELSE sum(a.cache_write) END cache_write
       FROM execution_processes e JOIN sessions s ON s.id=e.session_id
       JOIN workspaces w ON w.id=s.workspace_id
       LEFT JOIN captain_turns c ON c.execution=e.id
       LEFT JOIN issues i ON i.id=CASE WHEN w.kind='orchestrator' THEN c.issue ELSE
           (SELECT CASE WHEN count(*)=1 THEN iw.issue_id END FROM issue_workspaces iw WHERE iw.workspace_id=w.id) END
       LEFT JOIN projects p ON p.id=coalesce(i.project_id,w.captain_project_id)
       LEFT JOIN remediation_usage u ON u.execution=e.id
       LEFT JOIN usage_events a ON a.execution=e.id AND a.source=u.source
       WHERE e.run_reason='codingagent' AND NOT e.dropped
       AND unixepoch(e.started_at) BETWEEN unixepoch('now')-86399 AND unixepoch('now')
       GROUP BY e.id,a.model,a.provider,a.route,a.basis,a.billing ORDER BY hour DESC")
       .fetch_all(pool).await
}

async fn inspect(State(d): State<DeploymentImpl>, Path(id): Path<Uuid>) -> Response {
    let pool = &d.db().pool;
    let rows = IssueWorkspace::list_non_pinned_linked_with_status(pool, None).await?;
    let reason = if let Some(row) = rows.into_iter().find(|r| r.workspace.id == id) {
        if row.workspace.kind.is_some_and(|k| k.is_no_worktree()) {
            "protected"
        } else if !project_config::is_finished_status(&row.status_name, row.status_is_terminal) {
            "open"
        } else if super::workspaces::core::cleanup_available(&d, &row.workspace).await? {
            "eligible"
        } else {
            "busy"
        }
    } else {
        "protected"
    };
    ok(json!({"reason":reason}))
}

async fn history(State(d): State<DeploymentImpl>, Path(id): Path<Uuid>) -> Response {
    ok(issue_history(&d.db().pool, id).await?)
}
#[derive(Serialize, sqlx::FromRow)]
struct Run {
    id: Uuid,
    workspace: Uuid,
    seq: Option<i64>,
    retired: bool,
    captain: bool,
    start: chrono::DateTime<chrono::Utc>,
    end: Option<chrono::DateTime<chrono::Utc>>,
    status: String,
    #[sqlx(skip)]
    items: Vec<services::services::task_progress::Item>,
}

async fn issue_history(pool: &SqlitePool, id: Uuid) -> Result<Value, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let issue: (String, String, String, Uuid) = sqlx::query_as(
        "SELECT i.simple_id,i.title,s.name,i.project_id FROM issues i
         JOIN project_statuses s ON s.id=i.status_id WHERE i.id=?",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    let rows = sqlx::query(
        "WITH linked AS (
            SELECT e.id FROM issue_workspaces l
            JOIN sessions s ON s.workspace_id=l.workspace_id
            JOIN execution_processes e ON e.session_id=s.id
            WHERE l.issue_id=?1 AND NOT EXISTS(SELECT 1 FROM captain_turns c WHERE c.execution=e.id)
            UNION SELECT execution FROM captain_turns WHERE issue=?1
            UNION SELECT execution FROM crew_task_runs WHERE issue=?1
        )
        SELECT e.id,e.started_at start,e.completed_at end,e.status,s.workspace_id workspace,
            r.seq,coalesce(r.superseded,0) retired,
            EXISTS(SELECT 1 FROM captain_turns c WHERE c.execution=e.id) captain,
            t.criterion,t.state,t.detail
        FROM linked l JOIN execution_processes e ON e.id=l.id JOIN sessions s ON s.id=e.session_id
        LEFT JOIN crew_task_runs r ON r.execution=e.id AND r.issue=?1
        LEFT JOIN crew_task_items t ON t.execution=r.execution
        WHERE NOT e.dropped AND e.run_reason='codingagent' ORDER BY e.started_at DESC,e.id,t.rowid",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let mut runs = Vec::<Run>::new();
    for row in rows {
        let execution: Uuid = row.try_get("id")?;
        if runs.last().is_none_or(|r| r.id != execution) {
            runs.push(sqlx::FromRow::from_row(&row)?);
        }
        if let (Some(run), Some(criterion)) = (
            runs.last_mut(),
            row.try_get::<Option<String>, _>("criterion")?,
        ) {
            run.items.push(services::services::task_progress::Item {
                criterion,
                state: row.try_get("state")?,
                detail: row.try_get("detail")?,
            });
        }
    }
    let review = local_kanban::continuations(&mut tx, Some(issue.3)).await?;
    tx.commit().await?;
    Ok(
        json!({"simple_id":issue.0,"title":issue.1,"status":issue.2,"project":issue.3,"runs":runs,"review":review[id.to_string()]}),
    )
}

#[derive(Deserialize, Serialize)]
struct Preset {
    pipeline: String,
    stages: Vec<String>,
    revision: Option<Uuid>,
}
async fn playbook(State(d): State<DeploymentImpl>, Path(id): Path<Uuid>) -> Response {
    let saved: Option<(String, sqlx::types::Json<Vec<String>>, Uuid)> =
        sqlx::query_as("SELECT pipeline,stages,revision FROM project_playbooks WHERE project=?")
            .bind(id)
            .fetch_optional(&d.db().pool)
            .await?;
    ok(json!(saved.map(|(pipeline, stages, revision)| Preset {
        pipeline,
        stages: stages.0,
        revision: Some(revision)
    })))
}
fn validate(p: &Preset, list: &[pipelines::Pipeline]) -> Result<(), ApiError> {
    let valid = list.iter().any(|f| {
        f.id == p.pipeline
            && !p.stages.is_empty()
            && f.stages
                .iter()
                .filter(|s| p.stages.contains(&s.id))
                .map(|s| &s.id)
                .eq(p.stages.iter())
    });
    if !valid {
        return Err(ApiError::BadRequest(
            "Invalid pipeline or stage selection".into(),
        ));
    }
    Ok(())
}
async fn save(
    State(d): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
    Json(mut p): Json<Preset>,
) -> Response {
    validate(&p, &pipelines::load_pipelines(&pipelines_dir()))?;
    p.revision = Some(store(&d.db().pool, id, &p).await?);
    ok(json!(p))
}
async fn store(pool: &SqlitePool, id: Uuid, p: &Preset) -> Result<Uuid, ApiError> {
    let rev = Uuid::new_v4();
    let result=sqlx::query(if p.revision.is_some(){
 "UPDATE project_playbooks SET pipeline=?2,stages=?3,revision=?4 WHERE project=?1 AND revision=?5"
 }else{
 "INSERT INTO project_playbooks(project,pipeline,stages,revision) SELECT ?1,?2,?3,?4 WHERE ?5 IS NULL ON CONFLICT(project) DO NOTHING"
 }).bind(id).bind(&p.pipeline).bind(sqlx::types::Json(&p.stages)).bind(rev).bind(p.revision).execute(pool).await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::Conflict(
            "Playbook changed. Reload before saving.".into(),
        ));
    }
    Ok(rev)
}

#[cfg(test)]
mod tests {
    use super::*;
    async fn fixture() -> (SqlitePool, Uuid) {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        let id = Uuid::new_v4();
        for sql in [
            "INSERT INTO projects(id,name,key) VALUES(?1,'Example','EX')",
            "INSERT INTO project_statuses(id,project_id,name,color) VALUES(?1,?1,'In Review','#fff')",
            "INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title) VALUES(?1,?1,1,'EX-1',?1,'Audit')",
            "INSERT INTO workspaces(id,branch) VALUES(?1,'crew')",
            "INSERT INTO issue_workspaces(id,issue_id,workspace_id) VALUES(?1,?1,?1)",
            "INSERT INTO sessions(id,workspace_id) VALUES(?1,?1)",
            "INSERT INTO execution_processes(id,session_id,status,run_reason) VALUES(?1,?1,'completed','codingagent')",
            "INSERT INTO crew_task_runs(execution,issue,workspace,project,revision,contract) VALUES(?1,?1,?1,?1,?1,'private')",
            "INSERT INTO crew_task_items VALUES(?1,'Test','verified','passed')",
        ] {
            sqlx::query(sql).bind(id).execute(&pool).await.unwrap();
        }
        (pool, id)
    }
    #[tokio::test]
    async fn attention_and_retired_evidence() {
        let (pool, id) = fixture().await;
        let mission = board(&pool).await.unwrap();
        assert_eq!(
            mission["reviews"][id.to_string()]["attention"]["group"],
            "review"
        );
        let first = issue_history(&pool, id).await.unwrap();
        assert_eq!(first["runs"][0]["items"][0]["state"], "verified");
        assert_eq!(first["runs"][0]["retired"], false);
        assert!(!first.to_string().contains("private"));
        sqlx::query("UPDATE issues SET title='New scope'")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            issue_history(&pool, id).await.unwrap()["runs"][0]["retired"],
            true
        );
    }
    #[tokio::test]
    async fn model_coverage_excludes_stale_and_dropped() {
        let (pool, id) = fixture().await;
        sqlx::query("INSERT INTO execution_processes(id,session_id,run_reason,dropped,started_at) VALUES(randomblob(16),?1,'codingagent',0,datetime('now','-2 days')),(randomblob(16),?1,'codingagent',1,datetime('now'))").bind(id).execute(&pool).await.unwrap();
        let m = measure(&pool).await.unwrap();
        assert_eq!(m.len(), 1);
        assert_eq!((m[0].runs, m[0].measured, m[0].cost), (1, 0, None));
        sqlx::query("INSERT INTO remediation_usage(execution,input,output,cost,source) VALUES(?1,11,1,0,'cli')").bind(id).execute(&pool).await.unwrap();
        let m = measure(&pool).await.unwrap();
        assert_eq!((m[0].measured, m[0].priced, m[0].cost), (1, 1, Some(0.0)));
    }
    #[tokio::test]
    async fn playbook_conflict_validation_and_project_scope() {
        let (pool, id) = fixture().await;
        let list = [pipelines::parse_pipeline(
            "quick",
            include_str!("../../../../assets/pipelines/quick.toml"),
        )
        .unwrap()];
        let mut p = Preset {
            pipeline: "quick".into(),
            stages: vec!["implement".into()],
            revision: None,
        };
        validate(&p, &list).unwrap();
        let rev = store(&pool, id, &p).await.unwrap();
        assert!(matches!(
            store(&pool, id, &p).await,
            Err(ApiError::Conflict(_))
        ));
        p.revision = Some(rev);
        assert!(store(&pool, Uuid::new_v4(), &p).await.is_err());
        store(&pool, id, &p).await.unwrap();
        assert!(matches!(
            store(&pool, id, &p).await,
            Err(ApiError::Conflict(_))
        ));
        p.stages.push("implement".into());
        assert!(validate(&p, &list).is_err());
        p.stages = vec!["unknown".into()];
        assert!(validate(&p, &list).is_err());
        p.stages.clear();
        assert!(validate(&p, &list).is_err());
    }
}
