use db::models::{
    execution_process::{ExecutionProcess, ExecutionProcessStatus},
    session::Session,
    session_wakeup::SessionWakeup,
};
use rmcp::{
    ErrorData, handler::server::wrapper::Parameters, model::CallToolResult, schemars, tool,
    tool_router,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::McpServer;

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct CreateSessionRequest {
    #[schemars(
        description = "Workspace ID to create the session in. Optional when running inside a scoped orchestrator MCP."
    )]
    workspace_id: Option<Uuid>,
    #[schemars(description = "Optional executor to pin this session to")]
    executor: Option<String>,
    #[schemars(description = "Optional display name for the session")]
    name: Option<String>,
}

#[derive(Debug, Serialize)]
struct CreateSessionPayload {
    workspace_id: Uuid,
    executor: Option<String>,
    name: Option<String>,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
struct SessionSummary {
    #[schemars(description = "Session ID")]
    id: String,
    #[schemars(description = "Workspace ID")]
    workspace_id: String,
    #[schemars(description = "Session display name (if set)")]
    name: Option<String>,
    #[schemars(description = "Session executor (if set)")]
    executor: Option<String>,
    #[schemars(description = "Creation timestamp")]
    created_at: String,
    #[schemars(description = "Last update timestamp")]
    updated_at: String,
    #[schemars(description = "True if this is the orchestrator session for this MCP server")]
    is_orchestrator_session: bool,
    #[schemars(description = "Latest execution process ID in this session")]
    latest_execution_id: Option<String>,
    #[schemars(description = "Status of the latest execution process")]
    latest_execution_status: Option<String>,
    #[schemars(description = "Run reason of the latest execution process")]
    latest_execution_run_reason: Option<String>,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
struct CreateSessionResponse {
    session: SessionSummary,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct ListSessionsRequest {
    #[schemars(
        description = "Workspace ID to inspect. Optional when running inside a scoped orchestrator MCP."
    )]
    workspace_id: Option<Uuid>,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
struct ListSessionsResponse {
    #[schemars(description = "Workspace ID this result is scoped to")]
    workspace_id: String,
    total_count: usize,
    sessions: Vec<SessionSummary>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct RunCodingAgentInSessionRequest {
    #[schemars(
        description = "Captain phase: design, implementation, review (evaluate only, no edits), or qa (execute checks). Use implementation for fixes."
    )]
    phase: Option<String>,
    #[schemars(
        description = "Configured target executor profile (e.g. PLAN, FAST, DEFAULT). Use after handoff or escalation on an idle session."
    )]
    variant: Option<String>,
    #[schemars(
        description = "Optional first-turn handoff model from the target context_policy.handoff_models.ids. Omit for automatic selection. Never pass a provider model in place of a router combo."
    )]
    model_id: Option<String>,
    #[schemars(description = "Session ID to run the coding agent in")]
    session_id: Uuid,
    #[schemars(description = "Prompt for the coding agent")]
    prompt: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct RunIssueInWorkspaceRequest {
    #[schemars(
        description = "Issue ID whose title + description are sent as the follow-up prompt"
    )]
    issue_id: Uuid,
    #[schemars(
        description = "Workspace ID to run the issue in. Optional when running inside a scoped orchestrator MCP."
    )]
    workspace_id: Option<Uuid>,
    #[schemars(
        description = "Optional explicit session ID to run in. Defaults to the workspace's latest session."
    )]
    session_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum ManageSessionQueueAction {
    List,
    Remove,
    Clear,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct ManageSessionQueueRequest {
    #[schemars(description = "Session ID whose follow-up queue to inspect or modify")]
    session_id: Uuid,
    #[schemars(
        description = "Action: 'list' (inspect queued items), 'remove' (cancel one item by item_id), or 'clear' (remove all queued items)"
    )]
    action: ManageSessionQueueAction,
    #[schemars(description = "Queued message item_id (required when action is 'remove')")]
    item_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct SteerSessionRequest {
    #[schemars(description = "Session ID to steer")]
    session_id: Uuid,
    #[schemars(
        description = "Existing queued message item_id to promote immediately into a live mid-turn steer (or start immediately if idle). Provide either `item_id` or `prompt`, not both."
    )]
    item_id: Option<Uuid>,
    #[schemars(
        description = "Urgent steer prompt to inject directly into the running session without queueing first. Provide either `prompt` or `item_id`, not both."
    )]
    prompt: Option<String>,
}

