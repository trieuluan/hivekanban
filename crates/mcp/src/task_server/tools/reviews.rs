use rmcp::{handler::server::wrapper::Parameters, schemars, tool, tool_router};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{McpServer, ToolCallResult, ToolError};

#[derive(Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    AcceptReadOnly,
    Resolved,
    AwaitingOwner,
    Blocked,
    Delegated,
    Waiting,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct ResolveReview {
    issue: Uuid,
    receipt: Uuid,
    outcome: Outcome,
    /// Evidence and next action or concrete blocker, 1–1000 characters.
    summary: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct RequestPlanRevision {
    /// Card UUID whose plan is in `captain_review`.
    issue: Uuid,
    /// Preferred. Copy plan_workflow.review_ref from get_issue or the review notice. Omit revision.
    review_ref: Option<String>,
    /// Legacy alternative only. Full 64-character plan_workflow.snapshot.revision. Omit review_ref.
    revision: Option<String>,
    /// Specific actionable gaps/fixes for Crew in native Plan Mode (1–2000 characters).
    feedback: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct EndorsePlanForOwner {
    /// Card UUID whose plan is ready to surface to the Owner.
    issue: Uuid,
    /// Preferred. Copy plan_workflow.review_ref from get_issue or the review notice. Omit revision.
    review_ref: Option<String>,
    /// Legacy alternative only. Full 64-character plan_workflow.snapshot.revision. Omit review_ref.
    revision: Option<String>,
    /// Concise 1–1000 character Captain assessment note shown above the plan for the Owner (mention any remaining caveats if round cap reached).
    note: String,
}

// Keep the wire key "revision" so an older server rejects an unknown
// short reference instead of treating a replan as an unversioned request.
fn plan_key(reference: Option<&str>, revision: Option<&str>) -> Result<String, ToolError> {
    let key = match (reference, revision) {
        (Some(value), None) if value.trim().starts_with("pr_") => value,
        (None, Some(value)) if !value.trim().is_empty() && !value.trim().starts_with("pr_") => {
            value
        }
        _ => {
            return Err(ToolError::message(
                "Supply exactly one review_ref (pr_…) or legacy revision from get_issue.",
            ));
        }
    };
    Ok(key.trim().to_owned())
}

#[tool_router(router = receipt_router, vis = "pub")]
impl McpServer {
    #[tool(
        description = "Captain only. Acknowledge a non-plan review receipt without closing the card. Never accepts work. Use instead of resolve_review for resolved, delegated, waiting, blocked or awaiting_owner."
    )]
    async fn acknowledge_review(
        &self,
        Parameters(req): Parameters<ResolveReview>,
    ) -> ToolCallResult {
        if matches!(req.outcome, Outcome::AcceptReadOnly) {
            return Self::err("Read-only acceptance needs resolve_review", None);
        }
        self.resolve_review(Parameters(req)).await
    }
}

