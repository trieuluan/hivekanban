//! Embedded 9router endpoints (ADR-026). Settings (`auto_start`, `port`) are
//! part of `Config.nine_router` and saved through the regular config route.

use axum::{
    Router,
    extract::{Query, State},
    response::Json as ResponseJson,
    routing::{get, post},
};
use deployment::Deployment;
use serde::Deserialize;
use services::services::nine_router::{
    self, ComboSuggestions, ModelCheck, NineRouterError, NineRouterLogs, NineRouterSettings,
    NineRouterStatus,
};
use ts_rs::TS;
use utils::response::ApiResponse;

use crate::{DeploymentImpl, error::ApiError};

type StatusResponse = Result<ResponseJson<ApiResponse<NineRouterStatus>>, ApiError>;

async fn settings(deployment: &DeploymentImpl) -> NineRouterSettings {
    deployment.config().read().await.nine_router.clone()
}

fn to_api_error(err: NineRouterError) -> ApiError {
    match err {
        NineRouterError::InstallInProgress
        | NineRouterError::AlreadyRunning(_)
        | NineRouterError::External(_)
        | NineRouterError::UpToDate(_) => ApiError::Conflict(err.to_string()),
        NineRouterError::Io(e) => ApiError::Io(e),
        other => ApiError::BadRequest(other.to_string()),
    }
}

async fn status_response(deployment: &DeploymentImpl) -> StatusResponse {
    let status = nine_router::status(&settings(deployment).await, false).await;
    Ok(ResponseJson(ApiResponse::success(status)))
}

#[derive(Deserialize)]
struct StatusQuery {
    /// Query npm for the latest version now instead of using the cache.
    #[serde(default)]
    check_updates: bool,
}

async fn get_status(
    State(deployment): State<DeploymentImpl>,
    Query(query): Query<StatusQuery>,
) -> StatusResponse {
    let status = nine_router::status(&settings(&deployment).await, query.check_updates).await;
    Ok(ResponseJson(ApiResponse::success(status)))
}

async fn preview(
    State(deployment): State<DeploymentImpl>,
) -> ResponseJson<ApiResponse<serde_json::Value>> {
    use executors::{
        permissions,
        profile::{ExecutorConfig, ExecutorConfigs},
    };
    use serde_json::json;
    use services::services::{captain_policy::Policy, nine_router::routing};
    let settings = settings(&deployment).await;
    let catalog = if settings.route_agents {
        nine_router::reachable_catalog(settings.port).await
    } else {
        None
    };
    let profiles = ExecutorConfigs::get_cached();
    let policy = Policy::current();
    let mut rows = Vec::new();
    for &base in profiles.executors.keys() {
        let routed = settings.routes_crew(base);
        for phase in ["plan", "implementation", "review", "captain", "fast"] {
            let captain = phase == "captain";
            let planning = phase == "plan";
            if (captain && !base.supports_captain())
                || (planning && permissions::require_plan_support(base).is_err())
            {
                continue;
            }
            let helper = phase == "fast";
            if helper
                && (!routed
                    || !matches!(
                        base,
                        executors::executors::BaseCodingAgent::ClaudeCode
                            | executors::executors::BaseCodingAgent::ClaudeCodeHeaded
                    ))
            {
                continue;
            }
            let mut cfg = ExecutorConfig::new(base);
            if !captain && !helper && !planning {
                cfg.crew_phase = Some(phase.into());
                if policy.enabled && policy.phase_agent(phase) == Some(base.to_string().as_str()) {
                    cfg.variant = policy
                        .rules
                        .variants
                        .get(phase)
                        .cloned()
                        .filter(|v| !profiles.is_plan_preset(base, v) && v != "DEFAULT");
                }
            }
            let mut unavailable =
                permissions::resolve(&mut cfg, None, planning, &profiles).is_err();
            let plan = planning
                || cfg.permission_policy == Some(executors::model_selector::PermissionPolicy::Plan);
            let role = if helper {
                nine_router::ComboRole::Fast
            } else {
                routing::launch_role(plan, phase == "review", captain)
            };
            let (pin, selected) = if helper {
                (None, None)
            } else {
                routing::model_choices(&cfg, &profiles, &policy, plan, routed)
            };
            let mut router = settings.clone();
            if routed {
                if let Some(roles) = catalog
                    .as_ref()
                    .and_then(|c| c.roles_for(&settings, selected.as_deref()).ok())
                {
                    router.roles = roles;
                } else {
                    unavailable = true;
                }
            }
            let source = if pin.is_some() {
                "profile"
            } else if selected.is_some() {
                "phase"
            } else if routed {
                "role"
            } else {
                "native"
            };
            let model = pin
                .or(selected)
                .or_else(|| routing::agent_route(base, &router, role, false).and_then(|r| r.model));
            if routed
                && model.as_deref().is_some_and(|m| {
                    m.starts_with("auto/")
                        && !catalog.as_ref().is_some_and(|c| {
                            c.combos
                                .iter()
                                .any(|name| name == m.split('~').next().unwrap_or(m))
                        })
                })
            {
                unavailable = true;
            }
            rows.push(json!({
                "agent": base.to_string(),
                "phase": phase,
                "profile": if helper {"—"} else {cfg.variant.as_deref().unwrap_or("DEFAULT")},
                "role": role.combo_name(),
                "routed": routed,
                "source": source,
                "model": model,
                "unavailable": unavailable
            }));
        }
    }
    ResponseJson(ApiResponse::success(json!(rows)))
}