#[derive(Debug, Serialize)]
struct QueueMessagePayload {
    message: String,
    executor_config: ExecutorConfigPayload,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum BackendQueueStatus {
    Empty,
    Queued { messages: Vec<BackendQueuedMessage> },
}

#[derive(Debug, Deserialize)]
struct BackendQueuedMessage {
    id: Uuid,
    data: BackendQueuedMessageData,
    queued_at: String,
}

#[derive(Debug, Deserialize)]
struct BackendQueuedMessageData {
    message: String,
}

#[derive(Debug, Deserialize)]
struct BackendSteerQueueResponse {
    delivery: String,
    queue: BackendQueueStatus,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
struct QueuedMessageSummary {
    item_id: String,
    message_preview: String,
    queued_at: String,
}

#[derive(Debug, Default, Serialize, schemars::JsonSchema)]
struct SessionQueueSummary {
    queued_count: usize,
    messages: Vec<QueuedMessageSummary>,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
struct SteerSessionResponse {
    session_id: String,
    delivery: String,
    queue: SessionQueueSummary,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
struct ManageSessionQueueResponse {
    session_id: String,
    action: String,
    queue: SessionQueueSummary,
}

#[derive(Debug, Serialize)]
struct FollowUpPayload {
    prompt: String,
    executor_config: ExecutorConfigPayload,
    retry_process_id: Option<Uuid>,
    force_when_dirty: Option<bool>,
    perform_git_reset: Option<bool>,
}

/// Body for `POST /api/issues/{id}/dispatch-to-workspace`. The backend is the
/// single owner of dispatch validation; the MCP tool just forwards these.
#[derive(Debug, Serialize)]
struct DispatchToWorkspacePayload {
    workspace_id: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    session_id: Option<Uuid>,
}

#[derive(Debug, Serialize)]
struct ExecutorConfigPayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    crew_phase: Option<String>,
    executor: String,
    variant: Option<String>,
    model_id: Option<String>,
    agent_id: Option<String>,
    reasoning_id: Option<String>,
    permission_policy: Option<String>,
}

/// Backend `POST /api/sessions/{id}/follow-up` response: the execution process
/// fields are flattened in, plus `delivered_to_live_session` and `queued`.
#[derive(Debug, Deserialize)]
struct FollowUpResult {
    #[serde(flatten)]
    execution_process: ExecutionProcess,
    #[serde(default)]
    delivered_to_live_session: bool,
    #[serde(default)]
    queued: bool,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
struct RunCodingAgentInSessionResponse {
    session_id: String,
    execution_id: String,
    execution: serde_json::Value,
    #[schemars(
        description = "True when the prompt was injected into an already-live Claude Code Headed tmux session (execution_id is that existing live execution, not a new one). False when a fresh execution was started."
    )]
    delivered_to_live_session: bool,
    #[schemars(
        description = "True when the session was busy (headless) and the prompt was placed into the FIFO follow-up queue instead of starting immediately. Use `steer_session` to promote it immediately or `manage_session_queue` to inspect/cancel it."
    )]
    queued: bool,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct UpdateSessionRequest {
    #[schemars(description = "Session ID to update")]
    session_id: Uuid,
    #[schemars(description = "Set session display name (empty string clears it)")]
    name: Option<String>,
}

#[derive(Debug, Serialize)]
struct UpdateSessionPayload {
    name: Option<String>,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
struct UpdateSessionResponse {
    success: bool,
    session_id: String,
    name: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct GetExecutionRequest {
    #[schemars(description = "Execution ID to inspect")]
    execution_id: Uuid,
}

/// Mirror of the backend `AgentProgress` payload returned by
/// `GET /api/execution-processes/{id}/agent-progress`.
#[derive(Debug, Deserialize)]
struct AgentProgress {
    latest_message: Option<String>,
    claude_session_id: Option<String>,
    tmux_session_name: Option<String>,
    transcript_path: Option<String>,
}

/// One selectable option of a [`PendingApprovalQuestion`].
#[derive(Debug, Deserialize, Serialize, schemars::JsonSchema)]
struct PendingApprovalOption {
    label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    description: Option<String>,
}

/// A single question awaiting an answer (from an `AskUserQuestion` tool call).
#[derive(Debug, Deserialize, Serialize, schemars::JsonSchema)]
struct PendingApprovalQuestion {
    question: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    header: Option<String>,
    #[serde(default)]
    options: Vec<PendingApprovalOption>,
    #[serde(rename = "multiSelect", default)]
    multi_select: bool,
}

/// A pending approval blocking a (typically headed) execution — surfaced so an
/// orchestrator can see and answer questionnaires / plan approvals via
/// `respond_to_approval`. Mirror of the backend `ApprovalInfo`.
#[derive(Debug, Deserialize, Serialize, schemars::JsonSchema)]
struct PendingApproval {
    approval_id: String,
    tool_name: String,
    /// "tool" | "question" | "plan_approval".
    kind: String,
    is_question: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tool_use_id: Option<String>,
    /// Present for `kind == "question"`: the questions to answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    questions: Option<Vec<PendingApprovalQuestion>>,
    /// Present for `kind == "plan_approval"`: the plan markdown to approve/deny.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    plan_content: Option<String>,
    timeout_at: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, schemars::JsonSchema)]
struct PendingWakeupInfo {
    id: String,
    wake_at: String,
    delay_seconds: i64,
    reason: String,
    chained_hop: i64,
}

impl From<SessionWakeup> for PendingWakeupInfo {
    fn from(w: SessionWakeup) -> Self {
        Self {
            id: w.id.to_string(),
            wake_at: w.wake_at.to_rfc3339(),
            delay_seconds: w.delay_seconds,
            reason: w.reason,
            chained_hop: w.chained_hop,
        }
    }
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
struct GetExecutionResponse {
    /// Models reported by the proxy or CLI for this execution, including fallbacks.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    observed_models: Vec<String>,
    execution_id: String,
    session_id: String,
    status: String,
    is_finished: bool,
    execution: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(
        description = "ID of a newer execution in the same session, if one was spawned after this one"
    )]
    latest_session_execution_id: Option<String>,
    #[schemars(
        description = "Most recent assistant message from the agent (updates live as it works); null until the agent produces one"
    )]
    final_message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(
        description = "Claude Code session id (`claude --session-id`). Only present for a Claude Code Headed execution when the headed-local-control capability is enabled."
    )]
    claude_session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(
        description = "Deterministic tmux session name `vk-<execution_id>` you can reach with `tmux send-keys`. Only present for a Claude Code Headed execution when the headed-local-control capability is enabled."
    )]
    tmux_session_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(
        description = "Absolute path to Claude's transcript JSONL for live tailing. Only present for a Claude Code Headed execution when the headed-local-control capability is enabled."
    )]
    claude_transcript_path: Option<String>,
    #[schemars(
        description = "Approvals currently blocking this execution (empty when none). A headed plan-mode agent blocks here on AskUserQuestion / ExitPlanMode; answer or approve/deny each via the respond_to_approval tool using its approval_id."
    )]
    pending_approvals: Vec<PendingApproval>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(
        description = "Active scheduled wake-up for this session when the agent intentionally exited to wait until wake_at."
    )]
    pending_wakeup: Option<PendingWakeupInfo>,
    #[schemars(
        description = "FIFO follow-up queue status for this session (queued_count and ordered pending messages waiting for the current turn to finish or to be steered)."
    )]
    queue: SessionQueueSummary,
}

#[derive(Debug, Deserialize, Serialize, schemars::JsonSchema)]
struct WorkspaceHandoff {
    issue_id: Uuid,
    source_execution_id: Uuid,
    session_id: Uuid,
}

#[derive(Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct BeginFlow {
    separate_workspaces: bool,
    title: String,
    description: String,
}
#[derive(Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct AdvanceFlow {
    source_execution_id: Uuid,
}

impl McpServer {
    async fn flow(&self, req: impl Serialize) -> super::ToolCallResult {
        let url = self.url("/api/workspaces/captain-flow");
        match self
            .send_json::<serde_json::Value>(self.client.post(url).json(&req))
            .await
        {
            Ok(v) => Self::success_compact(&v),
            Err(e) => Ok(Self::tool_error(e)),
        }
    }
}

#[tool_router(router = workspace_handoff_router, vis = "pub")]
impl McpServer {
    #[tool(
        description = "Only for explicitly requested separate workspaces for offline Design → Dev → QA. Requires separate_workspaces=true. For ordinary cards use one workspace."
    )]
    async fn begin_card_flow(
        &self,
        Parameters(req): Parameters<BeginFlow>,
    ) -> super::ToolCallResult {
        self.flow(req).await
    }
    #[tool(
        description = "Advance a successful begin_card_flow stage using its latest completed source_execution_id. Automatically transfers evidence into the next supervised workspace. Stop after QA."
    )]
    async fn advance_card_flow(
        &self,
        Parameters(req): Parameters<AdvanceFlow>,
    ) -> super::ToolCallResult {
        self.flow(req).await
    }
    #[tool(
        description = "Captain: hand off the latest completed Crew execution to another idle session on the same open issue for supervised review. Transfers the result automatically and returns the receiving execution. Use once instead of run_session_prompt for review/QA."
    )]
    async fn handoff_workspace(
        &self,
        Parameters(req): Parameters<WorkspaceHandoff>,
    ) -> super::ToolCallResult {
        let url = self.url(&format!("/api/sessions/{}/handoff", req.session_id));
        match self
            .send_json::<serde_json::Value>(self.client.post(url).json(&req))
            .await
        {
            Ok(v) => Self::success_compact(&v),
            Err(e) => Ok(Self::tool_error(e)),
        }
    }
}

