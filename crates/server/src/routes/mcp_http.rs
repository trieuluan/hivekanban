//! The HiveKanban MCP server over streamable HTTP at `/mcp` (ADR-030).
//!
//! Serves the same global-mode tool surface as the `hivekanban-mcp` stdio
//! binary, so the captain (and any MCP client) can connect with a URL instead
//! of a separate binary. Stateless + JSON responses: every tool is a plain
//! request/response call, and it keeps working behind the app's compression
//! layer. The tools call back into this server's own REST API on loopback.

use std::sync::Arc;

use axum::{
    Router,
    body::Body,
    extract::{Path as AxumPath, Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::any,
};
use deployment::Deployment;
use mcp::task_server::McpServer;
use rmcp::transport::streamable_http_server::{
    StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
};
use tower::ServiceExt;
use uuid::Uuid;

use crate::DeploymentImpl;

pub(super) fn router(deployment: &DeploymentImpl) -> Router {
    let deployment_global = deployment.clone();
    let service = StreamableHttpService::new(
        move || {
            let port = deployment_global
                .client_info()
                .get_server_addr()
                .map(|addr| addr.port())
                .ok_or_else(|| std::io::Error::other("server address not known yet"))?;
            // Headed local control: the captain drives headed sessions, so it
            // gets their tmux/session identifiers.
            Ok(
                McpServer::new_global(&format!("http://127.0.0.1:{port}"), true)
                    .without_context_tool(),
            )
        },
        Arc::new(LocalSessionManager::default()),
        StreamableHttpServerConfig::default()
            .with_stateful_mode(false)
            .with_json_response(true),
    );
    Router::new()
        .nest_service(services::services::captain::MCP_PATH, service)
        .route("/mcp/computer", any(super::computer_use::mcp))
        .route(
            "/mcp/captain/{workspace_id}",
            any(handle_captain_mcp).with_state(deployment.clone()),
        )
        .route(
            "/mcp/preview/{workspace_id}",
            any(handle_preview_mcp).with_state(deployment.clone()),
        )
        .route(
            "/mcp/memory/{workspace_id}",
            any(handle_memory_mcp).with_state(deployment.clone()),
        )
        .route(
            "/mcp/wakeup/{workspace_id}",
            any(handle_wakeup_mcp).with_state(deployment.clone()),
        )
}

mod captain;

async fn handle_captain_mcp(
    AxumPath(workspace_id): AxumPath<Uuid>,
    State(deployment): State<DeploymentImpl>,
    request: Request<Body>,
) -> Response {
    let Some(port) = deployment.client_info().get_server_addr().map(|a| a.port()) else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "server address not known yet",
        )
            .into_response();
    };
    use db::models::execution_process::ExecutionProcess;
    use serde_json::{Value, json};
    let (mut parts, body) = request.into_parts();
    let Ok(mut bytes) = axum::body::to_bytes(body, 2 * 1024 * 1024).await else {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    };
    let mut msg = if parts.method == axum::http::Method::POST {
        match serde_json::from_slice::<Value>(&bytes) {
            Ok(value @ Value::Object(_)) => value,
            _ => {
                return (
                    StatusCode::BAD_REQUEST,
                    "Expected a JSON-RPC request object.",
                )
                    .into_response();
            }
        }
    } else {
        Value::Null
    };
    let denied = |reason: &'static str| {
        if msg["method"] == "tools/call" {
            captain::failure(
                &msg["id"],
                msg["params"]["name"].as_str().unwrap_or("Captain"),
                reason,
            )
        } else {
            (StatusCode::FORBIDDEN, reason).into_response()
        }
    };
    let pool = &deployment.db().pool;
    let Ok(Some(active)) =
        ExecutionProcess::find_latest_running_coding_agent_for_workspace(pool, workspace_id).await
    else {
        return denied("No running Captain execution. Reconnect from the active Captain session.");
    };
    let Ok(action) = active.executor_action() else {
        return denied("Cannot read the active Captain action.");
    };
    let Some(cfg) = action.executor_config() else {
        return denied("No executor configuration for this Captain.");
    };
    let plan = cfg.permission_policy == Some(executors::model_selector::PermissionPolicy::Plan)
        || cfg.variant.as_deref() == Some("PLAN");
    let Ok(Some(project)) = sqlx::query_scalar::<_, Uuid>(
        "SELECT captain_project_id FROM workspaces
         WHERE id=? AND archived=0 AND kind='orchestrator' AND captain_project_id IS NOT NULL",
    )
    .bind(workspace_id)
    .fetch_optional(pool)
    .await
    else {
        return denied("Workspace is not an active project Captain. Open the project's Captain.");
    };
    let mut inventory = std::collections::HashSet::new();
    if msg["method"] == "tools/call" {
        let Some(name) = msg["params"]["name"].as_str().map(str::to_owned) else {
            return (StatusCode::BAD_REQUEST, "Missing MCP tool name.").into_response();
        };
        let id = msg["id"].clone();
        let args = &mut msg["params"]["arguments"];
        if args.is_null() {
            *args = json!({})
        }
        if !args.is_object() {
            return captain::failure(&id, &name, "Expected an object of tool arguments.");
        }
        let scope = captain::Scope {
            pool,
            project,
            plan,
        };
        inventory = match scope.validate(&name, args).await {
            Ok(ids) => ids,
            Err(reason) => return captain::failure(&id, &name, &reason),
        };
        if name == "respond_to_approval" {
            if args["execution_process_id"] == json!(active.id) {
                return captain::failure(&id, &name, "Captain cannot answer its own approval.");
            }
            let approvals = deployment.approvals();
            let approval = args["approval_id"].as_str().unwrap_or_default();
            if approvals.pending_plan_execution(approval).is_some() {
                return captain::failure(&id, &name, "Plan approval requires the owner.");
            }
            if !approvals.pending_targets().iter().any(|(key, exec, _)| {
                key == approval && args["execution_process_id"] == json!(exec)
            }) {
                return captain::failure(
                    &id,
                    &name,
                    "No matching pending approval. Refresh list_pending_approvals.",
                );
            }
        }
        bytes = msg.to_string().into();
        parts.headers.remove(axum::http::header::CONTENT_LENGTH);
    }
    forward_captain(
        port,
        workspace_id,
        plan,
        inventory,
        Request::from_parts(parts, Body::from(bytes)),
    )
    .await
}

