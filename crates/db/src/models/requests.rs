use executors::profile::ExecutorConfig;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

use super::{
    execution_process::ExecutionProcess,
    workspace::{Workspace, WorkspaceKind},
};

#[derive(Debug, Deserialize, Serialize)]
pub struct ContainerQuery {
    #[serde(rename = "ref")]
    pub container_ref: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum SubIssueBaseMode {
    #[default]
    Auto,
    Parent,
    Root,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct WorkspaceRepoInput {
    pub repo_id: Uuid,
    pub target_branch: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
pub struct CreateWorkspaceApiRequest {
    pub name: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
pub struct LinkedIssueInfo {
    pub remote_project_id: Uuid,
    pub issue_id: Uuid,
}

#[derive(Debug, Serialize, Deserialize, TS)]
pub struct CreateAndStartWorkspaceRequest {
    pub name: Option<String>,
    pub repos: Vec<WorkspaceRepoInput>,
    pub linked_issue: Option<LinkedIssueInfo>,
    pub executor_config: ExecutorConfig,
    pub prompt: String,
    pub attachment_ids: Option<Vec<Uuid>>,
    /// Discriminator for special-purpose workspaces (e.g. `orchestrator`).
    /// Omitted by older clients and the MCP crate; defaults to a normal
    /// workspace.
    #[serde(default)]
    #[ts(optional)]
    pub kind: Option<WorkspaceKind>,
    /// Optional list of on-demand MCP server names to enable for this workspace.
    #[serde(default)]
    #[ts(optional)]
    pub mcp_servers: Option<Vec<String>>,
    /// Optional list of on-demand skill names to enable for this workspace.
    #[serde(default)]
    #[ts(optional)]
    pub skills: Option<Vec<String>>,
    /// Base-branch strategy when `linked_issue` is a sub-issue (`parent_issue_id` set).
    /// Defaults to `auto` (branch off the parent issue's active workspace branch if unique).
    #[serde(default)]
    #[ts(optional)]
    pub base_from: Option<SubIssueBaseMode>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
pub struct CreateAndStartWorkspaceResponse {
    pub workspace: Workspace,
    pub execution_process: ExecutionProcess,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub resolved_repos: Option<Vec<WorkspaceRepoInput>>,
}

/// Spawn (or reuse) the singleton orchestrator: a repo-independent, headed
/// coding-agent session that drives the board on a loop from a fixed folder.
#[derive(Debug, Serialize, Deserialize, TS)]
pub struct SpawnOrchestratorRequest {
    /// The `/loop`-wrapped orchestration brief composed from the enabled
    /// directives.
    pub prompt: String,
    /// Display name for the orchestrator workspace; defaults to "Orchestrator".
    #[serde(default)]
    #[ts(optional)]
    pub name: Option<String>,
    /// The captain's agent. Defaults to Claude Code Headed. Codex runs
    /// headless with a backend-driven loop (ADR-031).
    #[serde(default)]
    #[ts(optional)]
    pub executor: Option<executors::executors::BaseCodingAgent>,
    /// Profile for this launch. DEFAULT explicitly selects the base profile.
    #[serde(default)]
    #[ts(optional)]
    pub variant: Option<String>,
    /// ADR-032: spawn this project's captain instead of the global one.
    #[serde(default)]
    #[ts(optional)]
    pub project_id: Option<Uuid>,
    #[serde(default)]
    pub new_session: bool,
}

#[derive(Debug, Serialize, Deserialize, TS)]
pub struct SpawnOrchestratorResponse {
    pub workspace: Workspace,
    /// True when an already-running orchestrator was returned instead of
    /// starting a new session (its live tmux session is reused).
    pub reused: bool,
    pub resume_fallback: bool,
    // Local chat session selected by this launch, including resume and live reuse.
    pub session_id: Option<Uuid>,
}

/// ADR-031: whether the captain is on.
#[derive(Debug, Serialize, Deserialize, TS)]
pub struct OrchestratorStatus {
    pub active: bool,
    /// The captain's agent, when known.
    pub executor: Option<executors::executors::BaseCodingAgent>,
    /// Tick interval of a backend-driven loop (None for a headed captain,
    /// which loops by itself).
    #[ts(type = "number | null")]
    pub loop_interval_secs: Option<u64>,
    /// The captain workspace, if one exists (running or not).
    pub workspace_id: Option<Uuid>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
pub struct CloseOrchestratorResponse {
    /// True when a running orchestrator session was stopped; false when there
    /// was no orchestrator (or no live session) to close.
    pub closed: bool,
}

/// Request to expand a rough brief into a development-ready technical task by
/// running a coding agent in a throwaway (ephemeral) multi-repo workspace.
#[derive(Debug, Serialize, Deserialize, TS)]
pub struct GenerateSpecRequest {
    /// Project the card will belong to. Provenance/context only — the local
    /// backend does not validate remote repo membership against it.
    pub project_id: Uuid,
    /// The rough, minimal task brief from the user.
    pub brief: String,
    /// Selected agent parameters (executor/variant/model), same shape as
    /// the create-workspace flow.
    pub executor_config: ExecutorConfig,
    /// Repos (with target branch) to mount in the ephemeral workspace so the
    /// agent can explore the codebase.
    pub repos: Vec<WorkspaceRepoInput>,
}

/// Result of a spec-intake generation: a title + full markdown spec to pre-fill
/// the New Issue dialog, plus the provenance object to store in the issue's
/// `extension_metadata` on create.
#[derive(Debug, Serialize, Deserialize, TS)]
pub struct GenerateSpecResponse {
    pub title: String,
    pub description: String,
    /// `{ "intake": { brief, executor_config, repos } }` — drop verbatim into
    /// `CreateIssueRequest.extension_metadata`.
    pub intake_metadata: serde_json::Value,
}

#[derive(Debug, Serialize, Deserialize, TS)]
pub struct UpdateWorkspace {
    pub archived: Option<bool>,
    pub pinned: Option<bool>,
    pub name: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
pub struct UpdateSession {
    pub name: Option<String>,
}