#[tool_router(router = session_tools_router, vis = "pub")]
impl McpServer {
    #[tool(description = "Create a new session in a workspace.")]
    async fn create_session(
        &self,
        Parameters(CreateSessionRequest {
            workspace_id,
            executor,
            name,
        }): Parameters<CreateSessionRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        let workspace_id = match self.resolve_workspace_id(workspace_id) {
            Ok(id) => id,
            Err(error_result) => return Ok(Self::tool_error(error_result)),
        };
        if let Err(error_result) = self.scope_allows_workspace(workspace_id) {
            return Ok(Self::tool_error(error_result));
        }

        let payload = CreateSessionPayload {
            workspace_id,
            executor: executor.and_then(|value| {
                let trimmed = value.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_string())
                }
            }),
            name: name.and_then(|value| {
                let trimmed = value.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_string())
                }
            }),
        };

        let url = self.url("/api/sessions");
        let session: Session = match self.send_json(self.client.post(&url).json(&payload)).await {
            Ok(value) => value,
            Err(error_result) => return Ok(Self::tool_error(error_result)),
        };

        Self::success(&CreateSessionResponse {
            session: self.session_summary(session),
        })
    }

    #[tool(description = "List all sessions for a workspace.")]
    async fn list_sessions(
        &self,
        Parameters(ListSessionsRequest { workspace_id }): Parameters<ListSessionsRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        let workspace_id = match self.resolve_workspace_id(workspace_id) {
            Ok(id) => id,
            Err(error_result) => return Ok(Self::tool_error(error_result)),
        };
        if let Err(error_result) = self.scope_allows_workspace(workspace_id) {
            return Ok(Self::tool_error(error_result));
        }

        let url = self.url(&format!("/api/sessions?workspace_id={workspace_id}"));
        let sessions: Vec<Session> = match self.send_json(self.client.get(&url)).await {
            Ok(value) => value,
            Err(error_result) => return Ok(Self::tool_error(error_result)),
        };

        let sessions = sessions
            .into_iter()
            .map(|session| self.session_summary(session))
            .collect::<Vec<_>>();

        Self::success(&ListSessionsResponse {
            workspace_id: workspace_id.to_string(),
            total_count: sessions.len(),
            sessions,
        })
    }

    #[tool(description = "Update a session's name. `session_id` is required.")]
    async fn update_session(
        &self,
        Parameters(UpdateSessionRequest { session_id, name }): Parameters<UpdateSessionRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        // Verify session exists and check scope
        let session_url = self.url(&format!("/api/sessions/{session_id}"));
        let session: Session = match self.send_json(self.client.get(&session_url)).await {
            Ok(value) => value,
            Err(error_result) => return Ok(Self::tool_error(error_result)),
        };
        if let Err(error_result) = self.scope_allows_workspace(session.workspace_id) {
            return Ok(Self::tool_error(error_result));
        }

        let payload = UpdateSessionPayload {
            name: name.map(|value| value.trim().to_string()),
        };
        let url = self.url(&format!("/api/sessions/{session_id}"));
        let updated: Session = match self.send_json(self.client.put(&url).json(&payload)).await {
            Ok(value) => value,
            Err(error_result) => return Ok(Self::tool_error(error_result)),
        };

        Self::success(&UpdateSessionResponse {
            success: true,
            session_id: updated.id.to_string(),
            name: updated.name,
        })
    }

    #[tool(
        description = "Run a coding agent turn in an existing session and return immediately with the execution process. For a Claude Code Headed session that already has a live interactive terminal, the prompt is injected into that running session (its TUI / conversation) instead of starting a second agent; `delivered_to_live_session` is true and `execution_id` is the existing live execution. Otherwise a fresh execution is started."
    )]
    async fn run_session_prompt(
        &self,
        Parameters(RunCodingAgentInSessionRequest {
            session_id,
            prompt,
            phase,
            variant,
            model_id,
        }): Parameters<RunCodingAgentInSessionRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        let prompt = prompt.trim();
        if prompt.is_empty() {
            return Self::err("prompt must not be empty", None);
        }

        let session_url = self.url(&format!("/api/sessions/{session_id}"));
        let session: Session = match self.send_json(self.client.get(&session_url)).await {
            Ok(value) => value,
            Err(error_result) => return Ok(Self::tool_error(error_result)),
        };
        if let Err(error_result) = self.scope_allows_workspace(session.workspace_id) {
            return Ok(Self::tool_error(error_result));
        }
        if self.orchestrator_session_id() == Some(session_id) {
            return Self::err(
                "Cannot run coding agent in the orchestrator session".to_string(),
                Some(
                    "Create or re-use a different session and run the coding agent there."
                        .to_string(),
                ),
            );
        }

        let mut executor_config = match Self::executor_config_payload_for_session(&session) {
            Ok(config) => config,
            Err(error_result) => return Ok(Self::tool_error(error_result)),
        };

        if self.is_captain_dispatch() {
            executor_config.crew_phase = phase;
            executor_config.model_id = model_id;
        } else if model_id.is_some() {
            return Self::err("Only Captain can select a handoff model.", None);
        }
        if let Some(raw) = variant {
            let key = executors::profile::canonical_variant_key(raw.trim());
            let Ok(agent) = Self::parse_executor_agent(&executor_config.executor) else {
                return Self::err("Unknown session executor", None);
            };
            if key != "DEFAULT"
                && !executors::profile::ExecutorConfigs::get_cached().has_variant(agent, &key)
            {
                return Self::err(
                    "Missing executor variant. Check context_policy profiles.",
                    None,
                );
            }
            executor_config.variant = (key != "DEFAULT").then_some(key);
        }
        let payload = FollowUpPayload {
            prompt: prompt.to_string(),
            executor_config,
            retry_process_id: None,
            force_when_dirty: None,
            perform_git_reset: None,
        };

        let url = self.url(&format!("/api/sessions/{session_id}/follow-up"));
        let result: FollowUpResult =
            match self.send_json(self.client.post(&url).json(&payload)).await {
                Ok(value) => value,
                Err(error_result) => return Ok(Self::tool_error(error_result)),
            };

        let execution_id = result.execution_process.id.to_string();
        let execution = match Self::serialize_execution_process(&result.execution_process) {
            Ok(value) => value,
            Err(error_result) => return Ok(Self::tool_error(error_result)),
        };

        Self::success(&RunCodingAgentInSessionResponse {
            session_id: session_id.to_string(),
            execution_id,
            execution,
            delivered_to_live_session: result.delivered_to_live_session,
            queued: result.queued,
        })
    }

    #[tool(
        description = "Run an issue in an existing workspace: sends the issue's title + description to the workspace's session as a follow-up prompt (context retained) and returns the execution process immediately. Uses the workspace's latest session unless `session_id` is given. Delegates to the backend dispatch endpoint so all guards (archived workspace, orchestrator workspace, concurrent-run, resume-stage prompt) are enforced in one place."
    )]
    async fn run_issue_in_workspace(
        &self,
        Parameters(RunIssueInWorkspaceRequest {
            issue_id,
            workspace_id,
            session_id,
        }): Parameters<RunIssueInWorkspaceRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        let workspace_id = match self.resolve_workspace_id(workspace_id) {
            Ok(id) => id,
            Err(error_result) => return Ok(Self::tool_error(error_result)),
        };
        if let Err(error_result) = self.scope_allows_workspace(workspace_id) {
            return Ok(Self::tool_error(error_result));
        }

        // Delegate to `POST /api/issues/{id}/dispatch-to-workspace`. The
        // endpoint is the single owner of the dispatch logic: it builds the
        // prompt from the issue (including the resume-stage prefix), resolves
        // the session (explicit or latest), links the issue to the workspace,
        // rejects archived/orchestrator workspaces and concurrent runs, and
        // spawns the follow-up. Routing through it keeps this tool consistent
        // with the UI's "Send issue here" action.
        let payload = DispatchToWorkspacePayload {
            workspace_id,
            session_id,
        };
        let url = self.url(&format!("/api/issues/{issue_id}/dispatch-to-workspace"));
        let result: FollowUpResult =
            match self.send_json(self.client.post(&url).json(&payload)).await {
                Ok(value) => value,
                Err(error_result) => return Ok(Self::tool_error(error_result)),
            };

        let session_id = result.execution_process.session_id;
        let execution_id = result.execution_process.id.to_string();
        let execution = match Self::serialize_execution_process(&result.execution_process) {
            Ok(value) => value,
            Err(error_result) => return Ok(Self::tool_error(error_result)),
        };

        Self::success(&RunCodingAgentInSessionResponse {
            session_id: session_id.to_string(),
            execution_id,
            execution,
            delivered_to_live_session: result.delivered_to_live_session,
            queued: result.queued,
        })
    }

    #[tool(description = "Get status for an execution.")]
    async fn get_execution(
        &self,
        Parameters(GetExecutionRequest { execution_id }): Parameters<GetExecutionRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        #[derive(Debug, Deserialize)]
        struct BackendExecutionResponse {
            #[serde(default)]
            observed_models: Vec<String>,
            #[serde(flatten)]
            execution_process: ExecutionProcess,
            latest_session_execution_id: Option<Uuid>,
        }

        let process_url = self.url(&format!("/api/execution-processes/{execution_id}"));
        let backend_resp: BackendExecutionResponse =
            match self.send_json(self.client.get(&process_url)).await {
                Ok(value) => value,
                Err(error_result) => return Ok(Self::tool_error(error_result)),
            };
        let execution_process = backend_resp.execution_process;
        let latest_session_execution_id = backend_resp.latest_session_execution_id;

        let session_url = self.url(&format!("/api/sessions/{}", execution_process.session_id));
        let session: Session = match self.send_json(self.client.get(&session_url)).await {
            Ok(value) => value,
            Err(error_result) => return Ok(Self::tool_error(error_result)),
        };
        if let Err(error_result) = self.scope_allows_workspace(session.workspace_id) {
            return Ok(Self::tool_error(error_result));
        }

        let is_finished = execution_process.status != ExecutionProcessStatus::Running;

        // Slim: head-truncate long `prompt` strings so this poll-heavy tool
        // stops echoing the full coding-agent prompt on every call. See
        // `slim_execution_process` / `redact_prompts`.
        let execution_process_value = match Self::slim_execution_process(&execution_process) {
            Ok(value) => value,
            Err(error_result) => return Ok(Self::tool_error(error_result)),
        };

        // Latest assistant message (Option A) + headed identifiers (Option B).
        // The backend always resolves both; the B-side identifiers are surfaced
        // only when the headed-local-control capability is enabled.
        let progress_url = self.url(&format!(
            "/api/execution-processes/{execution_id}/agent-progress"
        ));
        let progress: AgentProgress = match self.send_json(self.client.get(&progress_url)).await {
            Ok(value) => value,
            Err(error_result) => return Ok(Self::tool_error(error_result)),
        };

        let expose_headed = self.headed_local_control();

        // Pending approvals (question / plan / tool) blocking this execution.
        // Portable status, so surfaced regardless of headed-local-control — the
        // orchestrator answers them via `respond_to_approval`.
        let pending_url = self.url(&format!("/api/approvals/pending/{execution_id}"));
        let pending_approvals: Vec<PendingApproval> =
            match self.send_json(self.client.get(&pending_url)).await {
                Ok(value) => value,
                Err(error_result) => return Ok(Self::tool_error(error_result)),
            };

        let wakeups_url = self.url(&format!(
            "/api/sessions/{}/wakeups",
            execution_process.session_id
        ));
        let pending_wakeup = self
            .send_json::<super::wakeups::SessionWakeupsWire>(self.client.get(&wakeups_url))
            .await
            .ok()
            .and_then(|w| w.pending)
            .map(PendingWakeupInfo::from);

        let queue_url = self.url(&format!(
            "/api/sessions/{}/queue",
            execution_process.session_id
        ));
        let queue = self
            .send_json::<BackendQueueStatus>(self.client.get(&queue_url))
            .await
            .ok()
            .map(Self::summarize_queue_status)
            .unwrap_or_default();

        Self::success(&GetExecutionResponse {
            observed_models: backend_resp.observed_models,
            execution_id: execution_process.id.to_string(),
            session_id: execution_process.session_id.to_string(),
            status: Self::execution_process_status_label(&execution_process.status).to_string(),
            is_finished,
            latest_session_execution_id: latest_session_execution_id.map(|id| id.to_string()),
            execution: execution_process_value,
            final_message: progress.latest_message,
            claude_session_id: expose_headed
                .then_some(progress.claude_session_id)
                .flatten(),
            tmux_session_name: expose_headed
                .then_some(progress.tmux_session_name)
                .flatten(),
            claude_transcript_path: expose_headed.then_some(progress.transcript_path).flatten(),
            pending_approvals,
            pending_wakeup,
            queue,
        })
    }

    #[tool(
        description = "Steer a running coding-agent session mid-turn (or start immediately if idle). Pass `item_id` to promote a queued message immediately (like clicking Steer Now), OR pass `prompt` to inject an urgent instruction directly without queueing first."
    )]
    async fn steer_session(
        &self,
        Parameters(SteerSessionRequest {
            session_id,
            item_id,
            prompt,
        }): Parameters<SteerSessionRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        let prompt = prompt
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty());
        match (&item_id, &prompt) {
            (Some(_), Some(_)) => {
                return Self::err(
                    "Provide either `item_id` or `prompt`, not both".to_string(),
                    None,
                );
            }
            (None, None) => {
                return Self::err(
                    "Either `item_id` or a non-empty `prompt` is required".to_string(),
                    None,
                );
            }
            _ => {}
        }

        let session = match self.authorize_non_orchestrator_session(session_id).await {
            Ok(session) => session,
            Err(error_result) => return Ok(Self::tool_error(error_result)),
        };

        let result: BackendSteerQueueResponse = if let Some(item_id) = item_id {
            let url = self.url(&format!("/api/sessions/{session_id}/queue/{item_id}/steer"));
            match self.send_json(self.client.post(&url)).await {
                Ok(value) => value,
                Err(error_result) => return Ok(Self::tool_error(error_result)),
            }
        } else {
            let executor_config = match Self::executor_config_payload_for_session(&session) {
                Ok(config) => config,
                Err(error_result) => return Ok(Self::tool_error(error_result)),
            };
            let payload = QueueMessagePayload {
                message: prompt.unwrap_or_default(),
                executor_config,
            };
            let url = self.url(&format!("/api/sessions/{session_id}/steer"));
            match self.send_json(self.client.post(&url).json(&payload)).await {
                Ok(value) => value,
                Err(error_result) => return Ok(Self::tool_error(error_result)),
            }
        };

        Self::success(&SteerSessionResponse {
            session_id: session_id.to_string(),
            delivery: result.delivery,
            queue: Self::summarize_queue_status(result.queue),
        })
    }

    #[tool(
        description = "Inspect or cancel messages in a session's FIFO follow-up queue. Supports `action: 'list'`, `'remove'` (requires `item_id`), or `'clear'`."
    )]
    async fn manage_session_queue(
        &self,
        Parameters(ManageSessionQueueRequest {
            session_id,
            action,
            item_id,
        }): Parameters<ManageSessionQueueRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        if let Err(error_result) = self.authorize_non_orchestrator_session(session_id).await {
            return Ok(Self::tool_error(error_result));
        }

        let (action_label, status): (&str, BackendQueueStatus) = match action {
            ManageSessionQueueAction::List => {
                let url = self.url(&format!("/api/sessions/{session_id}/queue"));
                let status = match self.send_json(self.client.get(&url)).await {
                    Ok(value) => value,
                    Err(error_result) => return Ok(Self::tool_error(error_result)),
                };
                ("list", status)
            }
            ManageSessionQueueAction::Remove => {
                let Some(item_id) = item_id else {
                    return Self::err(
                        "`item_id` is required when `action` is 'remove'".to_string(),
                        None,
                    );
                };
                let url = self.url(&format!("/api/sessions/{session_id}/queue/{item_id}"));
                let status = match self.send_json(self.client.delete(&url)).await {
                    Ok(value) => value,
                    Err(error_result) => return Ok(Self::tool_error(error_result)),
                };
                ("remove", status)
            }
            ManageSessionQueueAction::Clear => {
                let url = self.url(&format!("/api/sessions/{session_id}/queue"));
                let status = match self.send_json(self.client.delete(&url)).await {
                    Ok(value) => value,
                    Err(error_result) => return Ok(Self::tool_error(error_result)),
                };
                ("clear", status)
            }
        };

        Self::success(&ManageSessionQueueResponse {
            session_id: session_id.to_string(),
            action: action_label.to_string(),
            queue: Self::summarize_queue_status(status),
        })
    }
}

