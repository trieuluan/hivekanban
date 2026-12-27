use super::*;
use serde_json::{Value, json};
use services::services::context_handoff::{self as handoff, Options};

use services::services::captain_policy::Policy;

use services::services::captain_routing::{self, Dispatch, Route};

pub(super) async fn dispatch(
    State(deployment): State<DeploymentImpl>,
    Json(input): Json<Dispatch>,
) -> Result<ResponseJson<ApiResponse<Route>>, ApiError> {
    let default = deployment.config().read().await.executor_profile.executor;
    let route = Policy::read()
        .and_then(|p| p.dispatch(input, default, &captain_routing::profiles()))
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(route)))
}

pub(super) async fn policy(
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let current = Policy::read().map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(
        json!({"current":current,"profiles":captain_routing::profiles(),"system_default":deployment.config().read().await.executor_profile.executor,"defaults":Policy::default(),"targets":handoff::targets()}),
    )))
}
pub(super) async fn save_policy(
    Json(policy): Json<Policy>,
) -> Result<ResponseJson<ApiResponse<Policy>>, ApiError> {
    policy
        .save()
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(policy)))
}

#[derive(Deserialize)]
pub(super) struct Operation {
    pub op: String,
}

pub(super) async fn compact(
    deployment: &DeploymentImpl,
    session: &Session,
    focus: &str,
) -> Result<Value, ApiError> {
    let pool = &deployment.db().pool;
    let error = |e: anyhow::Error| ApiError::BadRequest(e.to_string());
    if ExecutionProcess::has_running_coding_agent_for_session(pool, session.id).await? {
        handoff::defer(pool, session.id, focus)
            .await
            .map_err(error)?;
        return Ok(json!({"deferred":true}));
    }
    handoff::apply(
        deployment.container(),
        session,
        "compact",
        Options {
            focus: focus.into(),
            ..Default::default()
        },
    )
    .await
    .map_err(error)
}

pub(super) async fn action(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
    Query(Operation { op }): Query<Operation>,
    Json(options): Json<Options>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let pool = &deployment.db().pool;
    let id = session.id;
    let error = |e: anyhow::Error| ApiError::BadRequest(e.to_string());
    let result = match op.as_str() {
        "status" | "checkpoints" | "policy" => {
            let mut status = handoff::status(pool, &session, op == "checkpoints")
                .await
                .map_err(error)?;
            status["brief_locale"] = json!(language(deployment.config().read().await.language));
            if let Some(usage) = deployment.llm_inspector().get_session_telemetry(id) {
                status["usage"] = json!(usage);
            }
            if op == "policy" {
                let available = captain_routing::profiles();
                let default = deployment.config().read().await.executor_profile.executor;
                status["system_default"] = json!(default);
                if let Some(last) =
                    ExecutionProcess::latest_executor_profile_for_session(pool, id).await?
                {
                    let failed:bool=sqlx::query_scalar("SELECT status='failed' FROM execution_processes WHERE session_id=? AND dropped=0 AND run_reason='codingagent' ORDER BY created_at DESC LIMIT 1").bind(id).fetch_optional(pool).await?.unwrap_or(false);
                    status["escalation"] = json!(captain_routing::escalation(
                        &status, &last, failed, default, &available
                    ));
                    status["last_profile"] = json!(last);
                }
                status["profiles"] = json!(available);
                if let Some(models) = handoff_models::options(&deployment, &session).await? {
                    status["handoff_models"] = json!(models);
                }
            }
            status["queued"] = json!(deployment.queued_message_service().list_messages(id).len());
            status["running"] =
                json!(ExecutionProcess::has_running_coding_agent_for_session(pool, id).await?);
            if op == "policy" {
                status.as_object_mut().unwrap().remove("usage");
            }
            status
        }
        "settings" => {
            handoff::set_policy(
                pool,
                id,
                options
                    .automatic
                    .ok_or_else(|| ApiError::BadRequest("Missing automatic".into()))?,
            )
            .await
            .map_err(error)?;
            json!({"saved":true})
        }
        "request-restore" => {
            let checkpoint = options
                .checkpoint
                .ok_or_else(|| ApiError::BadRequest("Missing checkpoint".into()))?;
            let valid:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM context_checkpoints WHERE id=? AND (source=? OR target=?))").bind(checkpoint).bind(id).bind(id).fetch_one(pool).await?;
            if !valid {
                return Err(ApiError::BadRequest("Unknown checkpoint".into()));
            }
            sqlx::query("INSERT INTO context_policy(session_id,restore_id) VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET restore_id=excluded.restore_id").bind(id).bind(checkpoint).execute(pool).await?;
            json!({"awaiting_owner":true,"checkpoint":checkpoint})
        }
        "dismiss" => {
            sqlx::query("UPDATE context_policy SET restore_id=NULL WHERE session_id=?")
                .bind(id)
                .execute(pool)
                .await?;
            json!({"dismissed":true})
        }
        "compact" => compact(&deployment, &session, &options.focus).await?,
        "preview" | "handoff" | "restore" | "captain-handoff" | "captain-quota"
        | "captain-stall" => {
            if op.starts_with("captain-")
                && !deployment
                    .queued_message_service()
                    .list_messages(id)
                    .is_empty()
            {
                return Err(ApiError::BadRequest("Wait for queued messages".into()));
            }
            handoff::apply(deployment.container(), &session, &op, options)
                .await
                .map_err(error)?
        }
        _ => return Err(ApiError::BadRequest("Unknown context action".into())),
    };
    Ok(ResponseJson(ApiResponse::success(result)))
}

