pub mod client;
pub mod jsonrpc;
pub mod normalize_logs;
pub mod review;
pub mod slash_commands;
use std::{
    collections::HashMap,
    env,
    path::{Path, PathBuf},
    str::FromStr,
    sync::Arc,
};

/// Returns the Codex home directory.
///
/// Checks the `CODEX_HOME` environment variable first, then falls back to `~/.codex`.
/// This allows users to configure a custom location for Codex configuration and state.
pub fn codex_home() -> Option<PathBuf> {
    if let Ok(codex_home) = env::var("CODEX_HOME")
        && !codex_home.trim().is_empty()
    {
        return Some(PathBuf::from(codex_home));
    }
    dirs::home_dir().map(|home| home.join(".codex"))
}

/// Write the bundled Codex model catalog to a HiveKanban-owned runtime path and
/// return the absolute path. Returns `None` if the file system is not writable,
/// allowing the agent to fall back to the default behavior.
fn materialize_static_model_catalog() -> Option<PathBuf> {
    const CATALOG: &str = include_str!("codex/models.json");

    let base = dirs::data_dir().unwrap_or_else(std::env::temp_dir);
    let dir = base.join("hivekanban").join("runtime").join("codex");
    let path = dir.join("models-catalog.json");

    if std::fs::create_dir_all(&dir).is_err() {
        return None;
    }

    // Idempotent write; avoid touching the file if the catalog is already in
    // place and matches the bundled version.
    let existing_matches = std::fs::read_to_string(&path)
        .map(|existing| existing == CATALOG)
        .unwrap_or(false);
    if !existing_matches && std::fs::write(&path, CATALOG).is_err() {
        return None;
    }

    Some(path)
}

pub(crate) fn resolve_model(model: Option<&str>) -> (Option<&str>, bool) {
    match model.and_then(|m| m.strip_suffix("-fast")) {
        Some(base) => (Some(base), true),
        None => (model, false),
    }
}

fn implementation_matches(
    request: &ThreadStartParams,
    model: &str,
    cwd: &Path,
    sandbox: &codex_app_server_protocol::SandboxPolicy,
    approvals: &V2AskForApproval,
) -> bool {
    use codex_app_server_protocol::SandboxPolicy;
    request.model.as_deref().is_none_or(|m| m == model)
        && request.cwd.as_deref().is_some_and(|dir| {
            Path::new(dir) == cwd || Path::new(dir).canonicalize().is_ok_and(|p| p == cwd)
        })
        && request
            .approval_policy
            .as_ref()
            .is_none_or(|a| a == approvals)
        && matches!(
            (&request.sandbox, sandbox),
            (
                Some(V2SandboxMode::WorkspaceWrite),
                SandboxPolicy::WorkspaceWrite { .. }
            ) | (
                Some(V2SandboxMode::DangerFullAccess),
                SandboxPolicy::DangerFullAccess
            )
        )
}

async fn current_mcp_servers(client: &AppServerClient, id: &str, expected: &[String]) -> bool {
    use codex_app_server_protocol::McpServerConnectionStatus;
    let check = async {
        let mut remaining = expected.iter().collect::<std::collections::HashSet<_>>();
        let mut cursor = None;
        loop {
            let Ok(page) = client.thread_mcp_status(cursor, Some(id.into())).await else {
                return false;
            };
            for server in page.data {
                if server.name == crate::plan_mcp::NAME
                    || (server.name.starts_with("plan_") && !expected.contains(&server.name))
                {
                    return false;
                }
                if server.runtime_status == Some(McpServerConnectionStatus::Connected) {
                    remaining.remove(&server.name);
                }
            }
            cursor = page.next_cursor;
            if cursor.is_none() {
                return remaining.is_empty();
            }
        }
    };
    tokio::time::timeout(std::time::Duration::from_secs(8), check)
        .await
        .unwrap_or(false)
}

fn missing_thread(message: &str, id: &str) -> bool {
    message.ends_with(&format!(
        "thread/resume request failed: no rollout found for thread id {id}"
    ))
}

pub(crate) fn resume_params_from(
    thread_id: String,
    params: ThreadStartParams,
) -> ThreadResumeParams {
    ThreadResumeParams {
        thread_id,
        exclude_turns: true,
        runtime_workspace_roots: params.runtime_workspace_roots,
        approvals_reviewer: params.approvals_reviewer,
        permissions: params.permissions,
        personality: params.personality,
        model: params.model,
        model_provider: params.model_provider,
        cwd: params.cwd,
        approval_policy: params.approval_policy,
        sandbox: params.sandbox,
        config: params.config,
        base_instructions: params.base_instructions,
        developer_instructions: params.developer_instructions,
        service_tier: params.service_tier,
        ..Default::default()
    }
}

pub(crate) fn fork_params_from(thread_id: String, params: ThreadStartParams) -> ThreadForkParams {
    ThreadForkParams {
        thread_id,
        model: params.model,
        model_provider: params.model_provider,
        cwd: params.cwd,
        approval_policy: params.approval_policy,
        sandbox: params.sandbox,
        config: params.config,
        base_instructions: params.base_instructions,
        developer_instructions: params.developer_instructions,
        service_tier: params.service_tier,
        ..Default::default()
    }
}

use async_trait::async_trait;
use codex_app_server_protocol::{
    AskForApproval as V2AskForApproval, ReviewTarget, SandboxMode as V2SandboxMode,
    ThreadForkParams, ThreadResumeParams, ThreadStartParams,
};
use derivative::Derivative;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use strum_macros::{AsRefStr, EnumString};
use tokio::process::Command;
use ts_rs::TS;
use workspace_utils::{command_ext::GroupSpawnNoWindowExt, msg_store::MsgStore};

use self::{
    client::{AppServerClient, LogWriter},
    jsonrpc::{ExitSignalSender, JsonRpcPeer},
    normalize_logs::{Error, normalize_logs},
};
use crate::{
    approvals::ExecutorApprovalService,
    command::{CmdOverrides, CommandBuildError, CommandBuilder, CommandParts, apply_overrides},
    env::ExecutionEnv,
    executor_discovery::ExecutorDiscoveredOptions,
    executors::{
        AppendPrompt, AvailabilityInfo, BaseCodingAgent, ExecutorError, ExecutorExitResult,
        ExecutorSteerHandle, SlashCommandDescription, SpawnedChild, StandardCodingAgentExecutor,
    },
    logs::utils::patch,
    model_selector::{ModelInfo, ModelSelectorConfig, PermissionPolicy, ReasoningOption},
    profile::ExecutorConfig,
    stdout_dup::create_stdout_pipe_writer,
};

/// Sandbox policy modes for Codex
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS, JsonSchema, AsRefStr)]
#[serde(rename_all = "kebab-case")]
#[strum(serialize_all = "kebab-case")]
pub enum SandboxMode {
    Auto,
    ReadOnly,
    WorkspaceWrite,
    DangerFullAccess,
}

/// Determines when the user is consulted to approve Codex actions.
///
/// - `UnlessTrusted`: Read-only commands are auto-approved. Everything else will
///   ask the user to approve.
/// - `OnFailure`: All commands run in a restricted sandbox initially. If a
///   command fails, the user is asked to approve execution without the sandbox.
/// - `OnRequest`: The model decides when to ask the user for approval.
/// - `Never`: Commands never ask for approval. Commands that fail in the
///   restricted sandbox are not retried.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS, JsonSchema, AsRefStr)]
#[serde(rename_all = "kebab-case")]
#[strum(serialize_all = "kebab-case")]
pub enum AskForApproval {
    UnlessTrusted,
    OnFailure,
    OnRequest,
    Never,
}

