use db::models::session_wakeup::SessionWakeup;
use rmcp::{handler::server::wrapper::Parameters, schemars, tool, tool_router};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{McpServer, ToolCallResult, ToolError};
use crate::task_server::McpMode;

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct ScheduleWakeupMcpRequest {
    #[schemars(
        description = "Delay in seconds before resuming this session (10..86400). Provide either delay_seconds or wake_at."
    )]
    #[serde(default)]
    delay_seconds: Option<u64>,
    #[schemars(
        description = "Target wall-clock timestamp to resume (RFC3339 with timezone, e.g. '2026-12-08T07:32:00Z', or 'HH:MM[:SS]Z' / 'HH:MM[:SS]' local)."
    )]
    #[serde(default)]
    wake_at: Option<String>,
    #[schemars(
        description = "Concise explanation of what should be checked or continued when this session wakes up."
    )]
    reason: String,
    #[schemars(
        description = "When true (default), supersedes any existing pending wake-up on this session."
    )]
    #[serde(default)]
    replace_existing: Option<bool>,
    #[schemars(
        description = "Optional session ID (Captain/Global only; Crew uses its own workspace automatically)."
    )]
    #[serde(default)]
    session_id: Option<Uuid>,
    #[schemars(
        description = "Optional workspace ID (Captain/Global only; defaults to the current workspace)."
    )]
    #[serde(default)]
    workspace_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct ListWakeupsMcpRequest {
    #[schemars(description = "Include recent fired/cancelled wake-ups (default: false).")]
    #[serde(default)]
    include_history: Option<bool>,
    #[schemars(description = "Optional session ID (Captain/Global only).")]
    #[serde(default)]
    session_id: Option<Uuid>,
    #[schemars(description = "Optional workspace ID (Captain/Global only).")]
    #[serde(default)]
    workspace_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct CancelWakeupMcpRequest {
    #[schemars(
        description = "Optional specific wake-up UUID to cancel. Omit to cancel all pending wake-ups for the target session/workspace."
    )]
    #[serde(default)]
    wakeup_id: Option<Uuid>,
    #[schemars(description = "Optional session ID (Captain/Global only).")]
    #[serde(default)]
    session_id: Option<Uuid>,
    #[schemars(description = "Optional workspace ID (Captain/Global only).")]
    #[serde(default)]
    workspace_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, Serialize)]
pub(super) struct SessionWakeupsWire {
    pub pending: Option<SessionWakeup>,
    pub history: Vec<SessionWakeup>,
}

#[derive(Debug, Deserialize, Serialize)]
struct CancelWakeupsWire {
    cancelled_count: u64,
}

#[derive(Debug, Serialize)]
struct CancelWakeupMcpResponse {
    cancelled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    wakeup: Option<SessionWakeup>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cancelled_count: Option<u64>,
}

enum WakeupTarget {
    Session(Uuid),
    Workspace(Uuid),
}

impl McpServer {
    fn resolve_wakeup_target(
        &self,
        session_id: Option<Uuid>,
        workspace_id: Option<Uuid>,
    ) -> Result<WakeupTarget, ToolError> {
        if matches!(self.mode(), McpMode::Wakeup)
            && let Some(bound_ws) = self.default_workspace_id
        {
            if workspace_id.is_some_and(|w| w != bound_ws) || session_id.is_some() {
                return Err(ToolError::message(
                    "hivekanban-wakeup is scoped to the current crew workspace; omit session_id and workspace_id.",
                ));
            }
            return Ok(WakeupTarget::Workspace(bound_ws));
        }

        if let Some(sid) = session_id {
            return Ok(WakeupTarget::Session(sid));
        }

        let ws_id = workspace_id
            .or(self.default_workspace_id)
            .or_else(|| self.scoped_workspace_id())
            .ok_or_else(|| {
                ToolError::message(
                    "session_id or workspace_id is required when no workspace is bound to this MCP server",
                )
            })?;
        self.scope_allows_workspace(ws_id)?;
        Ok(WakeupTarget::Workspace(ws_id))
    }
}