use services::services::config::UiLanguage;
use std::sync::atomic::{AtomicU8, Ordering};

// Browser mode has no server-side locale until the UI reports its resolved language.
static BROWSER_LANG: AtomicU8 = AtomicU8::new(0);
pub(super) async fn ui_language(
    Json(locale): Json<String>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    BROWSER_LANG.store(
        match locale.as_str() {
            "en" => 1,
            "vi" => 2,
            _ => return Err(ApiError::BadRequest("Unsupported locale".into())),
        },
        Ordering::Relaxed,
    );
    Ok(ResponseJson(ApiResponse::success(())))
}
fn language(config: UiLanguage) -> Option<&'static str> {
    match config {
        UiLanguage::Browser => match BROWSER_LANG.load(Ordering::Relaxed) {
            1 => Some("en"),
            2 => Some("vi"),
            _ => None,
        },
        UiLanguage::Vi => Some("vi"),
        _ => Some("en"),
    }
}

use services::services::remediation;
// Subscribe before looking up the issue. A refresh on connect also repairs
// events missed while the Electron window was asleep or disconnected.
pub(super) async fn activity_events(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
) -> Result<
    axum::response::Sse<
        impl futures_util::Stream<Item = Result<axum::response::sse::Event, std::convert::Infallible>>,
    >,
    ApiError,
> {
    use axum::response::{
        Sse,
        sse::{Event, KeepAlive},
    };
    use tokio::sync::broadcast::error::RecvError;
    let changes = remediation::subscribe();
    let captain: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=? AND kind='orchestrator' AND archived=0)",
    )
    .bind(session.workspace_id)
    .fetch_one(&deployment.db().pool)
    .await?;
    let issue = db::models::issue_workspace::IssueWorkspace::find_issue_and_project_by_workspace(
        &deployment.db().pool,
        session.workspace_id,
    )
    .await?
    .map(|(issue, _)| issue);
    let stream = futures_util::stream::unfold(changes, move |mut changes| async move {
        loop {
            match changes.recv().await {
                Ok(id) if !captain && Some(id) != issue => continue,
                Err(RecvError::Closed) => return None,
                Ok(_) | Err(RecvError::Lagged(_)) => {
                    return Some((Ok(Event::default().data("refresh")), changes));
                }
            }
        }
    });
    Ok(Sse::new(futures_util::StreamExt::fuse(stream)).keep_alive(KeepAlive::default()))
}

pub(super) async fn activity(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let pool = &deployment.db().pool;
    let result = remediation::status(pool, session.workspace_id)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;

    Ok(ResponseJson(ApiResponse::success(result)))
}

async fn owner_project(pool: &sqlx::SqlitePool, session: &Session) -> Result<Uuid, ApiError> {
    sqlx::query_scalar("SELECT captain_project_id FROM workspaces WHERE id=? AND archived=0 AND kind='orchestrator' AND captain_project_id IS NOT NULL")
 .bind(session.workspace_id).fetch_optional(pool).await?.ok_or_else(||ApiError::BadRequest("Project Captain required".into()))
}

pub(super) async fn inbox(
    State(d): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let pool = &d.db().pool;
    let project = owner_project(pool, &session).await?;
    let rows:Vec<(Uuid,String,Uuid,String)>=sqlx::query_as("SELECT i.id,i.simple_id,h.token,h.reason FROM execution_holds h JOIN issues i ON i.id=h.issue WHERE i.project_id=? ORDER BY i.issue_number")
 .bind(project).fetch_all(pool).await?;
    Ok(ResponseJson(ApiResponse::success(Value::Array(rows.into_iter().map(|(issue,card,id,reason)|json!({"issue":issue,"simple_id":card,"id":id,"finding":{"waiting":true,"reason":reason}})).collect()))))
}

#[derive(Deserialize)]
pub(super) struct Release {
    issue: Uuid,
    id: Uuid,
}

// Owner UI only. Release never dispatches a worker or replays a previous action.
pub(super) async fn release(
    State(d): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
    Json(input): Json<Release>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    let pool = &d.db().pool;
    let project = owner_project(pool, &session).await?;
    let mut tx = pool.begin().await?;
    let reason:Option<String>=sqlx::query_scalar("DELETE FROM execution_holds WHERE issue=? AND token=? AND EXISTS(SELECT 1 FROM issues i WHERE i.id=execution_holds.issue AND i.project_id=?) RETURNING reason")
 .bind(input.issue).bind(input.id).bind(project).fetch_optional(&mut *tx).await?;
    match reason.as_deref() {
        None => return Err(ApiError::BadRequest("Review changed or unavailable".into())),
        Some("owner_pause") => {
            sqlx::query("UPDATE remediation_findings SET paused=0,version=version+1 WHERE issue=? AND paused=1 AND kind!='PASS'").bind(input.issue).execute(&mut *tx).await?;
        }
        _ => (),
    }
    tx.commit().await?;
    remediation::changed_card(input.issue);
    Ok(ResponseJson(ApiResponse::success(())))
}