/// Longest a `"prompt"` string is allowed to be in a [`slim_execution_process`]
/// result before it is head-truncated. See `redact_prompts`.
const MAX_PROMPT_HEAD_CHARS: usize = 200;

/// Recursively walk `value`, replacing every long `"prompt"` string (at any
/// object key named `prompt`, at any depth — including inside the recursive
/// `next_action` chain and inside arrays) with a truncated head. Every other
/// key, including `updated_at` and the rest of the `ExecutionProcess`
/// scalars, is left completely untouched by construction: this function only
/// ever rewrites values it explicitly matches.
///
/// Pure and DB-free: no I/O, no dependency on the typed `ExecutorAction`
/// shape, so it also handles `ExecutorActionField::Other` (untagged legacy
/// JSON) and any future prompt-bearing variant uniformly.
fn redact_prompts(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::Object(map) => {
            for (key, val) in map.iter_mut() {
                if key == "prompt"
                    && let serde_json::Value::String(s) = val
                    && s.chars().count() > MAX_PROMPT_HEAD_CHARS
                {
                    *s = truncate_prompt(s);
                } else {
                    redact_prompts(val);
                }
            }
        }
        serde_json::Value::Array(items) => {
            for item in items.iter_mut() {
                redact_prompts(item);
            }
        }
        _ => {}
    }
}

