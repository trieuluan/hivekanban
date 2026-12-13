use super::*;
use serde_json::{Value, json};
use services::services::context_handoff::{self as handoff, Options};

use services::services::captain_policy::Policy;

pub(super) async fn policy() -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let current = Policy::read().map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(
        json!({"current":current,"defaults":Policy::default(),"targets":handoff::targets()}),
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
            if let Some(usage) = deployment.llm_inspector().get_session_telemetry(id) {
                status["usage"] = json!(usage);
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
pub(super) async fn report(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
    Json(report): Json<remediation::Report>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let result = remediation::report(&deployment.db().pool, session.workspace_id, report)
        .await
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ResponseJson(ApiResponse::success(result)))
}
pub(super) async fn decide(
    State(deployment): State<DeploymentImpl>,
    Extension(session): Extension<Session>,
    Json(decision): Json<remediation::Decision>,
) -> Result<ResponseJson<ApiResponse<Value>>, ApiError> {
    let result = remediation::decide(&deployment.db().pool, session.workspace_id, decision)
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
