use std::time::Duration;

use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    middleware::from_fn_with_state,
    response::Json as ResponseJson,
    routing::{delete, get, post},
};
use db::models::{
    execution_process::{
        ExecutionProcess, ExecutionProcessError, ExecutionProcessRunReason, ExecutionProcessStatus,
    },
    scratch::DraftFollowUpData,
    session::Session,
    workspace::{Workspace, WorkspaceError},
};
use deployment::Deployment;
use executors::profile::ExecutorConfig;
use serde::{Deserialize, Serialize};
use services::services::{
    container::{ContainerService, LiveSteerAttempt},
    queued_message::{QueueStatus, QueuedMessageService},
};
use ts_rs::TS;
use utils::response::ApiResponse;
use uuid::Uuid;

use crate::{DeploymentImpl, error::ApiError, middleware::load_session_middleware};

/// Request body for queueing or steering a follow-up message.
#[derive(Debug, Deserialize, TS)]
pub struct QueueMessageRequest {
    pub message: String,
    pub executor_config: ExecutorConfig,
}

/// How a steered or promoted queue item was delivered to the session.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum SteerDeliveryKind {
    LiveMidTurn,
    SoftInterruptResumed,
    StartedFollowUp,
}

/// Response returned after promoting/steering a queued message or direct-steering.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct SteerQueueResponse {
    pub delivery: SteerDeliveryKind,
    pub queue: QueueStatus,
}

struct InterruptSteerGuard<'a>(&'a QueuedMessageService, Uuid);

impl Drop for InterruptSteerGuard<'_> {
    fn drop(&mut self) {
        self.0.clear_interrupt_steering(self.1);
    }
}

async fn has_active_session_execution(
    deployment: &DeploymentImpl,
    session_id: Uuid,
) -> Result<bool, ApiError> {
    if deployment
        .queued_message_service()
        .is_interrupt_steering(session_id)
    {
        return Ok(true);
    }
    let processes =
        ExecutionProcess::find_by_session_id(&deployment.db().pool, session_id, false).await?;
    Ok(processes.into_iter().any(|p| {
        p.status == ExecutionProcessStatus::Running
            && matches!(
                p.run_reason,
                ExecutionProcessRunReason::CodingAgent
                    | ExecutionProcessRunReason::SetupScript
                    | ExecutionProcessRunReason::CleanupScript
            )
    }))
}

/// Queue a follow-up message to be executed FIFO when the current execution finishes,
/// or run immediately if the session has already gone idle with an empty queue.
async fn queue_message(
    Extension(session): Extension<Session>,
    State(deployment): State<DeploymentImpl>,
    headers: axum::http::HeaderMap,
    Json(mut payload): Json<QueueMessageRequest>,
) -> Result<ResponseJson<ApiResponse<QueueStatus>>, ApiError> {
    if let Some(focus) = services::services::context_handoff::slash(&payload.message) {
        super::context::compact(&deployment, &session, focus).await?;
        return Ok(Json(ApiResponse::success(
            deployment.queued_message_service().get_status(session.id),
        )));
    }
    let discuss_plan = super::prepare_plan_follow_up(
        &deployment,
        &session,
        &mut payload.executor_config,
        Some(&headers),
    )
    .await?;
    let is_busy = has_active_session_execution(&deployment, session.id).await?;
    let has_prior_queue = deployment.queued_message_service().has_queued(session.id);

    if !is_busy && !has_prior_queue {
        let workspace = Workspace::find_by_id(&deployment.db().pool, session.workspace_id)
            .await?
            .ok_or(ApiError::Workspace(WorkspaceError::ValidationError(
                "Workspace not found".to_string(),
            )))?;
        match super::dispatch_follow_up(
            &deployment,
            session.clone(),
            workspace,
            payload.message.clone(),
            payload.executor_config.clone(),
            None,
            None,
            None,
            super::DispatchMode::chat(discuss_plan),
        )
        .await
        {
            Ok(_) => {
                let status = deployment.queued_message_service().get_status(session.id);
                return Ok(ResponseJson(ApiResponse::success(status)));
            }
            Err(ApiError::ExecutionProcess(ExecutionProcessError::AlreadyRunningCodingAgent {
                ..
            })) => {
                // Race: a turn started between our busy check and spawn; fall through to enqueue.
            }
            Err(err) => return Err(err),
        }
    }

    let data = DraftFollowUpData {
        discuss_plan,
        message: payload.message,
        executor_config: payload.executor_config,
    };

    deployment
        .queued_message_service()
        .enqueue_message(session.id, data);

    let status = deployment.queued_message_service().get_status(session.id);
    Ok(ResponseJson(ApiResponse::success(status)))
}