/// Char-boundary-safe head truncation. Prompts routinely contain multi-byte
/// characters (CJK, emoji), so this takes `chars()`, never a byte slice —
/// `&s[..MAX_PROMPT_HEAD_CHARS]` would panic on a non-char-boundary index.
/// The caller (`redact_prompts`) only invokes this once it has already
/// confirmed the string is over the char threshold, so the result always
/// carries the truncation marker.
fn truncate_prompt(s: &str) -> String {
    let total_chars = s.chars().count();
    let head: String = s.chars().take(MAX_PROMPT_HEAD_CHARS).collect();
    format!("{head}… [truncated: {total_chars} chars total]")
}

impl McpServer {
    async fn authorize_non_orchestrator_session(
        &self,
        session_id: Uuid,
    ) -> Result<Session, super::ToolError> {
        let session_url = self.url(&format!("/api/sessions/{session_id}"));
        let session: Session = self.send_json(self.client.get(&session_url)).await?;
        self.scope_allows_workspace(session.workspace_id)?;
        if self.orchestrator_session_id() == Some(session_id) {
            return Err(super::ToolError::new(
                "Cannot steer or mutate the orchestrator session".to_string(),
                Some(
                    "Target a crew workspace session rather than the orchestrator session."
                        .to_string(),
                ),
            ));
        }
        Ok(session)
    }

    fn summarize_queue_status(status: BackendQueueStatus) -> SessionQueueSummary {
        let messages = match status {
            BackendQueueStatus::Empty => Vec::new(),
            BackendQueueStatus::Queued { messages } => messages
                .into_iter()
                .map(|msg| {
                    let preview = if msg.data.message.chars().count() > MAX_PROMPT_HEAD_CHARS {
                        truncate_prompt(&msg.data.message)
                    } else {
                        msg.data.message
                    };
                    QueuedMessageSummary {
                        item_id: msg.id.to_string(),
                        message_preview: preview,
                        queued_at: msg.queued_at,
                    }
                })
                .collect(),
        };
        SessionQueueSummary {
            queued_count: messages.len(),
            messages,
        }
    }

    fn executor_config_payload_for_session(
        session: &Session,
    ) -> Result<ExecutorConfigPayload, super::ToolError> {
        Ok(ExecutorConfigPayload {
            crew_phase: None,
            executor: Self::normalize_executor_name(session.executor.as_deref())?,
            variant: None,
            model_id: None,
            agent_id: None,
            reasoning_id: None,
            permission_policy: None,
        })
    }

    fn session_summary(&self, session: Session) -> SessionSummary {
        let is_orchestrator_session = self.orchestrator_session_id() == Some(session.id);
        SessionSummary {
            id: session.id.to_string(),
            workspace_id: session.workspace_id.to_string(),
            name: session.name,
            executor: session.executor,
            created_at: session.created_at.to_rfc3339(),
            updated_at: session.updated_at.to_rfc3339(),
            is_orchestrator_session,
            latest_execution_id: session.latest_execution_id.map(|id| id.to_string()),
            latest_execution_status: session.latest_execution_status.map(|s| {
                serde_json::to_value(s)
                    .unwrap()
                    .as_str()
                    .unwrap()
                    .to_string()
            }),
            latest_execution_run_reason: session.latest_execution_run_reason.map(|r| {
                serde_json::to_value(r)
                    .unwrap()
                    .as_str()
                    .unwrap()
                    .to_string()
            }),
        }
    }

    fn serialize_execution_process(
        execution_process: &ExecutionProcess,
    ) -> Result<serde_json::Value, super::ToolError> {
        serde_json::to_value(execution_process).map_err(|error| {
            super::ToolError::new(
                "Failed to serialize execution process response",
                Some(error.to_string()),
            )
        })
    }

    /// Like `serialize_execution_process`, but head-truncates every long
    /// `"prompt"` string in the result (at any depth of the `next_action`
    /// chain) so `get_execution` stops echoing the full coding-agent prompt on
    /// every status poll. Used by `get_execution` only — `run_session_prompt`
    /// keeps calling the full `serialize_execution_process`.
    fn slim_execution_process(
        execution_process: &ExecutionProcess,
    ) -> Result<serde_json::Value, super::ToolError> {
        let mut value = Self::serialize_execution_process(execution_process)?;
        redact_prompts(&mut value);
        Ok(value)
    }
}

#[cfg(test)]
mod tests {
    use std::iter;

    use serde_json::json;
    use uuid::Uuid;

    use super::*;

    /// Builds a fixture prompt: `head_len` copies of `head_char` followed by
    /// `tail_len` copies of `tail_char`. Using two distinct characters (rather
    /// than one repeated character) lets a test assert both "the truncated
    /// head survives" and "no part of the tail survives" without the two
    /// checks being indistinguishable from each other.
    fn fixture_prompt(
        head_char: char,
        head_len: usize,
        tail_char: char,
        tail_len: usize,
    ) -> String {
        iter::repeat_n(head_char, head_len)
            .chain(iter::repeat_n(tail_char, tail_len))
            .collect()
    }

