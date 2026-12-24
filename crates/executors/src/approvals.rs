use std::fmt;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use tokio_util::sync::CancellationToken;
use workspace_utils::approvals::{ApprovalStatus, QuestionStatus};

/// Errors emitted by executor approval services.
#[derive(Debug, Error)]
pub enum ExecutorApprovalError {
    #[error("executor approval session not registered")]
    SessionNotRegistered,
    #[error("executor approval request failed: {0}")]
    RequestFailed(String),
    #[error("executor approval service unavailable")]
    ServiceUnavailable,
    #[error("executor approval request cancelled")]
    Cancelled,
}

impl ExecutorApprovalError {
    pub fn request_failed<E: fmt::Display>(err: E) -> Self {
        Self::RequestFailed(err.to_string())
    }
}

/// Abstraction for executor approval backends.
#[async_trait]
pub trait ExecutorApprovalService: Send + Sync {
    fn manages_plan_artifacts(&self) -> bool {
        false
    }
    /// Finish a native turn without entering implementation. Standalone
    /// planners still use the CLI's interactive permission request.
    async fn publish_managed_plan(&self, _text: &str) -> Result<bool, ExecutorApprovalError> {
        Ok(false)
    }
    fn crew_policy(&self) -> Option<&crate::command_guard::CrewPolicy> {
        None
    }
    async fn after_edit(&self, _path: &str) -> Option<String> {
        None
    }

    /// Creates a tool approval request. Returns the approval_id immediately.
    async fn create_tool_approval(&self, tool_name: &str) -> Result<String, ExecutorApprovalError>;

    /// Creates a plan approval request carrying optional inline plan markdown.
    /// Defaults to [`Self::create_tool_approval`] for simple/noop bridges.
    async fn create_plan_approval(
        &self,
        tool_name: &str,
        _plan_content: Option<String>,
    ) -> Result<String, ExecutorApprovalError> {
        self.create_tool_approval(tool_name).await
    }

    /// Creates a question approval request. Returns the approval_id immediately.
    async fn create_question_approval(
        &self,
        tool_name: &str,
        question_count: usize,
    ) -> Result<String, ExecutorApprovalError>;

    /// Waits for a tool approval to be resolved. Blocks until approved/denied/timed out.
    async fn wait_tool_approval(
        &self,
        approval_id: &str,
        cancel: CancellationToken,
    ) -> Result<ApprovalStatus, ExecutorApprovalError>;

    /// Waits for a question to be answered. Blocks until answered/timed out.
    async fn wait_question_answer(
        &self,
        approval_id: &str,
        cancel: CancellationToken,
    ) -> Result<QuestionStatus, ExecutorApprovalError>;
}

#[derive(Debug, Default)]
pub struct NoopExecutorApprovalService;

#[async_trait]
impl ExecutorApprovalService for NoopExecutorApprovalService {
    async fn create_tool_approval(
        &self,
        _tool_name: &str,
    ) -> Result<String, ExecutorApprovalError> {
        Ok("noop".to_string())
    }

    async fn create_question_approval(
        &self,
        _tool_name: &str,
        _question_count: usize,
    ) -> Result<String, ExecutorApprovalError> {
        Ok("noop".to_string())
    }

    async fn wait_tool_approval(
        &self,
        _approval_id: &str,
        _cancel: CancellationToken,
    ) -> Result<ApprovalStatus, ExecutorApprovalError> {
        Ok(ApprovalStatus::approved())
    }

    async fn wait_question_answer(
        &self,
        _approval_id: &str,
        _cancel: CancellationToken,
    ) -> Result<QuestionStatus, ExecutorApprovalError> {
        Err(ExecutorApprovalError::ServiceUnavailable)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ToolCallMetadata {
    pub tool_call_id: String,
}

/// Match explicit native permission names only, never prose or tool output.
pub fn native_plan_exit(name: &str) -> bool {
    matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "exitplanmode" | "exit_plan_mode" | "plan_exit" | "exitplanmodetoolcall"
    )
}
#[test]
fn native_plan_permissions_are_exact() {
    for n in ["ExitPlanMode", "exit_plan_mode", "plan_exit"] {
        assert!(native_plan_exit(n));
    }
    for n in [
        "plan",
        "create_plan",
        "mcp:plan_exit",
        "bash plan_exit",
        "enter_plan_mode",
    ] {
        assert!(!native_plan_exit(n));
    }
}