async fn forward_captain(
    port: u16,
    workspace_id: Uuid,
    plan: bool,
    inventory: std::collections::HashSet<Uuid>,
    request: Request<Body>,
) -> Response {
    let inventory = Arc::new(inventory);
    let service = StreamableHttpService::new(
        move || {
            Ok(McpServer::new_global_for_workspace(
                &format!("http://127.0.0.1:{port}"),
                Some(workspace_id),
                true,
            )
            .with_workspace_handoff()
            .captain_scope(plan, inventory.clone())
            .without_context_tool())
        },
        Arc::new(LocalSessionManager::default()),
        StreamableHttpServerConfig::default()
            .with_stateful_mode(false)
            .with_json_response(true),
    );
    let Ok(res) = service.oneshot(request).await;
    res.into_response()
}

// The card owns the workflow. Leave omitted plan_first untouched so the
// normal start_workspace handler can inherit it, including on retries.
fn validate_captain_start(
    args: &serde_json::Value,
    meta: &serde_json::Value,
) -> Result<(), &'static str> {
    let workflow = &meta["plan_workflow"];
    if workflow["enabled"] == true {
        if workflow["status"] != "planning" {
            return Err("Continue the existing Plan-First workspace and respect its review state.");
        }
        if args["plan_first"] == false || !(args["variant"].is_null() || args["variant"] == "PLAN")
        {
            return Err("Plan-First is enabled on this card. Omit plan_first and variant.");
        }
    }
    if (workflow["enabled"] == true || args["plan_first"] == true)
        && args["separate_workspace"] == true
    {
        return Err("Reuse the linked workspace instead of creating a duplicate.");
    }
    if !args["repositories"]
        .as_array()
        .is_some_and(|r| !r.is_empty())
    {
        return Err("Supply at least one repository from this project.");
    }
    use executors::executors::BaseCodingAgent;
    let Some((executor, inline_variant)) = args["executor"]
        .as_str()
        .and_then(executors::profile::parse_executor_and_variant)
    else {
        return Err("Use a valid executor name.");
    };
    if (workflow["enabled"] == true || args["plan_first"] == true)
        && inline_variant.as_deref().is_some_and(|v| v != "PLAN")
    {
        return Err("Omit the executor variant for Plan-First.");
    }
    if (workflow["enabled"] == true || args["plan_first"] == true)
        && !matches!(
            executor,
            BaseCodingAgent::ClaudeCode
                | BaseCodingAgent::ClaudeCodeHeaded
                | BaseCodingAgent::Codex
                | BaseCodingAgent::Antigravity
        )
    {
        return Err("Choose an executor with native Plan mode for Plan-First.");
    }
    Ok(())
}