    /// The expected truncated head for a prompt built from `fixture_prompt`
    /// with `head_char` as its first `MAX_PROMPT_HEAD_CHARS` characters.
    fn head_run(head_char: char) -> String {
        iter::repeat_n(head_char, MAX_PROMPT_HEAD_CHARS).collect()
    }

    /// Builds a real `ExecutionProcess` by deserializing a JSON fixture (the
    /// cheap path recommended by the plan): `sqlx::types::Json<T>` is
    /// transparent and `ExecutorActionField` is `#[serde(untagged)]`, so a
    /// plain `ExecutorAction`-shaped JSON object deserializes straight
    /// through.
    fn execution_process_fixture(prompt: &str) -> ExecutionProcess {
        serde_json::from_value(json!({
            "id": Uuid::new_v4(),
            "session_id": Uuid::new_v4(),
            "run_reason": "codingagent",
            "executor_action": {
                "typ": {
                    "type": "CodingAgentInitialRequest",
                    "prompt": prompt,
                    "executor_config": {"executor": "CLAUDE_CODE"},
                },
                "next_action": null
            },
            "status": "running",
            "exit_code": null,
            "dropped": false,
            "started_at": "2026-01-01T00:00:00Z",
            "completed_at": null,
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-02T03:04:05Z"
        }))
        .expect("fixture JSON should deserialize into ExecutionProcess")
    }

    // --- Step 3: pure `Value -> Value` redactor tests ---

    #[test]
    fn top_level_prompt_is_truncated() {
        let prompt = fixture_prompt('A', MAX_PROMPT_HEAD_CHARS, 'B', 2800); // 3000 chars total
        let mut value = json!({
            "typ": {
                "type": "CodingAgentInitialRequest",
                "prompt": prompt,
                "executor_config": {"executor": "CLAUDE_CODE"},
            },
            "next_action": null
        });

        redact_prompts(&mut value);

        let result = value["typ"]["prompt"].as_str().unwrap();
        assert!(result.starts_with(&head_run('A')));
        assert!(result.len() < prompt.len());
        assert!(result.contains("truncated"));
        assert!(result.contains("3000"));
        // The tail must not survive anywhere in the result.
        assert!(!result.contains(&"B".repeat(50)));
    }

    #[test]
    fn nested_next_action_prompts_are_truncated() {
        // The load-bearing test: a depth-0-only fix compiles and passes a
        // naive test, but leaves `next_action`'s nested prompts untouched.
        let p0 = fixture_prompt('A', MAX_PROMPT_HEAD_CHARS, 'X', 2800);
        let p1 = fixture_prompt('B', MAX_PROMPT_HEAD_CHARS, 'Y', 2800);
        let p2 = fixture_prompt('C', MAX_PROMPT_HEAD_CHARS, 'Z', 2800);

        let mut value = json!({
            "typ": {"type": "CodingAgentInitialRequest", "prompt": p0},
            "next_action": {
                "typ": {"type": "CodingAgentFollowUpRequest", "prompt": p1},
                "next_action": {
                    "typ": {"type": "CodingAgentFollowUpRequest", "prompt": p2},
                    "next_action": null
                }
            }
        });

        redact_prompts(&mut value);

        let r0 = value["typ"]["prompt"].as_str().unwrap();
        let r1 = value["next_action"]["typ"]["prompt"].as_str().unwrap();
        let r2 = value["next_action"]["next_action"]["typ"]["prompt"]
            .as_str()
            .unwrap();

        assert!(r0.starts_with(&head_run('A')) && r0.contains("truncated"));
        assert!(r1.starts_with(&head_run('B')) && r1.contains("truncated"));
        assert!(r2.starts_with(&head_run('C')) && r2.contains("truncated"));

        assert!(!r0.contains(&"X".repeat(50)));
        assert!(!r1.contains(&"Y".repeat(50)));
        assert!(!r2.contains(&"Z".repeat(50)));

        // Distinguishable results, so a mis-assert (e.g. comparing r0 against
        // r0 twice by accident) can't pass silently.
        assert_ne!(r0, r1);
        assert_ne!(r1, r2);
        assert_ne!(r0, r2);
    }

    #[test]
    fn no_prompt_body_survives_anywhere() {
        let needle: String = "Q".repeat(2500);
        let prompt = format!("{}{needle}", "P".repeat(MAX_PROMPT_HEAD_CHARS));
        let mut value = json!({
            "typ": {"type": "CodingAgentInitialRequest", "prompt": prompt},
            "next_action": null
        });

        redact_prompts(&mut value);

        let serialized = serde_json::to_string(&value).unwrap();
        assert_eq!(serialized.matches(&needle).count(), 0);
    }

    #[test]
    fn non_prompt_keys_are_untouched() {
        let prompt = fixture_prompt('A', MAX_PROMPT_HEAD_CHARS, 'B', 2800);
        let mut value = json!({
            "typ": {
                "type": "CodingAgentInitialRequest",
                "prompt": prompt,
                "executor_config": {"executor": "CLAUDE_CODE", "variant": null},
                "working_dir": "sub/dir",
                "session_id": "11111111-1111-1111-1111-111111111111",
                "interactive": {
                    "session_uuid": "22222222-2222-2222-2222-222222222222",
                    "terminal": "NONE",
                },
            },
            "next_action": null
        });
        let original = value.clone();

        redact_prompts(&mut value);

        assert_eq!(
            value["typ"]["executor_config"],
            original["typ"]["executor_config"]
        );
        assert_eq!(value["typ"]["working_dir"], original["typ"]["working_dir"]);
        assert_eq!(value["typ"]["session_id"], original["typ"]["session_id"]);
        assert_eq!(value["typ"]["interactive"], original["typ"]["interactive"]);
    }

    #[test]
    fn short_prompt_is_byte_identical() {
        let prompt = "a".repeat(50);
        let mut value = json!({
            "typ": {"type": "CodingAgentInitialRequest", "prompt": prompt},
        });

        redact_prompts(&mut value);

        let result = value["typ"]["prompt"].as_str().unwrap();
        assert_eq!(result, prompt);
        assert!(!result.contains("truncated"));
    }

    #[test]
    fn multibyte_prompt_does_not_panic() {
        // CJK: 3-byte-per-char in UTF-8. `&s[..200]` would panic here because
        // byte offset 200 does not land on a char boundary.
        let cjk_prompt: String = "日".repeat(3000);
        let mut cjk_value = json!({
            "typ": {"type": "CodingAgentInitialRequest", "prompt": cjk_prompt.clone()},
        });
        redact_prompts(&mut cjk_value); // must not panic
        let cjk_result = cjk_value["typ"]["prompt"].as_str().unwrap();
        let cjk_head: String = cjk_result.chars().take(MAX_PROMPT_HEAD_CHARS).collect();
        assert_eq!(cjk_head.chars().count(), MAX_PROMPT_HEAD_CHARS);
        assert_eq!(
            cjk_head,
            cjk_prompt
                .chars()
                .take(MAX_PROMPT_HEAD_CHARS)
                .collect::<String>()
        );

        // Emoji: 4-byte-per-char in UTF-8 — a different failure offset than
        // CJK, so it exercises a distinct byte-slicing bug class.
        let emoji_prompt: String = "🚀".repeat(3000);
        let mut emoji_value = json!({
            "typ": {"type": "CodingAgentInitialRequest", "prompt": emoji_prompt.clone()},
        });
        redact_prompts(&mut emoji_value); // must not panic
        let emoji_result = emoji_value["typ"]["prompt"].as_str().unwrap();
        let emoji_head: String = emoji_result.chars().take(MAX_PROMPT_HEAD_CHARS).collect();
        assert_eq!(emoji_head.chars().count(), MAX_PROMPT_HEAD_CHARS);
        assert_eq!(
            emoji_head,
            emoji_prompt
                .chars()
                .take(MAX_PROMPT_HEAD_CHARS)
                .collect::<String>()
        );
    }

