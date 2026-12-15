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
        "preview" | "handoff" | "restore" | "captain-handoff" | "captain-quota" => {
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
    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

pub(super) async fn activity(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let pool = &deployment.db().pool;
    let mut result = remediation::status(pool, session.workspace_id)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    if result["items"].as_array().is_some_and(|items| {
        items
            .iter()
            .any(|f| f["grant_once"] == true || f["tier"] == "captain")
    }) {
        let captains:Vec<Uuid>=sqlx::query_scalar("SELECT w.id FROM workspaces w WHERE w.kind='orchestrator' AND w.archived=0 AND
            (w.captain_project_id IS NULL OR w.captain_project_id=(SELECT i.project_id FROM issue_workspaces iw JOIN issues i ON i.id=iw.issue_id WHERE iw.workspace_id=?))")
            .bind(session.workspace_id).fetch_all(pool).await?;
        result["captain_loop"] = json!(
            captains
                .into_iter()
                .any(|id| crate::captain_loop::active(id).is_some())
        );
    }
    Ok(ResponseJson(ApiResponse::success(result)))
}

pub(super) async fn inspection_rules(
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let v = remediation::inspection::rules(&deployment.db().pool)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(v)))
}
pub(super) async fn revoke_inspection(
    State(deployment): State<DeploymentImpl>,
    Json(id): Json<Uuid>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let v = remediation::inspection::revoke(&deployment.db().pool, id)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(v)))
}

pub(super) async fn owner_turn(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
    Json(message): Json<String>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let result = remediation::delegation::owner::stage(&deployment.db().pool, session.id, &message)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(json!({"marker":result}))))
}

pub(super) async fn delegate(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
    Json(proposal): Json<remediation::delegation::owner::Proposal>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let router = deployment.config().read().await.nine_router.clone();
    let result = remediation::delegation::owner::resolve(
        &deployment.db().pool,
        session.id,
        proposal,
        &router,
    )
    .await
    .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(result)))
}

pub(super) async fn inspect(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
    Json(request): Json<remediation::inspection::Request>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    if request.tables.is_some() && request.task_goal.is_none() {
        return Err(ApiError::BadRequest("Tables require a schema task".into()));
    }
    let result = if let Some(id) = request.task_goal {
        if request.discover || request.proposal.is_some() || request.version != 0 {
            return Err(ApiError::BadRequest("Use a task goal alone".into()));
        }
        remediation::delegation::execute(
            &deployment.db().pool,
            &session,
            id,
            &request.code,
            request.tables,
        )
        .await
    } else if request.discover {
        if request.proposal.is_some() {
            return Err(ApiError::BadRequest(
                "Discovery cannot propose or run checks".into(),
            ));
        }
        remediation::discovery::discover(
            &deployment.db().pool,
            &session,
            &request.code,
            request.version,
        )
        .await
    } else if let Some(recipe) = request.proposal {
        remediation::inspection::propose(
            &deployment.db().pool,
            &session,
            request.code,
            request.version,
            recipe,
        )
        .await
    } else {
        remediation::inspection::run(
            &deployment.db().pool,
            &session,
            request.code,
            request.version,
            None,
        )
        .await
    }
    .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(result)))
}
pub(super) async fn owner_inspection(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
    Json(request): Json<remediation::inspection::OwnerAction>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let result = remediation::inspection::owner(&deployment.db().pool, &session, request)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(result)))
}

pub(super) async fn offline_setup(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
    headers: axum::http::HeaderMap,
    Json(request): Json<remediation::offline::Request>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    if headers.get("sec-fetch-site").and_then(|h| h.to_str().ok()) != Some("same-origin")
        || headers
            .get("x-hive-owner-confirm")
            .and_then(|h| h.to_str().ok())
            != Some("offline-setup")
    {
        return Err(ApiError::BadRequest(
            "Explicit local confirmation required".into(),
        ));
    }
    let result = remediation::offline::run(deployment.db().pool.clone(), session, request)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(result)))
}