async fn install(State(deployment): State<DeploymentImpl>) -> StatusResponse {
    nine_router::install(&settings(&deployment).await)
        .await
        .map_err(to_api_error)?;
    status_response(&deployment).await
}

async fn start(State(deployment): State<DeploymentImpl>) -> StatusResponse {
    nine_router::start(&settings(&deployment).await)
        .await
        .map_err(to_api_error)?;
    status_response(&deployment).await
}

async fn stop(State(deployment): State<DeploymentImpl>) -> StatusResponse {
    nine_router::stop(&settings(&deployment).await)
        .await
        .map_err(to_api_error)?;
    status_response(&deployment).await
}

async fn restart(State(deployment): State<DeploymentImpl>) -> StatusResponse {
    nine_router::restart(&settings(&deployment).await)
        .await
        .map_err(to_api_error)?;
    status_response(&deployment).await
}

async fn update(State(deployment): State<DeploymentImpl>) -> StatusResponse {
    nine_router::update(&settings(&deployment).await)
        .await
        .map_err(to_api_error)?;
    status_response(&deployment).await
}

async fn rollback(State(deployment): State<DeploymentImpl>) -> StatusResponse {
    nine_router::rollback(&settings(&deployment).await)
        .await
        .map_err(to_api_error)?;
    status_response(&deployment).await
}