#[tool_router(router = wakeup_tools_router, vis = "pub(super)")]
impl McpServer {
    #[tool(
        description = "Schedule a deferred wake-up for this session instead of running long shell sleep/until loops (> 2m). Pass either `delay_seconds` (10..86400) or `wake_at` (RFC3339 timestamp or 'HH:MM[:SS]Z' / 'HH:MM[:SS]'), plus a concise `reason`. After calling this tool, summarize your current state and END YOUR TURN IMMEDIATELY so HiveKanban can resume your session cleanly at `wake_at`."
    )]
    async fn schedule_wakeup(
        &self,
        Parameters(req): Parameters<ScheduleWakeupMcpRequest>,
    ) -> ToolCallResult {
        let target = match self.resolve_wakeup_target(req.session_id, req.workspace_id) {
            Ok(t) => t,
            Err(e) => return Ok(Self::tool_error(e)),
        };

        let path = match target {
            WakeupTarget::Session(sid) => format!("/api/sessions/{sid}/wakeups"),
            WakeupTarget::Workspace(ws_id) => format!("/api/workspaces/{ws_id}/wakeups"),
        };
        let url = self.url(&path);
        let payload = serde_json::json!({
            "delay_seconds": req.delay_seconds,
            "wake_at": req.wake_at,
            "reason": req.reason,
            "replace_existing": req.replace_existing.unwrap_or(true),
        });

        let created: SessionWakeup =
            match self.send_json(self.client.post(&url).json(&payload)).await {
                Ok(w) => w,
                Err(e) => return Ok(Self::tool_error(e)),
            };
        McpServer::success(&created)
    }

    #[tool(
        description = "List pending (and optionally historical) scheduled wake-ups for the current session or workspace."
    )]
    async fn list_wakeups(
        &self,
        Parameters(req): Parameters<ListWakeupsMcpRequest>,
    ) -> ToolCallResult {
        let target = match self.resolve_wakeup_target(req.session_id, req.workspace_id) {
            Ok(t) => t,
            Err(e) => return Ok(Self::tool_error(e)),
        };

        let path = match target {
            WakeupTarget::Session(sid) => format!("/api/sessions/{sid}/wakeups"),
            WakeupTarget::Workspace(ws_id) => format!("/api/workspaces/{ws_id}/wakeups"),
        };
        let url = self.url(&path);
        let include_history = req.include_history.unwrap_or(false);
        let resp: SessionWakeupsWire = match self
            .send_json(self.client.get(&url).query(&[(
                "include_history",
                if include_history { "true" } else { "false" },
            )]))
            .await
        {
            Ok(v) => v,
            Err(e) => return Ok(Self::tool_error(e)),
        };
        McpServer::success(&resp)
    }

    #[tool(
        description = "Cancel a specific pending scheduled wake-up by `wakeup_id`, or cancel all pending wake-ups on the current session/workspace."
    )]
    async fn cancel_wakeup(
        &self,
        Parameters(req): Parameters<CancelWakeupMcpRequest>,
    ) -> ToolCallResult {
        if let Some(wakeup_id) = req.wakeup_id {
            if matches!(self.mode(), McpMode::Wakeup) {
                return Self::err(
                    "Pass no wakeup_id in crew mode; omit wakeup_id to cancel this workspace's pending wake-up.",
                    None::<&str>,
                );
            }
            let url = self.url(&format!("/api/wakeups/{wakeup_id}"));
            let cancelled: SessionWakeup = match self.send_json(self.client.delete(&url)).await {
                Ok(w) => w,
                Err(e) => return Ok(Self::tool_error(e)),
            };
            return McpServer::success(&CancelWakeupMcpResponse {
                cancelled: true,
                wakeup: Some(cancelled),
                cancelled_count: None,
            });
        }

        let target = match self.resolve_wakeup_target(req.session_id, req.workspace_id) {
            Ok(t) => t,
            Err(e) => return Ok(Self::tool_error(e)),
        };
        let path = match target {
            WakeupTarget::Session(sid) => format!("/api/sessions/{sid}/wakeups"),
            WakeupTarget::Workspace(ws_id) => format!("/api/workspaces/{ws_id}/wakeups"),
        };
        let url = self.url(&path);
        let res: CancelWakeupsWire = match self.send_json(self.client.delete(&url)).await {
            Ok(v) => v,
            Err(e) => return Ok(Self::tool_error(e)),
        };
        McpServer::success(&CancelWakeupMcpResponse {
            cancelled: res.cancelled_count > 0,
            wakeup: None,
            cancelled_count: Some(res.cancelled_count),
        })
    }
}

#[derive(Debug, Deserialize, Serialize, schemars::JsonSchema)]
struct ProgressItem {
    /// Stable, short criterion name. Reuse it across turns.
    criterion: String,
    /// pending, working, verified, waiting, blocked, owner or uncertain
    state: String,
    /// Concrete evidence or remaining step. No secrets.
    detail: String,
}

#[derive(Debug, Deserialize, Serialize, schemars::JsonSchema)]
struct ProgressReport {
    execution: Uuid,
    items: Vec<ProgressItem>,
}

#[tool_router(router = progress_tools_router, vis = "pub(super)")]
impl McpServer {
    #[tool(
        description = "Checkpoint changed criteria in the current assignment. Up to 64 items, names up to 256 bytes and details up to 1024 bytes. This does not end the turn or change permissions. Continue actionable work."
    )]
    async fn report_progress(
        &self,
        Parameters(report): Parameters<ProgressReport>,
    ) -> ToolCallResult {
        let Some(workspace) = self
            .default_workspace_id
            .filter(|_| matches!(self.mode(), McpMode::Wakeup))
        else {
            return Ok(Self::tool_error(ToolError::message(
                "A bound Crew workspace is required",
            )));
        };
        let url = self.url(&format!("/api/workspaces/{workspace}/task-progress"));
        match self
            .send_json::<bool>(self.client.post(&url).json(&report))
            .await
        {
            Ok(saved) => McpServer::success(&saved),
            Err(e) => Ok(Self::tool_error(e)),
        }
    }
}