async fn handle_preview_mcp(
    AxumPath(workspace_id): AxumPath<Uuid>,
    State(deployment): State<DeploymentImpl>,
    request: Request<Body>,
) -> Response {
    let Some(port) = deployment.client_info().get_server_addr().map(|a| a.port()) else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "server address not known yet",
        )
            .into_response();
    };
    let service = StreamableHttpService::new(
        move || {
            Ok(McpServer::new_preview(
                &format!("http://127.0.0.1:{port}"),
                Some(workspace_id),
            ))
        },
        Arc::new(LocalSessionManager::default()),
        StreamableHttpServerConfig::default()
            .with_stateful_mode(false)
            .with_json_response(true),
    );
    let Ok(res) = service.oneshot(request).await;
    res.into_response()
}

async fn handle_memory_mcp(
    AxumPath(workspace_id): AxumPath<Uuid>,
    State(deployment): State<DeploymentImpl>,
    request: Request<Body>,
) -> Response {
    let Some(port) = deployment.client_info().get_server_addr().map(|a| a.port()) else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "server address not known yet",
        )
            .into_response();
    };
    let service = StreamableHttpService::new(
        move || {
            Ok(McpServer::new_memory(
                &format!("http://127.0.0.1:{port}"),
                Some(workspace_id),
            ))
        },
        Arc::new(LocalSessionManager::default()),
        StreamableHttpServerConfig::default()
            .with_stateful_mode(false)
            .with_json_response(true),
    );
    let Ok(res) = service.oneshot(request).await;
    res.into_response()
}

async fn handle_wakeup_mcp(
    AxumPath(workspace_id): AxumPath<Uuid>,
    State(deployment): State<DeploymentImpl>,
    request: Request<Body>,
) -> Response {
    let Some(port) = deployment.client_info().get_server_addr().map(|a| a.port()) else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "server address not known yet",
        )
            .into_response();
    };
    let service = StreamableHttpService::new(
        move || {
            Ok(McpServer::new_wakeup(
                &format!("http://127.0.0.1:{port}"),
                Some(workspace_id),
            ))
        },
        Arc::new(LocalSessionManager::default()),
        StreamableHttpServerConfig::default()
            .with_stateful_mode(false)
            .with_json_response(true),
    );
    let Ok(res) = service.oneshot(request).await;
    res.into_response()
}

#[cfg(test)]
mod tests {
    use super::validate_captain_start;
    use serde_json::json;

    #[test]
    fn ordinary_card_dispatch_does_not_require_or_enable_plan() {
        let meta = json!({});
        let mut req =
            json!({"executor":"CODEX","repositories":[{"repo_id":"r","branch":"codex/scaffold"}]});
        assert!(validate_captain_start(&req, &meta).is_ok());
        assert!(req.get("plan_first").is_none());
        for executor in ["CODEX", "CLAUDE_CODE", "ANTIGRAVITY", "GEMINI", "OPENCODE"] {
            req["executor"] = json!(executor);
            req["plan_first"] = json!(false);
            assert!(validate_captain_start(&req, &meta).is_ok(), "{executor}");
        }
        req["separate_workspace"] = json!(true);
        req["skills"] = json!(["review"]);
        req["mcp_servers"] = json!(["docs"]);
        assert!(validate_captain_start(&req, &meta).is_ok());
        for (key, value) in [("repositories", json!([])), ("executor", json!("unknown"))] {
            let mut invalid = req.clone();
            invalid[key] = value;
            assert!(validate_captain_start(&invalid, &meta).is_err(), "{key}");
        }
    }

    #[test]
    fn existing_plan_cannot_be_bypassed() {
        let mut meta = json!({"plan_workflow":{"enabled":true,"status":"planning"}});
        let mut req = json!({"executor":"CODEX","repositories":[{"repo_id":"r"}]});
        assert!(validate_captain_start(&req, &meta).is_ok());
        req["plan_first"] = json!(false);
        assert!(validate_captain_start(&req, &meta).is_err());
        req["plan_first"] = json!(true);
        assert!(validate_captain_start(&req, &meta).is_ok());
        req["executor"] = json!("GEMINI");
        assert!(validate_captain_start(&req, &meta).is_err());
        req["executor"] = json!("CODEX");
        for state in ["awaiting_approval", "captain_review", "approved"] {
            meta["plan_workflow"]["status"] = json!(state);
            assert!(validate_captain_start(&req, &meta).is_err());
        }
    }
}
