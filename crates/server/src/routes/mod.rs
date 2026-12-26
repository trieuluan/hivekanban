//! Route boundary rule (ADR-016 follow-up).
//!
//! MCP-facing routes live under `/api/*` and return the `ApiResponse`
//! envelope (`{ success, data, message }`). The MCP client deserializes
//! every response into `ApiResponseEnvelope<T>` and rejects anything
//! missing the `success` field — a `/api/*` route returning a bare shape
//! silently breaks the MCP tool at runtime (the original P0 bug; the
//! orchestrator-prompt endpoints shipped this way for one cycle before
//! being moved here).
//!
//! Frontend-fallback routes live under `/v1/*` and return bare shapes
//! (`{ "<table>": [...] }` for reads) or `MutationResponse<T>`
//! (`{ data, txid }`) for writes. The frontend's fallback transport
//! reads these directly via `makeRequest` without an envelope check.
//!
//! **Rule**: a route needed by BOTH consumers (MCP tool AND frontend
//! fallback) MUST be defined on `/api/*` (envelope-wrapped) and consumed
//! by the frontend through `handleApiResponse` (which expects the
//! envelope). Defining it on `/v1/*` would be a wire-format regression
//! for the MCP consumer. The orchestrator-prompt endpoints are the
//! canonical example.

use axum::{
    Router,
    routing::{IntoMakeService, get},
};
use tower_http::{compression::CompressionLayer, validate_request::ValidateRequestHeaderLayer};

use crate::{DeploymentImpl, middleware};

pub mod approvals;
pub mod artifacts;
pub mod attachments;
mod chat_suggestions;
mod computer_use;
pub mod config;
pub mod events;
pub mod execution_processes;
pub mod filesystem;
pub mod frontend;
pub mod git_confirmations;
pub mod health;
mod hivemind;
pub mod kanban;
pub mod llm_proxy;
pub mod local_kanban;
pub mod local_mcp_registry;
pub mod mcp_http;
pub mod memories;
pub mod nine_router;
mod operations;
pub mod pipelines;
pub mod plugins;
pub mod preview;
pub mod recurrent;
pub mod repo;
pub mod resources;
pub mod scratch;
pub mod search;
pub mod sessions;
pub mod spec_intake;
pub mod speckit;
pub mod tags;
pub mod telegram;
pub mod terminal;
pub mod wakeups;
pub mod workspaces;

pub fn router(deployment: DeploymentImpl) -> IntoMakeService<Router> {
    services::services::plan_first::register_captain_watcher_probe(std::sync::Arc::new(|ws| {
        crate::captain_loop::active(ws).is_some()
    }));

    hivemind::auto::start(deployment.clone());
    hivemind::benchmark::start(deployment.clone());
    hivemind::start_feedback(deployment.clone());
    let protected_api_routes = Router::new()
        .route("/health", get(health::health_check))
        .route("/computer-use/host", get(computer_use::host))
        .route(
            "/notifications/desktop/ws",
            get(crate::notifications::stream),
        )
        .merge(config::router())
        .merge(artifacts::router())
        .merge(pipelines::router())
        .merge(operations::router())
        .merge(hivemind::router())
        .merge(resources::router())
        .merge(recurrent::router())
        .merge(kanban::router(&deployment))
        .merge(workspaces::router(&deployment))
        .nest(
            "/electron-browser",
            workspaces::browser::electron_host_router(),
        )
        .merge(execution_processes::router(&deployment))
        .merge(tags::router(&deployment))
        .merge(telegram::router())
        .merge(nine_router::router())
        .merge(local_mcp_registry::router())
        .merge(memories::router())
        .merge(chat_suggestions::router())
        .merge(plugins::router())
        .merge(filesystem::router())
        .merge(repo::router())
        .merge(events::router(&deployment))
        .merge(approvals::router())
        .merge(scratch::router(&deployment))
        .merge(search::router(&deployment))
        .merge(preview::api_router())
        .merge(sessions::router(&deployment))
        .merge(spec_intake::router(&deployment))
        .merge(speckit::router(&deployment))
        .merge(terminal::router())
        .merge(wakeups::router())
        .merge(git_confirmations::router())
        .nest("/attachments", attachments::routes())
        .layer(ValidateRequestHeaderLayer::custom(
            middleware::validate_origin,
        ))
        .layer(axum::middleware::from_fn(middleware::log_server_errors))
        .with_state(deployment.clone());

    let api_routes = Router::new()
        .nest("/artifact-preview", artifacts::preview_router(&deployment))
        .merge(protected_api_routes);

    // ADR-030: MCP over streamable HTTP for the captain (loopback clients).
    let mcp_routes = mcp_http::router(&deployment).layer(ValidateRequestHeaderLayer::custom(
        middleware::validate_origin,
    ));

    // Local kanban API. Served at the root (`/v1/*`) because the frontend's
    // fallback transport hits absolute `/v1/...` paths, not `/api/...`.
    let v1_routes = local_kanban::router()
        .layer(ValidateRequestHeaderLayer::custom(
            middleware::validate_origin,
        ))
        .layer(axum::middleware::from_fn(middleware::log_server_errors))
        .with_state(deployment.clone());

    let llm_proxy_routes = llm_proxy::router(&deployment);

    Router::new()
        .route("/", get(frontend::serve_frontend_root))
        .route("/{*path}", get(frontend::serve_frontend))
        .nest("/api", api_routes)
        .nest("/llm-proxy", llm_proxy_routes)
        .merge(v1_routes)
        .merge(mcp_routes)
        .layer(CompressionLayer::new())
        .into_make_service()
}

// Source labels describe the calling surface, never an authorization check.
fn plan_actor(headers: Option<&axum::http::HeaderMap>) -> &'static str {
    let Some(h) = headers else { return "unknown" };
    if h.get("x-hivekanban-plan-source")
        .is_some_and(|v| v == "captain")
    {
        "captain"
    } else if h.contains_key("x-hivekanban-mcp-workspace")
        || h.contains_key("x-hivekanban-mcp-caller")
    {
        "mcp"
    } else if h
        .get("x-hivekanban-plan-source")
        .is_some_and(|v| v == "owner_ui")
    {
        "owner_ui"
    } else {
        "unknown"
    }
}
