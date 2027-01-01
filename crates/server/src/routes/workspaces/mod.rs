pub mod attachments;
pub mod browser;
pub mod codex_setup;
pub mod core;
pub mod create;
pub mod cursor_setup;
pub mod execution;
pub mod files;
pub mod flutter;
pub mod gh_cli_setup;
pub mod git;
mod holders;
pub mod integration;
pub mod lineage;
pub mod links;
pub mod pr;
pub mod repos;
mod stages;
pub mod streams;
pub mod workspace_summary;

use axum::{
    Router,
    middleware::from_fn_with_state,
    routing::{get, post},
};

use crate::{DeploymentImpl, middleware::load_workspace_middleware};

pub fn router(deployment: &DeploymentImpl) -> Router<DeploymentImpl> {
    let workspace_id_router = Router::new()
        .route(
            "/",
            get(core::get_workspace)
                .put(core::update_workspace)
                .delete(core::delete_workspace),
        )
        .route("/cleanup-processes", get(holders::list).post(holders::stop))
        .route("/messages/first", get(core::get_first_user_message))
        .route("/lineage", get(lineage::get_workspace_lineage))
        .route("/seen", axum::routing::put(core::mark_seen))
        .route(
            "/mcp",
            get(core::get_workspace_mcp_servers).put(core::update_workspace_mcp_servers),
        )
        .route(
            "/skills",
            get(core::get_workspace_skills).put(core::update_workspace_skills),
        )
        .route("/open-terminal", post(core::open_terminal))
        .nest("/git", git::router())
        .nest("/execution", execution::router())
        .nest("/integration", integration::router())
        .nest("/repos", repos::router())
        .nest("/pull-requests", pr::router())
        .nest("/files", files::router())
        .nest("/flutter", flutter::router())
        .nest("/browser", browser::router())
        .layer(from_fn_with_state(
            deployment.clone(),
            load_workspace_middleware,
        ));

    let workspaces_router = Router::new()
        .route(
            "/",
            get(core::get_workspaces).post(create::create_workspace),
        )
        .route("/captain-flow", post(stages::dispatch))
        .route("/start", post(create::create_and_start_workspace))
        .route("/orchestrator", post(create::spawn_orchestrator))
        .route("/orchestrator/close", post(create::close_orchestrator))
        .route("/orchestrator/status", get(create::orchestrator_status))
        .route(
            "/orchestrator/executors",
            get(create::list_captain_executors),
        )
        .route("/from-pr", post(pr::create_workspace_from_pr))
        .route("/streams/ws", get(streams::stream_workspaces_ws))
        .route("/live-telemetry", get(core::get_live_workspace_telemetry))
        .route(
            "/summaries",
            post(workspace_summary::get_workspace_summaries),
        )
        .route("/cleanup-finished", post(core::cleanup_finished_workspaces))
        .nest("/{id}", workspace_id_router)
        .nest("/{id}/attachments", attachments::router(deployment))
        .nest("/{id}/links", links::router(deployment));

    Router::new().nest("/workspaces", workspaces_router)
}
pub(crate) mod origin;
