use std::{
    collections::HashSet,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use agent_client_protocol::{self as acp};
use async_trait::async_trait;
use tokio::sync::{Mutex, mpsc};
use tokio_util::sync::CancellationToken;
use tracing::{debug, warn};
use workspace_utils::approvals::ApprovalStatus;

use crate::{
    approvals::{ExecutorApprovalError, ExecutorApprovalService},
    executors::acp::{AcpEvent, ApprovalResponse},
};

/// ACP client that handles agent-client protocol communication
#[derive(Clone)]
pub struct AcpClient {
    event_tx: mpsc::UnboundedSender<AcpEvent>,
    approvals: Option<Arc<dyn ExecutorApprovalService>>,
    approved_tools: Arc<Mutex<HashSet<String>>>,
    feedback_queue: Arc<Mutex<Vec<String>>>,
    replaying: Arc<AtomicBool>,
    captain_read_only: bool,
    cancel: CancellationToken,
}

impl AcpClient {
    /// Create a new ACP client
    pub fn new(
        event_tx: mpsc::UnboundedSender<AcpEvent>,
        approvals: Option<Arc<dyn ExecutorApprovalService>>,
        cancel: CancellationToken,
    ) -> Self {
        Self {
            event_tx,
            approvals,
            approved_tools: Arc::new(Mutex::new(HashSet::new())),
            feedback_queue: Arc::new(Mutex::new(Vec::new())),
            replaying: Arc::default(),
            captain_read_only: false,
            cancel,
        }
    }

    pub(super) fn set_replaying(&self, replaying: bool) {
        self.replaying.store(replaying, Ordering::Relaxed);
    }

    pub fn with_captain_read_only(mut self, captain_read_only: bool) -> Self {
        self.captain_read_only = captain_read_only;
        self
    }

    async fn deny_permission_request(
        &self,
        args: &acp::RequestPermissionRequest,
        reason: String,
    ) -> acp::RequestPermissionResponse {
        let tool_call_id = args.tool_call.tool_call_id.0.to_string();
        self.enqueue_feedback(reason.clone()).await;
        self.send_event(AcpEvent::ApprovalResponse(ApprovalResponse {
            tool_call_id,
            status: ApprovalStatus::Denied {
                reason: Some(reason),
            },
        }));
        let outcome = args
            .options
            .iter()
            .find(|o| matches!(o.kind, acp::PermissionOptionKind::RejectOnce))
            .map(|opt| {
                acp::RequestPermissionOutcome::Selected(acp::SelectedPermissionOutcome::new(
                    opt.option_id.clone(),
                ))
            })
            .unwrap_or(acp::RequestPermissionOutcome::Cancelled);
        acp::RequestPermissionResponse::new(outcome)
    }

    pub fn record_user_prompt_event(&self, prompt: &str) {
        self.send_event(AcpEvent::User(prompt.to_string()));
    }

    /// Send an event to the event channel
    fn send_event(&self, event: AcpEvent) {
        if let Err(e) = self.event_tx.send(event) {
            warn!("Failed to send ACP event: {}", e);
        }
    }

    /// Queue a user feedback message to be sent after a denial.
    pub async fn enqueue_feedback(&self, message: String) {
        let trimmed = message.trim().to_string();
        if !trimmed.is_empty() {
            let mut q = self.feedback_queue.lock().await;
            q.push(trimmed);
        }
    }

    /// Drain and return queued feedback messages.
    pub async fn drain_feedback(&self) -> Vec<String> {
        let mut q = self.feedback_queue.lock().await;
        q.drain(..).collect()
    }
}

#[async_trait(?Send)]
impl acp::Client for AcpClient {
    async fn request_permission(
        &self,
        args: acp::RequestPermissionRequest,
    ) -> Result<acp::RequestPermissionResponse, acp::Error> {
        self.send_event(AcpEvent::RequestPermission(args.clone()));

        let candidate_command = args
            .tool_call
            .fields
            .raw_input
            .as_ref()
            .and_then(|v| {
                v.as_str()
                    .or_else(|| v.get("command").and_then(|c| c.as_str()))
                    .or_else(|| v.get("cmd").and_then(|c| c.as_str()))
            })
            .or(args.tool_call.fields.title.as_deref());
        if let Some(reason) = candidate_command.and_then(|cmd| {
            crate::command_guard::check_dangerous_hang_command(cmd)
                .or_else(|| self.approvals.as_ref()?.crew_policy()?.denial(cmd))
        }) {
            let tool_call_id = args.tool_call.tool_call_id.0.to_string();
            warn!("Blocked dangerous ACP command tool_call_id={tool_call_id}: {reason}");
            return Ok(self.deny_permission_request(&args, reason).await);
        }

        if self.captain_read_only
            && is_captain_blocked_acp_tool_kind(args.tool_call.fields.kind.as_ref())
        {
            let tool_call_id = args.tool_call.tool_call_id.0.to_string();
            let reason = "Captain mode is read-only: file edits and shell commands are disabled. Dispatch a card to a Crew workspace instead.".to_string();
            warn!("Blocked mutating/shell ACP tool in captain mode tool_call_id={tool_call_id}");
            return Ok(self.deny_permission_request(&args, reason).await);
        }

        if self.approvals.is_none() {
            // Auto-approve with best available option when no approval service is configured
            let chosen_option = args
                .options
                .iter()
                .find(|o| matches!(o.kind, acp::PermissionOptionKind::AllowAlways))
                .or_else(|| {
                    args.options
                        .iter()
                        .find(|o| matches!(o.kind, acp::PermissionOptionKind::AllowOnce))
                })
                .or_else(|| args.options.first());

            let outcome = if let Some(opt) = chosen_option {
                debug!("Auto-approving permission with option: {}", opt.option_id);
                acp::RequestPermissionOutcome::Selected(acp::SelectedPermissionOutcome::new(
                    opt.option_id.clone(),
                ))
            } else {
                warn!("No permission options available, cancelling");
                acp::RequestPermissionOutcome::Cancelled
            };

            return Ok(acp::RequestPermissionResponse::new(outcome));
        }

        let tool_call_id = args.tool_call.tool_call_id.0.to_string();
        let tool_name = args.tool_call.fields.title.as_deref().unwrap_or("tool");
        let tool_cache_key = args
            .tool_call
            .fields
            .kind
            .as_ref()
            .map(|k| format!("{k:?}:{tool_name}"))
            .unwrap_or_else(|| tool_name.to_string());
        if self.approved_tools.lock().await.contains(&tool_cache_key) {
            let chosen_option = args
                .options
                .iter()
                .find(|o| matches!(o.kind, acp::PermissionOptionKind::AllowAlways))
                .or_else(|| {
                    args.options
                        .iter()
                        .find(|o| matches!(o.kind, acp::PermissionOptionKind::AllowOnce))
                })
                .or_else(|| args.options.first());
            if let Some(opt) = chosen_option {
                return Ok(acp::RequestPermissionResponse::new(
                    acp::RequestPermissionOutcome::Selected(acp::SelectedPermissionOutcome::new(
                        opt.option_id.clone(),
                    )),
                ));
            }
        }
        let approval_service = self
            .approvals
            .as_ref()
            .ok_or(ExecutorApprovalError::ServiceUnavailable)
            .map_err(|_| acp::Error::invalid_request())?;

        let approval_id = match approval_service.create_tool_approval(tool_name).await {
            Ok(id) => id,
            Err(err) => return self.handle_approval_error(err, &tool_call_id),
        };

        self.send_event(AcpEvent::ApprovalRequested {
            tool_call_id: tool_call_id.clone(),
            approval_id: approval_id.clone(),
        });

        let status = match approval_service
            .wait_tool_approval(&approval_id, self.cancel.clone())
            .await
        {
            Ok(s) => s,
            Err(err) => return self.handle_approval_error(err, &tool_call_id),
        };

        // Map our ApprovalStatus to ACP outcome
        let outcome = match &status {
            ApprovalStatus::Approved {
                remember_for_session,
            } => {
                let remember = remember_for_session.unwrap_or(false);
                if remember {
                    self.approved_tools.lock().await.insert(tool_cache_key);
                }
                let chosen = if remember {
                    args.options
                        .iter()
                        .find(|o| matches!(o.kind, acp::PermissionOptionKind::AllowAlways))
                        .or_else(|| {
                            args.options
                                .iter()
                                .find(|o| matches!(o.kind, acp::PermissionOptionKind::AllowOnce))
                        })
                } else {
                    args.options
                        .iter()
                        .find(|o| matches!(o.kind, acp::PermissionOptionKind::AllowOnce))
                        .or_else(|| {
                            args.options
                                .iter()
                                .find(|o| matches!(o.kind, acp::PermissionOptionKind::AllowAlways))
                        })
                };
                if let Some(opt) = chosen {
                    acp::RequestPermissionOutcome::Selected(acp::SelectedPermissionOutcome::new(
                        opt.option_id.clone(),
                    ))
                } else {
                    tracing::error!("No suitable approval option found, cancelling");
                    return Err(acp::Error::invalid_request());
                }
            }
            ApprovalStatus::Denied { reason } => {
                // If user provided a reason, queue it to send after denial
                if let Some(feedback) = reason.as_ref() {
                    self.enqueue_feedback(feedback.clone()).await;
                }
                let chosen = args
                    .options
                    .iter()
                    .find(|o| matches!(o.kind, acp::PermissionOptionKind::RejectOnce));
                if let Some(opt) = chosen {
                    acp::RequestPermissionOutcome::Selected(acp::SelectedPermissionOutcome::new(
                        opt.option_id.clone(),
                    ))
                } else {
                    warn!("No permission options for denial, cancelling");
                    acp::RequestPermissionOutcome::Cancelled
                }
            }
            ApprovalStatus::TimedOut => {
                warn!("Approval timed out");
                acp::RequestPermissionOutcome::Cancelled
            }
            ApprovalStatus::Pending => {
                // This should not occur after waiter resolves
                warn!("Approval resolved to Pending");
                acp::RequestPermissionOutcome::Cancelled
            }
        };

        self.send_event(AcpEvent::ApprovalResponse(ApprovalResponse {
            tool_call_id: tool_call_id.clone(),
            status: status.clone(),
        }));

        Ok(acp::RequestPermissionResponse::new(outcome))
    }

    async fn session_notification(&self, args: acp::SessionNotification) -> Result<(), acp::Error> {
        // session/load replays the whole transcript. Drop it at ingress rather
        // than buffering it again in the live log and local history.
        if self.replaying.load(Ordering::Relaxed) {
            return Ok(());
        }
        // Convert to typed events
        let event = match args.update {
            acp::SessionUpdate::AgentMessageChunk(chunk) => Some(AcpEvent::Message(chunk.content)),
            acp::SessionUpdate::AgentThoughtChunk(chunk) => Some(AcpEvent::Thought(chunk.content)),
            acp::SessionUpdate::ToolCall(tc) => Some(AcpEvent::ToolCall(tc)),
            acp::SessionUpdate::ToolCallUpdate(update) => Some(AcpEvent::ToolUpdate(update)),
            acp::SessionUpdate::Plan(plan) => Some(AcpEvent::Plan(plan)),
            _ => Some(AcpEvent::Other(args)),
        };

        if let Some(event) = event {
            self.send_event(event);
        }

        Ok(())
    }

    // File system operations - not implemented as we don't expose FS
    async fn write_text_file(
        &self,
        _args: acp::WriteTextFileRequest,
    ) -> Result<acp::WriteTextFileResponse, acp::Error> {
        Err(acp::Error::method_not_found())
    }

    async fn read_text_file(
        &self,
        _args: acp::ReadTextFileRequest,
    ) -> Result<acp::ReadTextFileResponse, acp::Error> {
        Err(acp::Error::method_not_found())
    }

    // Terminal operations - not implemented
    async fn create_terminal(
        &self,
        _args: acp::CreateTerminalRequest,
    ) -> Result<acp::CreateTerminalResponse, acp::Error> {
        Err(acp::Error::method_not_found())
    }

    async fn terminal_output(
        &self,
        _args: acp::TerminalOutputRequest,
    ) -> Result<acp::TerminalOutputResponse, acp::Error> {
        Err(acp::Error::method_not_found())
    }

    async fn release_terminal(
        &self,
        _args: acp::ReleaseTerminalRequest,
    ) -> Result<acp::ReleaseTerminalResponse, acp::Error> {
        Err(acp::Error::method_not_found())
    }

    async fn wait_for_terminal_exit(
        &self,
        _args: acp::WaitForTerminalExitRequest,
    ) -> Result<acp::WaitForTerminalExitResponse, acp::Error> {
        Err(acp::Error::method_not_found())
    }

    async fn kill_terminal_command(
        &self,
        _args: acp::KillTerminalCommandRequest,
    ) -> Result<acp::KillTerminalCommandResponse, acp::Error> {
        Err(acp::Error::method_not_found())
    }

    // Extension methods
    async fn ext_method(&self, _args: acp::ExtRequest) -> Result<acp::ExtResponse, acp::Error> {
        Err(acp::Error::method_not_found())
    }

    async fn ext_notification(&self, _args: acp::ExtNotification) -> Result<(), acp::Error> {
        Ok(())
    }
}

impl AcpClient {
    fn handle_approval_error(
        &self,
        err: ExecutorApprovalError,
        tool_call_id: &str,
    ) -> Result<acp::RequestPermissionResponse, acp::Error> {
        if let ExecutorApprovalError::Cancelled = err {
            debug!("ACP approval cancelled for tool_call_id={}", tool_call_id);
            Ok(acp::RequestPermissionResponse::new(
                acp::RequestPermissionOutcome::Cancelled,
            ))
        } else {
            tracing::error!(
                "ACP approval wait failed for tool_call_id={}: {err}",
                tool_call_id
            );
            self.send_event(AcpEvent::ApprovalResponse(ApprovalResponse {
                tool_call_id: tool_call_id.to_string(),
                status: ApprovalStatus::TimedOut,
            }));
            Err(acp::Error::internal_error())
        }
    }
}

pub(crate) fn is_captain_blocked_acp_tool_kind(kind: Option<&acp::ToolKind>) -> bool {
    matches!(
        kind,
        Some(
            acp::ToolKind::Edit
                | acp::ToolKind::Delete
                | acp::ToolKind::Move
                | acp::ToolKind::Execute
        )
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captain_blocks_only_mutating_and_execute_acp_tool_kinds() {
        assert!(is_captain_blocked_acp_tool_kind(Some(&acp::ToolKind::Edit)));
        assert!(is_captain_blocked_acp_tool_kind(Some(
            &acp::ToolKind::Delete
        )));
        assert!(is_captain_blocked_acp_tool_kind(Some(&acp::ToolKind::Move)));
        assert!(is_captain_blocked_acp_tool_kind(Some(
            &acp::ToolKind::Execute
        )));

        assert!(!is_captain_blocked_acp_tool_kind(Some(
            &acp::ToolKind::Read
        )));
        assert!(!is_captain_blocked_acp_tool_kind(Some(
            &acp::ToolKind::Search
        )));
        assert!(!is_captain_blocked_acp_tool_kind(Some(
            &acp::ToolKind::Fetch
        )));
        assert!(!is_captain_blocked_acp_tool_kind(Some(
            &acp::ToolKind::Think
        )));
        assert!(!is_captain_blocked_acp_tool_kind(Some(
            &acp::ToolKind::Other
        )));
        assert!(!is_captain_blocked_acp_tool_kind(None));
    }
}
