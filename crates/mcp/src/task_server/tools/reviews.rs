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
    /// Exact snapshot revision SHA from get_issue (`plan_workflow.snapshot.revision`) or the plan review notice.
    revision: String,
    /// Specific actionable gaps/fixes for Crew in read-only Plan Mode (1–2000 characters).
    feedback: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct EndorsePlanForOwner {
    /// Card UUID whose plan is ready to surface to the Owner.
    issue: Uuid,
    /// Exact snapshot revision SHA from get_issue (`plan_workflow.snapshot.revision`) or the plan review notice.
    revision: String,
    /// Concise 1–1000 character Captain assessment note shown above the plan for the Owner (mention any remaining caveats if round cap reached).
    note: String,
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
        description = "Captain-only Plan-First pre-review: send concrete revision feedback back to Crew in read-only Plan Mode while keeping Crew's session context (max 2 automatic Captain rounds). Use for cards in `captain_review` when plan.md (or UI mockup.html) has concrete bugs, missing edge cases, or scope mismatches. Never grants execution approval."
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
        let url = self.url(&format!("/api/issues/{}/captain-plan-review", req.issue));
        let body = serde_json::json!({
            "workspace": workspace,
            "action": "request_revision",
            "revision": req.revision,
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
        let url = self.url(&format!("/api/issues/{}/captain-plan-review", req.issue));
        let body = serde_json::json!({
            "workspace": workspace,
            "action": "endorse",
            "revision": req.revision,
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

    #[test]
    fn review_router_exposes_captain_plan_review_tools() {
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
