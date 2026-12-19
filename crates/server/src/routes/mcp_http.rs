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
    let pool = &deployment.db().pool;
    let Ok(Some(active)) =
        ExecutionProcess::find_latest_running_coding_agent_for_workspace(pool, workspace_id).await
    else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let Ok(action) = active.executor_action() else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let Some(cfg) = action.executor_config() else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let plan = cfg.permission_policy == Some(executors::model_selector::PermissionPolicy::Plan)
        || cfg.variant.as_deref() == Some("PLAN");
    let Ok(Some(project))=sqlx::query_scalar::<_,Uuid>("SELECT captain_project_id FROM workspaces WHERE id=? AND archived=0 AND kind='orchestrator' AND captain_project_id IS NOT NULL").bind(workspace_id).fetch_optional(pool).await else{return StatusCode::FORBIDDEN.into_response()};
    // Validate before forwarding. Never trust a project supplied by the model.
    let (parts, body) = request.into_parts();
    let Ok(bytes) = axum::body::to_bytes(body, 2 * 1024 * 1024).await else {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    };
    if parts.method == axum::http::Method::POST {
        let Ok(serde_json::Value::Object(msg)) = serde_json::from_slice(&bytes) else {
            return StatusCode::BAD_REQUEST.into_response();
        };
        if msg.get("method").and_then(|v| v.as_str()) == Some("tools/call") {
            let Some(params) = msg.get("params") else {
                return StatusCode::BAD_REQUEST.into_response();
            };
            let args = &params["arguments"];
            let name = params["name"].as_str().unwrap_or_default();
            let id = |key: &str| args[key].as_str().and_then(|s| Uuid::parse_str(s).ok());
            if (!args["project_id"].is_null()
                || matches!(
                    name,
                    "create_issue"
                        | "list_issues"
                        | "list_tags"
                        | "get_orchestrator_prompt"
                        | "list_project_statuses"
                ))
                && id("project_id") != Some(project)
            {
                return StatusCode::FORBIDDEN.into_response();
            }
            if name == "get_execution" {
                let Ok(Some(_))=sqlx::query_scalar::<_,Uuid>("SELECT e.id FROM execution_processes e JOIN sessions s ON s.id=e.session_id JOIN issue_workspaces w ON w.workspace_id=s.workspace_id JOIN issues i ON i.id=w.issue_id WHERE e.id=? AND i.project_id=? AND e.dropped=0").bind(id("execution_id")).bind(project).fetch_optional(pool).await else{return StatusCode::FORBIDDEN.into_response()};
            }
            for key in ["issue_id", "parent_issue_id", "issue"] {
                if !args[key].is_null() {
                    let Ok(Some(_)) = sqlx::query_scalar::<_, Uuid>(
                        "SELECT id FROM issues WHERE id=? AND project_id=?",
                    )
                    .bind(id(key))
                    .bind(project)
                    .fetch_optional(pool)
                    .await
                    else {
                        return StatusCode::FORBIDDEN.into_response();
                    };
                }
            }
            if name == "read_artifact" {
                let Some((folder, file)) =
                    args["path"].as_str().and_then(|path| path.split_once('/'))
                else {
                    return StatusCode::FORBIDDEN.into_response();
                };
                if Uuid::parse_str(folder).is_err()
                    || !matches!(file, "plan.md" | "mockup.html" | "mockup-notes.md")
                {
                    return StatusCode::FORBIDDEN.into_response();
                }
            }
            if matches!(name, "update_issue_status" | "start_workspace") {
                let Some(issue) = id("issue_id") else {
                    return StatusCode::FORBIDDEN.into_response();
                };
                let Ok(statuses) =
                    db::models::project_status::ProjectStatus::list_by_project(pool, project).await
                else {
                    return StatusCode::FORBIDDEN.into_response();
                };
                let Some(progress) = super::local_kanban::select_in_progress_status_id(&statuses)
                else {
                    return StatusCode::FORBIDDEN.into_response();
                };
                let Ok(Some(card)) = db::models::issue::Issue::find_by_id(pool, issue).await else {
                    return StatusCode::FORBIDDEN.into_response();
                };
                if plan
                    || card.project_id != project
                    || card.completed_at.is_some()
                    || !statuses
                        .iter()
                        .any(|s| s.id == card.status_id && !s.is_terminal && !s.hidden)
                {
                    return StatusCode::FORBIDDEN.into_response();
                }
                if name == "update_issue_status" {
                    if id("status_id") != Some(progress) || !args["status_name"].is_null() {
                        return StatusCode::FORBIDDEN.into_response();
                    }
                } else {
                    if card.status_id != progress
                        || !safe_plan_start(args, &card.extension_metadata)
                    {
                        return StatusCode::FORBIDDEN.into_response();
                    }
                    for repo in args["repositories"].as_array().into_iter().flatten() {
                        let repo_id = repo["repo_id"]
                            .as_str()
                            .and_then(|s| Uuid::parse_str(s).ok());
                        if !matches!(sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM project_repos WHERE project_id=? AND repo_id=?)").bind(project).bind(repo_id).fetch_one(pool).await, Ok(true)) {
                            return StatusCode::FORBIDDEN.into_response();
                        }
                    }
                }
            }
            if name == "create_issue"
                && (!args["task_origin"].is_null() || !args["handoff"].is_null())
            {
                return StatusCode::FORBIDDEN.into_response();
            }
        }
    }
    let request = Request::from_parts(parts, Body::from(bytes));
    let service = StreamableHttpService::new(
        move || {
            Ok(McpServer::new_global_for_workspace(
                &format!("http://127.0.0.1:{port}"),
                Some(workspace_id),
                true,
            )
            .with_workspace_handoff()
            .captain_scope(plan)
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

// Auto permits a single linked planning turn, never an implementation launch.
fn safe_plan_start(args: &serde_json::Value, meta: &serde_json::Value) -> bool {
    args["plan_first"] == true
        && meta["plan_workflow"]["enabled"] == true
        && meta["plan_workflow"]["status"] == "planning"
        && args["separate_workspace"] != true
        && args["repositories"]
            .as_array()
            .is_some_and(|r| !r.is_empty())
        && matches!(
            args["executor"].as_str(),
            Some("CODEX" | "CLAUDE_CODE" | "ANTIGRAVITY")
        )
        && (args["variant"].is_null() || args["variant"] == "PLAN")
        && ["skills", "mcp_servers"]
            .iter()
            .all(|k| args[*k].is_null() || args[*k].as_array().is_some_and(Vec::is_empty))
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
#[test]
fn captain_auto_start_stays_in_plan() {
    use serde_json::json;
    let meta = json!({"plan_workflow":{"enabled":true,"status":"planning"}});
    let mut req = json!({"plan_first":true,"executor":"CODEX","repositories":[{"repo_id":"r"}]});
    assert!(safe_plan_start(&req, &meta));
    assert!(!safe_plan_start(
        &req,
        &json!({"plan_workflow":{"enabled":true,"status":"approved"}})
    ));
    for (field, value) in [
        ("plan_first", json!(false)),
        ("separate_workspace", json!(true)),
        ("variant", json!("DEFAULT")),
        ("skills", json!(["x"])),
        ("repositories", json!([])),
    ] {
        req[field] = value;
        assert!(!safe_plan_start(&req, &meta));
        req[field] = serde_json::Value::Null;
        req["plan_first"] = json!(true);
    }
}