async fn get_suggestions(
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<ComboSuggestions>>, ApiError> {
    let suggestions = nine_router::suggestions(&settings(&deployment).await)
        .await
        .map_err(to_api_error)?;
    Ok(ResponseJson(ApiResponse::success(suggestions)))
}

#[derive(Debug, Deserialize, TS)]
pub struct ApplyComboRequest {
    pub name: String,
    pub models: Vec<String>,
}

async fn apply_combo(
    State(deployment): State<DeploymentImpl>,
    axum::Json(body): axum::Json<ApplyComboRequest>,
) -> Result<ResponseJson<ApiResponse<ComboSuggestions>>, ApiError> {
    let settings = settings(&deployment).await;
    nine_router::apply_combo(&settings, &body.name, &body.models)
        .await
        .map_err(to_api_error)?;
    let suggestions = nine_router::suggestions(&settings)
        .await
        .map_err(to_api_error)?;
    Ok(ResponseJson(ApiResponse::success(suggestions)))
}

#[derive(Debug, Deserialize, TS)]
pub struct ComboStrategyRequest {
    /// `fallback` (keeps prompt caches warm) or `round-robin`.
    pub strategy: String,
}

async fn set_combo_strategy(
    State(deployment): State<DeploymentImpl>,
    axum::Json(body): axum::Json<ComboStrategyRequest>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    let settings = settings(&deployment).await;
    nine_router::set_combo_strategy(&settings, &body.strategy)
        .await
        .map_err(to_api_error)?;
    Ok(ResponseJson(ApiResponse::success(())))
}

#[derive(Debug, Deserialize, TS)]
pub struct SessionRotationRequest {
    pub enabled: bool,
}

/// Combo name → number of rotations now in 9router.
async fn set_session_rotation(
    State(deployment): State<DeploymentImpl>,
    axum::Json(body): axum::Json<SessionRotationRequest>,
) -> Result<ResponseJson<ApiResponse<std::collections::HashMap<String, usize>>>, ApiError> {
    let settings = settings(&deployment).await;
    let counts = nine_router::set_session_rotation(&settings, body.enabled)
        .await
        .map_err(to_api_error)?;
    Ok(ResponseJson(ApiResponse::success(counts)))
}

#[derive(Debug, Deserialize, TS)]
pub struct UndoComboRequest {
    pub name: String,
}

async fn undo_combo(
    State(deployment): State<DeploymentImpl>,
    axum::Json(body): axum::Json<UndoComboRequest>,
) -> Result<ResponseJson<ApiResponse<ComboSuggestions>>, ApiError> {
    let settings = settings(&deployment).await;
    nine_router::undo_combo(&settings, &body.name)
        .await
        .map_err(to_api_error)?;
    let suggestions = nine_router::suggestions(&settings)
        .await
        .map_err(to_api_error)?;
    Ok(ResponseJson(ApiResponse::success(suggestions)))
}

#[derive(Debug, Deserialize, TS)]
pub struct VerifyModelsRequest {
    pub models: Vec<String>,
}

async fn verify_models(
    State(deployment): State<DeploymentImpl>,
    axum::Json(body): axum::Json<VerifyModelsRequest>,
) -> Result<ResponseJson<ApiResponse<Vec<ModelCheck>>>, ApiError> {
    let checks = nine_router::verify_models(&settings(&deployment).await, &body.models)
        .await
        .map_err(to_api_error)?;
    Ok(ResponseJson(ApiResponse::success(checks)))
}

#[derive(Debug, Deserialize, TS)]
pub struct UnblockModelRequest {
    pub id: String,
}

async fn unblock_model(
    State(deployment): State<DeploymentImpl>,
    axum::Json(body): axum::Json<UnblockModelRequest>,
) -> Result<ResponseJson<ApiResponse<ComboSuggestions>>, ApiError> {
    let settings = settings(&deployment).await;
    nine_router::unblock_model(&settings, &body.id)
        .await
        .map_err(to_api_error)?;
    let suggestions = nine_router::suggestions(&settings)
        .await
        .map_err(to_api_error)?;
    Ok(ResponseJson(ApiResponse::success(suggestions)))
}

#[derive(Deserialize)]
struct LogsQuery {
    limit: Option<usize>,
}

async fn get_logs(
    Query(query): Query<LogsQuery>,
) -> Result<ResponseJson<ApiResponse<NineRouterLogs>>, ApiError> {
    let logs = nine_router::logs(query.limit.unwrap_or(300)).await;
    Ok(ResponseJson(ApiResponse::success(logs)))
}

pub(super) fn router() -> Router<DeploymentImpl> {
    Router::new()
        .route("/router/status", get(get_status))
        .route("/router/preview", get(preview))
        .route("/router/logs", get(get_logs))
        .route("/router/install", post(install))
        .route("/router/start", post(start))
        .route("/router/stop", post(stop))
        .route("/router/restart", post(restart))
        .route("/router/update", post(update))
        .route("/router/rollback", post(rollback))
        .route("/router/suggestions", get(get_suggestions))
        .route("/router/combos", post(apply_combo))
        .route("/router/combos/undo", post(undo_combo))
        .route("/router/combo-strategy", post(set_combo_strategy))
        .route("/router/session-rotation", post(set_session_rotation))
        .route("/router/models/verify", post(verify_models))
        .route("/router/models/unblock", post(unblock_model))
}