/// Reasoning effort for the underlying model
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS, JsonSchema, AsRefStr, EnumString)]
#[serde(rename_all = "kebab-case")]
#[strum(serialize_all = "kebab-case")]
pub enum ReasoningEffort {
    Low,
    Medium,
    High,
    Xhigh,
}

/// Model reasoning summary style
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS, JsonSchema, AsRefStr)]
#[serde(rename_all = "kebab-case")]
#[strum(serialize_all = "kebab-case")]
pub enum ReasoningSummary {
    Auto,
    Concise,
    Detailed,
    None,
}

/// Format for model reasoning summaries
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS, JsonSchema, AsRefStr)]
#[serde(rename_all = "kebab-case")]
#[strum(serialize_all = "kebab-case")]
pub enum ReasoningSummaryFormat {
    None,
    Experimental,
}

enum CodexSessionAction {
    Chat { prompt: String },
    Review { target: ReviewTarget },
}

#[derive(Derivative, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[derivative(Debug, PartialEq)]
pub struct Codex {
    #[serde(default)]
    pub append_prompt: AppendPrompt,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sandbox: Option<SandboxMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask_for_approval: Option<AskForApproval>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oss: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_reasoning_effort: Option<ReasoningEffort>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_reasoning_summary: Option<ReasoningSummary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_reasoning_summary_format: Option<ReasoningSummaryFormat>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_instructions: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include_apply_patch_tool: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compact_prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub developer_instructions: Option<String>,
    #[serde(default)]
    pub plan: bool,
    #[serde(flatten)]
    pub cmd: CmdOverrides,

    #[serde(skip)]
    #[ts(skip)]
    #[derivative(Debug = "ignore", PartialEq = "ignore")]
    approvals: Option<Arc<dyn ExecutorApprovalService>>,
}

#[async_trait]
impl StandardCodingAgentExecutor for Codex {
    fn apply_overrides(&mut self, executor_config: &ExecutorConfig) {
        if let Some(model_id) = &executor_config.model_id {
            self.model = Some(model_id.clone());
        }
        if let Some(reasoning_id) = &executor_config.reasoning_id
            && let Ok(reasoning_effort) = ReasoningEffort::from_str(reasoning_id)
        {
            self.model_reasoning_effort = Some(reasoning_effort)
        }
        if let Some(permission_policy) = &executor_config.permission_policy {
            match permission_policy {
                crate::model_selector::PermissionPolicy::Auto => {
                    self.ask_for_approval = Some(AskForApproval::Never);
                    self.plan = false;
                }
                crate::model_selector::PermissionPolicy::Supervised => {
                    if matches!(self.ask_for_approval, None | Some(AskForApproval::Never)) {
                        self.ask_for_approval = Some(AskForApproval::UnlessTrusted);
                    }
                    self.plan = false;
                }
                crate::model_selector::PermissionPolicy::Plan => {
                    self.ask_for_approval = Some(AskForApproval::Never);
                    self.plan = true;
                }
            }
        }
    }

    fn use_approvals(&mut self, approvals: Arc<dyn ExecutorApprovalService>) {
        self.approvals = Some(approvals);
    }

    async fn spawn(
        &self,
        current_dir: &Path,
        prompt: &str,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        self.spawn_slash_command(current_dir, prompt, None, env)
            .await
    }

    async fn spawn_follow_up(
        &self,
        current_dir: &Path,
        prompt: &str,
        session_id: &str,
        _reset_to_message_id: Option<&str>,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        self.spawn_slash_command(current_dir, prompt, Some(session_id), env)
            .await
    }

    fn normalize_logs(
        &self,
        msg_store: Arc<MsgStore>,
        worktree_path: &Path,
    ) -> Vec<tokio::task::JoinHandle<()>> {
        normalize_logs(msg_store, worktree_path)
    }

    fn default_mcp_config_path(&self) -> Option<PathBuf> {
        codex_home().map(|home| home.join("config.toml"))
    }

    fn get_availability_info(&self) -> AvailabilityInfo {
        if let Some(timestamp) = codex_home()
            .and_then(|home| std::fs::metadata(home.join("auth.json")).ok())
            .and_then(|m| m.modified().ok())
            .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
        {
            return AvailabilityInfo::LoginDetected {
                last_auth_timestamp: timestamp,
            };
        }

        let mcp_config_found = self
            .default_mcp_config_path()
            .map(|p| p.exists())
            .unwrap_or(false);

        let installation_indicator_found = codex_home()
            .map(|home| home.join("version.json").exists())
            .unwrap_or(false);

        if mcp_config_found || installation_indicator_found {
            AvailabilityInfo::InstallationFound
        } else {
            AvailabilityInfo::NotFound
        }
    }

    fn get_preset_options(&self) -> ExecutorConfig {
        use crate::model_selector::*;
        let permission_policy = if self.plan {
            PermissionPolicy::Plan
        } else if matches!(self.ask_for_approval, None | Some(AskForApproval::Never)) {
            PermissionPolicy::Auto
        } else {
            PermissionPolicy::Supervised
        };

        ExecutorConfig {
            executor: BaseCodingAgent::Codex,
            variant: None,
            model_id: self.model.clone(),
            agent_id: None,
            reasoning_id: self
                .model_reasoning_effort
                .as_ref()
                .map(|e| e.as_ref().to_string()),
            permission_policy: Some(permission_policy),
        }
    }

    async fn discover_options(
        &self,
        _workdir: Option<&std::path::Path>,
        _repo_path: Option<&std::path::Path>,
    ) -> Result<futures::stream::BoxStream<'static, json_patch::Patch>, ExecutorError> {
        let xhigh_reasoning_options = ReasoningOption::from_names(
            [
                ReasoningEffort::Low,
                ReasoningEffort::Medium,
                ReasoningEffort::High,
                ReasoningEffort::Xhigh,
            ]
            .map(|e| e.as_ref().to_string()),
        );

        let options = ExecutorDiscoveredOptions {
            model_selector: ModelSelectorConfig {
                models: vec![
                    ModelInfo {
                        id: "gpt-5.5".to_string(),
                        name: "GPT-5.5".to_string(),
                        provider_id: None,
                        reasoning_options: xhigh_reasoning_options.clone(),
                    },
                    ModelInfo {
                        id: "gpt-5.5-fast".to_string(),
                        name: "GPT-5.5 Fast".to_string(),
                        provider_id: None,
                        reasoning_options: xhigh_reasoning_options.clone(),
                    },
                    ModelInfo {
                        id: "gpt-5.4".to_string(),
                        name: "GPT-5.4".to_string(),
                        provider_id: None,
                        reasoning_options: xhigh_reasoning_options.clone(),
                    },
                    ModelInfo {
                        id: "gpt-5.4-fast".to_string(),
                        name: "GPT-5.4 Fast".to_string(),
                        provider_id: None,
                        reasoning_options: xhigh_reasoning_options.clone(),
                    },
                    ModelInfo {
                        id: "gpt-5.4-mini".to_string(),
                        name: "GPT-5.4 Mini".to_string(),
                        provider_id: None,
                        reasoning_options: xhigh_reasoning_options.clone(),
                    },
                    ModelInfo {
                        id: "gpt-5.3-codex".to_string(),
                        name: "GPT-5.3 Codex".to_string(),
                        provider_id: None,
                        reasoning_options: xhigh_reasoning_options.clone(),
                    },
                    ModelInfo {
                        id: "gpt-5.3-codex-spark".to_string(),
                        name: "GPT-5.3 Codex Spark".to_string(),
                        provider_id: None,
                        reasoning_options: xhigh_reasoning_options.clone(),
                    },
                    ModelInfo {
                        id: "gpt-5.2".to_string(),
                        name: "GPT-5.2".to_string(),
                        provider_id: None,
                        reasoning_options: xhigh_reasoning_options,
                    },
                ],
                permissions: vec![
                    PermissionPolicy::Auto,
                    PermissionPolicy::Supervised,
                    PermissionPolicy::Plan,
                ],
                ..Default::default()
            },
            slash_commands: vec![
                SlashCommandDescription {
                    name: "compact".to_string(),
                    description: Some(
                        "summarize conversation to prevent hitting the context limit".to_string(),
                    ),
                },
                SlashCommandDescription {
                    name: "init".to_string(),
                    description: Some(
                        "create an AGENTS.md file with instructions for Codex".to_string(),
                    ),
                },
                SlashCommandDescription {
                    name: "status".to_string(),
                    description: Some(
                        "show current session configuration and token usage".to_string(),
                    ),
                },
                SlashCommandDescription {
                    name: "mcp".to_string(),
                    description: Some("list configured MCP tools".to_string()),
                },
                SlashCommandDescription {
                    name: "model".to_string(),
                    description: Some("view or switch the active model".to_string()),
                },
                SlashCommandDescription {
                    name: "fast".to_string(),
                    description: Some(
                        "toggle fast mode for highest speed inference (2× plan usage). Use `/fast on` or `/fast off` to set explicitly".to_string(),
                    ),
                },
            ],
            ..Default::default()
        };
        Ok(Box::pin(futures::stream::once(async move {
            patch::executor_discovered_options(options)
        })))
    }

    async fn spawn_review(
        &self,
        current_dir: &Path,
        prompt: &str,
        session_id: Option<&str>,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        let command_parts = self.build_command_builder()?.build_initial()?;
        let review_target = ReviewTarget::Custom {
            instructions: prompt.to_string(),
        };
        let action = CodexSessionAction::Review {
            target: review_target,
        };
        self.spawn_inner(current_dir, command_parts, action, session_id, env)
            .await
    }
}