pub(super) async fn report(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
    Json(report): Json<remediation::Report>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let code = report.code.clone();
    let result = remediation::report_for_session(&deployment.db().pool, &session, report)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    // Prepare for the owner even when the workspace is not mounted.
    let config = deployment.config().read().await;
    if let Some(locale) = language(config.language)
        && let Some(item) = result["items"].as_array().and_then(|items| {
            items
                .iter()
                .find(|f| f["code"] == code && f["waiting"] == true)
        })
        && item["brief"]["locale"] != locale
        && let Some(version) = item["version"].as_i64()
    {
        let request = remediation::localized::Request {
            code,
            version,
            locale: locale.into(),
        };
        let pool = deployment.db().pool.clone();
        let router = config.nine_router.clone();
        tokio::spawn(async move {
            if let Err(error) =
                remediation::localized::resolve(&pool, session.workspace_id, request, &router).await
            {
                tracing::debug!(%error,"Decision brief preparation skipped");
            }
        });
    }
    Ok(ResponseJson(ApiResponse::success(result)))
}
pub(super) async fn decide(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
    Json(decision): Json<remediation::Decision>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let result = remediation::decide(&deployment.db().pool, session.id, decision)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(result)))
}

#[derive(serde::Deserialize)]
pub(super) struct Delta {
    code: String,
}

pub(super) async fn delta(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
    Json(input): Json<Delta>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let result = remediation::delta(&deployment.db().pool, &session, &input.code)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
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

pub(super) async fn brief(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
    Json(input): Json<remediation::localized::Request>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let router = {
        let config = deployment.config().read().await;
        if !matches!(config.language, UiLanguage::Browser)
            && language(config.language) != Some(input.locale.as_str())
        {
            return Err(ApiError::BadRequest(
                "Refresh the interface language".into(),
            ));
        }
        config.nine_router.clone()
    };
    let result = remediation::localized::resolve(
        &deployment.db().pool,
        session.workspace_id,
        input,
        &router,
    )
    .await
    .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(result)))
}

pub(super) async fn inbox(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let mut rows = remediation::proposals::inbox(&deployment.db().pool, session.id)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    if let Some(rows) = rows.as_array_mut() {
        for row in rows {
            row["captain_loop"] =
                json!(crate::captain_loop::active(session.workspace_id).is_some());
        }
    }
    Ok(ResponseJson(ApiResponse::success(rows)))
}

pub(super) async fn proposal(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
    Json(input): Json<remediation::proposals::Proposal>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let locale = language(deployment.config().read().await.language);
    if locale.is_none() || input.brief.locale.as_deref() != locale {
        return Err(ApiError::BadRequest(
            "Use context_status.brief_locale".into(),
        ));
    }
    let result = remediation::proposals::replace(&deployment.db().pool, &session, input)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(result)))
}

pub(super) async fn remind(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
    Json(input): Json<remediation::proposals::Reminder>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    remediation::proposals::remind(&deployment.db().pool, &session, input)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(())))
}

pub(super) async fn plan_preview(
    State(deployment): State<DeploymentImpl>,
    Extension(s): Extension<Session>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let value = remediation::plan_run::preview(&deployment.db().pool, &s)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(value)))
}
pub(super) async fn plan_approve(
    State(deployment): State<DeploymentImpl>,
    Extension(s): Extension<Session>,
    headers: axum::http::HeaderMap,
    Json(request): Json<remediation::plan_run::Consent>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    if headers.get("sec-fetch-site").and_then(|h| h.to_str().ok()) != Some("same-origin")
        || headers
            .get("x-hive-owner-confirm")
            .and_then(|h| h.to_str().ok())
            != Some("isolated-test")
    {
        return Err(ApiError::BadRequest(
            "Explicit local confirmation required".into(),
        ));
    }
    let value = remediation::plan_run::approve(deployment.db().pool.clone(), s, request)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(value)))
}
