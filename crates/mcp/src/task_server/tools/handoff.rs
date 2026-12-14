use super::{McpServer, ToolCallResult};
use db::models::session::Session;
use rmcp::{handler::server::wrapper::Parameters, schemars, tool, tool_router};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Debug, Serialize, Deserialize, schemars::JsonSchema)]
struct DecisionOptionInput {
    /// Short stable option slug (e.g. "disable-trailing", "pause-broker", "research-fencing").
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    /// Concise owner-facing option title in context_status.brief_locale.
    label: String,
    /// Execution mode bound to this choice: "resume" (1 bounded edit turn), "design" (read-only Plan proposal), or "pause" (hold card).
    action: String,
    /// True on the single option Captain recommends.
    #[serde(default)]
    recommended: bool,
    /// 1-line tradeoff summary shown when collapsed.
    #[serde(default)]
    summary: String,
    /// Concrete advantages of picking this option.
    #[serde(default)]
    pros: String,
    /// Concrete drawbacks or limitations.
    #[serde(default)]
    cons: String,
    /// Operational or regression risk and mitigation.
    #[serde(default)]
    risk: String,
    /// Exact instruction and edit scope injected into the next Crew turn (required when action="resume").
    #[serde(default)]
    scope: String,
}

#[derive(Debug, Serialize, Deserialize, schemars::JsonSchema)]
struct DecisionBriefInput {
    /// Exact UI language returned by context_status.brief_locale (en or vi).
    locale: String,
    /// Plain-language blocker headline for the Owner (no raw stack traces or slugs).
    title: String,
    /// Risk severity: "high", "medium", or "low".
    #[serde(default = "default_brief_severity")]
    severity: String,
    /// 1-2 sentence plain-language explanation of what happened and why Owner decision is needed.
    #[serde(default)]
    summary: String,
    /// 2-3 concrete decision options with pros, cons, risk, and scope.
    options: Vec<DecisionOptionInput>,
}

fn default_brief_severity() -> String {
    "medium".into()
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct RecoveryProof {
    test: String,
    result: String,
    error_code: Option<String>,
    approach: String,
}
#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct Finding {
    /// For recovery=true. Redacted test name, result pass/fail/not_run, stable error code and approach tried.
    proof: Option<RecoveryProof>,
    /// Exact context_status version for local reviews and temporary external waits after a resume grant.
    review_version: Option<i64>,
    /// After any completed resume grant, waiting_external defers a temporary external blocker without replay. Inspect context_status.environment for setup blockers, use waiting_external without a brief. After resume use scope_expansion with review_version and a brief only for new permissions, omit for PASS. For FIXABLE_BUG or EVIDENCE_GAP: Verified environment_ready, change_ready, test_advanced, blocked, quota, workspace_broken or waiting_external. Never repeat or fabricate progress.
    milestone: Option<String>,
    session_id: Uuid,
    /// Stable lowercase root cause key, shared across all retries.
    code: String,
    /// CAPTAIN_REVIEW (one new in-scope technical question, no Crew grant), PASS, FIXABLE_BUG, EVIDENCE_GAP, DESIGN_DECISION or EXTERNAL_LIMIT.
    kind: String,
    /// Redacted evidence from verification.md. Never include credentials.
    evidence: String,
    /// Commit before the next repair.
    baseline: Option<String>,
    /// Structured plain-language decision brief (use context_status.brief_locale) with 2-3 options when Owner judgment is needed.
    brief: Option<DecisionBriefInput>,
}
#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct UpdateBrief {
    /// The Crew session for the waiting finding, never the Captain session.
    session_id: Uuid,
    code: String,
    /// Exact finding version from context_status.
    version: i64,
    /// Use brief_locale. Include pause and any requested bounded alternative.
    brief: DecisionBriefInput,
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
        } else if op == "proposal" {
            self.url(&format!("/api/sessions/{id}/remediation/proposal"))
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
        description = "Report a finding or verified PASS. For a new in-scope technical uncertainty use CAPTAIN_REVIEW without brief, investigate read-only yourself and report a conclusion on the same code before dispatch. Never bypass owner holds or approved scope. Read context_status.brief_locale and use it for brief.locale and all text. Populate `brief` (plain-language title, severity, summary, and 2-3 options with action/pros/cons/risk/scope) when Owner judgment is needed. Returns card budget and owner holds. Only the owner can grant an extra attempt."
    )]
    async fn remediation_report(&self, Parameters(r): Parameters<Finding>) -> ToolCallResult {
        self.context_call(
            r.session_id,
            "report",
            json!({
                "code": r.code,
                "kind": r.kind,"proof":r.proof.map(|p| json!({"test":p.test,"result":p.result,"approach":p.approach,"error_code":p.error_code})),"review_version":r.review_version,"milestone":r.milestone,
                "evidence": r.evidence,
                "baseline": r.baseline.unwrap_or_default(),
                "brief": r.brief
            }),
        )
        .await
    }
    #[tool(
        description = "Replace options for an Owner decision only after a requested change in chat. Read context_status first. Supply 2-3 choices including pause, explicit limits and risks in brief_locale. This updates Captain and Crew without granting any permission. Do not retry stale versions or change holds."
    )]
    async fn remediation_update_brief(
        &self,
        Parameters(r): Parameters<UpdateBrief>,
    ) -> ToolCallResult {
        self.context_call(
            r.session_id,
            "proposal",
            json!({"code":r.code,"version":r.version,"brief":r.brief}),
        )
        .await
    }
    #[tool(
        description = "Read executor, measured context, busy state, latest checkpoint and environment (registered source vs checkout setup markers, no credentials)."
    )]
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