/// Clear all queued follow-up messages for a session.
async fn cancel_queued_message(
    Extension(session): Extension<Session>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<QueueStatus>>, ApiError> {
    deployment
        .queued_message_service()
        .clear_session(session.id);

    Ok(ResponseJson(ApiResponse::success(QueueStatus::Empty)))
}

/// Remove a single queued follow-up message by id.
async fn remove_queued_item(
    Path((session_id, item_id)): Path<(Uuid, Uuid)>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<QueueStatus>>, ApiError> {
    let session = Session::find_by_id(&deployment.db().pool, session_id)
        .await?
        .ok_or(ApiError::Session(
            db::models::session::SessionError::NotFound,
        ))?;

    deployment
        .queued_message_service()
        .take_by_id(session.id, item_id);

    let status = deployment.queued_message_service().get_status(session.id);
    Ok(ResponseJson(ApiResponse::success(status)))
}

/// Get the current queue status for a session.
async fn get_queue_status(
    Extension(session): Extension<Session>,
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<QueueStatus>>, ApiError> {
    let status = deployment.queued_message_service().get_status(session.id);

    Ok(ResponseJson(ApiResponse::success(status)))
}

pub(super) async fn execute_steer_for_session(
    deployment: &DeploymentImpl,
    session: &Session,
    data: DraftFollowUpData,
) -> Result<SteerDeliveryKind, ApiError> {
    crate::captain_loop::record_prompt_turn_source(session.id, &data.message);
    let pool = &deployment.db().pool;

    if let Some(running_proc) =
        ExecutionProcess::find_latest_running_coding_agent_for_session(pool, session.id).await?
    {
        super::check_live_phase(&data.executor_config, running_proc.executor_action().ok())?;
        match deployment
            .container()
            .try_steer_running_process(&running_proc, &data.message)
            .await?
        {
            LiveSteerAttempt::DeliveredInPlace => return Ok(SteerDeliveryKind::LiveMidTurn),
            LiveSteerAttempt::NeedsSoftInterrupt => {
                deployment
                    .queued_message_service()
                    .mark_interrupt_steering(session.id);
                let _guard = InterruptSteerGuard(deployment.queued_message_service(), session.id);

                services::services::plan_first::activity::stop_request(
                    &deployment.db().pool,
                    None,
                    Some(running_proc.id),
                    "system",
                    "steer",
                )
                .await;
                if let Err(err) = deployment
                    .container()
                    .stop_execution(&running_proc, ExecutionProcessStatus::Killed)
                    .await
                {
                    tracing::warn!(
                        "Soft-interrupt stop_execution for {} returned error (continuing to resume): {}",
                        running_proc.id,
                        err
                    );
                }

                let workspace = Workspace::find_by_id(pool, session.workspace_id)
                    .await?
                    .ok_or(ApiError::Workspace(WorkspaceError::ValidationError(
                        "Workspace not found".to_string(),
                    )))?;
                let _ = super::dispatch_follow_up(
                    deployment,
                    session.clone(),
                    workspace,
                    data.message,
                    data.executor_config,
                    None,
                    None,
                    None,
                    super::DispatchMode::chat(data.discuss_plan),
                )
                .await?;
                return Ok(SteerDeliveryKind::SoftInterruptResumed);
            }
            LiveSteerAttempt::NotRunningOrFinishing => {
                // Wait briefly for the finishing process's exit monitor to settle in DB.
                for _ in 0..30 {
                    if !ExecutionProcess::has_running_coding_agent_for_session(pool, session.id)
                        .await?
                    {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }

                // If another process (e.g. a previously queued turn) started while we waited,
                // try steering that active process in-place before falling back.
                if let Some(newer_proc) =
                    ExecutionProcess::find_latest_running_coding_agent_for_session(pool, session.id)
                        .await?
                {
                    super::check_live_phase(
                        &data.executor_config,
                        newer_proc.executor_action().ok(),
                    )?;
                    match deployment
                        .container()
                        .try_steer_running_process(&newer_proc, &data.message)
                        .await?
                    {
                        LiveSteerAttempt::DeliveredInPlace => {
                            return Ok(SteerDeliveryKind::LiveMidTurn);
                        }
                        LiveSteerAttempt::NeedsSoftInterrupt => {
                            deployment
                                .queued_message_service()
                                .mark_interrupt_steering(session.id);
                            let _guard = InterruptSteerGuard(
                                deployment.queued_message_service(),
                                session.id,
                            );
                            services::services::plan_first::activity::stop_request(
                                &deployment.db().pool,
                                None,
                                Some(newer_proc.id),
                                "system",
                                "steer",
                            )
                            .await;
                            let _ = deployment
                                .container()
                                .stop_execution(&newer_proc, ExecutionProcessStatus::Killed)
                                .await;
                        }
                        LiveSteerAttempt::NotRunningOrFinishing => {}
                    }
                }
            }
        }
    }

    let workspace = Workspace::find_by_id(pool, session.workspace_id)
        .await?
        .ok_or(ApiError::Workspace(WorkspaceError::ValidationError(
            "Workspace not found".to_string(),
        )))?;
    let _ = super::dispatch_follow_up(
        deployment,
        session.clone(),
        workspace,
        data.message,
        data.executor_config,
        None,
        None,
        None,
        super::DispatchMode::chat(data.discuss_plan),
    )
    .await?;
    Ok(SteerDeliveryKind::StartedFollowUp)
}

/// Promote a specific queued message into an immediate live mid-turn steer
/// (or start it right away if the session is idle).
async fn steer_queued_item(
    Path((session_id, item_id)): Path<(Uuid, Uuid)>,
    State(deployment): State<DeploymentImpl>,
    headers: axum::http::HeaderMap,
) -> Result<ResponseJson<ApiResponse<SteerQueueResponse>>, ApiError> {
    let session = Session::find_by_id(&deployment.db().pool, session_id)
        .await?
        .ok_or(ApiError::Session(
            db::models::session::SessionError::NotFound,
        ))?;

    let Some(mut item) = deployment
        .queued_message_service()
        .take_by_id(session.id, item_id)
    else {
        return Err(ApiError::NotFound("Queued message not found".to_string()));
    };

    item.data.discuss_plan = match super::prepare_plan_follow_up(
        &deployment,
        &session,
        &mut item.data.executor_config,
        Some(&headers),
    )
    .await
    {
        Ok(target) => target,
        Err(err) => {
            deployment
                .queued_message_service()
                .requeue_front(session.id, item);
            return Err(err);
        }
    };

    let item_backup = item.clone();
    let delivery = match execute_steer_for_session(&deployment, &session, item.data).await {
        Ok(delivery) => delivery,
        Err(err) => {
            deployment
                .queued_message_service()
                .requeue_front(session.id, item_backup);
            return Err(err);
        }
    };
    let queue = deployment.queued_message_service().get_status(session.id);
    Ok(ResponseJson(ApiResponse::success(SteerQueueResponse {
        delivery,
        queue,
    })))
}

/// Direct steer endpoint for CLI/TUI callers without first pushing onto the queue.
pub(super) async fn steer_session_direct(
    Extension(session): Extension<Session>,
    State(deployment): State<DeploymentImpl>,
    headers: axum::http::HeaderMap,
    Json(mut payload): Json<QueueMessageRequest>,
) -> Result<ResponseJson<ApiResponse<SteerQueueResponse>>, ApiError> {
    if services::services::context_handoff::slash(&payload.message).is_some() {
        return Err(ApiError::BadRequest(
            "Use context_compact instead of steering".into(),
        ));
    }
    let discuss_plan = super::prepare_plan_follow_up(
        &deployment,
        &session,
        &mut payload.executor_config,
        Some(&headers),
    )
    .await?;
    let data = DraftFollowUpData {
        discuss_plan,
        message: payload.message,
        executor_config: payload.executor_config,
    };
    let delivery = execute_steer_for_session(&deployment, &session, data).await?;
    let queue = deployment.queued_message_service().get_status(session.id);
    Ok(ResponseJson(ApiResponse::success(SteerQueueResponse {
        delivery,
        queue,
    })))
}

pub(super) fn router(deployment: &DeploymentImpl) -> Router<DeploymentImpl> {
    let root_router = Router::new()
        .route(
            "/",
            get(get_queue_status)
                .post(queue_message)
                .delete(cancel_queued_message),
        )
        .layer(from_fn_with_state(
            deployment.clone(),
            load_session_middleware,
        ));

    let item_router = Router::new()
        .route("/{item_id}", delete(remove_queued_item))
        .route("/{item_id}/steer", post(steer_queued_item));

    root_router.merge(item_router)
}
