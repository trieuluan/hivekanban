use std::{path::Path, sync::Arc};

use async_trait::async_trait;
use enum_dispatch::enum_dispatch;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    actions::{
        coding_agent_follow_up::CodingAgentFollowUpRequest,
        coding_agent_initial::CodingAgentInitialRequest, review::ReviewRequest,
        script::ScriptRequest,
    },
    approvals::ExecutorApprovalService,
    env::ExecutionEnv,
    executors::{BaseCodingAgent, ExecutorError, SpawnedChild},
    interactive::InteractiveTmuxConfig,
    profile::ExecutorConfig,
};
pub mod coding_agent_follow_up;
pub mod coding_agent_initial;
pub mod review;
pub mod script;

pub use review::RepoReviewContext;

#[enum_dispatch]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(tag = "type")]
pub enum ExecutorActionType {
    CodingAgentInitialRequest,
    CodingAgentFollowUpRequest,
    ScriptRequest,
    ReviewRequest,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ExecutorAction {
    /// Launch-only verification request. Never accepted from a persisted action or client.
    #[serde(skip)]
    #[ts(skip)]
    pub approved_resume: bool,
    /// Snapshot execution discussed by this turn. Persist for the publication
    /// watcher, but never accept a launch grant from a client or replay.
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    #[ts(skip)]
    pub discuss_plan: Option<Box<uuid::Uuid>>,
    pub typ: ExecutorActionType,
    pub next_action: Option<Box<ExecutorAction>>,
}

impl ExecutorAction {
    pub fn new(typ: ExecutorActionType, next_action: Option<Box<ExecutorAction>>) -> Self {
        Self {
            typ,
            next_action,
            approved_resume: false,
            discuss_plan: None,
        }
    }
    pub fn append_action(mut self, action: ExecutorAction) -> Self {
        if let Some(next) = self.next_action {
            self.next_action = Some(Box::new(next.append_action(action)));
        } else {
            self.next_action = Some(Box::new(action));
        }
        self
    }

    pub fn typ(&self) -> &ExecutorActionType {
        &self.typ
    }

    pub fn next_action(&self) -> Option<&ExecutorAction> {
        self.next_action.as_deref()
    }

    pub fn base_executor(&self) -> Option<BaseCodingAgent> {
        match self.typ() {
            ExecutorActionType::CodingAgentInitialRequest(request) => Some(request.base_executor()),
            ExecutorActionType::CodingAgentFollowUpRequest(request) => {
                Some(request.base_executor())
            }
            ExecutorActionType::ReviewRequest(request) => Some(request.base_executor()),
            ExecutorActionType::ScriptRequest(_) => None,
        }
    }

    /// Evidence-only Crew turns retain ordinary prompt/image delivery.
    pub fn is_review(&self) -> bool {
        matches!(self.typ(), ExecutorActionType::ReviewRequest(_))
            || self.executor_config().and_then(|c| c.crew_phase.as_deref()) == Some("review")
    }

    /// Executor identity + overrides of a coding-agent action.
    pub fn executor_config(&self) -> Option<&ExecutorConfig> {
        match self.typ() {
            ExecutorActionType::CodingAgentInitialRequest(r) => Some(&r.executor_config),
            ExecutorActionType::CodingAgentFollowUpRequest(r) => Some(&r.executor_config),
            ExecutorActionType::ReviewRequest(r) => Some(&r.executor_config),
            ExecutorActionType::ScriptRequest(_) => None,
        }
    }

    /// Mutable access to the executor config (host-side overrides, e.g. the
    /// 9router role model).
    pub fn executor_config_mut(&mut self) -> Option<&mut ExecutorConfig> {
        match &mut self.typ {
            ExecutorActionType::CodingAgentInitialRequest(r) => Some(&mut r.executor_config),
            ExecutorActionType::CodingAgentFollowUpRequest(r) => Some(&mut r.executor_config),
            ExecutorActionType::ReviewRequest(r) => Some(&mut r.executor_config),
            ExecutorActionType::ScriptRequest(_) => None,
        }
    }

    /// Interactive (detached tmux) config for this action, if it is a coding
    /// agent action configured to run interactively. Used by the container to
    /// branch into the detached-execution path and by restart reconciliation to
    /// recover the forced session id / terminal choice.
    pub fn interactive_config(&self) -> Option<&InteractiveTmuxConfig> {
        match self.typ() {
            ExecutorActionType::CodingAgentInitialRequest(request) => request.interactive.as_ref(),
            ExecutorActionType::CodingAgentFollowUpRequest(request) => request.interactive.as_ref(),
            ExecutorActionType::ReviewRequest(_) | ExecutorActionType::ScriptRequest(_) => None,
        }
    }
}

#[async_trait]
#[enum_dispatch(ExecutorActionType)]
pub trait Executable {
    async fn spawn(
        &self,
        current_dir: &Path,
        approvals: Arc<dyn ExecutorApprovalService>,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError>;
}

#[async_trait]
impl Executable for ExecutorAction {
    async fn spawn(
        &self,
        current_dir: &Path,
        approvals: Arc<dyn ExecutorApprovalService>,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        self.typ.spawn(current_dir, approvals, env).await
    }
}