    #[test]
    fn legacy_other_json_with_array_nested_prompt_is_truncated() {
        // `ExecutorActionField::Other` arm: arbitrary JSON, not a valid
        // `ExecutorAction`, with a prompt nested inside an array element.
        let prompt = fixture_prompt('A', MAX_PROMPT_HEAD_CHARS, 'B', 2800);
        let mut value = json!({
            "legacy": true,
            "steps": [
                {"prompt": prompt},
                {"note": "keep"}
            ]
        });

        redact_prompts(&mut value);

        let result = value["steps"][0]["prompt"].as_str().unwrap();
        assert!(result.starts_with(&head_run('A')));
        assert!(result.contains("truncated"));
        assert_eq!(value["legacy"], json!(true));
        assert_eq!(value["steps"][1]["note"], json!("keep"));
    }

    // --- Step 4: `ExecutionProcess` / response-level tests ---

    #[test]
    fn slim_execution_process_preserves_scalars() {
        let prompt = fixture_prompt('A', MAX_PROMPT_HEAD_CHARS, 'B', 2300); // ~2.5KB
        let process = execution_process_fixture(&prompt);

        let full = McpServer::serialize_execution_process(&process).unwrap();
        let slim = McpServer::slim_execution_process(&process).unwrap();

        for key in [
            "id",
            "session_id",
            "run_reason",
            "status",
            "exit_code",
            "dropped",
            "started_at",
            "completed_at",
            "created_at",
            "updated_at",
        ] {
            assert_eq!(
                full[key], slim[key],
                "field `{key}` changed between full and slim"
            );
        }
        // `updated_at` matters most (nudge-stuck's progress fingerprint) —
        // assert it explicitly by name so a regression names itself.
        assert_eq!(full["updated_at"], slim["updated_at"]);
    }

    #[test]
    fn slim_execution_process_is_substantially_smaller() {
        let prompt = fixture_prompt('A', MAX_PROMPT_HEAD_CHARS, 'B', 2300); // ~2.5KB
        let process = execution_process_fixture(&prompt);

        let full = McpServer::serialize_execution_process(&process).unwrap();
        let slim = McpServer::slim_execution_process(&process).unwrap();

        let full_len = serde_json::to_string(&full).unwrap().len();
        let slim_len = serde_json::to_string(&slim).unwrap().len();

        assert!(
            full_len.saturating_sub(slim_len) >= 2_000,
            "expected slim to be at least 2000 bytes smaller: full={full_len} slim={slim_len}"
        );
    }

    #[test]
    fn run_session_prompt_serializer_keeps_full_prompt() {
        // Pins the scope boundary: `run_session_prompt` keeps calling the
        // full serializer, so its payload is unaffected by this card.
        let needle: String = "Q".repeat(2500);
        let prompt = format!("{}{needle}", "P".repeat(MAX_PROMPT_HEAD_CHARS));
        let process = execution_process_fixture(&prompt);

        let full = McpServer::serialize_execution_process(&process).unwrap();
        let serialized = serde_json::to_string(&full).unwrap();

        assert!(serialized.contains(&needle));
    }

    #[test]
    fn get_execution_response_shape_is_intact() {
        let pending_approval = PendingApproval {
            approval_id: "approval-1".to_string(),
            tool_name: "AskUserQuestion".to_string(),
            kind: "question".to_string(),
            is_question: true,
            tool_use_id: Some("tool-use-1".to_string()),
            questions: Some(vec![PendingApprovalQuestion {
                question: "Proceed?".to_string(),
                header: None,
                options: vec![PendingApprovalOption {
                    label: "Yes".to_string(),
                    description: None,
                }],
                multi_select: false,
            }]),
            plan_content: None,
            timeout_at: "2026-01-01T00:05:00Z".to_string(),
        };

        let headed = GetExecutionResponse {
            execution_id: "exec-1".to_string(),
            session_id: "session-1".to_string(),
            status: "running".to_string(),
            is_finished: false,
            execution: json!({"id": "exec-1"}),
            final_message: Some("hello".to_string()),
            claude_session_id: Some("claude-session".to_string()),
            tmux_session_name: Some("vk-exec-1".to_string()),
            claude_transcript_path: Some("/tmp/transcript.jsonl".to_string()),
            pending_approvals: vec![pending_approval],
            observed_models: vec![],
            latest_session_execution_id: None,
            pending_wakeup: None,
            queue: SessionQueueSummary::default(),
        };

        let value = serde_json::to_value(&headed).unwrap();
        let obj = value.as_object().unwrap();
        for key in [
            "execution_id",
            "session_id",
            "status",
            "is_finished",
            "execution",
            "final_message",
            "pending_approvals",
            "claude_session_id",
            "tmux_session_name",
            "claude_transcript_path",
        ] {
            assert!(obj.contains_key(key), "missing key `{key}`");
        }

        // Headed handles are `skip_serializing_if = "Option::is_none"` — pin
        // that gating stays in place when they are absent.
        let unheaded = GetExecutionResponse {
            execution_id: "exec-1".to_string(),
            session_id: "session-1".to_string(),
            status: "running".to_string(),
            is_finished: false,
            execution: json!({"id": "exec-1"}),
            final_message: None,
            claude_session_id: None,
            tmux_session_name: None,
            claude_transcript_path: None,
            pending_approvals: vec![],
            observed_models: vec![],
            latest_session_execution_id: None,
            pending_wakeup: None,
            queue: SessionQueueSummary::default(),
        };
        let value = serde_json::to_value(&unheaded).unwrap();
        let obj = value.as_object().unwrap();
        for key in [
            "claude_session_id",
            "tmux_session_name",
            "claude_transcript_path",
        ] {
            assert!(
                !obj.contains_key(key),
                "key `{key}` should be absent when None"
            );
        }
    }