/// Env var through which the host routes a Codex run through a local
/// OpenAI-compatible router (the embedded 9router, ADR-028). Its value is the
/// router's `/v1` base URL. Turned into root-level `-c` config overrides that
/// declare a custom provider and make it the default, so the app server (and
/// its account check) talks to the router. Not forwarded to the process.
pub const ROUTER_BASE_URL_ENV: &str = "HIVEKANBAN_CODEX_ROUTER_BASE_URL";
/// Provider id HiveKanban declares for the router.
pub const ROUTER_PROVIDER_ID: &str = "hivekanban_9router";

/// ADR-031: a Codex run acting as the HiveKanban captain. The container sets
/// these; Codex turns them into an MCP server entry and developer
/// instructions, and strips them from the child's environment.
pub const CAPTAIN_MCP_URL_ENV: &str = "HIVEKANBAN_CODEX_CAPTAIN_MCP_URL";
pub const CAPTAIN_INSTRUCTIONS_ENV: &str = "HIVEKANBAN_CODEX_CAPTAIN_INSTRUCTIONS";
/// Name of the MCP server entry the captain's tools are served under.
pub const CAPTAIN_MCP_SERVER: &str = "hivekanban";

/// `-c` override that registers HiveKanban's streamable-HTTP MCP endpoint.
pub fn captain_mcp_args(url: &str) -> Vec<String> {
    let url = url.replace(['"', '\\'], "");
    vec![
        "-c".to_string(),
        format!("mcp_servers.{CAPTAIN_MCP_SERVER}.url=\"{url}\""),
    ]
}

