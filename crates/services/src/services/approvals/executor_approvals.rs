use std::{collections::HashMap, sync::Arc};

use async_trait::async_trait;
use executors::approvals::{ExecutorApprovalError, ExecutorApprovalService};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;
use utils::approvals::{ApprovalOutcome, ApprovalRequest, ApprovalStatus, QuestionStatus};
use uuid::Uuid;

use crate::services::approvals::Approvals;

type ApprovalWaiter = futures::future::Shared<futures::future::BoxFuture<'static, ApprovalOutcome>>;

pub struct ExecutorApprovalBridge {
    managed: Option<(sqlx::SqlitePool, Uuid)>,
    policy: Option<executors::command_guard::CrewPolicy>,
    approvals: Approvals,
    execution_process_id: Uuid,
    /// Waiters stored between create and wait phases, keyed by approval_id.
    waiters: Mutex<HashMap<String, ApprovalWaiter>>,
}

impl ExecutorApprovalBridge {
    pub fn new(
        policy: Option<executors::command_guard::CrewPolicy>,
        approvals: Approvals,
        execution_process_id: Uuid,
        managed: Option<(sqlx::SqlitePool, Uuid)>,
    ) -> Arc<Self> {
        Arc::new(Self {
            policy,
            managed,
            approvals,
            execution_process_id,
            waiters: Mutex::new(HashMap::new()),
        })
    }

    async fn create_internal(
        &self,
        tool_name: &str,
        details: crate::services::approvals::ApprovalDetails,
    ) -> Result<String, ExecutorApprovalError> {
        let request = ApprovalRequest::new(tool_name.to_string(), self.execution_process_id);

        let (request, waiter) = self
            .approvals
            .create_with_waiter(request, details)
            .await
            .map_err(ExecutorApprovalError::request_failed)?;

        let approval_id = request.id.clone();

        // Store waiter for the wait phase
        self.waiters
            .lock()
            .await
            .insert(approval_id.clone(), waiter);

        Ok(approval_id)
    }

    async fn wait_internal(
        &self,
        approval_id: &str,
        cancel: CancellationToken,
    ) -> Result<ApprovalOutcome, ExecutorApprovalError> {
        let waiter = self
            .waiters
            .lock()
            .await
            .remove(approval_id)
            .ok_or_else(|| {
                ExecutorApprovalError::request_failed(format!(
                    "no waiter found for approval_id={}",
                    approval_id
                ))
            })?;

        let outcome = tokio::select! {
            _ = cancel.cancelled() => {
                tracing::info!("Approval request cancelled for approval_id={}", approval_id);
                self.approvals.cancel(approval_id).await;
                return Err(ExecutorApprovalError::Cancelled);
            }
            outcome = waiter => outcome,
        };

        Ok(outcome)
    }
}

#[async_trait]
impl ExecutorApprovalService for ExecutorApprovalBridge {
    fn manages_plan_artifacts(&self) -> bool {
        self.managed.is_some()
    }
    async fn publish_managed_plan(&self, text: &str) -> Result<bool, ExecutorApprovalError> {
        let Some((pool, ws)) = &self.managed else {
            return Ok(false);
        };
        crate::services::plan_first::publish(pool, *ws, self.execution_process_id, text, None)
            .await
            .map_err(ExecutorApprovalError::request_failed)?;
        let saved:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM plan_versions v JOIN issues i ON i.id=v.issue
          WHERE json_extract(i.extension_metadata,'$.plan_workflow.snapshot.version')=v.version
          AND json_extract(v.snapshot,'$.execution')=? AND json_extract(v.snapshot,'$.workspace')=?)")
          .bind(self.execution_process_id.to_string()).bind(ws.to_string()).fetch_one(pool).await.map_err(ExecutorApprovalError::request_failed)?;
        if !saved {
            return Err(ExecutorApprovalError::request_failed(
                "Plan was superseded or not published",
            ));
        }
        Ok(true)
    }
    fn crew_policy(&self) -> Option<&executors::command_guard::CrewPolicy> {
        self.policy.as_ref()
    }
    async fn after_edit(&self, path: &str) -> Option<String> {
        let policy = self.policy.as_ref()?;
        crate::services::verification::hooks::after_edit(policy, path)
            .await
            .err()
            .map(|e| e.to_string())
    }

    async fn create_tool_approval(&self, tool_name: &str) -> Result<String, ExecutorApprovalError> {
        self.create_internal(
            tool_name,
            crate::services::approvals::ApprovalDetails::tool(None),
        )
        .await
    }

    async fn create_plan_approval(
        &self,
        tool_name: &str,
        plan_content: Option<String>,
    ) -> Result<String, ExecutorApprovalError> {
        if let Some(body) = plan_content.as_deref() {
            self.publish_managed_plan(body).await?;
        }
        self.create_internal(
            tool_name,
            crate::services::approvals::ApprovalDetails::plan(None, plan_content),
        )
        .await
    }

    async fn create_question_approval(
        &self,
        tool_name: &str,
        _question_count: usize,
    ) -> Result<String, ExecutorApprovalError> {
        self.create_internal(
            tool_name,
            crate::services::approvals::ApprovalDetails::from_is_question(true),
        )
        .await
    }

    async fn wait_tool_approval(
        &self,
        approval_id: &str,
        cancel: CancellationToken,
    ) -> Result<ApprovalStatus, ExecutorApprovalError> {
        let outcome = self.wait_internal(approval_id, cancel).await?;

        match outcome {
            ApprovalOutcome::Approved {
                remember_for_session,
            } => Ok(ApprovalStatus::Approved {
                remember_for_session,
            }),
            ApprovalOutcome::Denied { reason } => Ok(ApprovalStatus::Denied { reason }),
            ApprovalOutcome::TimedOut => Ok(ApprovalStatus::TimedOut),
            ApprovalOutcome::Answered { .. } => Err(ExecutorApprovalError::request_failed(
                "unexpected question response for permission request",
            )),
        }
    }

    async fn wait_question_answer(
        &self,
        approval_id: &str,
        cancel: CancellationToken,
    ) -> Result<QuestionStatus, ExecutorApprovalError> {
        let outcome = self.wait_internal(approval_id, cancel).await?;

        match outcome {
            ApprovalOutcome::Answered { answers } => Ok(QuestionStatus::Answered { answers }),
            ApprovalOutcome::TimedOut => Ok(QuestionStatus::TimedOut),
            ApprovalOutcome::Approved { .. } | ApprovalOutcome::Denied { .. } => {
                Err(ExecutorApprovalError::request_failed(
                    "unexpected permission response for question request",
                ))
            }
        }
    }
}