    #[tokio::test]
    async fn list_sessions_and_get_execution_surface_codingagent_after_setup() {
        use axum::{Json as AxumJson, Router, routing::get, serve};
        use rmcp::handler::server::tool::ToolRouter;
        use tokio::net::TcpListener;

        use crate::task_server::{McpContext, McpMode};

        crate::task_server::tools::tests::install_rustls_provider();

        let workspace_id = Uuid::new_v4();
        let session_id = Uuid::new_v4();
        let setup_id = Uuid::new_v4();
        let codingagent_id = Uuid::new_v4();

        let session_json = json!({
            "id": session_id,
            "workspace_id": workspace_id,
            "name": null,
            "executor": "CLAUDE_CODE",
            "agent_working_dir": null,
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:02Z",
            "latest_execution_id": codingagent_id,
            "latest_execution_status": "running",
            "latest_execution_run_reason": "codingagent"
        });
        let sessions_body = json!({
            "success": true,
            "data": [session_json.clone()],
            "message": null
        });
        let session_body = json!({
            "success": true,
            "data": session_json,
            "message": null
        });
        let setup_exec_body = json!({
            "success": true,
            "data": {
                "id": setup_id,
                "session_id": session_id,
                "run_reason": "setupscript",
                "executor_action": {
                    "typ": {
                        "type": "ScriptRequest",
                        "script": "echo setup",
                        "language": "Bash",
                        "context": "SetupScript",
                        "working_dir": null
                    },
                    "next_action": null
                },
                "status": "completed",
                "exit_code": 0,
                "dropped": false,
                "started_at": "2026-01-01T00:00:00Z",
                "completed_at": "2026-01-01T00:00:01Z",
                "created_at": "2026-01-01T00:00:00Z",
                "updated_at": "2026-01-01T00:00:01Z",
                "observed_models": ["first","fallback"],
                "latest_session_execution_id": codingagent_id
            },
            "message": null
        });
        let progress_body = json!({
            "success": true,
            "data": {
                "latest_message": null,
                "claude_session_id": null,
                "tmux_session_name": null,
                "transcript_path": null
            },
            "message": null
        });
        let approvals_body = json!({
            "success": true,
            "data": [],
            "message": null
        });

        let router = Router::new()
            .route(
                "/api/sessions",
                get({
                    let body = sessions_body.clone();
                    move || async move { AxumJson(body) }
                }),
            )
            .route(
                &format!("/api/sessions/{session_id}"),
                get({
                    let body = session_body.clone();
                    move || async move { AxumJson(body) }
                }),
            )
            .route(
                &format!("/api/execution-processes/{setup_id}"),
                get({
                    let body = setup_exec_body.clone();
                    move || async move { AxumJson(body) }
                }),
            )
            .route(
                &format!("/api/execution-processes/{setup_id}/agent-progress"),
                get({
                    let body = progress_body.clone();
                    move || async move { AxumJson(body) }
                }),
            )
            .route(
                &format!("/api/approvals/pending/{setup_id}"),
                get({
                    let body = approvals_body.clone();
                    move || async move { AxumJson(body) }
                }),
            );

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            serve(listener, router).await.unwrap();
        });

        let server = McpServer {
            client: reqwest::Client::new(),
            base_url: format!("http://{addr}"),
            tool_router: ToolRouter::default(),
            context: Some(McpContext {
                project_id: None,
                issue_id: None,
                orchestrator_session_id: None,
                workspace_id,
                workspace_branch: "main".to_string(),
                workspace_repos: vec![],
            }),
            mode: McpMode::Global,
            default_workspace_id: None,
            headed_local_control: false,
        };

        let list_res = server
            .list_sessions(Parameters(ListSessionsRequest {
                workspace_id: Some(workspace_id),
            }))
            .await
            .unwrap();
        assert_ne!(list_res.is_error, Some(true));
        let list_json: serde_json::Value =
            serde_json::from_str(&list_res.content[0].as_text().unwrap().text).unwrap();
        assert_eq!(
            list_json["sessions"][0]["latest_execution_id"],
            codingagent_id.to_string()
        );
        assert_eq!(
            list_json["sessions"][0]["latest_execution_status"],
            "running"
        );
        assert_eq!(
            list_json["sessions"][0]["latest_execution_run_reason"],
            "codingagent"
        );

        let exec_res = server
            .get_execution(Parameters(GetExecutionRequest {
                execution_id: setup_id,
            }))
            .await
            .unwrap();
        assert_ne!(exec_res.is_error, Some(true));
        let exec_json: serde_json::Value =
            serde_json::from_str(&exec_res.content[0].as_text().unwrap().text).unwrap();
        assert_eq!(exec_json["execution_id"], setup_id.to_string());
        assert_eq!(exec_json["status"], "completed");
        assert_eq!(exec_json["is_finished"], true);
        assert_eq!(
            exec_json["latest_session_execution_id"],
            codingagent_id.to_string()
        );
        assert_eq!(exec_json["observed_models"], json!(["first", "fallback"]));
        assert_eq!(exec_json["queue"]["queued_count"], 0);
    }

    #[tokio::test]
    async fn queue_and_steer_tools_surface_queue_and_delivery() {
        use axum::{Json as AxumJson, Router, routing::get, serve};
        use rmcp::handler::server::tool::ToolRouter;
        use tokio::net::TcpListener;

        use crate::task_server::{McpContext, McpMode};

        crate::task_server::tools::tests::install_rustls_provider();

        let workspace_id = Uuid::new_v4();
        let session_id = Uuid::new_v4();
        let item_id = Uuid::new_v4();
        let now = "2026-01-01T00:00:00Z";

        let session_body = json!({
            "success": true,
            "data": {
                "id": session_id,
                "workspace_id": workspace_id,
                "name": null,
                "executor": "CLAUDE_CODE",
                "agent_working_dir": null,
                "created_at": now,
                "updated_at": now,
                "latest_execution_id": null,
                "latest_execution_status": null,
                "latest_execution_run_reason": null,
            }
        });
        let queue_body = json!({
            "success": true,
            "data": {
                "status": "queued",
                "messages": [{
                    "id": item_id,
                    "session_id": session_id,
                    "data": {
                        "message": "Read captain guidance now",
                        "executor_config": { "executor": "CLAUDE_CODE" }
                    },
                    "queued_at": now
                }]
            }
        });
        let steer_body = json!({
            "success": true,
            "data": {
                "delivery": "live_mid_turn",
                "queue": { "status": "empty" }
            }
        });

        let router = Router::new()
            .route(
                &format!("/api/sessions/{session_id}"),
                get({
                    let body = session_body.clone();
                    move || async move { AxumJson(body) }
                }),
            )
            .route(
                &format!("/api/sessions/{session_id}/queue"),
                get({
                    let body = queue_body.clone();
                    move || async move { AxumJson(body) }
                }),
            )
            .route(
                &format!("/api/sessions/{session_id}/queue/{item_id}/steer"),
                axum::routing::post({
                    let body = steer_body.clone();
                    move || async move { AxumJson(body) }
                }),
            );

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            serve(listener, router).await.unwrap();
        });

        let server = McpServer {
            client: reqwest::Client::new(),
            base_url: format!("http://{addr}"),
            tool_router: ToolRouter::default(),
            context: Some(McpContext {
                project_id: None,
                issue_id: None,
                orchestrator_session_id: None,
                workspace_id,
                workspace_branch: "main".to_string(),
                workspace_repos: vec![],
            }),
            mode: McpMode::Global,
            default_workspace_id: None,
            headed_local_control: false,
        };

        let list_res = server
            .manage_session_queue(Parameters(ManageSessionQueueRequest {
                session_id,
                action: ManageSessionQueueAction::List,
                item_id: None,
            }))
            .await
            .unwrap();
        assert_ne!(list_res.is_error, Some(true));
        let list_json: serde_json::Value =
            serde_json::from_str(&list_res.content[0].as_text().unwrap().text).unwrap();
        assert_eq!(list_json["queue"]["queued_count"], 1);
        assert_eq!(
            list_json["queue"]["messages"][0]["item_id"],
            item_id.to_string()
        );

        let steer_res = server
            .steer_session(Parameters(SteerSessionRequest {
                session_id,
                item_id: Some(item_id),
                prompt: None,
            }))
            .await
            .unwrap();
        assert_ne!(steer_res.is_error, Some(true));
        let steer_json: serde_json::Value =
            serde_json::from_str(&steer_res.content[0].as_text().unwrap().text).unwrap();
        assert_eq!(steer_json["delivery"], "live_mid_turn");
        assert_eq!(steer_json["queue"]["queued_count"], 0);
    }
}