#[tool_router(router = review_tools_router, vis = "pub(super)")]
impl McpServer {
    #[tool(
        description = "Acknowledge one current Captain review receipt. Only accept_read_only closes a predeclared read-only report after independently verifying every criterion and absence of edits or owner gates. No grants. Use delegated only after starting linked Crew, waiting only after scheduling a linked Crew wakeup. Use awaiting_owner for a decision, blocked for a concrete blocker, resolved for handled evidence. For `reason=plan` (`captain_review`) notices, use `request_plan_revision` or `endorse_plan_for_owner` instead."
    )]
    async fn resolve_review(&self, Parameters(req): Parameters<ResolveReview>) -> ToolCallResult {
        let Some(workspace) = self
            .default_workspace_id
            .or_else(|| self.scoped_workspace_id())
        else {
            return Ok(Self::tool_error(ToolError::message(
                "A project Captain workspace is required",
            )));
        };
        let url = self.url(&format!("/api/issues/{}/resolve-review", req.issue));
        let body = serde_json::json!({"workspace":workspace,"receipt":req.receipt,"outcome":req.outcome,"summary":req.summary});
        match self
            .send_json::<bool>(self.client.post(&url).json(&body))
            .await
        {
            Ok(value) => Self::success(&value),
            Err(e) => Ok(Self::tool_error(e)),
        }
    }

    #[tool(
        description = "Captain-only Plan-First pre-review: send concrete revision feedback back to Crew in native Plan Mode while keeping Crew's session context (max 2 automatic Captain rounds). Use for cards in `captain_review` when plan.md (or UI mockup.html) has concrete bugs, missing edge cases, or scope mismatches. Never grants execution approval."
    )]
    async fn request_plan_revision(
        &self,
        Parameters(req): Parameters<RequestPlanRevision>,
    ) -> ToolCallResult {
        let Some(workspace) = self
            .default_workspace_id
            .or_else(|| self.scoped_workspace_id())
        else {
            return Ok(Self::tool_error(ToolError::message(
                "A project Captain workspace is required",
            )));
        };
        let revision = match plan_key(req.review_ref.as_deref(), req.revision.as_deref()) {
            Ok(key) => key,
            Err(e) => return Ok(Self::tool_error(e)),
        };
        let url = self.url(&format!("/api/issues/{}/captain-plan-review", req.issue));
        let body = serde_json::json!({
            "workspace": workspace,
            "action": "request_revision",
            "revision": revision,
            "note": req.feedback,
        });
        match self
            .send_json::<serde_json::Value>(self.client.post(&url).json(&body))
            .await
        {
            Ok(value) => Self::success(&value),
            Err(e) => Ok(Self::tool_error(e)),
        }
    }

    #[tool(
        description = "Captain-only Plan-First endorsement: promote a verified `captain_review` plan to `awaiting_approval` with a concise 1–1000 char Captain assessment note so the Owner gets one clean notification to approve execution. Use when the plan is ready for Owner review or after the 2-round automatic revision cap with caveats noted. Never approves execution itself."
    )]
    async fn endorse_plan_for_owner(
        &self,
        Parameters(req): Parameters<EndorsePlanForOwner>,
    ) -> ToolCallResult {
        let Some(workspace) = self
            .default_workspace_id
            .or_else(|| self.scoped_workspace_id())
        else {
            return Ok(Self::tool_error(ToolError::message(
                "A project Captain workspace is required",
            )));
        };
        let revision = match plan_key(req.review_ref.as_deref(), req.revision.as_deref()) {
            Ok(key) => key,
            Err(e) => return Ok(Self::tool_error(e)),
        };
        let url = self.url(&format!("/api/issues/{}/captain-plan-review", req.issue));
        let body = serde_json::json!({
            "workspace": workspace,
            "action": "endorse",
            "revision": revision,
            "note": req.note,
        });
        match self
            .send_json::<serde_json::Value>(self.client.post(&url).json(&body))
            .await
        {
            Ok(value) => Self::success(&value),
            Err(e) => Ok(Self::tool_error(e)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn both_plan_tools_forward_the_exact_key_and_workspace() {
        use axum::{Json, Router, routing::post};
        use serde_json::{Value, json};
        crate::task_server::tools::tests::install_rustls_provider();
        let issue = Uuid::new_v4();
        let workspace = Uuid::new_v4();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let app = Router::new().route(
            &format!("/api/issues/{issue}/captain-plan-review"),
            post(
                move |headers: axum::http::HeaderMap, Json(body): Json<Value>| async move {
                    tx.send((headers, body)).unwrap();
                    Json(json!({"success":true,"data":{"ok":true}}))
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut server = McpServer::new_orchestrator(
            &format!("http://{}", listener.local_addr().unwrap()),
            false,
        );
        server.default_workspace_id = Some(workspace);
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let sha = "a".repeat(64);
        let short = "pr_1234567890abcdef";
        for (field, value) in [("revision", sha.as_str()), ("review_ref", short)] {
            let a =
                serde_json::from_value(json!({"issue":issue,(field):value,"note":"ok"})).unwrap();
            let b = serde_json::from_value(json!({"issue":issue,(field):value,"feedback":"fix"}))
                .unwrap();
            let endorsed = server.endorse_plan_for_owner(Parameters(a)).await.unwrap();
            let revised = server.request_plan_revision(Parameters(b)).await.unwrap();
            assert_ne!(endorsed.is_error, Some(true));
            assert_ne!(revised.is_error, Some(true));
            for (action, note) in [("endorse", "ok"), ("request_revision", "fix")] {
                let (headers, body) = rx.try_recv().unwrap();
                assert_eq!(headers["x-hivekanban-mcp-workspace"], workspace.to_string());
                assert_eq!(
                    body,
                    json!({"workspace":workspace,"action":action,"revision":value,"note":note})
                );
            }
        }
        task.abort();
        assert!(plan_key(None, None).is_err());
        assert!(plan_key(Some(short), Some(&sha)).is_err());
        assert!(plan_key(Some(&sha), None).is_err());
        assert!(plan_key(None, Some(" ")).is_err());
    }

    #[test]
    fn review_router_exposes_captain_plan_review_tools() {
        for tool in McpServer::review_tools_router().list_all() {
            if matches!(
                tool.name.as_ref(),
                "endorse_plan_for_owner" | "request_plan_revision"
            ) {
                let schema = serde_json::to_value(&tool.input_schema).unwrap();
                for key in ["revision", "review_ref"] {
                    assert!(schema["properties"].get(key).is_some());
                    assert!(
                        !schema["required"]
                            .as_array()
                            .unwrap()
                            .contains(&serde_json::json!(key))
                    );
                }
            }
        }
        let names: Vec<String> = McpServer::review_tools_router()
            .list_all()
            .into_iter()
            .map(|t| t.name.to_string())
            .collect();
        assert!(names.contains(&"resolve_review".to_string()));
        assert!(names.contains(&"request_plan_revision".to_string()));
        assert!(names.contains(&"endorse_plan_for_owner".to_string()));
    }
}