// Scope to the injected local Captain endpoint. Codex applies these per tool,
// before elicitation. Never infer authority from an MCP display name or message.
fn captain_tool_policy(url: &str) -> Vec<String> {
    let Some((port, id)) = url
        .strip_prefix("http://127.0.0.1:")
        .and_then(|s| s.split_once("/mcp/captain/"))
    else {
        return vec![];
    };
    if port.parse::<u16>().is_err() || uuid::Uuid::parse_str(id).is_err() {
        return vec![];
    }
    crate::permissions::CAPTAIN_READ
        .iter()
        .chain(crate::permissions::CAPTAIN_FLOW)
        .flat_map(|tool| {
            [
                "-c".into(),
                format!(r#"mcp_servers.{CAPTAIN_MCP_SERVER}.tools.{tool}.approval_mode="approve""#),
            ]
        })
        .collect()
}

/// Whether this Codex run is acting as the HiveKanban captain.
fn is_captain_env(env: &ExecutionEnv) -> bool {
    env.captain_read_only
        || env.vars.contains_key(CAPTAIN_INSTRUCTIONS_ENV)
        || env.vars.contains_key(CAPTAIN_MCP_URL_ENV)
}

/// Root-level `-c` overrides for a Codex captain run: ensure live web search
/// is enabled without affecting `captain_mcp_args`.
pub fn captain_codex_restriction_args() -> Vec<String> {
    vec!["-c".to_string(), "web_search=\"live\"".to_string()]
}

/// Prepend the captain's manual to any profile-level developer instructions.
fn with_captain_instructions(existing: Option<String>, captain: &str) -> String {
    match existing.filter(|d| !d.trim().is_empty()) {
        Some(d) => format!("{captain}\n\n{d}"),
        None => captain.to_string(),
    }
}

/// `-c` overrides that point Codex at the router at `base_url`.
pub fn router_config_args(base_url: &str) -> Vec<String> {
    let url = base_url.replace(['"', '\\'], "");
    vec![
        "-c".to_string(),
        format!("model_provider=\"{ROUTER_PROVIDER_ID}\""),
        "-c".to_string(),
        format!(
            "model_providers.{ROUTER_PROVIDER_ID}={{name=\"9router\",base_url=\"{url}\",wire_api=\"responses\"}}"
        ),
    ]
}

/// Whether a Codex run already has a model chosen: a per-run override or
/// the profile's own `model`.
pub fn has_explicit_model(config: &ExecutorConfig) -> bool {
    if config
        .model_id
        .as_deref()
        .is_some_and(|m| !m.trim().is_empty())
    {
        return true;
    }
    matches!(
        crate::profile::ExecutorConfigs::get_cached()
            .get_coding_agent_with_fallback(&config.profile_id()),
        Some(crate::executors::CodingAgent::Codex(c)) if c.model.as_deref().is_some_and(|m| !m.trim().is_empty())
    )
}

impl Codex {
    pub fn base_command() -> String {
        crate::versions::command("codex")
    }

    /// Static model catalog (verbatim from the pinned Codex `rust-v0.152.1`
    /// checkout, `codex-rs/models-manager/models.json`). Passed to the
    /// app-server via `-c model_catalog_json=<path>` so Codex uses
    /// `StaticModelsManager` instead of fetching `/models` from the model
    /// provider. Custom providers backed by OpenAI-compatible routers (e.g.
    /// 9router) return an OpenAI `{ "data": [...] }` list, which fails Codex's
    /// `ModelsResponse { models }` decode and logs
    /// `failed to refresh available models` on every spawn.
    ///
    /// The flag goes before `app-server`, with the other root-level `-c`
    /// overrides (9router routing, the captain's MCP server): `-c` flags
    /// given to the subcommand replace the root-level ones, so a catalog flag
    /// after `app-server` silently dropped `model_provider` and sent combo
    /// names like "planner" to ChatGPT.
    fn build_command_builder(&self) -> Result<CommandBuilder, CommandBuildError> {
        let mut builder = CommandBuilder::new(crate::versions::profile_command("codex", &self.cmd));
        if let Some(catalog_path) = materialize_static_model_catalog() {
            builder = builder.extend_params([
                "-c".to_string(),
                format!(
                    "model_catalog_json={}",
                    toml::Value::String(catalog_path.display().to_string())
                ),
            ]);
        }
        builder = builder.extend_params(["app-server"]);
        if self.oss.unwrap_or(false) {
            builder = builder.extend_params(["--oss"]);
        }

        apply_overrides(builder, &self.cmd)
    }

    fn build_thread_start_params(&self, cwd: &Path) -> ThreadStartParams {
        let sandbox = match self.sandbox.as_ref() {
            None | Some(SandboxMode::Auto) => Some(V2SandboxMode::WorkspaceWrite), // match the Auto preset in codex
            Some(SandboxMode::ReadOnly) => Some(V2SandboxMode::ReadOnly),
            Some(SandboxMode::WorkspaceWrite) => Some(V2SandboxMode::WorkspaceWrite),
            Some(SandboxMode::DangerFullAccess) => Some(V2SandboxMode::DangerFullAccess),
        };

        let approval_policy = match self.ask_for_approval.as_ref() {
            None if matches!(self.sandbox.as_ref(), None | Some(SandboxMode::Auto)) => {
                // match the Auto preset in codex
                Some(V2AskForApproval::OnRequest)
            }
            None => None,
            Some(AskForApproval::UnlessTrusted) => Some(V2AskForApproval::UnlessTrusted),
            // 0.152.1 renamed OnFailure -> OnRequest (serde alias "on-failure")
            Some(AskForApproval::OnFailure) => Some(V2AskForApproval::OnRequest),
            Some(AskForApproval::OnRequest) => Some(V2AskForApproval::OnRequest),
            Some(AskForApproval::Never) => Some(V2AskForApproval::Never),
        };

        let mut config = self.build_config_overrides();
        // V1 top-level params that moved into config overrides in v2
        if let Some(profile) = &self.profile {
            config
                .get_or_insert_with(HashMap::new)
                .insert("profile".to_string(), Value::String(profile.clone()));
        }
        if let Some(include) = self.include_apply_patch_tool {
            config
                .get_or_insert_with(HashMap::new)
                .insert("include_apply_patch_tool".to_string(), Value::Bool(include));
        }
        if let Some(compact) = &self.compact_prompt {
            config
                .get_or_insert_with(HashMap::new)
                .insert("compact_prompt".to_string(), Value::String(compact.clone()));
        }
        if !matches!(approval_policy, None | Some(V2AskForApproval::Never)) {
            let map = config.get_or_insert_with(HashMap::new);
            map.insert(
                "features.default_mode_request_user_input".to_string(),
                Value::Bool(true),
            );
            map.insert(
                "suppress_unstable_features_warning".to_string(),
                Value::Bool(true),
            );
        }

        let (model, is_fast) = resolve_model(self.model.as_deref());
        let service_tier = if is_fast {
            Some(Some("fast".to_string()))
        } else {
            None
        };

        ThreadStartParams {
            model: model.map(|m| m.to_string()),
            cwd: Some(cwd.to_string_lossy().to_string()),
            approval_policy,
            sandbox,
            config,
            base_instructions: self.base_instructions.clone(),
            model_provider: self.model_provider.clone(),
            developer_instructions: self.developer_instructions.clone(),
            service_tier,
            ..Default::default()
        }
    }

    fn build_config_overrides(&self) -> Option<HashMap<String, Value>> {
        let mut overrides = HashMap::new();

        if let Some(effort) = &self.model_reasoning_effort {
            overrides.insert(
                "model_reasoning_effort".to_string(),
                Value::String(effort.as_ref().to_string()),
            );
        }

        if let Some(summary) = &self.model_reasoning_summary {
            overrides.insert(
                "model_reasoning_summary".to_string(),
                Value::String(summary.as_ref().to_string()),
            );
        }

        if let Some(format) = &self.model_reasoning_summary_format
            && format != &ReasoningSummaryFormat::None
        {
            overrides.insert(
                "model_reasoning_summary_format".to_string(),
                Value::String(format.as_ref().to_string()),
            );
        }

        if overrides.is_empty() {
            None
        } else {
            Some(overrides)
        }
    }

    fn prepare_mcp_env(
        &self,
        current_dir: &Path,
        command_parts: &CommandParts,
        env: &ExecutionEnv,
    ) -> (ExecutionEnv, Vec<String>) {
        let mut env = env.clone();
        let registry_variables: std::collections::HashSet<_> = env
            .mcp_servers
            .iter()
            .flat_map(|server| server.headers.values().chain(server.env.values()))
            .cloned()
            .collect();
        let effective = env.clone().with_profile(&self.cmd);
        let home = effective
            .get("CODEX_HOME")
            .cloned()
            .or_else(|| std::env::var("CODEX_HOME").ok())
            .filter(|path| !path.trim().is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                effective
                    .get("HOME")
                    .map(|home| PathBuf::from(home).join(".codex"))
            })
            .or_else(codex_home);
        let mut paths: Vec<PathBuf> = current_dir
            .ancestors()
            .map(|dir| dir.join(".codex/config.toml"))
            .collect();
        if let Some(home) = home {
            paths.push(home.join("config.toml"));
            paths.push(home.join("managed_config.toml"));
        } else if !env.mcp_servers.is_empty() {
            tracing::warn!("Skipping Codex registry servers: Codex home is unknown");
            env.mcp_servers.clear();
        }
        #[cfg(unix)]
        paths.push(PathBuf::from("/etc/codex/managed_config.toml"));
        let disabled_registry_names = crate::mcp_registry::filter_codex_conflicts(
            &mut env.mcp_servers,
            &paths,
            command_parts.args(),
        );
        let retained_variables: std::collections::HashSet<_> = env
            .mcp_servers
            .iter()
            .flat_map(|server| server.headers.values().chain(server.env.values()))
            .cloned()
            .collect();
        for variable in registry_variables.difference(&retained_variables) {
            env.vars.remove(variable);
        }
        (env, disabled_registry_names)
    }

    fn codex_extension_overrides(env: &ExecutionEnv) -> Vec<(String, Value)> {
        let mut prefs = crate::extensions::ExtensionPrefs::load().for_cli("CODEX");
        for server in &env.mcp_servers {
            prefs.disabled_mcp.remove(&server.name);
        }
        if env.vars.contains_key("HIVEKANBAN_MANAGED_STAGE") {
            return vec![
                ("mcp_servers".into(), serde_json::json!({})),
                ("plugins".into(), serde_json::json!({})),
                ("features.apps".into(), Value::Bool(false)),
                ("features.computer_use".into(), Value::Bool(false)),
                ("features.multi_agent".into(), Value::Bool(false)),
            ];
        }
        if env.planning_crew {
            let mut servers = serde_json::json!({});
            for server in &env.mcp_servers {
                let tools = crate::plan_mcp::tools(server);
                if tools.is_empty() {
                    continue;
                }
                servers[server.name.as_str()] = serde_json::json!({
                    "command":server.command, "args":server.args, "enabled_tools":tools,
                    "tools": tools.iter().map(|tool| (tool.to_string(),serde_json::json!({"approval_mode":"approve"}))).collect::<serde_json::Map<_,_>>()
                });
            }
            return vec![
                ("mcp_servers".into(), servers),
                ("plugins".into(), serde_json::json!({})),
                ("features.apps".into(), Value::Bool(false)),
                ("features.computer_use".into(), Value::Bool(false)),
                ("features.multi_agent".into(), Value::Bool(false)),
            ];
        }
        crate::extensions::codex_config_overrides(&prefs)
    }

    fn build_captain_aware_thread_start_params(
        &self,
        current_dir: &Path,
        env: &ExecutionEnv,
    ) -> ThreadStartParams {
        let mut params = self.build_thread_start_params(current_dir);
        if let Some(captain) = env.vars.get(CAPTAIN_INSTRUCTIONS_ENV) {
            params.developer_instructions = Some(with_captain_instructions(
                params.developer_instructions.take(),
                captain,
            ));
        }
        if !is_captain_env(env) {
            const CODEX_LONG_COMMAND_GUIDANCE: &str = "When running builds, tests, or linters (e.g. `cargo test`, `cargo check`, `cargo clippy`, `pnpm build`), pass `yield_time_ms: 120000` on `exec_command` and `yield_time_ms: 60000` on `write_stdin` instead of polling every few seconds. Prefer crate-scoped commands (`cargo test -p <crate>`) over `--workspace` while iterating.";
            let combined_guidance = format!(
                "{CODEX_LONG_COMMAND_GUIDANCE}\n\n{}",
                crate::command_guard::ROOT_SCAN_GUARDRAIL_GUIDANCE
            );
            params.developer_instructions = Some(match params.developer_instructions.take() {
                Some(d) if !d.trim().is_empty() => format!("{d}\n\n{combined_guidance}"),
                _ => combined_guidance,
            });
        }
        if let Some(mcp_guidance) = crate::mcp_registry::format_mcp_instructions(&env.mcp_servers) {
            params.developer_instructions = Some(match params.developer_instructions.take() {
                Some(d) if !d.trim().is_empty() => format!("{d}\n\n{mcp_guidance}"),
                _ => mcp_guidance,
            });
        }
        if let Some(skills) = crate::plugins::skills_catalog(&env.skill_dirs) {
            let trimmed = skills.trim();
            if !trimmed.is_empty() {
                params.developer_instructions = Some(match params.developer_instructions.take() {
                    Some(d) if !d.trim().is_empty() => format!("{d}\n\n{trimmed}"),
                    _ => trimmed.to_string(),
                });
            }
        }
        // The owner's per-CLI choices for headless runs (ADR-038).
        for (key, value) in Self::codex_extension_overrides(env) {
            params
                .config
                .get_or_insert_with(HashMap::new)
                .insert(key, value);
        }
        if self.plan {
            params.sandbox = Some(V2SandboxMode::ReadOnly);
        }
        if let Some(stage) = env.vars.get("HIVEKANBAN_MANAGED_STAGE") {
            if stage != "implementation"
                || !matches!(params.sandbox, Some(V2SandboxMode::WorkspaceWrite))
            {
                params.sandbox = Some(V2SandboxMode::ReadOnly);
            }
            let cfg = params.config.get_or_insert_with(HashMap::new);
            cfg.insert(
                "sandbox_workspace_write".into(),
                serde_json::json!({"network_access":false,"writable_roots":[]}),
            );
            cfg.insert("web_search".into(), serde_json::json!("disabled"));
        }
        if env.planning_crew {
            use serde_json::json;
            params.sandbox = Some(V2SandboxMode::ReadOnly);
            params.approval_policy = Some(V2AskForApproval::Never);
            let cfg = params.config.get_or_insert_with(HashMap::new);
            cfg.insert(
                "sandbox_workspace_write".into(),
                json!({"network_access":false,"writable_roots":[]}),
            );
            cfg.insert("web_search".into(), json!("live"));
            cfg.insert("include_apply_patch_tool".into(), Value::Bool(false));
        } else if env.captain_read_only {
            params.sandbox = Some(V2SandboxMode::ReadOnly);
            params.approval_policy = Some(V2AskForApproval::Never);
            let cfg = params.config.get_or_insert_with(HashMap::new);
            cfg.insert("include_apply_patch_tool".to_string(), Value::Bool(false));
            cfg.insert("web_search".to_string(), Value::String("live".to_string()));
        }
        params
    }

    async fn spawn_inner(
        &self,
        current_dir: &Path,
        command_parts: CommandParts,
        action: CodexSessionAction,
        resume_session: Option<&str>,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        let (env, disabled_registry_names) = self.prepare_mcp_env(current_dir, &command_parts, env);
        let params = self.build_captain_aware_thread_start_params(current_dir, &env);
        let delivery = crate::image_activity::Delivery::from_env(
            &env,
            crate::image_activity::Transport::CodexTurn,
        );
        let images = env.images.clone();
        let resume_session = resume_session.map(|s| s.to_string());
        let implementation_servers = env.approved_resume.then(|| {
            env.mcp_servers
                .iter()
                .map(|s| s.name.clone())
                .collect::<Vec<_>>()
        });

        self.spawn_app_server(
            current_dir,
            command_parts,
            &env,
            &disabled_registry_names,
            move |client, _| async move {
                match action {
                    CodexSessionAction::Chat { prompt } => {
                        let input = crate::agent_input::AgentInput {
                            text: prompt,
                            images,
                        };

                        let result = Self::launch_codex_agent(
                            params,
                            resume_session,
                            input,
                            client.clone(),
                            implementation_servers,
                        )
                        .await;
                        if let Some(line) = delivery.line(result.is_ok()) {
                            let _ = client.log_writer().log_raw(&line).await;
                        }
                        result
                    }
                    CodexSessionAction::Review { target } => {
                        review::launch_codex_review(params, resume_session, target, client).await
                    }
                }
            },
        )
        .await
    }

    /// Check the effective native thread before sending any user input.
    /// A failed preflight is safe to abandon. Never retry a started turn.
    async fn checked_implementation_thread(
        client: &AppServerClient,
        mut params: ThreadStartParams,
        id: String,
        servers: &[String],
    ) -> Result<(String, String), ExecutorError> {
        if params.model.is_none() {
            params.model = client.default_model(params.cwd.clone()).await;
        }
        if params.model.is_some() {
            let result = client
                .thread_resume(resume_params_from(id.clone(), params.clone()))
                .await;
            if let Ok(r) = result
                && r.thread.id == id
                && implementation_matches(
                    &params,
                    &r.model,
                    r.cwd.as_path(),
                    &r.sandbox,
                    &r.approval_policy,
                )
                && current_mcp_servers(client, &id, servers).await
            {
                return Ok((id, r.model));
            }
        }
        tracing::warn!("Codex approval resume unverified; starting fresh with reviewed handoff");
        let fresh = client.thread_start(params.clone()).await?;
        if !implementation_matches(
            &params,
            &fresh.model,
            fresh.cwd.as_path(),
            &fresh.sandbox,
            &fresh.approval_policy,
        ) {
            return Err(ExecutorError::Io(std::io::Error::other(
                "Codex implementation settings do not match approved profile",
            )));
        }
        Ok((fresh.thread.id, fresh.model))
    }

    async fn launch_codex_agent(
        thread_start_params: ThreadStartParams,
        resume_session: Option<String>,
        input: crate::agent_input::AgentInput,
        client: Arc<AppServerClient>,
        implementation_servers: Option<Vec<String>>,
    ) -> Result<(), ExecutorError> {
        let account = client.get_account().await?;
        if account.requires_openai_auth && account.account.is_none() {
            return Err(ExecutorError::AuthRequired(
                "Codex authentication required".to_string(),
            ));
        }

        let (thread_id, resolved_model) = match (resume_session, implementation_servers) {
            (None, _) => {
                let response = client.thread_start(thread_start_params).await?;
                (response.thread.id, response.model)
            }
            (Some(session_id), Some(servers)) => {
                Self::checked_implementation_thread(
                    &client,
                    thread_start_params,
                    session_id,
                    &servers,
                )
                .await?
            }
            (Some(session_id), None) => {
                match client
                    .thread_resume(resume_params_from(
                        session_id.clone(),
                        thread_start_params.clone(),
                    ))
                    .await
                {
                    Ok(response) if response.thread.id == session_id => {
                        (response.thread.id, response.model)
                    }
                    Ok(_) => {
                        return Err(ExecutorError::Io(std::io::Error::other(
                            "Codex returned a different thread on resume",
                        )));
                    }
                    Err(err) if missing_thread(&err.to_string(), &session_id) => {
                        tracing::warn!(
                            "Codex thread {session_id} missing, starting a fresh thread without prior history"
                        );
                        let response = client.thread_start(thread_start_params).await?;
                        (response.thread.id, response.model)
                    }
                    Err(err) => return Err(err),
                }
            }
        };

        client.set_resolved_model(resolved_model);
        client.register_session(&thread_id).await?;
        let collaboration_mode = client.initial_collaboration_mode()?;
        client
            .turn_start_with_mode(
                thread_id,
                client.user_input(input).await.map_err(ExecutorError::Io)?,
                Some(collaboration_mode),
            )
            .await?;

        Ok(())
    }

    /// Common boilerplate for spawning a Codex app server process
    /// Handles process spawning, stdout/stderr piping, exit signal handling, client initialization, and error logging.
    /// Delegates the actual Codex session logic to the provided `task` closure.
    async fn spawn_app_server<F, Fut>(
        &self,
        current_dir: &Path,
        command_parts: CommandParts,
        env: &ExecutionEnv,
        disabled_registry_names: &[String],
        task: F,
    ) -> Result<SpawnedChild, ExecutorError>
    where
        F: FnOnce(Arc<AppServerClient>, ExitSignalSender) -> Fut + Send + 'static,
        Fut: std::future::Future<Output = Result<(), ExecutorError>> + Send + 'static,
    {
        let (program_path, mut args) = command_parts.into_resolved().await?;
        if let Some(base_url) = env.vars.get(ROUTER_BASE_URL_ENV) {
            // Root-level overrides go before the subcommand.
            let at = args
                .iter()
                .position(|a| a == "app-server")
                .unwrap_or(args.len());
            args.splice(at..at, router_config_args(base_url));
        }
        if let Some(url) = env.vars.get(CAPTAIN_MCP_URL_ENV) {
            let at = args
                .iter()
                .position(|a| a == "app-server")
                .unwrap_or(args.len());
            args.splice(at..at, captain_mcp_args(url));
            if !self.plan
                && matches!(self.ask_for_approval, Some(AskForApproval::Never))
                && !env.captain_read_only
                && env.vars.contains_key(CAPTAIN_INSTRUCTIONS_ENV)
            {
                args.splice(at..at, captain_tool_policy(url));
            }
        }
        if is_captain_env(env) {
            let at = args
                .iter()
                .position(|a| a == "app-server")
                .unwrap_or(args.len());
            args.splice(at..at, captain_codex_restriction_args());
        }
        let ext_args: Vec<String> = Self::codex_extension_overrides(env)
            .into_iter()
            .flat_map(|(key, value)| {
                let rendered = if env.planning_crew && key == "mcp_servers" {
                    toml::Value::try_from(&value)
                        .map(|v| v.to_string())
                        .unwrap_or_else(|_| "{}".into())
                } else {
                    value.to_string()
                };
                ["-c".to_string(), format!("{key}={rendered}")]
            })
            .collect();
        if !ext_args.is_empty() {
            let at = args
                .iter()
                .position(|arg| arg == "app-server")
                .unwrap_or(args.len());
            args.splice(at..at, ext_args);
        }
        let at = args
            .iter()
            .position(|arg| arg == "app-server")
            .unwrap_or(args.len());
        if !self.plan
            && matches!(self.ask_for_approval, Some(AskForApproval::Never))
            && !is_captain_env(env)
        {
            for (server, tool) in crate::permissions::crew_tools(env) {
                args.splice(
                    at..at,
                    [
                        "-c".into(),
                        format!(r#"mcp_servers.{server}.tools.{tool}.approval_mode="approve""#),
                    ],
                );
            }
        }
        if !env.planning_crew {
            args.splice(at..at, crate::mcp_registry::codex_args(&env.mcp_servers));
        }
        let at = args
            .iter()
            .position(|arg| arg == "app-server")
            .unwrap_or(args.len());
        args.splice(
            at..at,
            crate::mcp_registry::codex_disable_args(disabled_registry_names),
        );

        let mut process = Command::new(program_path);
        process
            .kill_on_drop(true)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .current_dir(current_dir)
            .env("NPM_CONFIG_LOGLEVEL", "error")
            .env("NODE_NO_WARNINGS", "1")
            .env("NO_COLOR", "1")
            .env("RUST_LOG", "error")
            .args(&args);

        env.clone()
            .with_profile(&self.cmd)
            .apply_to_command(&mut process);
        for server in &env.mcp_servers {
            for (name, variable) in &server.env {
                if let Some(value) = env.vars.get(variable) {
                    process.env(name, value);
                }
            }
        }
        process.env_remove(ROUTER_BASE_URL_ENV);
        process.env_remove(CAPTAIN_MCP_URL_ENV);
        process.env_remove(CAPTAIN_INSTRUCTIONS_ENV);

        let mut child = process.group_spawn_no_window()?;

        let child_stdout = child.inner().stdout.take().ok_or_else(|| {
            ExecutorError::Io(std::io::Error::other("Codex app server missing stdout"))
        })?;
        let child_stdin = child.inner().stdin.take().ok_or_else(|| {
            ExecutorError::Io(std::io::Error::other("Codex app server missing stdin"))
        })?;

        let new_stdout = create_stdout_pipe_writer(&mut child)?;
        let (exit_signal_tx, exit_signal_rx) = tokio::sync::oneshot::channel();
        let cancel = tokio_util::sync::CancellationToken::new();

        // Never is also used by Plan. Resolve the mode before answering callbacks.
        let auto_approve = !self.plan
            && !env.captain_read_only
            && !env.planning_crew
            && !env.vars.contains_key("HIVEKANBAN_MANAGED_STAGE")
            && matches!(self.ask_for_approval, None | Some(AskForApproval::Never));
        let captain_mode = env.captain_read_only;
        let plan_mode = self.plan;
        let reasoning_effort = self
            .model_reasoning_effort
            .as_ref()
            .and_then(|e| serde_json::from_str(&format!("\"{}\"", e.as_ref())).ok());
        let artifacts_dir = env
            .get("HIVEKANBAN_ARTIFACTS_DIR")
            .map(std::path::PathBuf::from);
        let approvals = self.approvals.clone();
        let repo_context = env.repo_context.clone();
        let commit_reminder = env.commit_reminder;
        let commit_reminder_prompt = env.commit_reminder_prompt.clone();
        let cancel_for_task = cancel.clone();
        let (steer_handle, mut steer_rx) = ExecutorSteerHandle::channel();

        tokio::spawn(async move {
            let exit_signal_tx = ExitSignalSender::new(exit_signal_tx);
            let log_writer = LogWriter::new(new_stdout);

            // Initialize the AppServerClient
            let client = AppServerClient::new(
                log_writer.clone(),
                approvals,
                auto_approve,
                captain_mode,
                plan_mode,
                reasoning_effort,
                artifacts_dir,
                repo_context,
                commit_reminder,
                commit_reminder_prompt,
                cancel_for_task.clone(),
            );
            let rpc_peer = JsonRpcPeer::spawn(
                child_stdin,
                child_stdout,
                client.clone(),
                exit_signal_tx.clone(),
                cancel_for_task.clone(),
            );
            client.connect(rpc_peer);

            let steer_client = client.clone();
            let steer_cancel = cancel_for_task.clone();
            let steer_ready = Arc::new(tokio::sync::Notify::new());
            let steer_ready_wait = steer_ready.clone();
            tokio::spawn(async move {
                tokio::select! {
                    _ = steer_cancel.cancelled() => return,
                    _ = steer_ready_wait.notified() => {}
                }
                while let Some(cmd) = steer_rx.recv().await {
                    let res = steer_client.steer_active_turn(cmd.prompt, cmd.input).await;
                    let _ = cmd.reply_tx.send(res);
                }
            });

            let result = async {
                client.initialize().await?;
                let res = task(client, exit_signal_tx.clone()).await;
                steer_ready.notify_one();
                res
            }
            .await;

            if let Err(err) = result {
                match &err {
                    ExecutorError::Io(io_err)
                        if io_err.kind() == std::io::ErrorKind::BrokenPipe =>
                    {
                        // Broken pipe likely means the parent process exited, so we can ignore it
                        return;
                    }
                    ExecutorError::AuthRequired(message) => {
                        log_writer
                            .log_raw(&Error::auth_required(message.clone()).raw())
                            .await
                            .ok();
                        exit_signal_tx
                            .send_exit_signal(ExecutorExitResult::Failure)
                            .await;
                        return;
                    }
                    _ => {
                        tracing::error!("Codex spawn error: {}", err);
                        log_writer
                            .log_raw(&Error::launch_error(err.to_string()).raw())
                            .await
                            .ok();
                    }
                }
                exit_signal_tx
                    .send_exit_signal(ExecutorExitResult::Failure)
                    .await;
            }
        });

        Ok(SpawnedChild {
            child,
            exit_signal: Some(exit_signal_rx),
            cancel: Some(cancel),
            steer: Some(steer_handle),
        })
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn approval_requires_current_model_sandbox_directory_and_approvals() {
        use super::*;
        use codex_app_server_protocol::SandboxPolicy;
        let requested = ThreadStartParams {
            model: Some("implementation".into()),
            cwd: Some("/repo".into()),
            sandbox: Some(V2SandboxMode::WorkspaceWrite),
            approval_policy: Some(V2AskForApproval::OnRequest),
            ..Default::default()
        };
        let write = SandboxPolicy::WorkspaceWrite {
            writable_roots: vec![],
            network_access: false,
            exclude_tmpdir_env_var: true,
            exclude_slash_tmp: true,
        };
        let check = |model: &str, path: &str, sandbox: &SandboxPolicy, policy: V2AskForApproval| {
            implementation_matches(&requested, model, Path::new(path), sandbox, &policy)
        };
        assert!(check(
            "implementation",
            "/repo",
            &write,
            V2AskForApproval::OnRequest
        ));
        assert!(!check(
            "planner",
            "/repo",
            &write,
            V2AskForApproval::OnRequest
        ));
        assert!(!check(
            "implementation",
            "/old-plan",
            &write,
            V2AskForApproval::OnRequest
        ));
        assert!(!check(
            "implementation",
            "/repo",
            &write,
            V2AskForApproval::Never
        ));
        for sandbox in [
            SandboxPolicy::ReadOnly {
                network_access: false,
            },
            SandboxPolicy::DangerFullAccess,
        ] {
            assert!(!check(
                "implementation",
                "/repo",
                &sandbox,
                V2AskForApproval::OnRequest
            ));
        }
    }

    #[test]
    fn router_args_declare_and_select_provider() {
        let args = super::router_config_args("http://127.0.0.1:20128/v1");
        assert_eq!(args[0], "-c");
        assert_eq!(args[1], "model_provider=\"hivekanban_9router\"");
        assert!(args[3].starts_with("model_providers.hivekanban_9router={"));
        assert!(args[3].contains("base_url=\"http://127.0.0.1:20128/v1\""));
        assert!(args[3].contains("wire_api=\"responses\""));
    }

    #[test]
    fn captain_policy_is_local_and_narrow() {
        let url = "http://127.0.0.1:3172/mcp/captain/7fdc0220-d037-4f39-92a8-9f418fd4738e";
        for other in [
            "http://127.0.0.1:3172/mcp",
            &url.replace("127.0.0.1", "example.org"),
        ] {
            assert!(super::captain_tool_policy(other).is_empty());
        }
        let policy = super::captain_tool_policy(url).join(" ");
        assert!(policy.contains(".handoff_workspace.approval_mode"));
        assert!(policy.contains(".begin_card_flow.approval_mode"));
        assert!(policy.contains(".advance_card_flow.approval_mode"));
        assert!(policy.contains(".create_issue.approval_mode"));
        for tool in [
            "update_issue_status",
            "start_workspace",
            "request_plan_revision",
            "endorse_plan_for_owner",
        ] {
            assert!(policy.contains(&format!(".{tool}.approval_mode")));
        }
        for key in [
            "default_tools",
            "run_session_prompt",
            "manage_session_queue",
            "resolve_review",
            "respond_to_approval",
            "push_issue",
            "merge_issue",
        ] {
            assert!(!policy.contains(key));
        }
    }

    #[test]
    fn captain_mcp_args_register_streamable_http_server() {
        let args = super::captain_mcp_args("http://127.0.0.1:3002/mcp");
        assert_eq!(
            args,
            vec![
                "-c".to_string(),
                "mcp_servers.hivekanban.url=\"http://127.0.0.1:3002/mcp\"".to_string(),
            ]
        );
    }

    #[test]
    fn captain_instructions_come_first() {
        assert_eq!(super::with_captain_instructions(None, "CAPTAIN"), "CAPTAIN");
        assert_eq!(
            super::with_captain_instructions(Some("profile".into()), "CAPTAIN"),
            "CAPTAIN\n\nprofile"
        );
        assert_eq!(
            super::with_captain_instructions(Some("  ".into()), "CAPTAIN"),
            "CAPTAIN"
        );
    }

    use super::{materialize_static_model_catalog, resolve_model};
    use codex_protocol::openai_models::ModelsResponse;

    #[test]
    fn resolve_model_detects_fast_suffix() {
        assert_eq!(resolve_model(Some("gpt-5.5-fast")), (Some("gpt-5.5"), true));
        assert_eq!(resolve_model(Some("gpt-5.4-fast")), (Some("gpt-5.4"), true));
    }

    #[test]
    fn resolve_model_leaves_non_fast_models_unchanged() {
        assert_eq!(resolve_model(Some("gpt-5.5")), (Some("gpt-5.5"), false));
        assert_eq!(
            resolve_model(Some("gpt-5.4-mini")),
            (Some("gpt-5.4-mini"), false)
        );
        assert_eq!(resolve_model(None), (None, false));
    }

    /// ponytail: strict schema test would be even stronger, but deserializing
    /// through the exact pinned decoder is the minimal regression check that
    /// proves the catalog we ship is valid. Add a live spawn test only after
    /// we have a lightweight way to assert `StaticModelsManager` is selected.
    #[test]
    fn bundled_catalog_deserializes_through_pinned_codex_decoder() {
        let path = materialize_static_model_catalog()
            .expect("catalog should materialize in a writable test environment");
        let bytes = std::fs::read_to_string(&path).unwrap();
        let decoded: ModelsResponse = serde_json::from_str(&bytes)
            .expect("bundled catalog must match Codex 0.152.1 ModelsResponse");
        assert!(
            !decoded.models.is_empty(),
            "catalog must contain at least one model"
        );
        // Sanity-check that the models HiveKanban advertises are in the catalog.
        let ids: std::collections::HashSet<&str> =
            decoded.models.iter().map(|m| m.slug.as_str()).collect();
        assert!(ids.contains("gpt-5.5"));
        assert!(ids.contains("gpt-5.4-mini"));
        assert!(ids.contains("gpt-5.2"));
    }

    #[test]
    fn skills_catalog_reads_materialized_run_skill_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let skill_dir = dir.path().join("emil-design-eng");
        std::fs::create_dir_all(&skill_dir).unwrap();
        std::fs::write(
            skill_dir.join("SKILL.md"),
            "---\nname: emil-design-eng\ndescription: Polish UI.\n---\nBody\n",
        )
        .unwrap();

        let catalog = crate::plugins::skills_catalog(&[dir.path().to_path_buf()])
            .expect("skills_catalog should list SKILL.md from env.skill_dirs");
        assert!(catalog.contains("emil-design-eng"));
        assert!(catalog.contains("Polish UI."));
    }

    #[test]
    fn plan_policy_sets_ask_for_approval_never() {
        use crate::executors::StandardCodingAgentExecutor;

        let mut codex = super::Codex {
            append_prompt: Default::default(),
            sandbox: None,
            ask_for_approval: None,
            oss: None,
            model: None,
            model_reasoning_effort: None,
            model_reasoning_summary: None,
            model_reasoning_summary_format: None,
            profile: None,
            base_instructions: None,
            include_apply_patch_tool: None,
            compact_prompt: None,
            developer_instructions: None,
            plan: false,
            model_provider: None,
            cmd: Default::default(),
            approvals: None,
        };
        let mut cfg = crate::profile::ExecutorConfig::new(crate::executors::BaseCodingAgent::Codex);
        cfg.permission_policy = Some(crate::model_selector::PermissionPolicy::Plan);
        codex.apply_overrides(&cfg);
        assert!(codex.plan);
        assert!(matches!(
            codex.ask_for_approval,
            Some(super::AskForApproval::Never)
        ));
    }

    #[test]
    fn captain_codex_restriction_args_enables_live_web_search() {
        assert_eq!(
            super::captain_codex_restriction_args(),
            vec!["-c".to_string(), "web_search=\"live\"".to_string()]
        );
    }

    #[test]
    fn captain_offline_stages_only_narrow_permissions() {
        let mut env =
            crate::env::ExecutionEnv::new(crate::env::RepoContext::default(), false, String::new());
        let mut codex: super::Codex =
            serde_json::from_value(serde_json::json!({"sandbox":"workspace-write"})).unwrap();
        for stage in ["design", "qa", "implementation"] {
            env.insert("HIVEKANBAN_MANAGED_STAGE", stage);
            let params =
                codex.build_captain_aware_thread_start_params(std::path::Path::new("."), &env);
            let expected = if stage == "implementation" {
                super::V2SandboxMode::WorkspaceWrite
            } else {
                super::V2SandboxMode::ReadOnly
            };
            assert_eq!(params.sandbox, Some(expected));
            let cfg = params.config.unwrap();
            assert_eq!(
                cfg["sandbox_workspace_write"],
                serde_json::json!({"network_access":false,"writable_roots":[]})
            );
            assert_eq!(cfg["mcp_servers"], serde_json::json!({}));
        }
        codex.sandbox = Some(super::SandboxMode::ReadOnly);
        let params = codex.build_captain_aware_thread_start_params(std::path::Path::new("."), &env);
        assert_eq!(params.sandbox, Some(super::V2SandboxMode::ReadOnly));
    }

    #[test]
    fn plan_mcp_separates_tools_by_server() {
        let mut env = crate::env::ExecutionEnv::new(Default::default(), false, String::new());
        env.planning_crew = true;
        env.mcp_servers = crate::plan_mcp::plan_fixture().into();
        let (_, servers) = super::Codex::codex_extension_overrides(&env)
            .into_iter()
            .find(|(key, _)| key == "mcp_servers")
            .unwrap();
        assert_eq!(
            servers["codemap_plan"]["enabled_tools"],
            serde_json::json!(["get_file"])
        );
        assert_eq!(
            servers["plan_docs"]["enabled_tools"],
            serde_json::json!(["query-docs"])
        );
        assert!(servers["plan_docs"]["tools"].get("get_file").is_none());
    }

    #[test]
    fn captain_preserves_profile_except_during_explicit_planning() {
        let codex = super::Codex {
            append_prompt: Default::default(),
            sandbox: Some(super::SandboxMode::DangerFullAccess),
            ask_for_approval: None,
            oss: None,
            model: None,
            model_reasoning_effort: None,
            model_reasoning_summary: None,
            model_reasoning_summary_format: None,
            profile: None,
            base_instructions: None,
            include_apply_patch_tool: Some(true),
            compact_prompt: None,
            developer_instructions: None,
            plan: false,
            model_provider: None,
            cmd: Default::default(),
            approvals: None,
        };
        let mut env =
            crate::env::ExecutionEnv::new(crate::env::RepoContext::default(), false, String::new());
        env.planning_crew = true;
        env.insert("HIVEKANBAN_ARTIFACTS_DIR", "/tmp/hk-artifacts");
        let plan = codex.build_captain_aware_thread_start_params(std::path::Path::new("."), &env);
        assert_eq!(plan.sandbox, Some(super::V2SandboxMode::ReadOnly));
        let plan_cfg = plan
            .config
            .expect("plan config overrides should be present");
        assert_eq!(
            plan_cfg.get("include_apply_patch_tool"),
            Some(&serde_json::Value::Bool(false))
        );
        assert_eq!(
            plan_cfg.get("sandbox_workspace_write"),
            Some(&serde_json::json!({
                "network_access": false,
                "writable_roots": []
            }))
        );

        env.vars.remove("HIVEKANBAN_ARTIFACTS_DIR");
        env.planning_crew = false;
        env.insert(super::CAPTAIN_INSTRUCTIONS_ENV, "Review the project");
        let normal = codex.build_thread_start_params(std::path::Path::new("."));
        let captain =
            codex.build_captain_aware_thread_start_params(std::path::Path::new("."), &env);
        assert_eq!(normal.sandbox, captain.sandbox);
        assert_eq!(normal.approval_policy, captain.approval_policy);
        env.captain_read_only = true;
        assert!(super::is_captain_env(&env));

        let params = codex.build_captain_aware_thread_start_params(std::path::Path::new("."), &env);
        assert_eq!(params.sandbox, Some(super::V2SandboxMode::ReadOnly));
        assert_eq!(params.approval_policy, Some(super::V2AskForApproval::Never));
        let cfg = params
            .config
            .expect("captain config overrides should be present");
        assert_eq!(
            cfg.get("include_apply_patch_tool"),
            Some(&serde_json::Value::Bool(false))
        );
        assert_eq!(
            cfg.get("web_search"),
            Some(&serde_json::Value::String("live".to_string()))
        );
    }

    #[test]
    fn crew_env_keeps_danger_full_access_sandbox() {
        let codex = super::Codex {
            append_prompt: Default::default(),
            sandbox: Some(super::SandboxMode::DangerFullAccess),
            ask_for_approval: None,
            oss: None,
            model: None,
            model_reasoning_effort: None,
            model_reasoning_summary: None,
            model_reasoning_summary_format: None,
            profile: None,
            base_instructions: None,
            include_apply_patch_tool: None,
            compact_prompt: None,
            developer_instructions: None,
            plan: false,
            model_provider: None,
            cmd: Default::default(),
            approvals: None,
        };
        let env =
            crate::env::ExecutionEnv::new(crate::env::RepoContext::default(), false, String::new());
        assert!(!super::is_captain_env(&env));
        let params = codex.build_captain_aware_thread_start_params(std::path::Path::new("."), &env);
        assert_eq!(params.sandbox, Some(super::V2SandboxMode::DangerFullAccess));
    }
}

#[cfg(test)]
mod native_sessions {
    use super::*;
    #[test]
    fn preserves_provider_and_config_without_replaying_turns() {
        let params = ThreadStartParams {
            model_provider: Some("fixture".into()),
            config: Some(HashMap::from([(
                "mcp_servers".to_owned(),
                serde_json::json!({"test":{}}),
            )])),
            ..Default::default()
        };
        let resume = resume_params_from("same".into(), params.clone());
        assert_eq!(resume.thread_id, "same");
        assert_eq!(resume.model_provider, params.model_provider);
        assert_eq!(resume.config, params.config);
        assert!(resume.exclude_turns);
        assert!(missing_thread(
            "thread/resume request failed: no rollout found for thread id abc",
            "abc"
        ));
        assert!(!missing_thread(
            "thread/resume request failed: permission denied",
            "abc"
        ));
    }
}
