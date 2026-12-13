use super::{McpServer, ToolCallResult};
use db::models::session::Session;
use rmcp::{handler::server::wrapper::Parameters, schemars, tool, tool_router};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct Finding {
    session_id: Uuid,
    /// Stable lowercase root cause key, shared across all retries.
    code: String,
    /// PASS, FIXABLE_BUG, EVIDENCE_GAP, DESIGN_DECISION or EXTERNAL_LIMIT.
    kind: String,
    /// Redacted evidence from verification.md. Never include credentials.
    evidence: String,
    /// Commit before the next repair.
    baseline: Option<String>,
}
#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct SessionRef {
    session_id: Uuid,
}
#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct Focus {
    session_id: Uuid,
    focus: Option<String>,
}
#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct Switch {
    /// Use phase for stage changes (default) or quota for confirmed quota exhaustion.
    reason: Option<String>,
    session_id: Uuid,
    target: String,
    focus: Option<String>,
}
#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct Restore {
    session_id: Uuid,
    checkpoint: Uuid,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct Delta {
    session_id: Uuid,
    code: String,
}
impl McpServer {
    async fn context_call(&self, id: Uuid, op: &str, options: Value) -> ToolCallResult {
        let session: Session = match self
            .send_json(self.client.get(self.url(&format!("/api/sessions/{id}"))))
            .await
        {
            Ok(session) => session,
            Err(e) => return Ok(Self::tool_error(e)),
        };
        if let Err(e) = self.scope_allows_workspace(session.workspace_id) {
            return Ok(Self::tool_error(e));
        }
        if self.orchestrator_session_id() == Some(id) && op.starts_with("captain-") {
            return Self::err("Cannot switch an active captain", None);
        }
        let url = if op == "delta" {
            self.url(&format!("/api/sessions/{id}/remediation/delta"))
        } else if op == "report" {
            self.url(&format!("/api/sessions/{id}/remediation"))
        } else {
            self.url(&format!("/api/sessions/{id}/context?op={op}"))
        };
        match self
            .send_json::<Value>(self.client.post(url).json(&options))
            .await
        {
            Ok(value) => Self::success_compact(&value),
            Err(e) => Ok(Self::tool_error(e)),
        }
    }
}

#[tool_router(router=context_management_router,vis="pub")]
impl McpServer {
    #[tool(
        description = "Review one open finding against its pre-repair commit. Returns bounded untrusted diff and reported test excerpt. Missing evidence cannot establish PASS."
    )]
    async fn remediation_delta(&self, Parameters(r): Parameters<Delta>) -> ToolCallResult {
        self.context_call(r.session_id, "delta", json!({"code":r.code}))
            .await
    }
    #[tool(
        description = "Record one reviewed Crew finding before corrective follow-ups, or PASS with updated evidence. Returns card budget and owner holds. Only the owner can grant an extra attempt."
    )]
    async fn remediation_report(&self, Parameters(r): Parameters<Finding>) -> ToolCallResult {
        self.context_call(r.session_id,"report",json!({"code":r.code,"kind":r.kind,"evidence":r.evidence,"baseline":r.baseline.unwrap_or_default()})).await
    }
    #[tool(description = "Read executor, measured context, busy state and latest checkpoint.")]
    async fn context_status(&self, Parameters(req): Parameters<SessionRef>) -> ToolCallResult {
        self.context_call(req.session_id, "status", json!({})).await
    }
    #[tool(description = "Read allowed executor targets and auto-compact settings.")]
    async fn context_policy(&self, Parameters(req): Parameters<SessionRef>) -> ToolCallResult {
        self.context_call(req.session_id, "policy", json!({})).await
    }
    #[tool(description = "Read recent handoff and compact summaries for this session.")]
    async fn context_checkpoints(&self, Parameters(req): Parameters<SessionRef>) -> ToolCallResult {
        self.context_call(req.session_id, "checkpoints", json!({}))
            .await
    }
    #[tool(description = "Preview a portable summary without changing the session.")]
    async fn context_preview(&self, Parameters(req): Parameters<Focus>) -> ToolCallResult {
        self.context_call(
            req.session_id,
            "preview",
            json!({"focus":req.focus.unwrap_or_default()}),
        )
        .await
    }
    #[tool(description = "Compact now or defer until the running execution finishes.")]
    async fn context_compact(&self, Parameters(req): Parameters<Focus>) -> ToolCallResult {
        self.context_call(
            req.session_id,
            "compact",
            json!({"focus":req.focus.unwrap_or_default()}),
        )
        .await
    }
    #[tool(
        description = "Stage a new Crew session with an allowed executor from context_policy. Send the next task via run_session_prompt using the returned session_id."
    )]
    async fn context_handoff(&self, Parameters(req): Parameters<Switch>) -> ToolCallResult {
        self.context_call(
            req.session_id,
            match req.reason.as_deref().unwrap_or("phase") {
                "phase" => "captain-handoff",
                "quota" => "captain-quota",
                _ => return Self::err("Expected phase or quota", None),
            },
            json!({"focus":req.focus.unwrap_or_default(),"target":req.target}),
        )
        .await
    }
    #[tool(description = "Request owner confirmation to restore a checkpoint into a new session.")]
    async fn context_restore(&self, Parameters(req): Parameters<Restore>) -> ToolCallResult {
        self.context_call(
            req.session_id,
            "request-restore",
            json!({"checkpoint":req.checkpoint}),
        )
        .await
    }
}
