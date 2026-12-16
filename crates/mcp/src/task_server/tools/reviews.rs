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

#[tool_router(router = review_tools_router, vis = "pub(super)")]
impl McpServer {
    #[tool(
        description = "Acknowledge one current Captain review receipt. Only accept_read_only closes a predeclared read-only report after independently verifying every criterion and absence of edits or owner gates. No grants. Use delegated only after starting linked Crew, waiting only after scheduling a linked Crew wakeup. Use awaiting_owner for a decision, blocked for a concrete blocker, resolved for handled evidence."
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
}
