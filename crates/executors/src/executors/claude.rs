// SDK submodules
pub mod client;
pub mod protocol;
pub mod slash_commands;
pub mod types;

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};

use async_trait::async_trait;
use futures::StreamExt;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;
use ts_rs::TS;
use workspace_utils::{
    approvals::{ApprovalStatus, QuestionStatus},
    command_ext::GroupSpawnNoWindowExt,
    diff::create_unified_diff,
    log_msg::LogMsg,
    msg_store::MsgStore,
    path::make_path_relative,
};

use self::{
    client::{BASH_GUARD_CALLBACK_ID, ClaudeAgentClient, STOP_GIT_CHECK_CALLBACK_ID},
    protocol::ProtocolPeer,
    types::{ControlRequestType, ControlResponseType, PermissionMode},
};
use crate::{
    approvals::ExecutorApprovalService,
    command::{CmdOverrides, CommandBuildError, CommandBuilder, CommandParts, apply_overrides},
    env::ExecutionEnv,
    executors::{
        AppendPrompt, AvailabilityInfo, BaseCodingAgent, ExecutorError, ExecutorSteerHandle,
        SpawnedChild, StandardCodingAgentExecutor, codex::client::LogWriter,
        utils::reorder_slash_commands,
    },
    logs::{
        ActionType, AnsweredQuestion, AskUserQuestionItem, AskUserQuestionOption, FileChange,
        NormalizedEntry, NormalizedEntryError, NormalizedEntryType, TodoItem, ToolStatus,
        plain_text_processor::PlainTextLogProcessor,
        utils::{
            EntryIndexProvider,
            patch::{self, ConversationPatch},
            shell_command_parsing::CommandCategory,
        },
    },
    model_selector::PermissionPolicy,
    profile::ExecutorConfig,
    stdout_dup::create_stdout_pipe_writer,
};

/// Tools a headless run never uses. The claude.ai Artifact tools also carry
/// a JSON-schema `pattern` that some Anthropic-compatible providers reject
/// outright (DeepSeek: "is not a regex"), failing every request routed to
/// them through 9router (ADR-040).
const HEADLESS_DISALLOWED: &str = "Artifact,ArtifactComments,ArtifactData";

const SUPPRESSED_STDERR_PATTERNS: &[&str] = &[
    "[WARN] Fast mode requires the native binary",
    // Runs routed through 9router authenticate with a token on purpose, so
    // the CLI's note that claude.ai connectors are off is expected noise.
    "claude.ai connectors are disabled because",
];

/// The router is versioned independently from the Claude CLI.
fn base_command(claude_code_router: bool) -> String {
    if claude_code_router {
        format!("{} code", crate::versions::command("ccr"))
    } else {
        crate::versions::command("claude")
    }
}

/// Name of the locally-installed Claude Code CLI, resolved on `PATH`.
///
/// Headed sessions default to spawning this binary (see
/// [`ClaudeCodeHeaded::local_binary`]) rather than the pinned npx package in
/// [`base_command`]: the headed TUI is an interactive surface where running the
/// operator's own, normally-updated `claude` install is preferable to a version
/// frozen at build time.
pub const LOCAL_CLAUDE_BINARY: &str = "claude";

fn build_claude_stderr_processor(
    entry_index_provider: EntryIndexProvider,
) -> PlainTextLogProcessor {
    PlainTextLogProcessor::builder()
        .normalized_entry_producer(|content: String| NormalizedEntry {
            timestamp: None,
            entry_type: NormalizedEntryType::ErrorMessage {
                error_type: NormalizedEntryError::Other,
            },
            content: strip_ansi_escapes::strip_str(&content),
            metadata: None,
        })
        .time_gap(Duration::from_secs(2))
        .index_provider(entry_index_provider)
        .transform_lines(Box::new(|lines: &mut Vec<String>| {
            lines.retain(|line| {
                !SUPPRESSED_STDERR_PATTERNS
                    .iter()
                    .any(|pattern| line.contains(pattern))
            });
        }))
        .build()
}

use derivative::Derivative;
use strum_macros::{AsRefStr, EnumString};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema, AsRefStr, EnumString)]
#[serde(rename_all = "lowercase")]
#[strum(serialize_all = "lowercase")]
pub enum ClaudeEffort {
    Low,
    Medium,
    High,
    XHigh,
    Max,
}

#[derive(Derivative, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[derivative(Debug, PartialEq)]
pub struct ClaudeCode {
    #[serde(default)]
    pub append_prompt: AppendPrompt,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claude_code_router: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approvals: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<ClaudeEffort>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dangerously_skip_permissions: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disable_api_key: Option<bool>,
    #[serde(flatten)]
    pub cmd: CmdOverrides,

    #[serde(skip)]
    #[ts(skip)]
    #[derivative(Debug = "ignore", PartialEq = "ignore")]
    approvals_service: Option<Arc<dyn ExecutorApprovalService>>,
}

impl ClaudeCode {
    async fn build_command_builder(&self) -> Result<CommandBuilder, CommandBuildError> {
        // If base_command_override is provided and claude_code_router is also set, log a warning
        if self.cmd.base_command_override.is_some() && self.claude_code_router.is_some() {
            tracing::warn!(
                "base_command_override is set, this will override the claude_code_router setting"
            );
        }

        let mut builder = CommandBuilder::new(
            self.cmd
                .base_command_override
                .clone()
                .unwrap_or_else(|| base_command(self.claude_code_router.unwrap_or(false))),
        )
        .params(["-p"]);

        let plan = self.plan.unwrap_or(false);
        let approvals = self.approvals.unwrap_or(false);
        if plan && approvals {
            tracing::warn!("Both plan and approvals are enabled. Plan will take precedence.");
        }
        if plan || approvals {
            // Start with the selected policy, including before the SDK handshake.
            builder = builder.extend_params(["--permission-prompt-tool=stdio"]);
            builder =
                builder.extend_params([format!("--permission-mode={}", self.permission_mode())]);
            builder = builder.extend_params([format!("--disallowedTools={HEADLESS_DISALLOWED}")]);
        } else {
            builder = builder.extend_params([format!(
                "--disallowedTools=AskUserQuestion,{HEADLESS_DISALLOWED}"
            )]);
        }
        if self.dangerously_skip_permissions.unwrap_or(false)
            && !self.plan.unwrap_or(false)
            && !self.approvals.unwrap_or(false)
        {
            builder = builder.extend_params(["--dangerously-skip-permissions"]);
        }
        if let Some(model) = &self.model {
            builder = builder.extend_params(["--model", model]);
        }
        if let Some(effort) = &self.effort {
            builder = builder.extend_params(["--effort", effort.as_ref()]);
        }
        if let Some(agent) = &self.agent {
            builder = builder.extend_params(["--agent", agent]);
        }
        builder = builder.extend_params([
            "--verbose",
            "--output-format=stream-json",
            "--input-format=stream-json",
            "--include-partial-messages",
            "--replay-user-messages",
        ]);

        apply_overrides(builder, &self.cmd)
    }

    /// Build the command for running Claude in an INTERACTIVE terminal (the TUI)
    /// rather than headless `-p` mode.
    ///
    /// Differences from [`Self::build_command_builder`]:
    /// - no `-p` / `--output-format=stream-json` / `--input-format=stream-json`
    ///   / `--include-partial-messages` / `--replay-user-messages` (those are
    ///   headless-only; the user interacts with the TUI directly);
    /// - no stdio permission-prompt tool (approvals are handled in the TUI);
    /// - the forced session id is bound via `--session-id <uuid>` (or resumed
    ///   via `--resume <uuid>`), so hivekanban can track and later resume it;
    /// - the task prompt is delivered as the positional query argument
    ///   (`claude [flags] "<prompt>"`), which is the only way to seed the
    ///   conversation in interactive mode.
    ///
    /// Returns structured [`CommandParts`]; composing this into a tmux command
    /// string (with escaping + env) is the container's responsibility.
    pub fn build_interactive_command(
        &self,
        session_uuid: &str,
        prompt: &str,
        resume: bool,
    ) -> Result<CommandParts, CommandBuildError> {
        let builder = self.interactive_builder(session_uuid, resume)?;
        // The prompt must be the final positional argument.
        builder.build_follow_up(&[prompt.to_string()])
    }

    /// Build a standalone `claude --resume <uuid>` invocation with NO positional
    /// prompt — used to re-open an existing headed session in a fresh terminal so
    /// the operator can drive it manually. Shares the same interactive flags as
    /// [`Self::build_interactive_command`] but ends with `build_initial()` so no
    /// trailing (empty) positional is emitted — an empty positional would be read
    /// by Claude as a one-shot print query rather than an interactive resume.
    pub fn build_interactive_resume_command(
        &self,
        session_uuid: &str,
    ) -> Result<CommandParts, CommandBuildError> {
        let builder = self.interactive_builder(session_uuid, true)?;
        builder.build_initial()
    }

    /// Shared flag construction for the interactive (headed) Claude commands:
    /// permission mode, model/effort/agent, the session-id/resume binding, and
    /// the user's `cmd` overrides. Callers append (or omit) the positional prompt.
    fn interactive_builder(
        &self,
        session_uuid: &str,
        resume: bool,
    ) -> Result<CommandBuilder, CommandBuildError> {
        let mut builder = CommandBuilder::new(
            self.cmd
                .base_command_override
                .clone()
                .unwrap_or_else(|| base_command(self.claude_code_router.unwrap_or(false))),
        );

        if self.dangerously_skip_permissions.unwrap_or(false)
            && !self.plan.unwrap_or(false)
            && !self.approvals.unwrap_or(false)
        {
            builder = builder.extend_params(["--dangerously-skip-permissions"]);
        } else {
            builder =
                builder.extend_params([format!("--permission-mode={}", self.permission_mode())]);
        }
        if let Some(model) = &self.model {
            builder = builder.extend_params(["--model", model]);
        }
        if let Some(effort) = &self.effort {
            builder = builder.extend_params(["--effort", effort.as_ref()]);
        }
        if let Some(agent) = &self.agent {
            builder = builder.extend_params(["--agent", agent]);
        }

        if resume {
            builder = builder.extend_params(["--resume", session_uuid]);
        } else {
            builder = builder.extend_params(["--session-id", session_uuid]);
        }

        apply_overrides(builder, &self.cmd)
    }

    pub fn permission_mode(&self) -> PermissionMode {
        if self.plan.unwrap_or(false) {
            PermissionMode::Plan
        } else {
            PermissionMode::Default
        }
    }

    pub fn get_hooks(&self, commit_reminder: bool) -> Option<serde_json::Value> {
        let mut hooks = serde_json::Map::new();

        if commit_reminder {
            hooks.insert(
                "Stop".to_string(),
                serde_json::json!([{
                    "hookCallbackIds": [STOP_GIT_CHECK_CALLBACK_ID]
                }]),
            );
        }

        // Add PreToolUse hooks based on plan/approvals settings
        if self.plan.unwrap_or(false) {
            hooks.insert(
                "PreToolUse".to_string(),
                serde_json::json!([
                    {
                        "matcher": "^Bash$",
                        "hookCallbackIds": [BASH_GUARD_CALLBACK_ID],
                    },
                    {
                        "matcher": "^(ExitPlanMode|AskUserQuestion)$",
                        "hookCallbackIds": ["tool_approval"],
                    },
                    {
                        "matcher": "^(?!(Bash|ExitPlanMode|AskUserQuestion)$).*",
                        "hookCallbackIds": ["tool_approval"],
                    }
                ]),
            );
        } else if self.approvals.unwrap_or(false) {
            hooks.insert(
                "PreToolUse".to_string(),
                serde_json::json!([
                    {
                        "matcher": "^Bash$",
                        "hookCallbackIds": [BASH_GUARD_CALLBACK_ID],
                    },
                    {
                        "matcher": "^(?!(Bash|Glob|Grep|NotebookRead|Read|Task|TodoWrite)$).*",
                        "hookCallbackIds": ["tool_approval"],
                    }
                ]),
            );
        } else {
            hooks.insert(
                "PreToolUse".to_string(),
                serde_json::json!([
                    {
                        "matcher": "^Bash$",
                        "hookCallbackIds": [BASH_GUARD_CALLBACK_ID],
                    },
                    {
                        "matcher": "^AskUserQuestion$",
                        "hookCallbackIds": ["tool_approval"],
                    }
                ]),
            );
        }

        Some(serde_json::Value::Object(hooks))
    }

    fn compute_cmd_key(&self) -> String {
        serde_json::to_string(&self.cmd).unwrap_or_default()
    }
}

/// Sentinel model id meaning "don't pass `--model`; use Claude's own default".
/// Chosen non-empty on purpose: the frontend model selector treats falsy ids as
/// "no selection", so an empty string could not be selected or set as default.
pub const DEFAULT_MODEL_ID: &str = "default";

/// Whether a configured model id means "use Claude's default model" (omit
/// `--model`). Covers the explicit sentinel and an empty/blank value.
/// Whether a run already has a model chosen: a per-run override or the
/// profile's own `model` (the "Default" sentinel does not count).
pub fn has_explicit_model(config: &crate::profile::ExecutorConfig) -> bool {
    if config
        .model_id
        .as_deref()
        .is_some_and(|m| !is_default_model(m))
    {
        return true;
    }
    let profile_model = match crate::profile::ExecutorConfigs::get_cached()
        .get_coding_agent_with_fallback(&config.profile_id())
    {
        Some(crate::executors::CodingAgent::ClaudeCode(c)) => c.model,
        Some(crate::executors::CodingAgent::ClaudeCodeHeaded(h)) => h.inner.model,
        _ => None,
    };
    profile_model.is_some_and(|m| !is_default_model(&m))
}

fn is_default_model(model_id: &str) -> bool {
    model_id.trim().is_empty() || model_id == DEFAULT_MODEL_ID
}

fn default_discovered_options() -> crate::executor_discovery::ExecutorDiscoveredOptions {
    use crate::{
        executor_discovery::ExecutorDiscoveredOptions,
        model_selector::{ModelInfo, ModelSelectorConfig, ReasoningOption},
    };

    let effort_options =
        ReasoningOption::from_names(["low", "medium", "high", "xhigh", "max"].map(String::from));

    // `DEFAULT_MODEL_ID` is a sentinel, not a Claude alias: when selected we pass
    // no `--model`, so Claude uses its own current default (the latest model).
    // This keeps the choice future-proof instead of pinning to a versioned alias.
    let supports_effort = |id: &str| -> bool {
        id == DEFAULT_MODEL_ID || id.contains("opus") || id.contains("sonnet")
    };

    ExecutorDiscoveredOptions {
        model_selector: ModelSelectorConfig {
            providers: vec![],
            models: [
                (DEFAULT_MODEL_ID, "Default (latest)"),
                ("opus", "Opus"),
                ("opus[1m]", "Opus (1M context)"),
                ("sonnet", "Sonnet"),
                ("haiku", "Haiku"),
            ]
            .into_iter()
            .map(|(id, name)| ModelInfo {
                id: id.to_string(),
                name: name.to_string(),
                provider_id: None,
                reasoning_options: if supports_effort(id) {
                    effort_options.clone()
                } else {
                    vec![]
                },
            })
            .collect(),
            default_model: Some(DEFAULT_MODEL_ID.to_string()),
            agents: vec![],
            permissions: vec![
                PermissionPolicy::Auto,
                PermissionPolicy::Supervised,
                PermissionPolicy::Plan,
            ],
        },
        slash_commands: ClaudeCode::hardcoded_slash_commands(),
        loading_models: false,
        loading_agents: false,
        loading_slash_commands: false,
        error: None,
    }
}

#[async_trait]
impl StandardCodingAgentExecutor for ClaudeCode {
    fn apply_overrides(&mut self, executor_config: &ExecutorConfig) {
        if let Some(model_id) = &executor_config.model_id {
            // The "Default (latest)" sentinel (or a blank value) means: omit
            // `--model` so Claude picks its own current default model.
            self.model = if is_default_model(model_id) {
                None
            } else {
                Some(model_id.clone())
            };
        }
        if let Some(agent) = &executor_config.agent_id {
            self.agent = Some(agent.clone());
        }
        if let Some(reasoning_id) = &executor_config.reasoning_id {
            self.effort = reasoning_id.parse().ok();
        }
        if let Some(permission_policy) = executor_config.permission_policy.clone() {
            match permission_policy {
                PermissionPolicy::Plan => {
                    self.plan = Some(true);
                    self.approvals = Some(false);
                }
                PermissionPolicy::Supervised => {
                    self.plan = Some(false);
                    self.approvals = Some(true);
                }
                PermissionPolicy::Auto => {
                    self.plan = Some(false);
                    self.approvals = Some(false);
                }
            }
        }
    }

    fn use_approvals(&mut self, approvals: Arc<dyn ExecutorApprovalService>) {
        self.approvals_service = Some(approvals);
    }

    async fn spawn(
        &self,
        current_dir: &Path,
        prompt: &str,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        let command_builder = self.build_command_builder().await?;
        let command_parts = command_builder.build_initial()?;
        self.spawn_internal(current_dir, prompt, command_parts, env)
            .await
    }

    async fn spawn_follow_up(
        &self,
        current_dir: &Path,
        prompt: &str,
        session_id: &str,
        reset_to_message_id: Option<&str>,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        let command_builder = self.build_command_builder().await?;

        let mut args = vec!["--resume".to_string(), session_id.to_string()];
        // Explicitly leave native plan mode. The stdio permission handler
        // still governs every tool according to the approved policy.
        if env.approved_resume && !self.approvals.unwrap_or(false) {
            args.push("--permission-mode=default".to_string());
        }

        // --resume-session-at truncates Claude's conversation history to the specified
        // message and continues from there.
        if let Some(uuid) = reset_to_message_id {
            args.push("--resume-session-at".to_string());
            args.push(uuid.to_string());
        }

        let command_parts = command_builder.build_follow_up(&args)?;
        self.spawn_internal(current_dir, prompt, command_parts, env)
            .await
    }

    fn normalize_logs(
        &self,
        msg_store: Arc<MsgStore>,
        current_dir: &Path,
    ) -> Vec<tokio::task::JoinHandle<()>> {
        let entry_index_provider = EntryIndexProvider::start_from(&msg_store);

        // Process stdout and stderr logs in chronological order
        let h1 = ClaudeLogProcessor::process_logs(
            msg_store.clone(),
            current_dir,
            entry_index_provider,
            HistoryStrategy::Default,
        );

        crate::logs::wrap_normalizer_handles(msg_store, vec![h1])
    }

    async fn discover_options(
        &self,
        workdir: Option<&Path>,
        repo_path: Option<&Path>,
    ) -> Result<futures::stream::BoxStream<'static, json_patch::Patch>, ExecutorError> {
        use crate::{
            executor_discovery::ExecutorConfigCacheKey, executors::utils::executor_options_cache,
        };

        let cache = executor_options_cache();
        let cmd_key = self.compute_cmd_key();
        let base_executor = BaseCodingAgent::ClaudeCode;

        let (target_path, initial_options) = if let Some(wd) = workdir {
            let wd_buf = wd.to_path_buf();
            let target_key =
                ExecutorConfigCacheKey::new(Some(&wd_buf), cmd_key.clone(), base_executor);
            if let Some(cached) = cache.get(&target_key) {
                return Ok(Box::pin(futures::stream::once(async move {
                    patch::executor_discovered_options(cached.as_ref().clone().with_loading(false))
                })));
            }
            let provisional = repo_path
                .and_then(|rp| {
                    let rp_buf = rp.to_path_buf();
                    let repo_key =
                        ExecutorConfigCacheKey::new(Some(&rp_buf), cmd_key.clone(), base_executor);
                    cache.get(&repo_key)
                })
                .or_else(|| {
                    let global_key =
                        ExecutorConfigCacheKey::new(None, cmd_key.clone(), base_executor);
                    cache.get(&global_key)
                });
            (
                Some(wd.to_path_buf()),
                provisional
                    .map(|p| {
                        let mut opts = p.as_ref().clone();
                        opts.loading_models = false;
                        opts.loading_agents = true;
                        opts.loading_slash_commands = true;
                        opts
                    })
                    .unwrap_or_else(|| {
                        let mut opts = default_discovered_options();
                        opts.loading_models = false;
                        opts.loading_agents = true;
                        opts.loading_slash_commands = true;
                        opts
                    }),
            )
        } else if let Some(rp) = repo_path {
            let rp_buf = rp.to_path_buf();
            let target_key =
                ExecutorConfigCacheKey::new(Some(&rp_buf), cmd_key.clone(), base_executor);
            if let Some(cached) = cache.get(&target_key) {
                return Ok(Box::pin(futures::stream::once(async move {
                    patch::executor_discovered_options(cached.as_ref().clone().with_loading(false))
                })));
            }
            let global_key = ExecutorConfigCacheKey::new(None, cmd_key.clone(), base_executor);
            let provisional = cache.get(&global_key);
            (
                Some(rp.to_path_buf()),
                provisional
                    .map(|p| {
                        let mut opts = p.as_ref().clone();
                        opts.loading_models = false;
                        opts.loading_agents = true;
                        opts.loading_slash_commands = true;
                        opts
                    })
                    .unwrap_or_else(|| {
                        let mut opts = default_discovered_options();
                        opts.loading_models = false;
                        opts.loading_agents = true;
                        opts.loading_slash_commands = true;
                        opts
                    }),
            )
        } else {
            let global_key = ExecutorConfigCacheKey::new(None, cmd_key.clone(), base_executor);
            if let Some(cached) = cache.get(&global_key) {
                return Ok(Box::pin(futures::stream::once(async move {
                    patch::executor_discovered_options(cached.as_ref().clone().with_loading(false))
                })));
            }
            let mut opts = default_discovered_options();
            opts.loading_models = false;
            opts.loading_agents = true;
            opts.loading_slash_commands = true;
            (None, opts)
        };

        let initial_patch = patch::executor_discovered_options(initial_options);

        let this = self.clone();
        let cmd_key_for_discovery = cmd_key.clone();

        let discovery_stream = async_stream::stream! {
            let discovery_path = target_path.as_deref().unwrap_or(Path::new(".")).to_path_buf();
            let mut final_options = default_discovered_options();

            match this.discover_agents_and_slash_commands_initial(&discovery_path).await {
                Ok((mut agent_options, slash_commands_initial, plugins)) => {
                    let default_agents = [
                        "Bash",
                        "general-purpose",
                        "statusline-setup",
                        "Explore",
                        "Plan",
                    ];
                    agent_options.retain(|a| !default_agents.contains(&a.id.as_str()));
                    final_options.model_selector.agents = agent_options.clone();
                    yield patch::update_agents(agent_options);
                    yield patch::agents_loaded();

                    let defaults = Self::hardcoded_slash_commands();
                    let slash_commands = crate::extensions::filter_slash_commands(
                        "CLAUDE_CODE",
                        reorder_slash_commands([slash_commands_initial, defaults].concat()),
                    );
                    final_options.slash_commands = slash_commands.clone();
                    yield patch::update_slash_commands(slash_commands);

                    let slash_commands_with_descriptions = Self::fill_slash_command_descriptions(
                        &discovery_path,
                        &plugins,
                        &final_options.slash_commands,
                    ).await;
                    final_options.slash_commands = slash_commands_with_descriptions;
                    yield patch::update_slash_commands(final_options.slash_commands.clone());
                    yield patch::slash_commands_loaded();

                    let cache = executor_options_cache();
                    if let Some(path) = &target_path {
                        let target_cache_key = ExecutorConfigCacheKey::new(
                            Some(path),
                            cmd_key_for_discovery.clone(),
                            BaseCodingAgent::ClaudeCode,
                        );
                        cache.put(target_cache_key, final_options.clone());
                    }
                    let global_cache_key = ExecutorConfigCacheKey::new(
                        None,
                        cmd_key_for_discovery,
                        BaseCodingAgent::ClaudeCode,
                    );
                    cache.put(global_cache_key, final_options);
                }
                Err(e) => {
                    tracing::warn!("Failed to discover Claude Code options: {}", e);
                    yield patch::discovery_error(e.to_string());
                }
            }
        };

        Ok(Box::pin(
            futures::stream::once(async move { initial_patch }).chain(discovery_stream),
        ))
    }

    fn get_preset_options(&self) -> ExecutorConfig {
        use crate::model_selector::*;

        let permission_policy = if self.plan.unwrap_or(false) {
            PermissionPolicy::Plan
        } else if self.dangerously_skip_permissions.unwrap_or(false)
            && !self.approvals.unwrap_or(false)
        {
            PermissionPolicy::Auto
        } else if self.approvals.unwrap_or(false) {
            PermissionPolicy::Supervised
        } else {
            PermissionPolicy::Auto
        };

        ExecutorConfig {
            executor: BaseCodingAgent::ClaudeCode,
            variant: None,
            model_id: self.model.clone().or_else(|| {
                default_discovered_options()
                    .model_selector
                    .default_model
                    .clone()
            }),
            agent_id: None,
            reasoning_id: self.effort.as_ref().map(|e| e.as_ref().to_owned()),
            permission_policy: Some(permission_policy),
        }
    }

    // MCP configuration methods

    fn default_mcp_config_path(&self) -> Option<std::path::PathBuf> {
        dirs::home_dir().map(|home| home.join(".claude.json"))
    }

    fn get_availability_info(&self) -> AvailabilityInfo {
        let auth_file_path = dirs::home_dir().map(|home| home.join(".claude.json"));

        if let Some(path) = auth_file_path
            && let Some(timestamp) = std::fs::metadata(&path)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
        {
            return AvailabilityInfo::LoginDetected {
                last_auth_timestamp: timestamp,
            };
        }
        AvailabilityInfo::NotFound
    }
}

/// Claude Code in **headed** mode: rather than the headless `-p` stream-json
/// protocol, the agent runs in a real terminal (its interactive TUI) inside a
/// detached tmux session, and hivekanban mirrors the session transcript
/// read-only into the normalized-log timeline. It does NOT interact with the
/// agent — it only spawns it, attaches a terminal emulator as a viewer, and
/// tracks/resumes the session.
///
/// This is a thin wrapper around [`ClaudeCode`]: it shares the same config and
/// log normalization. The container recognizes this executor type and launches
/// it via the detached tmux path instead of [`Self::spawn`] (which is never
/// called for headed executions).
/// CLI flag (in `=value` form) that loads the Sombrax Telegram development
/// channel into a headed Claude session. The `=` form is deliberate: the
/// underlying `--dangerously-load-development-channels` flag is *variadic*, so
/// the space-separated form would swallow the trailing positional prompt. See
/// [`ClaudeCodeHeaded::telegram_channel`].
pub const TELEGRAM_CHANNEL_FLAG: &str =
    "--dangerously-load-development-channels=plugin:sombrax-telegram@sombrax-plugins";

/// Reporting directive appended to a headed session's *initial* seed prompt when
/// the Telegram channel option is enabled. `{branch}` is substituted with the
/// workspace branch (the same value passed to `TELEGRAM_TOPIC`), so the agent
/// reports into the channel named after its branch. The leading blank lines keep
/// the directive visually separated from the task prompt it is appended to.
const TELEGRAM_REPORT_INSTRUCTION_TEMPLATE: &str = "\n\n---\nReport your progress to BOTH your console/transcript output AND your Telegram channel \"{branch}\" (the channel named after this workspace branch). Post a brief update when you start, at meaningful milestones, and when you finish.";

/// Build the seed prompt for a headed Claude session.
///
/// When the Telegram channel option is enabled **and** this is the initial launch
/// (`!resume`), append [`TELEGRAM_REPORT_INSTRUCTION_TEMPLATE`] (with `branch`
/// substituted) telling the agent to report progress to both its console and its
/// per-branch Telegram channel. In every other case — option off, a resumed
/// follow-up, etc. — the prompt is returned **byte-identical**.
///
/// The helper owns the full `telegram_channel && !resume` gate so the call site
/// stays trivial and one unit test proves the composed behavior end-to-end. It
/// builds a fresh, temporary [`AppendPrompt`] purely to reuse `combine_prompt`;
/// it deliberately does **not** apply the user-configured `claude.append_prompt`
/// (interactive headed commands already ignore that field).
pub fn build_headed_seed_prompt(
    prompt: &str,
    telegram_channel: bool,
    resume: bool,
    branch: &str,
) -> String {
    // Only the *initial* launch (`!resume`) with the option on gets the
    // instruction; every other case returns the prompt byte-identical.
    if telegram_channel && !resume {
        let instruction = TELEGRAM_REPORT_INSTRUCTION_TEMPLATE.replace("{branch}", branch);
        AppendPrompt(Some(instruction)).combine_prompt(prompt)
    } else {
        prompt.to_string()
    }
}

#[derive(Derivative, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[derivative(Debug, PartialEq)]
pub struct ClaudeCodeHeaded {
    #[serde(flatten)]
    #[ts(flatten)]
    #[schemars(flatten)]
    pub inner: ClaudeCode,

    /// Load the Sombrax Telegram channel into the headed session. When enabled,
    /// hivekanban appends [`TELEGRAM_CHANNEL_FLAG`] to the interactive command
    /// and auto-confirms the startup prompts (folder-trust + the dev-channel
    /// warning) by pressing Enter in the tmux session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(
        title = "Load Telegram channel",
        description = "Load the Sombrax Telegram channel and auto-confirm the startup prompts"
    )]
    pub telegram_channel: Option<bool>,

    /// Spawn the locally-installed `claude` binary (resolved on `PATH`) instead
    /// of the pinned npx package used by the headless path. Defaults to **on**:
    /// the headed TUI is interactive, so the operator's own — normally more
    /// up-to-date — install is preferable to a version frozen at build time.
    /// An explicit `base_command_override` or `claude_code_router` take
    /// precedence (see the container's interactive launch path). Disable to fall
    /// back to the pinned npx package.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(
        title = "Use local Claude binary",
        description = "Spawn the locally-installed `claude` binary (kept up to date) instead of the pinned npx package"
    )]
    pub local_binary: Option<bool>,

    /// Open a terminal-emulator window attached to the session when a headed run
    /// starts. When disabled, the agent still runs in a detached tmux session
    /// (attach later with `tmux attach -t vk-<id>`) but no window is opened.
    ///
    /// A non-`Option` `bool` with a serde default of `true` on purpose: schemars
    /// emits that default into the generated schema (`"default": true`), which is
    /// what makes the RJSF checkbox render *checked* by default. An `Option<bool>`
    /// would leave the box unchecked-but-on (the `local_binary` wart above).
    #[serde(default = "default_open_terminal")]
    #[schemars(
        title = "Open terminal window",
        description = "Open a terminal window attached to the session on start. When off, the agent runs in a background tmux session you can attach to later."
    )]
    pub open_terminal: bool,
}

/// ADR-033: a headless Claude Code run acting as the HiveKanban captain. The
/// container sets these; the executor turns them into `--agents` (the
/// captain's definition) and `--mcp-config` (HiveKanban's MCP endpoint), and
/// strips them from the child's environment.
pub const CAPTAIN_AGENTS_ENV: &str = "HIVEKANBAN_CLAUDE_CAPTAIN_AGENTS";
pub const CAPTAIN_MCP_CONFIG_ENV: &str = "HIVEKANBAN_CLAUDE_CAPTAIN_MCP_CONFIG";

/// Tools a captain may use without asking: HiveKanban's MCP tools,
/// read-only codebase tools, web search/fetch tools, and lightweight
/// planning/skill helpers. Mutating file tools and shell execution remain
/// disabled in explicit Captain planning mode only.
pub const CAPTAIN_ALLOWED_TOOLS: &str =
    "Read,Glob,Grep,NotebookRead,WebFetch,WebSearch,TodoWrite,Skill,ToolSearch";
pub const CAPTAIN_DISALLOWED_TOOLS: &str = "Bash,Edit,Write,MultiEdit,NotebookEdit";

fn should_request_prediction(args: &[String], prompt: &str, managed: bool) -> bool {
    // Only the standard, current Claude CLI supports this flag reliably.
    (managed
        || args.iter().any(|arg| {
            arg == "@anthropic-ai/claude-code@latest"
                || arg
                    == &format!(
                        "@anthropic-ai/claude-code@{}",
                        crate::versions::CLAUDE_BASELINE
                    )
        }))
        && !args
            .iter()
            .any(|arg| arg.starts_with("--prompt-suggestions"))
        && ![
            "auto-tick",
            "scheduled-wakeup",
            "git-confirmation",
            "startup",
        ]
        .iter()
        .any(|tag| prompt.contains(&format!(":{tag} -->")))
}

/// Extra flags for a captain run. Headless runs take the prompt on stdin, so
/// nothing positional can be swallowed. The captain's `--mcp-config` is
/// added by [`crate::extensions::claude_args`], which folds it into a strict
/// MCP config when the owner switched servers off.
fn captain_args(env: &ExecutionEnv) -> Vec<String> {
    let mut args = Vec::new();
    if let Some(agents) = env.vars.get(CAPTAIN_AGENTS_ENV) {
        args.push("--agents".to_string());
        args.push(agents.clone());
    }
    if env.vars.contains_key(CAPTAIN_MCP_CONFIG_ENV) || env.captain_read_only {
        let mut allowed = vec![CAPTAIN_ALLOWED_TOOLS.to_string()];
        if env.vars.contains_key(CAPTAIN_MCP_CONFIG_ENV) {
            for tool in crate::permissions::CAPTAIN_READ.iter().chain(
                crate::permissions::CAPTAIN_FLOW
                    .iter()
                    .filter(|_| !env.captain_read_only),
            ) {
                allowed.push(format!("mcp__hivekanban__{tool}"));
            }
        }
        args.push(format!("--allowedTools={}", allowed.join(",")));
        if env.captain_read_only {
            args.push(format!("--disallowedTools={CAPTAIN_DISALLOWED_TOOLS}"));
        }
    }
    args
}

/// Default for [`ClaudeCodeHeaded::open_terminal`]: headed runs open a terminal
/// window unless the operator opts out.
fn default_open_terminal() -> bool {
    true
}

impl ClaudeCodeHeaded {
    /// Whether the Telegram channel option is enabled for this headed session.
    pub fn telegram_channel_enabled(&self) -> bool {
        self.telegram_channel.unwrap_or(false)
    }

    /// Whether to spawn the locally-installed `claude` binary for this headed
    /// session. Defaults to `true` when unset.
    pub fn local_binary_enabled(&self) -> bool {
        self.local_binary.unwrap_or(true)
    }

    /// Whether to open a terminal window on headed start. Defaults to `true`.
    pub fn open_terminal_enabled(&self) -> bool {
        self.open_terminal
    }
}

/// Build the `--settings` JSON that wires a `PreToolUse` **command** hook into a
/// headed session, routing tool approvals through `hook_command` (e.g. a `curl`
/// to hivekanban's headed-approval endpoint).
///
/// The matcher mirrors the corresponding headless [`ClaudeCode::get_hooks`] mode:
/// - **plan** (`plan == true`): only `ExitPlanMode`/`AskUserQuestion` are gated —
///   everything else auto-runs (and `--permission-mode=plan` already blocks
///   mutations), so the operator answers plan questions / plan approval through
///   hivekanban instead of the in-TUI prompt.
/// - **approvals** (Supervised, `approvals == true && !plan`): the deny-list gates
///   everything except safe read-only tools, matching the headless "approvals" set.
/// - **auto** (`!approvals && !plan`): only `AskUserQuestion` is gated so
///   questionnaires still surface in hivekanban instead of stalling in tmux.
///
/// Returned as a value; the caller serializes it and passes it as the single
/// argument to `--settings`.
pub fn headed_approval_settings(
    hook_command: &str,
    approvals: bool,
    plan: bool,
) -> serde_json::Value {
    let matcher = if plan {
        "^(ExitPlanMode|AskUserQuestion)$"
    } else if approvals {
        "^(?!(Glob|Grep|NotebookRead|Read|Task|TodoWrite)$).*"
    } else {
        "^AskUserQuestion$"
    };
    // Pin the hook's own timeout to the approval-store deadline so Claude waits
    // exactly as long as the parked request can live (the operator may take a
    // while to answer). Without this, Claude's default 600s hook timeout would
    // fire first, drop to the in-TUI prompt, and leave a stale pending entry.
    serde_json::json!({
        "hooks": {
            "PreToolUse": [{
                "matcher": matcher,
                "hooks": [{
                    "type": "command",
                    "command": hook_command,
                    "timeout": workspace_utils::approvals::APPROVAL_TIMEOUT_SECONDS,
                }]
            }]
        }
    })
}

#[async_trait]
impl StandardCodingAgentExecutor for ClaudeCodeHeaded {
    fn apply_overrides(&mut self, executor_config: &ExecutorConfig) {
        self.inner.apply_overrides(executor_config);
    }

    fn use_approvals(&mut self, approvals: Arc<dyn ExecutorApprovalService>) {
        self.inner.use_approvals(approvals);
    }

    async fn spawn(
        &self,
        current_dir: &Path,
        prompt: &str,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        // Headed executions are launched via the container's detached tmux path;
        // this is only reached if that interception is bypassed, in which case
        // we fall back to the headless behaviour rather than failing.
        self.inner.spawn(current_dir, prompt, env).await
    }

    async fn spawn_follow_up(
        &self,
        current_dir: &Path,
        prompt: &str,
        session_id: &str,
        reset_to_message_id: Option<&str>,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        self.inner
            .spawn_follow_up(current_dir, prompt, session_id, reset_to_message_id, env)
            .await
    }

    fn normalize_logs(
        &self,
        msg_store: Arc<MsgStore>,
        current_dir: &Path,
    ) -> Vec<tokio::task::JoinHandle<()>> {
        // Identical to headless: the transcript lines we mirror as stdout
        // deserialize into the same ClaudeJson the processor already handles.
        self.inner.normalize_logs(msg_store, current_dir)
    }

    async fn discover_options(
        &self,
        workdir: Option<&Path>,
        repo_path: Option<&Path>,
    ) -> Result<futures::stream::BoxStream<'static, json_patch::Patch>, ExecutorError> {
        self.inner.discover_options(workdir, repo_path).await
    }

    fn get_preset_options(&self) -> ExecutorConfig {
        let mut cfg = self.inner.get_preset_options();
        cfg.executor = BaseCodingAgent::ClaudeCodeHeaded;
        cfg
    }

    fn default_mcp_config_path(&self) -> Option<std::path::PathBuf> {
        self.inner.default_mcp_config_path()
    }

    fn get_availability_info(&self) -> AvailabilityInfo {
        self.inner.get_availability_info()
    }
}

impl ClaudeCode {
    async fn spawn_internal(
        &self,
        current_dir: &Path,
        prompt: &str,
        command_parts: CommandParts,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        let (program_path, mut args) = command_parts.into_resolved().await?;
        if env.planning_crew
            && args.iter().any(|a| {
                [
                    "--mcp-config",
                    "--allowedTools",
                    "--allowed-tools",
                    "--dangerously-skip-permissions",
                    "--settings",
                    "--plugin-dir",
                ]
                .iter()
                .any(|flag| a.starts_with(flag))
            })
        {
            return Err(ExecutorError::Io(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "Conflicting Claude Plan override",
            )));
        }
        let mut captain = captain_args(env);
        if self.approvals.unwrap_or(false) || self.plan.unwrap_or(false) {
            captain.retain(|arg| !arg.starts_with("--allowedTools="));
        }
        let request_prediction = env.native_prompt_suggestions
            && !env.planning_crew
            && !env.captain_read_only
            && !self.plan.unwrap_or(false)
            && should_request_prediction(
                &args,
                prompt,
                program_path.starts_with(crate::versions::root().join("claude")),
            );
        if request_prediction {
            args.extend(["--prompt-suggestions".into(), "true".into()]);
        }
        args.retain(|a| !a.starts_with("--dangerously-skip-permissions"));
        if !self.plan.unwrap_or(false) && !self.approvals.unwrap_or(false) {
            args.push("--permission-prompt-tool=stdio".into());
        }
        args.extend(captain);
        if env.vars.contains_key("HIVEKANBAN_MANAGED_STAGE") {
            args.extend([
                "--tools=Read,Glob,Grep".into(),
                "--strict-mcp-config".into(),
                "--disable-slash-commands".into(),
            ]);
        }
        // The owner's per-CLI choices for headless runs (skills, MCP, hooks,
        // budget); see ADR-038.
        let mut prefs = crate::extensions::ExtensionPrefs::load().for_cli("CLAUDE_CODE");
        if env.planning_crew {
            // Per-server filtering otherwise reconstructs user and project MCP configs.
            prefs.disabled_mcp.clear();
            prefs.disable_hooks = true;
        }
        let main_model = args
            .iter()
            .position(|a| a == "--model")
            .and_then(|i| args.get(i + 1))
            .cloned();
        let model_overrides =
            crate::extensions::gateway_model_overrides(main_model.as_deref(), &env.vars);
        let mcp_config = if env.planning_crew {
            Some(crate::mcp_registry::claude_config(&env.mcp_servers, None))
        } else if env.mcp_servers.is_empty() {
            env.vars.get(CAPTAIN_MCP_CONFIG_ENV).cloned()
        } else {
            Some(crate::mcp_registry::claude_config(
                &env.mcp_servers,
                env.vars.get(CAPTAIN_MCP_CONFIG_ENV).map(String::as_str),
            ))
        };
        args.extend(crate::extensions::claude_args(
            &prefs,
            current_dir,
            mcp_config.as_deref(),
            &model_overrides,
        ));
        if !env.planning_crew {
            args.extend(crate::plugins::claude_tool_policy_args(
                &workspace_utils::assets::asset_dir(),
                &env.mcp_servers,
            ));
        }
        for dir in &env.skill_dirs {
            args.push(format!("--add-dir={}", dir.display()));
        }
        for dir in &env.additional_dirs {
            if !env.skill_dirs.contains(dir) {
                args.push(format!("--add-dir={}", dir.display()));
            }
        }
        if env.planning_crew {
            args.retain(|arg| {
                !arg.starts_with("--permission-mode=") && arg != "--dangerously-skip-permissions"
            });
            args.push("--permission-mode=plan".into());
            args.push("--strict-mcp-config".into());
            args.push("--disallowedTools=NotebookEdit,Edit,Write,MultiEdit,Bash,Agent,Task".into());
            let allowed = crate::plan_mcp::claude_grants(&env.mcp_servers);
            if !allowed.is_empty() {
                args.push(format!("--allowedTools={}", allowed.join(",")));
            }
        }
        let combined_prompt = self.append_prompt.combine_prompt(prompt);

        let mut command = Command::new(program_path);
        command
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .current_dir(current_dir)
            .env("NPM_CONFIG_LOGLEVEL", "error")
            .args(&args);

        env.clone()
            .with_profile(&self.cmd)
            .apply_to_command(&mut command);
        command.env_remove(CAPTAIN_AGENTS_ENV);
        command.env_remove(CAPTAIN_MCP_CONFIG_ENV);

        // Remove ANTHROPIC_API_KEY if disable_api_key is enabled
        if self.disable_api_key.unwrap_or(false) {
            command.env_remove("ANTHROPIC_API_KEY");
            tracing::info!("ANTHROPIC_API_KEY removed from environment");
        }

        let mut child = command.group_spawn_no_window()?;
        let child_stdout = child.inner().stdout.take().ok_or_else(|| {
            ExecutorError::Io(std::io::Error::other("Claude Code missing stdout"))
        })?;
        let child_stdin =
            child.inner().stdin.take().ok_or_else(|| {
                ExecutorError::Io(std::io::Error::other("Claude Code missing stdin"))
            })?;

        let new_stdout = create_stdout_pipe_writer(&mut child)?;
        let permission_mode = self.permission_mode();
        let mut hooks = self.get_hooks(env.commit_reminder);
        if !self.plan.unwrap_or(false)
            && !self.approvals.unwrap_or(false)
            && let Some(pre) = hooks.as_mut().and_then(|h| h["PreToolUse"].as_array_mut())
        {
            pre.push(serde_json::json!({"matcher":"^mcp__","hookCallbackIds":["tool_approval"]}));
        }
        if let Some(policy) = self
            .approvals_service
            .as_ref()
            .and_then(|s| s.crew_policy())
            && let Some(hooks) = hooks.as_mut()
        {
            if (policy.sensitive || !policy.protected.is_empty())
                && let Some(pre) = hooks["PreToolUse"].as_array_mut()
            {
                pre.insert(0,serde_json::json!({"matcher":"^(Read|Write|Edit|MultiEdit|NotebookEdit)$","hookCallbackIds":["crew_path"]}));
            }
            if policy.format || policy.lint {
                hooks["PostToolUse"] = serde_json::json!([{"matcher":"^(Write|Edit|MultiEdit)$","hookCallbackIds":["crew_format"]}]);
            }
        }

        // Create cancellation token for graceful shutdown
        let cancel = CancellationToken::new();
        let (exit_signal_tx, exit_signal_rx) = tokio::sync::oneshot::channel();
        let plan_mode = self.plan.unwrap_or(false) || env.planning_crew || env.captain_read_only;
        let bash_requires_approval = !plan_mode && self.approvals.unwrap_or(false);
        let artifacts_dir = env
            .get("HIVEKANBAN_ARTIFACTS_DIR")
            .map(std::path::PathBuf::from);

        // Spawn task to handle the SDK client with control protocol
        let delivery = crate::image_activity::Delivery::from_env(
            env,
            crate::image_activity::Transport::ClaudeStdin,
        );
        let prompt_clone = crate::agent_input::AgentInput {
            text: combined_prompt,
            images: env.images.clone(),
        };
        let approvals_clone = self.approvals_service.clone();
        let repo_context = env.repo_context.clone();
        let commit_reminder_prompt = env.commit_reminder_prompt.clone();
        let cancel_for_task = cancel.clone();
        let (steer_handle, mut raw_steer_rx) = ExecutorSteerHandle::channel();
        let plan_reads = env
            .planning_crew
            .then(|| crate::plan_mcp::claude_grants(&env.mcp_servers));
        let (peer_steer_tx, peer_steer_rx) = tokio::sync::mpsc::channel(16);
        tokio::spawn(async move {
            let log_writer = LogWriter::new(new_stdout);
            let client = ClaudeAgentClient::new(
                log_writer.clone(),
                approvals_clone,
                bash_requires_approval,
                plan_mode,
                artifacts_dir,
                repo_context,
                commit_reminder_prompt,
                cancel_for_task.clone(),
            );
            if let Some(reads) = plan_reads {
                client.bind_read_only_crew(reads);
            }
            let protocol_peer = ProtocolPeer::spawn(
                child_stdin,
                child_stdout,
                client.clone(),
                cancel_for_task,
                Some(exit_signal_tx),
                Some(peer_steer_rx),
                request_prediction,
            );

            // Initialize control protocol
            if let Err(e) = protocol_peer.initialize(hooks).await {
                tracing::error!("Failed to initialize control protocol: {e}");
                let _ = log_writer
                    .log_raw(&format!("Error: Failed to initialize - {e}"))
                    .await;
                return;
            }

            if let Err(e) = protocol_peer.set_permission_mode(permission_mode).await {
                tracing::warn!("Failed to set permission mode to {permission_mode}: {e}");
            }

            // Send user message

            let result = protocol_peer.send_user_message_checked(prompt_clone).await;
            if let Some(line) = delivery.line(result.is_ok()) {
                let _ = log_writer.log_raw(&line).await;
            }
            if let Err(e) = result {
                tracing::error!("Failed to send prompt: {e}");
                let _ = log_writer
                    .log_raw(&format!("Error: Failed to send prompt - {e}"))
                    .await;
                return;
            }

            // Forward live mid-turn steer commands only after initialization and initial prompt.
            while let Some(cmd) = raw_steer_rx.recv().await {
                if peer_steer_tx.send(cmd).await.is_err() {
                    break;
                }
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HistoryStrategy {
    // Claude-code format
    Default,
    // Amp threads format which includes logs from previous executions
    AmpResume,
}

/// Default context window for models (used until we get actual value from result)
const DEFAULT_CLAUDE_CONTEXT_WINDOW: u32 = 200_000;

struct ToolProgressState {
    entry_index: usize,
    tool_name: String,
    elapsed_seconds: Option<u64>,
}

/// Handles log processing and interpretation for Claude executor
pub struct ClaudeLogProcessor {
    model_name: Option<String>,
    // Map tool_use_id -> structured info for follow-up ToolResult replacement
    tool_map: HashMap<String, ClaudeToolCallInfo>,
    // Map parent task tool_use_id -> recorded child steps
    subagent_steps: HashMap<String, Vec<crate::logs::SubagentStep>>,
    // Map child tool_use_id -> parent task tool_use_id
    subagent_child_to_parent: HashMap<String, String>,
    // Track task tool_use_ids that already received a completion result/notification
    completed_task_ids: std::collections::HashSet<String>,
    // Map tool_use_id -> in-place progress entry for long-running tool heartbeats
    tool_progress_entries: HashMap<String, ToolProgressState>,
    // Strategy controlling how to handle history and user messages
    strategy: HistoryStrategy,
    streaming_messages: HashMap<String, StreamingMessageState>,
    streaming_message_id: Option<String>,
    last_assistant_message: Option<String>,
    // Main model name (excluding subagents). Only used internally for context window tracking.
    main_model_name: Option<String>,
    main_model_context_window: u32,
    context_tokens_used: u32,
    session_input_tokens: u32,
    session_output_tokens: u32,
    session_cache_read_tokens: u32,
    session_cache_creation_tokens: u32,
    // Accumulated Claude v2.1+ TaskCreate / TaskUpdate checklist state
    todo_tasks: std::collections::BTreeMap<usize, TodoItem>,
    todo_task_active_forms: std::collections::BTreeMap<usize, String>,
    next_todo_task_id: usize,
    heartbeat: crate::logs::utils::HeartbeatTracker,
    last_plan_file_path: Option<String>,
    last_plan_markdown: Option<String>,
}

impl ClaudeLogProcessor {
    fn finalize_tool_progress(
        tool_progress_entries: &mut HashMap<String, ToolProgressState>,
        tool_use_id: &str,
        is_failed: bool,
        patches: &mut Vec<json_patch::Patch>,
    ) {
        if let Some(state) = tool_progress_entries.remove(tool_use_id) {
            let verb = if is_failed { "failed" } else { "completed" };
            let content = match state.elapsed_seconds {
                Some(secs) => format!("{} {verb} ({secs}s)", state.tool_name),
                None => format!("{} {verb}", state.tool_name),
            };
            patches.push(ConversationPatch::replace(
                state.entry_index,
                NormalizedEntry {
                    timestamp: None,
                    entry_type: NormalizedEntryType::SystemMessage,
                    content,
                    metadata: None,
                },
            ));
        }
    }

    fn build_subagent_step(
        id: &str,
        tool_data: &ClaudeToolData,
        worktree_path: &str,
    ) -> crate::logs::SubagentStep {
        let rel = |p: &str| make_path_relative(p, worktree_path);
        match tool_data {
            ClaudeToolData::Read { file_path } => crate::logs::SubagentStep {
                id: id.to_string(),
                kind: "read".to_string(),
                label: "Đọc tệp".to_string(),
                target: Some(rel(file_path)),
                status: Some("running".to_string()),
            },
            ClaudeToolData::Edit { file_path, .. }
            | ClaudeToolData::MultiEdit { file_path, .. }
            | ClaudeToolData::Write { file_path, .. } => crate::logs::SubagentStep {
                id: id.to_string(),
                kind: "edit".to_string(),
                label: "Sửa tệp".to_string(),
                target: Some(rel(file_path)),
                status: Some("running".to_string()),
            },
            ClaudeToolData::Bash { command, .. } => crate::logs::SubagentStep {
                id: id.to_string(),
                kind: "command".to_string(),
                label: "Chạy lệnh".to_string(),
                target: Some(command.clone()),
                status: Some("running".to_string()),
            },
            ClaudeToolData::Grep { pattern, .. } | ClaudeToolData::Glob { pattern, .. } => {
                crate::logs::SubagentStep {
                    id: id.to_string(),
                    kind: "search".to_string(),
                    label: "Tìm kiếm".to_string(),
                    target: Some(pattern.clone()),
                    status: Some("running".to_string()),
                }
            }
            ClaudeToolData::WebFetch { url, .. } => crate::logs::SubagentStep {
                id: id.to_string(),
                kind: "web".to_string(),
                label: "Web".to_string(),
                target: Some(url.clone()),
                status: Some("running".to_string()),
            },
            ClaudeToolData::WebSearch { query, .. } => crate::logs::SubagentStep {
                id: id.to_string(),
                kind: "web".to_string(),
                label: "Tìm web".to_string(),
                target: Some(query.clone()),
                status: Some("running".to_string()),
            },
            _ => crate::logs::SubagentStep {
                id: id.to_string(),
                kind: "tool".to_string(),
                label: tool_data.get_name().to_string(),
                target: None,
                status: Some("running".to_string()),
            },
        }
    }

    fn emit_subagent_steps_update(&self, parent_id: &str, patches: &mut Vec<json_patch::Patch>) {
        if self.completed_task_ids.contains(parent_id) {
            return;
        }
        if let Some(parent_info) = self.tool_map.get(parent_id)
            && matches!(parent_info.tool_data, ClaudeToolData::Task { .. })
        {
            let subagent_type =
                if let ClaudeToolData::Task { subagent_type, .. } = &parent_info.tool_data {
                    subagent_type.clone()
                } else {
                    None
                };
            let entry = Self::tool_use_entry(
                parent_info.tool_name.clone(),
                ActionType::TaskCreate {
                    description: parent_info.content.clone(),
                    subagent_type,
                    result: None,
                    steps: self.subagent_steps.get(parent_id).cloned(),
                },
                ToolStatus::Created,
                parent_info.content.clone(),
            );
            patches.push(ConversationPatch::replace(parent_info.entry_index, entry));
        }
    }

    /// Status values Claude Code emits around each request; not worth a chat row.
    fn is_transient_status(status: &str) -> bool {
        matches!(status, "requesting" | "thinking" | "responding")
    }

    /// System event subtypes that are bookkeeping, not something to show.
    fn is_silent_system_subtype(subtype: &str) -> bool {
        matches!(
            subtype,
            "thinking_tokens"
                | "notification"
                | "hook_started"
                | "hook_response"
                | "api_retry"
                | "task_updated"
                | "background_tasks_changed"
        )
    }

    #[cfg(test)]
    fn new() -> Self {
        Self::new_with_strategy(HistoryStrategy::Default)
    }

    fn new_with_strategy(strategy: HistoryStrategy) -> Self {
        Self {
            model_name: None,
            main_model_name: None,
            tool_map: HashMap::new(),
            subagent_steps: HashMap::new(),
            subagent_child_to_parent: HashMap::new(),
            completed_task_ids: std::collections::HashSet::new(),
            tool_progress_entries: HashMap::new(),
            strategy,
            streaming_messages: HashMap::new(),
            streaming_message_id: None,
            last_assistant_message: None,
            main_model_context_window: DEFAULT_CLAUDE_CONTEXT_WINDOW,
            context_tokens_used: 0,
            session_input_tokens: 0,
            session_output_tokens: 0,
            session_cache_read_tokens: 0,
            session_cache_creation_tokens: 0,
            todo_tasks: std::collections::BTreeMap::new(),
            todo_task_active_forms: std::collections::BTreeMap::new(),
            next_todo_task_id: 1,
            heartbeat: crate::logs::utils::HeartbeatTracker::default(),
            last_plan_file_path: None,
            last_plan_markdown: None,
        }
    }

    fn is_tracked_plan_path(raw_path: &str) -> bool {
        let normalized = raw_path.trim().replace('\\', "/");
        crate::logs::is_claude_plans_markdown_path(&normalized)
            || normalized.ends_with("/plan.md")
            || normalized == "plan.md"
    }

    fn enrich_tool_data_for_plan(&mut self, tool_data: &ClaudeToolData) -> ClaudeToolData {
        match tool_data {
            ClaudeToolData::Write { file_path, content }
                if Self::is_tracked_plan_path(file_path) =>
            {
                self.last_plan_file_path = Some(file_path.clone());
                if !content.trim().is_empty() {
                    self.last_plan_markdown = Some(content.clone());
                }
                tool_data.clone()
            }
            ClaudeToolData::Edit { file_path, .. }
            | ClaudeToolData::MultiEdit { file_path, .. }
                if Self::is_tracked_plan_path(file_path) =>
            {
                self.last_plan_file_path = Some(file_path.clone());
                if let Ok(contents) = std::fs::read_to_string(file_path)
                    && !contents.trim().is_empty()
                {
                    self.last_plan_markdown = Some(contents);
                }
                tool_data.clone()
            }
            ClaudeToolData::ExitPlanMode { plan } if plan.trim().is_empty() => {
                let resolved = self
                    .last_plan_file_path
                    .as_deref()
                    .and_then(|p| std::fs::read_to_string(p).ok())
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| {
                        self.last_plan_markdown
                            .clone()
                            .filter(|s| !s.trim().is_empty())
                    })
                    .or_else(|| {
                        crate::logs::read_recent_claude_plan_file(std::time::Duration::from_secs(
                            1800,
                        ))
                        .map(|(_, c)| c)
                    });
                if let Some(resolved_plan) = resolved {
                    ClaudeToolData::ExitPlanMode {
                        plan: resolved_plan,
                    }
                } else {
                    tool_data.clone()
                }
            }
            _ => tool_data.clone(),
        }
    }

    /// Process raw logs and convert them to normalized entries with patches
    pub fn process_logs(
        msg_store: Arc<MsgStore>,
        current_dir: &Path,
        entry_index_provider: EntryIndexProvider,
        strategy: HistoryStrategy,
    ) -> tokio::task::JoinHandle<()> {
        let current_dir_clone = current_dir.to_owned();
        tokio::spawn(async move {
            let mut stream = msg_store.history_plus_stream();
            let mut buffer = String::new();
            let worktree_path = current_dir_clone.to_string_lossy().to_string();
            let mut session_id_extracted = false;
            let mut processor = Self::new_with_strategy(strategy);
            let mut stderr_processor = matches!(strategy, HistoryStrategy::Default)
                .then(|| build_claude_stderr_processor(entry_index_provider.clone()));
            // Track pending assistant UUID - only committed when we see a Result message
            let mut pending_assistant_uuid: Option<String> = None;

            while let Some(Ok(msg)) = stream.next().await {
                let chunk = match msg {
                    LogMsg::Stdout(x) => x,
                    LogMsg::Stderr(err_chunk) => {
                        if let Some(sp) = stderr_processor.as_mut() {
                            for patch in sp.process(err_chunk) {
                                msg_store.push_patch(patch);
                            }
                        }
                        continue;
                    }
                    LogMsg::JsonPatch(_)
                    | LogMsg::SessionId(_)
                    | LogMsg::MessageId(_)
                    | LogMsg::Ready => continue,
                    LogMsg::Finished => break,
                };

                buffer.push_str(&chunk);

                // Process complete JSON lines
                for line in buffer
                    .split_inclusive('\n')
                    .filter(|l| l.ends_with('\n'))
                    .map(str::to_owned)
                    .collect::<Vec<_>>()
                {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }

                    // Filter out claude-code-router service messages
                    if trimmed.starts_with("Service not running, starting service")
                        || trimmed
                            .contains("claude code router service has been successfully stopped")
                    {
                        continue;
                    }

                    // Amp and interactive transcripts bypass the headless log writer.
                    let safe_line = crate::agent_input::redact_images(trimmed);
                    let trimmed = safe_line.as_ref();
                    match serde_json::from_str::<ClaudeJson>(trimmed) {
                        Ok(claude_json) => {
                            if !session_id_extracted
                                && let Some(session_id) = Self::extract_session_id(&claude_json)
                            {
                                msg_store.push_session_id(session_id);
                                session_id_extracted = true;
                            }

                            // Track message UUIDs for --resume-session-at:
                            // - User messages: always valid, push immediately and clear pending
                            // - Assistant messages: may have incomplete tool calls, store as pending
                            // - Result messages: confirms assistant turn is complete, commit pending
                            match &claude_json {
                                ClaudeJson::User { uuid, .. } => {
                                    pending_assistant_uuid = None;
                                    if let Some(uuid) = uuid {
                                        msg_store.push_message_id(uuid.clone());
                                    }
                                }
                                ClaudeJson::Assistant { uuid, .. } => {
                                    pending_assistant_uuid = uuid.clone();
                                }
                                ClaudeJson::Result { .. } => {
                                    if let Some(uuid) = pending_assistant_uuid.take() {
                                        msg_store.push_message_id(uuid);
                                    }
                                }
                                _ => {}
                            }

                            let patches = processor.normalize_entries(
                                &claude_json,
                                &worktree_path,
                                &entry_index_provider,
                            );
                            for patch in patches {
                                msg_store.push_patch(patch);
                            }
                        }
                        Err(_) => {
                            // Handle non-JSON output as raw system message
                            if !trimmed.is_empty() {
                                let entry = NormalizedEntry {
                                    timestamp: None,
                                    entry_type: NormalizedEntryType::SystemMessage,
                                    content: trimmed.to_string(),
                                    metadata: None,
                                };

                                let patch_id = entry_index_provider.next();
                                let patch =
                                    ConversationPatch::add_normalized_entry(patch_id, entry);
                                msg_store.push_patch(patch);
                            }
                        }
                    }
                }

                // Keep the partial line in the buffer
                buffer = buffer.rsplit('\n').next().unwrap_or("").to_owned();
            }

            // Handle any remaining content in buffer
            if !buffer.trim().is_empty() {
                let entry = NormalizedEntry {
                    timestamp: None,
                    entry_type: NormalizedEntryType::SystemMessage,
                    content: buffer.trim().to_string(),
                    metadata: None,
                };

                let patch_id = entry_index_provider.next();
                let patch = ConversationPatch::add_normalized_entry(patch_id, entry);
                msg_store.push_patch(patch);
            }

            // Finalize any open tool progress heartbeat entries when the stream finishes
            let open_progress_ids: Vec<String> =
                processor.tool_progress_entries.keys().cloned().collect();
            if !open_progress_ids.is_empty() {
                let mut patches = Vec::new();
                for id in open_progress_ids {
                    Self::finalize_tool_progress(
                        &mut processor.tool_progress_entries,
                        &id,
                        true,
                        &mut patches,
                    );
                }
                for patch in patches {
                    msg_store.push_patch(patch);
                }
            }
        })
    }

    /// Extract session ID from Claude JSON
    fn extract_session_id(claude_json: &ClaudeJson) -> Option<String> {
        match claude_json {
            ClaudeJson::System { .. } => None, // session might not have been initialized yet
            ClaudeJson::Assistant { session_id, .. } => session_id.clone(),
            ClaudeJson::User { session_id, .. } => session_id.clone(),
            ClaudeJson::ToolUse { session_id, .. } => session_id.clone(),
            ClaudeJson::ToolResult { session_id, .. } => session_id.clone(),
            ClaudeJson::Result { session_id, .. } => session_id.clone(),
            ClaudeJson::StreamEvent { .. } => None, // session might not have been initialized yet
            ClaudeJson::ApprovalRequested { .. } => None,
            ClaudeJson::ApprovalResponse { .. } => None,
            ClaudeJson::QuestionResponse { .. } => None,
            ClaudeJson::ControlRequest { .. } => None,
            ClaudeJson::ControlResponse { .. } => None,
            ClaudeJson::ControlCancelRequest { .. } => None,
            ClaudeJson::RateLimitEvent { session_id, .. } => session_id.clone(),
            ClaudeJson::ToolProgress { session_id, .. } => session_id.clone(),
            ClaudeJson::Unknown { .. } => None,
        }
    }

    /// Generate warning entry if API key source is ANTHROPIC_API_KEY
    fn warn_if_unmanaged_key(src: &Option<String>) -> Option<NormalizedEntry> {
        match src.as_deref() {
            Some("ANTHROPIC_API_KEY") => {
                tracing::warn!(
                    "ANTHROPIC_API_KEY env variable detected, your Anthropic subscription is not being used"
                );
                Some(NormalizedEntry {
                    timestamp: None,
                    entry_type: NormalizedEntryType::ErrorMessage { error_type: NormalizedEntryError::Other,
                    },
                    content: "Claude Code + ANTHROPIC_API_KEY detected. Usage will be billed via Anthropic pay-as-you-go instead of your Claude subscription. If this is unintended, please select the `disable_api_key` checkbox in the conding-agent-configurations settings page.".to_string(),
                    metadata: None,
                })
            }
            _ => None,
        }
    }

    /// Normalize Claude tool_result content to either Markdown string or parsed JSON.
    /// - If content is a string that parses as JSON, return Json with parsed value.
    /// - If content is a string (non-JSON), return Markdown with the raw string.
    /// - If content is an array of { text: string }, join texts as Markdown.
    /// - Otherwise return Json with the original value.
    fn normalize_claude_tool_result_value(
        content: &serde_json::Value,
    ) -> (crate::logs::ToolResultValueType, serde_json::Value) {
        if let Some(s) = content.as_str() {
            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(s) {
                return (crate::logs::ToolResultValueType::Json, parsed);
            }
            return (
                crate::logs::ToolResultValueType::Markdown,
                serde_json::Value::String(s.to_string()),
            );
        }

        if let Ok(items) = serde_json::from_value::<Vec<ClaudeToolResultTextItem>>(content.clone())
            && !items.is_empty()
        {
            let joined = items
                .into_iter()
                .map(|i| i.text)
                .collect::<Vec<_>>()
                .join("\n\n");
            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&joined) {
                return (crate::logs::ToolResultValueType::Json, parsed);
            }
            return (
                crate::logs::ToolResultValueType::Markdown,
                serde_json::Value::String(joined),
            );
        }

        (crate::logs::ToolResultValueType::Json, content.clone())
    }

    fn build_tool_use_entry_stateful(
        &mut self,
        tool_data: &ClaudeToolData,
        worktree_path: &str,
        status: ToolStatus,
    ) -> (NormalizedEntry, String, String) {
        match tool_data {
            ClaudeToolData::TodoTaskCreate {
                subject,
                description,
                active_form,
            } => {
                let id = self.next_todo_task_id;
                self.next_todo_task_id += 1;
                let text = if subject.trim().is_empty() {
                    description.clone().unwrap_or_else(|| format!("Task #{id}"))
                } else {
                    subject.clone()
                };
                self.todo_tasks.insert(
                    id,
                    TodoItem {
                        content: text,
                        status: "pending".to_string(),
                        priority: None,
                    },
                );
                if let Some(af) = active_form
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    self.todo_task_active_forms.insert(id, af.to_string());
                }
                let todos: Vec<TodoItem> = self.todo_tasks.values().cloned().collect();
                let summary = self
                    .todo_tasks
                    .iter()
                    .find_map(|(tid, item)| {
                        (item.status == "in_progress")
                            .then(|| self.todo_task_active_forms.get(tid))
                            .flatten()
                    })
                    .map(|af| format!("Focus: {af}"))
                    .unwrap_or_else(|| "TODO list updated".to_string());
                let entry = Self::tool_use_entry(
                    "TaskCreate".to_string(),
                    ActionType::TodoManagement {
                        todos,
                        operation: "update".to_string(),
                    },
                    status,
                    summary.clone(),
                );
                (entry, "TaskCreate".to_string(), summary)
            }
            ClaudeToolData::TodoTaskUpdate {
                task_id,
                status: next_status,
                subject,
                active_form,
            } => {
                if let Ok(parsed_id) = task_id.trim().parse::<usize>() {
                    let normalized = next_status
                        .as_deref()
                        .map(crate::logs::normalize_todo_status_str);
                    if next_status
                        .as_deref()
                        .is_some_and(|s| s.trim().eq_ignore_ascii_case("deleted"))
                    {
                        self.todo_tasks.remove(&parsed_id);
                        self.todo_task_active_forms.remove(&parsed_id);
                    } else if let Some(existing) = self.todo_tasks.get_mut(&parsed_id) {
                        if let Some(s) = normalized {
                            existing.status = s;
                        }
                        if let Some(subj) =
                            subject.as_deref().map(str::trim).filter(|s| !s.is_empty())
                        {
                            existing.content = subj.to_string();
                        }
                        if let Some(af) = active_form
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        {
                            self.todo_task_active_forms
                                .insert(parsed_id, af.to_string());
                        }
                    } else {
                        self.todo_tasks.insert(
                            parsed_id,
                            TodoItem {
                                content: subject
                                    .clone()
                                    .filter(|s| !s.trim().is_empty())
                                    .unwrap_or_else(|| format!("Task #{parsed_id}")),
                                status: normalized.unwrap_or_else(|| "pending".to_string()),
                                priority: None,
                            },
                        );
                        if let Some(af) = active_form
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        {
                            self.todo_task_active_forms
                                .insert(parsed_id, af.to_string());
                        }
                    }
                    if parsed_id >= self.next_todo_task_id {
                        self.next_todo_task_id = parsed_id + 1;
                    }
                }
                let todos: Vec<TodoItem> = self.todo_tasks.values().cloned().collect();
                let summary = self
                    .todo_tasks
                    .iter()
                    .find_map(|(tid, item)| {
                        (item.status == "in_progress")
                            .then(|| self.todo_task_active_forms.get(tid))
                            .flatten()
                    })
                    .map(|af| format!("Focus: {af}"))
                    .unwrap_or_else(|| "TODO list updated".to_string());
                let entry = Self::tool_use_entry(
                    "TaskUpdate".to_string(),
                    ActionType::TodoManagement {
                        todos,
                        operation: "update".to_string(),
                    },
                    status,
                    summary.clone(),
                );
                (entry, "TaskUpdate".to_string(), summary)
            }
            _ => Self::build_tool_use_entry(tool_data, worktree_path, status),
        }
    }

    fn build_tool_use_entry(
        tool_data: &ClaudeToolData,
        worktree_path: &str,
        status: ToolStatus,
    ) -> (NormalizedEntry, String, String) {
        let tool_name = tool_data.get_name().to_string();
        let action_type = Self::extract_action_type(tool_data, worktree_path);
        let content = Self::generate_concise_content(tool_data, &action_type, worktree_path);
        let mut entry =
            Self::tool_use_entry(tool_name.clone(), action_type, status, content.clone());
        if let ClaudeToolData::Bash {
            timeout: Some(timeout_ms),
            ..
        } = tool_data
        {
            entry.metadata = Some(serde_json::json!({ "timeout": timeout_ms }));
        }
        (entry, tool_name, content)
    }

    fn tool_use_entry(
        tool_name: String,
        action_type: ActionType,
        status: ToolStatus,
        content: String,
    ) -> NormalizedEntry {
        NormalizedEntry {
            timestamp: None,
            entry_type: NormalizedEntryType::ToolUse {
                tool_name,
                action_type,
                status,
            },
            content,
            metadata: None,
        }
    }

    fn replace_tool_entry_status(
        &mut self,
        tool_call_id: &str,
        status: ToolStatus,
        worktree_path: &str,
        patches: &mut Vec<json_patch::Patch>,
    ) {
        if let Some(info) = self.tool_map.get(tool_call_id).cloned() {
            let action_type = Self::extract_action_type(&info.tool_data, worktree_path);
            let entry = Self::tool_use_entry(
                info.tool_name.clone(),
                action_type,
                status,
                info.content.clone(),
            );
            patches.push(ConversationPatch::replace(info.entry_index, entry));
        }
    }

    /// Convert Claude content item to normalized entry
    fn content_item_to_normalized_entry(
        content_item: &ClaudeContentItem,
        role: &str,
        worktree_path: &str,
        last_assistant_message: &mut Option<String>,
    ) -> Option<NormalizedEntry> {
        match content_item {
            ClaudeContentItem::Text { text } => {
                let entry_type = match role {
                    "assistant" => NormalizedEntryType::AssistantMessage,
                    _ => return None,
                };
                *last_assistant_message = Some(text.clone());
                Some(NormalizedEntry {
                    timestamp: None,
                    entry_type,
                    content: text.clone(),
                    metadata: Some(
                        serde_json::to_value(content_item).unwrap_or(serde_json::Value::Null),
                    ),
                })
            }
            ClaudeContentItem::Thinking { thinking } => Some(NormalizedEntry {
                timestamp: None,
                entry_type: NormalizedEntryType::Thinking,
                content: thinking.clone(),
                metadata: Some(
                    serde_json::to_value(content_item).unwrap_or(serde_json::Value::Null),
                ),
            }),
            ClaudeContentItem::ToolUse { tool_data, id: _ } => {
                let (entry, _, _) =
                    Self::build_tool_use_entry(tool_data, worktree_path, ToolStatus::Created);
                Some(entry)
            }
            ClaudeContentItem::Image => None,
            ClaudeContentItem::ToolResult { .. } => {
                // TODO: Add proper ToolResult support to NormalizedEntry when the type system supports it
                None
            }
        }
    }

    /// Extract action type from structured tool data
    fn extract_action_type(tool_data: &ClaudeToolData, worktree_path: &str) -> ActionType {
        match tool_data {
            ClaudeToolData::Read { file_path } => ActionType::FileRead {
                path: make_path_relative(file_path, worktree_path),
            },
            ClaudeToolData::Edit {
                file_path,
                old_string,
                new_string,
            } => {
                let changes = if old_string.is_some() || new_string.is_some() {
                    vec![FileChange::Edit {
                        unified_diff: create_unified_diff(
                            file_path,
                            &old_string.clone().unwrap_or_default(),
                            &new_string.clone().unwrap_or_default(),
                        ),
                        has_line_numbers: false,
                    }]
                } else {
                    vec![]
                };
                ActionType::FileEdit {
                    path: make_path_relative(file_path, worktree_path),
                    changes,
                }
            }
            ClaudeToolData::MultiEdit { file_path, edits } => {
                let changes: Vec<FileChange> = edits
                    .iter()
                    .filter(|edit| edit.old_string.is_some() || edit.new_string.is_some())
                    .map(|edit| FileChange::Edit {
                        unified_diff: create_unified_diff(
                            file_path,
                            &edit.old_string.clone().unwrap_or_default(),
                            &edit.new_string.clone().unwrap_or_default(),
                        ),
                        has_line_numbers: false,
                    })
                    .collect();
                ActionType::FileEdit {
                    path: make_path_relative(file_path, worktree_path),
                    changes,
                }
            }
            ClaudeToolData::Write { file_path, content } => {
                let diffs = vec![FileChange::Write {
                    content: content.clone(),
                }];
                ActionType::FileEdit {
                    path: make_path_relative(file_path, worktree_path),
                    changes: diffs,
                }
            }
            ClaudeToolData::Bash { command, .. } => ActionType::CommandRun {
                command: command.clone(),
                result: None,
                category: CommandCategory::from_command(command),
            },
            ClaudeToolData::Grep { pattern, .. } => ActionType::Search {
                query: pattern.clone(),
            },
            ClaudeToolData::WebFetch { url, .. } => ActionType::WebFetch { url: url.clone() },
            ClaudeToolData::WebSearch { query, .. } => ActionType::WebFetch { url: query.clone() },
            ClaudeToolData::Task {
                description,
                prompt,
                subagent_type,
                ..
            } => {
                let task_description = if let Some(desc) = description {
                    desc.clone()
                } else {
                    prompt.clone().unwrap_or_default()
                };
                ActionType::TaskCreate {
                    description: task_description,
                    subagent_type: subagent_type.clone(),
                    result: None,
                    steps: None,
                }
            }
            ClaudeToolData::ExitPlanMode { plan } => {
                ActionType::PlanPresentation { plan: plan.clone() }
            }
            ClaudeToolData::NotebookEdit { .. } => ActionType::Tool {
                tool_name: "NotebookEdit".to_string(),
                arguments: Some(serde_json::to_value(tool_data).unwrap_or(serde_json::Value::Null)),
                result: None,
            },
            ClaudeToolData::TodoWrite { todos } => ActionType::TodoManagement {
                todos: todos
                    .iter()
                    .map(|t| TodoItem {
                        content: t.content.clone(),
                        status: crate::logs::normalize_todo_status_str(&t.status),
                        priority: t.priority.clone(),
                    })
                    .collect(),
                operation: "write".to_string(),
            },
            ClaudeToolData::TodoRead { .. } => ActionType::TodoManagement {
                todos: vec![],
                operation: "read".to_string(),
            },
            ClaudeToolData::EnterPlanMode {} => ActionType::Other {
                description: "Enter plan mode".to_string(),
            },
            ClaudeToolData::TodoTaskCreate {
                subject,
                description,
                ..
            } => ActionType::TodoManagement {
                todos: vec![TodoItem {
                    content: if subject.trim().is_empty() {
                        description.clone().unwrap_or_default()
                    } else {
                        subject.clone()
                    },
                    status: "pending".to_string(),
                    priority: None,
                }],
                operation: "update".to_string(),
            },
            ClaudeToolData::TodoTaskUpdate {
                task_id,
                status,
                subject,
                ..
            } => ActionType::TodoManagement {
                todos: vec![TodoItem {
                    content: subject
                        .clone()
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| format!("Task #{task_id}")),
                    status: status
                        .as_deref()
                        .map(crate::logs::normalize_todo_status_str)
                        .unwrap_or_else(|| "pending".to_string()),
                    priority: None,
                }],
                operation: "update".to_string(),
            },
            ClaudeToolData::Glob { pattern, .. } => ActionType::Search {
                query: pattern.clone(),
            },
            ClaudeToolData::LS { .. } => ActionType::Other {
                description: "List directory".to_string(),
            },
            ClaudeToolData::Oracle { .. } => ActionType::Other {
                description: "Oracle".to_string(),
            },
            ClaudeToolData::Mermaid { .. } => ActionType::Other {
                description: "Mermaid diagram".to_string(),
            },
            ClaudeToolData::CodebaseSearchAgent { .. } => ActionType::Other {
                description: "Codebase search".to_string(),
            },
            ClaudeToolData::UndoEdit { .. } => ActionType::Other {
                description: "Undo edit".to_string(),
            },
            ClaudeToolData::AskUserQuestion { questions } => ActionType::AskUserQuestion {
                questions: questions
                    .iter()
                    .map(|q| AskUserQuestionItem {
                        question: q.question.clone(),
                        header: q.header.clone(),
                        options: q
                            .options
                            .iter()
                            .map(|o| AskUserQuestionOption {
                                label: o.label.clone(),
                                description: o.description.clone(),
                            })
                            .collect(),
                        multi_select: q.multi_select,
                    })
                    .collect(),
            },
            ClaudeToolData::Unknown { .. } => {
                // Surface MCP tools and generic plan/todo tools cleanly
                let name = tool_data.get_name();
                let args = serde_json::to_value(tool_data)
                    .ok()
                    .and_then(|v| serde_json::from_value::<ClaudeToolWithInput>(v).ok())
                    .map(|w| w.input)
                    .unwrap_or(serde_json::Value::Null);
                if let Some((plan_action, _)) =
                    crate::logs::try_plan_action_from_tool(name, Some(&args), None)
                {
                    plan_action
                } else if let Some((todo_action, _)) =
                    crate::logs::try_todo_action_from_tool(name, Some(&args))
                {
                    todo_action
                } else if let Some((mode_action, _)) =
                    crate::logs::try_mode_or_focus_action_from_tool(name, Some(&args))
                {
                    mode_action
                } else if let Some((bg_action, _)) =
                    crate::logs::try_background_task_action_from_tool(name, Some(&args), None)
                {
                    bg_action
                } else if name.starts_with("mcp__") {
                    let parts: Vec<&str> = name.split("__").collect();
                    let label = if parts.len() >= 3 {
                        format!("mcp:{}:{}", parts[1], parts[2])
                    } else {
                        name.to_string()
                    };
                    ActionType::Tool {
                        tool_name: label,
                        arguments: Some(args),
                        result: None,
                    }
                } else {
                    ActionType::Other {
                        description: format!("Tool: {}", tool_data.get_name()),
                    }
                }
            }
        }
    }

    /// Convert Claude JSON to normalized patches
    fn normalize_entries(
        &mut self,
        claude_json: &ClaudeJson,
        worktree_path: &str,
        entry_index_provider: &EntryIndexProvider,
    ) -> Vec<json_patch::Patch> {
        let mut patches = Vec::new();
        match claude_json {
            ClaudeJson::System {
                subtype,
                api_key_source,
                model,
                status,
                tool_use_id,
                description,
                task_type,
                prompt,
                summary,
                duration_ms,
                ..
            } => {
                // emit billing warning if required
                if let Some(warning) = Self::warn_if_unmanaged_key(api_key_source) {
                    let idx = entry_index_provider.next();
                    patches.push(ConversationPatch::add_normalized_entry(idx, warning));
                }

                // keep the existing behaviour for the normal system message
                match subtype.as_deref() {
                    Some("init") => {
                        if self.main_model_name.is_none() {
                            // this name matches the model names in the usage report in the result message
                            if let Some(model) = model {
                                self.main_model_name = Some(model.clone());
                                if model.contains("[1m]") {
                                    self.main_model_context_window = 1_000_000;
                                }
                            }
                        }
                        // Skip system init messages because it doesn't contain the actual model that will be used in assistant messages in case of claude-code-router.
                        // We'll send system initialized message with first assistant message that has a model field.
                    }
                    Some("status") => {
                        // "requesting" is a transient spinner state emitted
                        // around every API call; it only clutters the chat.
                        if let Some(status) =
                            status.as_ref().filter(|s| !Self::is_transient_status(s))
                        {
                            patches.push(add_system_message(status.clone(), entry_index_provider));
                        }
                    }
                    Some("compact_boundary") => {
                        patches.push(add_system_message(
                            "Context compacted".to_string(),
                            entry_index_provider,
                        ));
                    }
                    // Interactive-mode record emitted exactly when a turn ends.
                    // Show its duration in seconds, then emit the (invisible)
                    // `TurnComplete` marker so it is the latest entry — settling
                    // the headed "working" spinner for this turn.
                    Some("turn_duration") => {
                        if let Some(ms) = duration_ms {
                            let secs = (*ms as f64) / 1000.0;
                            patches.push(add_system_message(
                                format!("Turn completed in {secs:.1}s"),
                                entry_index_provider,
                            ));
                        }
                        let idx = entry_index_provider.next();
                        patches.push(ConversationPatch::add_normalized_entry(
                            idx,
                            NormalizedEntry {
                                timestamp: None,
                                entry_type: NormalizedEntryType::TurnComplete,
                                content: String::new(),
                                metadata: None,
                            },
                        ));
                    }
                    Some("task_started") => {
                        if let Some(tool_use_id) = tool_use_id
                            && !self.tool_map.contains_key(tool_use_id)
                        {
                            let desc = description.clone().unwrap_or_else(|| "Task".to_string());
                            let subagent_type = task_type.clone();
                            let entry = Self::tool_use_entry(
                                "Task".to_string(),
                                ActionType::TaskCreate {
                                    description: desc.clone(),
                                    subagent_type: subagent_type.clone(),
                                    result: None,
                                    steps: self.subagent_steps.get(tool_use_id).cloned(),
                                },
                                ToolStatus::Created,
                                desc.clone(),
                            );
                            let idx = entry_index_provider.next();
                            patches.push(ConversationPatch::add_normalized_entry(idx, entry));
                            self.tool_map.insert(
                                tool_use_id.clone(),
                                ClaudeToolCallInfo {
                                    entry_index: idx,
                                    tool_name: "Task".to_string(),
                                    tool_data: ClaudeToolData::Task {
                                        subagent_type,
                                        description: description.clone(),
                                        prompt: prompt.clone(),
                                        run_in_background: None,
                                    },
                                    content: desc,
                                },
                            );
                        }
                    }
                    Some("task_progress") => {
                        if let (Some(tool_use_id), Some(desc)) = (tool_use_id, description)
                            && !self.completed_task_ids.contains(tool_use_id)
                            && let Some(info) = self.tool_map.get(tool_use_id).cloned()
                            && matches!(info.tool_data, ClaudeToolData::Task { .. })
                        {
                            let subagent_type =
                                if let ClaudeToolData::Task { subagent_type, .. } = &info.tool_data
                                {
                                    subagent_type.clone()
                                } else {
                                    None
                                };
                            let entry = Self::tool_use_entry(
                                info.tool_name.clone(),
                                ActionType::TaskCreate {
                                    description: info.content.clone(),
                                    subagent_type,
                                    result: None,
                                    steps: self.subagent_steps.get(tool_use_id).cloned(),
                                },
                                ToolStatus::Created,
                                desc.clone(),
                            );
                            patches.push(ConversationPatch::replace(info.entry_index, entry));
                        }
                    }
                    Some("task_notification") => {
                        if let Some(tool_use_id) = tool_use_id
                            && let Some(info) = self.tool_map.get(tool_use_id).cloned()
                        {
                            let task_status = match status.as_deref() {
                                Some("failed") | Some("error") => ToolStatus::Failed,
                                Some("killed") | Some("stopped") | Some("cancelled")
                                | Some("canceled") | Some("timed_out") | Some("timeout") => {
                                    ToolStatus::TimedOut
                                }
                                _ => ToolStatus::Success,
                            };
                            let is_failed =
                                matches!(task_status, ToolStatus::Failed | ToolStatus::TimedOut);
                            if is_failed
                                && let Some(steps) = self.subagent_steps.get_mut(tool_use_id)
                            {
                                for step in steps.iter_mut() {
                                    if step.status.is_none()
                                        || step.status.as_deref() == Some("running")
                                    {
                                        step.status = Some("failed".to_string());
                                    }
                                }
                            }
                            let entry = if matches!(info.tool_data, ClaudeToolData::Bash { .. }) {
                                Self::tool_use_entry(
                                    info.tool_name.clone(),
                                    ActionType::CommandRun {
                                        command: info.content.clone(),
                                        result: Some(crate::logs::CommandRunResult {
                                            exit_status: Some(
                                                crate::logs::CommandExitStatus::Success {
                                                    success: !is_failed,
                                                },
                                            ),
                                            output: summary.clone().or(description.clone()),
                                        }),
                                        category: CommandCategory::from_command(&info.content),
                                    },
                                    task_status,
                                    info.content.clone(),
                                )
                            } else {
                                let subagent_type =
                                    if let ClaudeToolData::Task { subagent_type, .. } =
                                        &info.tool_data
                                    {
                                        subagent_type.clone()
                                    } else {
                                        None
                                    };
                                let result = summary
                                    .clone()
                                    .or(description.clone())
                                    .map(crate::logs::ToolResult::markdown);
                                Self::tool_use_entry(
                                    info.tool_name.clone(),
                                    ActionType::TaskCreate {
                                        description: info.content.clone(),
                                        subagent_type,
                                        result,
                                        steps: self.subagent_steps.get(tool_use_id).cloned(),
                                    },
                                    task_status,
                                    info.content.clone(),
                                )
                            };
                            patches.push(ConversationPatch::replace(info.entry_index, entry));
                            self.completed_task_ids.insert(tool_use_id.clone());
                            Self::finalize_tool_progress(
                                &mut self.tool_progress_entries,
                                tool_use_id,
                                is_failed,
                                &mut patches,
                            );
                        }
                    }
                    Some("hivekanban_watchdog_error") => {
                        let content = summary
                            .clone()
                            .or(description.clone())
                            .unwrap_or_else(|| "Subagent stalled and was stopped.".to_string());
                        let entry = NormalizedEntry {
                            timestamp: None,
                            entry_type: NormalizedEntryType::ErrorMessage {
                                error_type: NormalizedEntryError::Other,
                            },
                            content,
                            metadata: None,
                        };
                        let idx = entry_index_provider.next();
                        patches.push(ConversationPatch::add_normalized_entry(idx, entry));
                    }
                    Some("hivekanban_bg_wait") => {
                        let content =
                            summary.clone().or(description.clone()).unwrap_or_else(|| {
                                "Waiting for 1 background task(s) to finish".to_string()
                            });
                        let idx = entry_index_provider.next();
                        patches.push(ConversationPatch::add_normalized_entry(
                            idx,
                            NormalizedEntry {
                                timestamp: None,
                                entry_type: NormalizedEntryType::SystemMessage,
                                content,
                                metadata: None,
                            },
                        ));
                    }
                    // Other system events (thinking_tokens, notification, …)
                    // carry nothing the owner can act on; showing them as
                    // "System: <subtype>" lines was pure noise. The raw log
                    // keeps them.
                    Some(subtype) if Self::is_silent_system_subtype(subtype) => {}
                    Some(subtype) => {
                        let entry = NormalizedEntry {
                            timestamp: None,
                            entry_type: NormalizedEntryType::SystemMessage,
                            content: format!("System: {subtype}"),
                            metadata: Some(
                                serde_json::to_value(claude_json)
                                    .unwrap_or(serde_json::Value::Null),
                            ),
                        };
                        let idx = entry_index_provider.next();
                        patches.push(ConversationPatch::add_normalized_entry(idx, entry));
                    }
                    None => {
                        let entry = NormalizedEntry {
                            timestamp: None,
                            entry_type: NormalizedEntryType::SystemMessage,
                            content: "System message".to_string(),
                            metadata: Some(
                                serde_json::to_value(claude_json)
                                    .unwrap_or(serde_json::Value::Null),
                            ),
                        };
                        let idx = entry_index_provider.next();
                        patches.push(ConversationPatch::add_normalized_entry(idx, entry));
                    }
                }
            }
            ClaudeJson::Assistant {
                message,
                parent_tool_use_id,
                ..
            } => {
                if let Some(parent_id) = parent_tool_use_id.as_deref()
                    && self
                        .tool_map
                        .get(parent_id)
                        .is_some_and(|info| matches!(info.tool_data, ClaudeToolData::Task { .. }))
                {
                    let mut added = false;
                    for item in message.content.items() {
                        if let ClaudeContentItem::ToolUse { id, tool_data } = item {
                            let step = Self::build_subagent_step(id, tool_data, worktree_path);
                            let steps = self
                                .subagent_steps
                                .entry(parent_id.to_string())
                                .or_default();
                            if !steps.iter().any(|s| s.id == step.id) {
                                steps.push(step);
                                self.subagent_child_to_parent
                                    .insert(id.clone(), parent_id.to_string());
                                added = true;
                            }
                        }
                    }
                    if added {
                        self.emit_subagent_steps_update(parent_id, &mut patches);
                    }
                    return patches;
                }

                if let Some(patch) = extract_model_name(self, message, entry_index_provider) {
                    patches.push(patch);
                }

                let mut streaming_message_state = message
                    .id
                    .as_ref()
                    .and_then(|id| self.streaming_messages.remove(id));

                for (content_index, item) in message.content.items().enumerate() {
                    let entry_index = streaming_message_state
                        .as_mut()
                        .and_then(|state| state.content_entry_index(content_index));

                    match item {
                        ClaudeContentItem::ToolUse { id, tool_data } => {
                            let enriched_tool_data = self.enrich_tool_data_for_plan(tool_data);
                            let (entry, tool_name, content_text) = self
                                .build_tool_use_entry_stateful(
                                    &enriched_tool_data,
                                    worktree_path,
                                    ToolStatus::Created,
                                );
                            let existing_idx = entry_index
                                .or_else(|| self.tool_map.get(id).map(|info| info.entry_index));
                            let is_new = existing_idx.is_none();
                            let id_num =
                                existing_idx.unwrap_or_else(|| entry_index_provider.next());
                            self.tool_map.insert(
                                id.clone(),
                                ClaudeToolCallInfo {
                                    entry_index: id_num,
                                    tool_name: tool_name.clone(),
                                    tool_data: enriched_tool_data,
                                    content: content_text,
                                },
                            );
                            let patch = if is_new {
                                ConversationPatch::add_normalized_entry(id_num, entry)
                            } else {
                                ConversationPatch::replace(id_num, entry)
                            };
                            patches.push(patch);
                        }
                        ClaudeContentItem::Text { .. } | ClaudeContentItem::Thinking { .. } => {
                            if let Some(entry) = Self::content_item_to_normalized_entry(
                                item,
                                &message.role,
                                worktree_path,
                                &mut self.last_assistant_message,
                            ) {
                                let is_new = entry_index.is_none();
                                let idx =
                                    entry_index.unwrap_or_else(|| entry_index_provider.next());
                                let patch = if is_new {
                                    ConversationPatch::add_normalized_entry(idx, entry)
                                } else {
                                    ConversationPatch::replace(idx, entry)
                                };
                                patches.push(patch);
                            }
                        }
                        ClaudeContentItem::Image | ClaudeContentItem::ToolResult { .. } => {}
                    }
                }
            }
            ClaudeJson::User {
                message,
                is_synthetic,
                is_replay,
                ..
            } => {
                // Skip replay messages entirely - they're historical context from resumed sessions
                if *is_replay {
                    return patches;
                }

                if matches!(self.strategy, HistoryStrategy::AmpResume)
                    && message
                        .content
                        .items()
                        .any(|c| matches!(c, ClaudeContentItem::Text { .. }))
                {
                    let cur = entry_index_provider.current();
                    if cur > 0 {
                        for _ in 0..cur {
                            patches.push(ConversationPatch::remove_diff(0.to_string()));
                        }
                        entry_index_provider.reset();
                        self.tool_map.clear();
                    }

                    for item in message.content.items() {
                        if let ClaudeContentItem::Text { text } = item {
                            let entry = NormalizedEntry {
                                timestamp: None,
                                entry_type: NormalizedEntryType::UserMessage,
                                content: text.clone(),
                                metadata: Some(
                                    serde_json::to_value(item).unwrap_or(serde_json::Value::Null),
                                ),
                            };
                            let id = entry_index_provider.next();
                            patches.push(ConversationPatch::add_normalized_entry(id, entry));
                        }
                    }
                }

                if *is_synthetic {
                    for item in message.content.items() {
                        if let ClaudeContentItem::Text { text } = item {
                            let entry = NormalizedEntry {
                                timestamp: None,
                                entry_type: NormalizedEntryType::SystemMessage,
                                content: text.clone(),
                                metadata: None,
                            };
                            let id = entry_index_provider.next();
                            patches.push(ConversationPatch::add_normalized_entry(id, entry));
                        }
                    }
                }

                if let Some(mut text) = message.content.as_text().cloned() {
                    if text.starts_with("<local-command-stdout>")
                        && text.ends_with("</local-command-stdout>")
                    {
                        text = text
                            .trim_start_matches("<local-command-stdout>")
                            .trim_end_matches("</local-command-stdout>")
                            .to_string();
                    }
                    patches.push(add_system_message(text.clone(), entry_index_provider));
                }

                for item in message.content.items() {
                    if let ClaudeContentItem::ToolResult {
                        tool_use_id,
                        content: _,
                        is_error,
                    } = item
                        && let Some(parent_id) =
                            self.subagent_child_to_parent.get(tool_use_id).cloned()
                    {
                        if let Some(steps) = self.subagent_steps.get_mut(&parent_id)
                            && let Some(step) = steps.iter_mut().find(|s| s.id == *tool_use_id)
                        {
                            step.status = Some(
                                if is_error.unwrap_or(false) {
                                    "failed"
                                } else {
                                    "done"
                                }
                                .to_string(),
                            );
                            self.emit_subagent_steps_update(&parent_id, &mut patches);
                        }
                        continue;
                    }
                    if let ClaudeContentItem::ToolResult {
                        tool_use_id,
                        content,
                        is_error,
                    } = item
                        && let Some(info) = self.tool_map.get(tool_use_id).cloned()
                    {
                        let is_command = matches!(info.tool_data, ClaudeToolData::Bash { .. });

                        let _display_tool_name = if is_command {
                            info.tool_name.clone()
                        } else {
                            let raw_name = info.tool_data.get_name().to_string();
                            if raw_name.starts_with("mcp__") {
                                let parts: Vec<&str> = raw_name.split("__").collect();
                                if parts.len() >= 3 {
                                    format!("mcp:{}:{}", parts[1], parts[2])
                                } else {
                                    raw_name
                                }
                            } else {
                                raw_name
                            }
                        };

                        if is_command {
                            let content_str = if let Some(s) = content.as_str() {
                                s.to_string()
                            } else {
                                content.to_string()
                            };

                            let result = if let Ok(result) =
                                serde_json::from_str::<AmpBashResult>(&content_str)
                            {
                                Some(crate::logs::CommandRunResult {
                                    exit_status: Some(crate::logs::CommandExitStatus::ExitCode {
                                        code: result.exit_code,
                                    }),
                                    output: Some(result.output),
                                })
                            } else {
                                Some(crate::logs::CommandRunResult {
                                    exit_status: (*is_error).map(|is_error| {
                                        crate::logs::CommandExitStatus::Success {
                                            success: !is_error,
                                        }
                                    }),
                                    output: Some(content_str),
                                })
                            };

                            let is_bg_bash = !is_error.unwrap_or(false)
                                && matches!(
                                    &info.tool_data,
                                    ClaudeToolData::Bash {
                                        run_in_background: Some(true),
                                        ..
                                    }
                                );

                            let status = if is_error.unwrap_or(false) {
                                ToolStatus::Failed
                            } else if is_bg_bash {
                                ToolStatus::Created
                            } else {
                                ToolStatus::Success
                            };

                            let entry = Self::tool_use_entry(
                                info.tool_name.clone(),
                                ActionType::CommandRun {
                                    command: info.content.clone(),
                                    result,
                                    category: CommandCategory::from_command(&info.content),
                                },
                                status,
                                info.content.clone(),
                            );
                            patches.push(ConversationPatch::replace(info.entry_index, entry));
                            if !is_bg_bash {
                                self.completed_task_ids.insert(tool_use_id.clone());
                            }
                        } else if matches!(info.tool_data, ClaudeToolData::Task { .. }) {
                            // Handle Task tool results - capture subagent output
                            let (res_type, res_value) =
                                Self::normalize_claude_tool_result_value(content);

                            let is_bg_launch = !is_error.unwrap_or(false)
                                && (matches!(
                                    &info.tool_data,
                                    ClaudeToolData::Task {
                                        run_in_background: Some(true),
                                        ..
                                    }
                                ) || res_value
                                    .as_str()
                                    .is_some_and(|s| s.starts_with("Async agent launched")));

                            let status = if is_error.unwrap_or(false) {
                                ToolStatus::Failed
                            } else if is_bg_launch {
                                ToolStatus::Created
                            } else {
                                ToolStatus::Success
                            };

                            // Extract subagent_type from the original tool_data
                            let subagent_type =
                                if let ClaudeToolData::Task { subagent_type, .. } = &info.tool_data
                                {
                                    subagent_type.clone()
                                } else {
                                    None
                                };

                            let result = if is_bg_launch {
                                None
                            } else {
                                Some(crate::logs::ToolResult {
                                    r#type: res_type,
                                    value: res_value,
                                })
                            };

                            let entry = Self::tool_use_entry(
                                info.tool_name.clone(),
                                ActionType::TaskCreate {
                                    description: info.content.clone(),
                                    subagent_type,
                                    result,
                                    steps: self.subagent_steps.get(tool_use_id).cloned(),
                                },
                                status,
                                info.content.clone(),
                            );
                            patches.push(ConversationPatch::replace(info.entry_index, entry));
                            if !is_bg_launch {
                                self.completed_task_ids.insert(tool_use_id.clone());
                            }
                        } else if matches!(
                            info.tool_data,
                            ClaudeToolData::Unknown { .. }
                                | ClaudeToolData::Oracle { .. }
                                | ClaudeToolData::Mermaid { .. }
                                | ClaudeToolData::CodebaseSearchAgent { .. }
                                | ClaudeToolData::NotebookEdit { .. }
                        ) {
                            let (res_type, res_value) =
                                Self::normalize_claude_tool_result_value(content);

                            let args_to_show = serde_json::to_value(&info.tool_data)
                                .ok()
                                .and_then(|v| serde_json::from_value::<ClaudeToolWithInput>(v).ok())
                                .map(|w| w.input)
                                .unwrap_or(serde_json::Value::Null);

                            let tool_name = info.tool_data.get_name().to_string();
                            let is_mcp = tool_name.starts_with("mcp__");
                            let label = if is_mcp {
                                let parts: Vec<&str> = tool_name.split("__").collect();
                                if parts.len() >= 3 {
                                    format!("mcp:{}:{}", parts[1], parts[2])
                                } else {
                                    tool_name.clone()
                                }
                            } else {
                                tool_name.clone()
                            };

                            let status = if is_error.unwrap_or(false) {
                                ToolStatus::Failed
                            } else {
                                ToolStatus::Success
                            };

                            let tool_result = crate::logs::ToolResult {
                                r#type: res_type,
                                value: res_value,
                            };
                            let result_text = match &tool_result.value {
                                serde_json::Value::String(s) => Some(s.as_str()),
                                _ => None,
                            };
                            let (action_type, entry_content) =
                                if let Some((plan_action, plan_summary)) =
                                    crate::logs::try_plan_action_from_tool(
                                        &label,
                                        Some(&args_to_show),
                                        result_text,
                                    )
                                {
                                    (plan_action, plan_summary)
                                } else if let Some((todo_action, todo_summary)) =
                                    crate::logs::try_todo_action_from_tool(
                                        &label,
                                        Some(&args_to_show),
                                    )
                                {
                                    (todo_action, todo_summary)
                                } else if let Some((mode_action, mode_summary)) =
                                    crate::logs::try_mode_or_focus_action_from_tool(
                                        &label,
                                        Some(&args_to_show),
                                    )
                                {
                                    (mode_action, mode_summary)
                                } else if let Some((bg_action, bg_summary)) =
                                    crate::logs::try_background_task_action_from_tool(
                                        &label,
                                        Some(&args_to_show),
                                        Some(tool_result.clone()),
                                    )
                                {
                                    (bg_action, bg_summary)
                                } else {
                                    (
                                        ActionType::Tool {
                                            tool_name: label.clone(),
                                            arguments: Some(args_to_show),
                                            result: Some(tool_result),
                                        },
                                        info.content.clone(),
                                    )
                                };

                            let entry =
                                Self::tool_use_entry(label, action_type, status, entry_content);
                            patches.push(ConversationPatch::replace(info.entry_index, entry));
                        } else if let ClaudeToolData::Write { file_path, .. }
                        | ClaudeToolData::Edit { file_path, .. }
                        | ClaudeToolData::MultiEdit { file_path, .. } = &info.tool_data
                        {
                            if Self::is_tracked_plan_path(file_path)
                                && let Ok(contents) = std::fs::read_to_string(file_path)
                                && !contents.trim().is_empty()
                            {
                                self.last_plan_file_path = Some(file_path.clone());
                                self.last_plan_markdown = Some(contents);
                            }
                        } else if let ClaudeToolData::ExitPlanMode { plan } = &info.tool_data
                            && !is_error.unwrap_or(false)
                        {
                            let mut final_plan = plan.clone();
                            if final_plan.trim().is_empty() {
                                let (_, res_val) =
                                    Self::normalize_claude_tool_result_value(content);
                                if let Some(text) = res_val.as_str()
                                    && let Some((_, after)) = text.split_once("## Approved Plan:\n")
                                    && !after.trim().is_empty()
                                {
                                    final_plan = after.trim().to_string();
                                }
                            }
                            if final_plan.trim().is_empty()
                                && let Some(cached) = self.last_plan_markdown.clone()
                            {
                                final_plan = cached;
                            }
                            let updated_data = ClaudeToolData::ExitPlanMode {
                                plan: final_plan.clone(),
                            };
                            let (entry, _, updated_content) = self.build_tool_use_entry_stateful(
                                &updated_data,
                                worktree_path,
                                ToolStatus::Success,
                            );
                            if let Some(stored) = self.tool_map.get_mut(tool_use_id) {
                                stored.tool_data = updated_data;
                                stored.content = updated_content;
                            }
                            patches.push(ConversationPatch::replace(info.entry_index, entry));
                        }
                        // Note: With control protocol, denials are handled via protocol messages
                        // rather than error content parsing
                        Self::finalize_tool_progress(
                            &mut self.tool_progress_entries,
                            tool_use_id,
                            is_error.unwrap_or(false),
                            &mut patches,
                        );
                    }
                }
            }
            ClaudeJson::ToolUse { tool_data, id, .. } => {
                let enriched_tool_data = self.enrich_tool_data_for_plan(tool_data);
                let (entry, tool_name_value, content_text) = self.build_tool_use_entry_stateful(
                    &enriched_tool_data,
                    worktree_path,
                    ToolStatus::Created,
                );
                let existing = self.tool_map.get(id);
                let (idx, is_new) = if let Some(info) = existing {
                    (info.entry_index, false)
                } else {
                    (entry_index_provider.next(), true)
                };
                let patch = if is_new {
                    ConversationPatch::add_normalized_entry(idx, entry)
                } else {
                    ConversationPatch::replace(idx, entry)
                };
                patches.push(patch);

                self.tool_map.insert(
                    id.clone(),
                    ClaudeToolCallInfo {
                        entry_index: idx,
                        tool_name: tool_name_value,
                        tool_data: enriched_tool_data,
                        content: content_text,
                    },
                );
            }
            ClaudeJson::ToolResult { .. } => {
                // Add proper ToolResult support to NormalizedEntry when the type system supports it
            }
            ClaudeJson::StreamEvent {
                event,
                parent_tool_use_id,
                ..
            } => {
                if parent_tool_use_id.as_deref().is_some_and(|pid| {
                    self.tool_map
                        .get(pid)
                        .is_some_and(|info| matches!(info.tool_data, ClaudeToolData::Task { .. }))
                }) {
                    return patches;
                }
                match event {
                    ClaudeStreamEvent::MessageStart { message } => {
                        if message.role == "assistant" {
                            if let Some(patch) =
                                extract_model_name(self, message, entry_index_provider)
                            {
                                patches.push(patch);
                            }

                            if let Some(message_id) = message.id.clone() {
                                self.streaming_messages.insert(
                                    message_id.clone(),
                                    StreamingMessageState::new(message.role.clone()),
                                );
                                self.streaming_message_id = Some(message_id);
                            } else {
                                self.streaming_message_id = None;
                            }
                        } else {
                            self.streaming_message_id = None;
                        }
                    }
                    ClaudeStreamEvent::ContentBlockStart {
                        index,
                        content_block,
                    } => {
                        if let Some(state) = self
                            .streaming_message_id
                            .as_ref()
                            .and_then(|id| self.streaming_messages.get_mut(id))
                        {
                            state.content_block_start(*index, content_block.clone());
                        }
                    }
                    ClaudeStreamEvent::ContentBlockDelta { index, delta } => {
                        if let Some(state) = self
                            .streaming_message_id
                            .as_ref()
                            .and_then(|id| self.streaming_messages.get_mut(id))
                            && let Some(patch) = state.apply_content_block_delta(
                                *index,
                                delta,
                                worktree_path,
                                entry_index_provider,
                                &mut self.last_assistant_message,
                            )
                        {
                            patches.push(patch);
                        }
                    }
                    ClaudeStreamEvent::ContentBlockStop { .. } => {}
                    ClaudeStreamEvent::MessageDelta { usage, .. } => {
                        // do not report context token usage for subagents
                        if parent_tool_use_id.is_none()
                            && let Some(usage) = usage
                        {
                            let raw_input = usage.input_tokens.unwrap_or(0);
                            let cache_creation = usage.cache_creation_input_tokens.unwrap_or(0);
                            let cache_read = usage.cache_read_input_tokens.unwrap_or(0);
                            let input_tokens = raw_input + cache_creation + cache_read;
                            let output_tokens = usage.output_tokens.unwrap_or(0);
                            let total_tokens = input_tokens + output_tokens;
                            self.context_tokens_used = total_tokens as u32;
                            self.session_input_tokens =
                                self.session_input_tokens.saturating_add(raw_input as u32);
                            self.session_output_tokens = self
                                .session_output_tokens
                                .saturating_add(output_tokens as u32);
                            self.session_cache_read_tokens = self
                                .session_cache_read_tokens
                                .saturating_add(cache_read as u32);
                            self.session_cache_creation_tokens = self
                                .session_cache_creation_tokens
                                .saturating_add(cache_creation as u32);

                            patches.push(self.add_token_usage_entry(entry_index_provider));
                        }
                    }
                    ClaudeStreamEvent::MessageStop => {
                        if let Some(message_id) = self.streaming_message_id.take() {
                            let _ = self.streaming_messages.remove(&message_id);
                        }
                    }
                    ClaudeStreamEvent::Unknown => {}
                }
            }
            ClaudeJson::Result {
                is_error,
                model_usage,
                subtype,
                result,
                ..
            } => {
                // get the real model context window and correct the context usage entry
                if let Some(context_window) = model_usage.as_ref().and_then(|model_usage| {
                    self.main_model_name
                        .as_ref()
                        .and_then(|name| model_usage.get(name))
                        .and_then(|usage| usage.context_window)
                }) {
                    self.main_model_context_window = context_window;
                    patches.push(self.add_token_usage_entry(entry_index_provider));
                }

                if matches!(self.strategy, HistoryStrategy::AmpResume) && is_error.unwrap_or(false)
                {
                    let entry = NormalizedEntry {
                        timestamp: None,
                        entry_type: NormalizedEntryType::ErrorMessage {
                            error_type: NormalizedEntryError::Other,
                        },
                        content: serde_json::to_string(claude_json)
                            .unwrap_or_else(|_| "error".to_string()),
                        metadata: Some(
                            serde_json::to_value(claude_json).unwrap_or(serde_json::Value::Null),
                        ),
                    };
                    let idx = entry_index_provider.next();
                    patches.push(ConversationPatch::add_normalized_entry(idx, entry));
                } else if matches!(subtype.as_deref(), Some("success"))
                    && let Some(text) = result.as_ref().and_then(|v| v.as_str())
                    && (self.last_assistant_message.is_none()
                        || matches!(&self.last_assistant_message, Some(message)
                            // A copy damaged in transport (U+FFFD) is still
                            // the same final message, not a new one.
                            if !message.contains(text) && !text.contains('\u{FFFD}')))
                {
                    let entry = NormalizedEntry {
                        timestamp: None,
                        entry_type: NormalizedEntryType::AssistantMessage,
                        content: text.to_string(),
                        metadata: Some(
                            serde_json::to_value(claude_json).unwrap_or(serde_json::Value::Null),
                        ),
                    };
                    let idx = entry_index_provider.next();
                    patches.push(ConversationPatch::add_normalized_entry(idx, entry));
                }

                // Mark any still-running TaskCreate subagents as timed out when the turn ends with an error.
                // On normal success, background subagents may legitimately still be running post-turn;
                // any that never finish are finalized on LogMsg::Finished.
                if is_error.unwrap_or(false)
                    || subtype.as_deref().is_some_and(|s| s.starts_with("error"))
                {
                    let pending_tasks: Vec<(String, ClaudeToolCallInfo)> = self
                        .tool_map
                        .iter()
                        .filter(|(id, info)| {
                            matches!(info.tool_data, ClaudeToolData::Task { .. })
                                && !self.completed_task_ids.contains(*id)
                        })
                        .map(|(id, info)| (id.clone(), info.clone()))
                        .collect();
                    for (task_id, info) in pending_tasks {
                        self.completed_task_ids.insert(task_id.clone());
                        if let Some(steps) = self.subagent_steps.get_mut(&task_id) {
                            for step in steps.iter_mut() {
                                if step.status.is_none()
                                    || step.status.as_deref() == Some("running")
                                {
                                    step.status = Some("failed".to_string());
                                }
                            }
                        }
                        let subagent_type =
                            if let ClaudeToolData::Task { subagent_type, .. } = &info.tool_data {
                                subagent_type.clone()
                            } else {
                                None
                            };
                        let entry = Self::tool_use_entry(
                            info.tool_name.clone(),
                            ActionType::TaskCreate {
                                description: info.content.clone(),
                                subagent_type,
                                result: None,
                                steps: self.subagent_steps.get(&task_id).cloned(),
                            },
                            ToolStatus::TimedOut,
                            info.content.clone(),
                        );
                        patches.push(ConversationPatch::replace(info.entry_index, entry));
                    }
                }
            }
            ClaudeJson::ApprovalRequested {
                tool_call_id,
                tool_name: _,
                approval_id,
            } => {
                self.replace_tool_entry_status(
                    tool_call_id,
                    ToolStatus::PendingApproval {
                        approval_id: approval_id.clone(),
                    },
                    worktree_path,
                    &mut patches,
                );
            }
            ClaudeJson::ApprovalResponse {
                tool_call_id,
                tool_name,
                approval_status,
            } => {
                if let Some(status) = ToolStatus::from_approval_status(approval_status) {
                    self.replace_tool_entry_status(
                        tool_call_id,
                        status,
                        worktree_path,
                        &mut patches,
                    );
                }

                let entry_opt = match approval_status {
                    ApprovalStatus::Pending | ApprovalStatus::Approved { .. } => None,
                    ApprovalStatus::Denied { reason } => Some(NormalizedEntry {
                        timestamp: None,
                        entry_type: NormalizedEntryType::UserFeedback {
                            denied_tool: tool_name.clone(),
                        },
                        content: reason
                            .as_ref()
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                            .unwrap_or_else(|| "User denied this tool use request".to_string()),
                        metadata: None,
                    }),
                    ApprovalStatus::TimedOut => Some(NormalizedEntry {
                        timestamp: None,
                        entry_type: NormalizedEntryType::ErrorMessage {
                            error_type: NormalizedEntryError::Other,
                        },
                        content: format!("Approval timed out for tool {tool_name}"),
                        metadata: None,
                    }),
                };

                if let Some(entry) = entry_opt {
                    let idx = entry_index_provider.next();
                    patches.push(ConversationPatch::add_normalized_entry(idx, entry));
                }
            }
            ClaudeJson::QuestionResponse {
                tool_call_id,
                tool_name: _,
                question_status,
            } => {
                let status = ToolStatus::from_question_status(question_status);
                self.replace_tool_entry_status(tool_call_id, status, worktree_path, &mut patches);
                let entry_opt = match question_status {
                    QuestionStatus::Answered { answers } => {
                        let qa_pairs: Vec<AnsweredQuestion> = answers
                            .iter()
                            .map(|qa| AnsweredQuestion {
                                question: qa.question.clone(),
                                answer: qa.answer.clone(),
                            })
                            .collect();
                        Some(NormalizedEntry {
                            timestamp: None,
                            entry_type: NormalizedEntryType::UserAnsweredQuestions {
                                answers: qa_pairs,
                            },
                            content: format!(
                                "Answered {} question{}",
                                answers.len(),
                                if answers.len() != 1 { "s" } else { "" }
                            ),
                            metadata: None,
                        })
                    }
                    QuestionStatus::TimedOut => None,
                };

                if let Some(entry) = entry_opt {
                    let idx = entry_index_provider.next();
                    patches.push(ConversationPatch::add_normalized_entry(idx, entry));
                }
            }
            ClaudeJson::Unknown { data } => {
                if data.get("type").and_then(|v| v.as_str()) == Some("prompt_suggestion") {
                    if let Some(text) = data
                        .get("suggestion")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        && !text.is_empty()
                        && text.len() <= 4096
                        && !text.chars().any(char::is_control)
                        && data.get("parent_tool_use_id").is_none_or(|v| v.is_null())
                    {
                        patches.push(ConversationPatch::add_normalized_entry(
                            entry_index_provider.next(),
                            NormalizedEntry {
                                timestamp: None,
                                entry_type: NormalizedEntryType::TurnComplete,
                                content: String::new(),
                                metadata: Some(serde_json::json!({"prompt_suggestion": text})),
                            },
                        ));
                    }
                    return patches;
                }
                if data
                    .get("type")
                    .and_then(|v| v.as_str())
                    .is_some_and(|t| t.starts_with("hivekanban_image_"))
                    && let Some(entry) = crate::image_activity::normalize(&serde_json::json!(data))
                {
                    patches.push(ConversationPatch::add_normalized_entry(
                        entry_index_provider.next(),
                        entry,
                    ));
                    return patches;
                }
                if data.get("type").and_then(|v| v.as_str()) == Some("hivekanban_user_steer") {
                    if let Some(content) = data.get("content").and_then(|v| v.as_str()) {
                        let timestamp = data
                            .get("timestamp")
                            .and_then(|v| v.as_str())
                            .map(str::to_string);
                        let entry = NormalizedEntry {
                            timestamp,
                            entry_type: NormalizedEntryType::UserMessage,
                            content: content.to_string(),
                            metadata: Some(serde_json::json!({ "steer": true })),
                        };
                        let idx = entry_index_provider.next();
                        patches.push(ConversationPatch::add_normalized_entry(idx, entry));
                    }
                    return patches;
                }
                if crate::logs::utils::is_heartbeat_map(data) {
                    patches.push(self.heartbeat.next_patch(entry_index_provider));
                    return patches;
                }
                // Interactive-mode transcripts (~/.claude/projects/.../<uuid>.jsonl)
                // contain bookkeeping record types that never appear in the
                // headless stream-json protocol. They carry no user-facing
                // content, so skip them silently rather than rendering a noisy
                // "Unrecognized JSON message" entry for each one.
                if data
                    .get("type")
                    .and_then(|v| v.as_str())
                    .is_some_and(is_transcript_only_record_type)
                {
                    return patches;
                }
                let entry = NormalizedEntry {
                    timestamp: None,
                    entry_type: NormalizedEntryType::SystemMessage,
                    content: format!(
                        "Unrecognized JSON message: {}",
                        data.get("type")
                            .and_then(|v| v.as_str())
                            .filter(|name| name.len() <= 80
                                && name
                                    .chars()
                                    .all(|c| c.is_ascii_alphanumeric() || "_-./:".contains(c)))
                            .unwrap_or("unknown")
                    ),
                    metadata: None,
                };
                let idx = entry_index_provider.next();
                patches.push(ConversationPatch::add_normalized_entry(idx, entry));
            }
            ClaudeJson::ToolProgress {
                tool_use_id,
                parent_tool_use_id,
                tool_name,
                elapsed_time_seconds,
                ..
            } => {
                let key = parent_tool_use_id
                    .clone()
                    .or_else(|| {
                        tool_use_id
                            .as_deref()
                            .map(|id| id.split("-heartbeat-").next().unwrap_or(id).to_string())
                    })
                    .unwrap_or_default();
                let display_name = tool_name
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Tool")
                    .to_string();
                let secs = elapsed_time_seconds
                    .as_ref()
                    .and_then(|v| v.as_f64())
                    .map(|s| s.max(0.0).round() as u64);
                let content = match secs {
                    Some(s) => format!("{display_name} running ({s}s)..."),
                    None => format!("{display_name} running..."),
                };
                let entry = NormalizedEntry {
                    timestamp: None,
                    entry_type: NormalizedEntryType::SystemMessage,
                    content,
                    metadata: None,
                };
                if let Some(state) = self.tool_progress_entries.get_mut(&key) {
                    state.tool_name = display_name;
                    state.elapsed_seconds = secs;
                    patches.push(ConversationPatch::replace(state.entry_index, entry));
                } else {
                    let idx = entry_index_provider.next();
                    self.tool_progress_entries.insert(
                        key,
                        ToolProgressState {
                            entry_index: idx,
                            tool_name: display_name,
                            elapsed_seconds: secs,
                        },
                    );
                    patches.push(ConversationPatch::add_normalized_entry(idx, entry));
                }
                patches.push(self.heartbeat.next_patch(entry_index_provider));
            }
            ClaudeJson::ControlRequest { .. }
            | ClaudeJson::ControlResponse { .. }
            | ClaudeJson::ControlCancelRequest { .. } => {}
            ClaudeJson::RateLimitEvent { .. } => {
                patches.push(self.heartbeat.next_patch(entry_index_provider));
            }
        }
        patches
    }
    /// Generate concise, readable content for tool usage using structured data
    fn generate_concise_content(
        tool_data: &ClaudeToolData,
        action_type: &ActionType,
        worktree_path: &str,
    ) -> String {
        match action_type {
            ActionType::FileRead { path } => path.to_string(),
            ActionType::FileEdit { path, .. } => path.to_string(),
            ActionType::CommandRun { command, .. } => command.to_string(),
            ActionType::Search { query } => query.to_string(),
            ActionType::WebFetch { url } => url.to_string(),
            ActionType::TaskCreate { description, .. } => {
                if description.is_empty() {
                    "Task".to_string()
                } else {
                    format!("Task: `{description}`")
                }
            }
            ActionType::Tool { .. } => match tool_data {
                ClaudeToolData::NotebookEdit { notebook_path, .. } => {
                    format!("`{}`", make_path_relative(notebook_path, worktree_path))
                }
                ClaudeToolData::Unknown { .. } => {
                    let name = tool_data.get_name();
                    if name.starts_with("mcp__") {
                        let parts: Vec<&str> = name.split("__").collect();
                        if parts.len() >= 3 {
                            return format!("mcp:{}:{}", parts[1], parts[2]);
                        }
                    }
                    name.to_string()
                }
                _ => tool_data.get_name().to_string(),
            },
            ActionType::PlanPresentation { plan } => plan.clone(),
            ActionType::TodoManagement { .. } => {
                if let ClaudeToolData::TodoWrite { todos } = tool_data
                    && let Some(active) = todos.iter().find_map(|t| {
                        (crate::logs::normalize_todo_status_str(&t.status) == "in_progress")
                            .then(|| {
                                t.active_form
                                    .as_deref()
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                            })
                            .flatten()
                    })
                {
                    return format!("Focus: {active}");
                }
                "TODO list updated".to_string()
            }
            ActionType::AskUserQuestion { questions } => {
                if questions.len() == 1 {
                    questions[0].question.clone()
                } else {
                    format!("{} questions", questions.len())
                }
            }
            ActionType::Other { description } => match tool_data {
                ClaudeToolData::LS { path } => {
                    let relative_path = make_path_relative(path, worktree_path);
                    if relative_path.is_empty() {
                        "List directory".to_string()
                    } else {
                        format!("List directory: {relative_path}")
                    }
                }
                ClaudeToolData::Glob { pattern, path, .. } => {
                    if let Some(search_path) = path {
                        format!(
                            "Find files: `{}` in {}",
                            pattern,
                            make_path_relative(search_path, worktree_path)
                        )
                    } else {
                        format!("Find files: `{pattern}`")
                    }
                }
                ClaudeToolData::Oracle { task, .. } => {
                    if let Some(t) = task {
                        format!("Oracle: `{t}`")
                    } else {
                        "Oracle".to_string()
                    }
                }
                ClaudeToolData::Mermaid { .. } => "Mermaid diagram".to_string(),
                ClaudeToolData::CodebaseSearchAgent { query, path, .. } => {
                    match (query.as_ref(), path.as_ref()) {
                        (Some(q), Some(p)) if !q.is_empty() && !p.is_empty() => format!(
                            "Codebase search: `{}` in {}",
                            q,
                            make_path_relative(p, worktree_path)
                        ),
                        (Some(q), _) if !q.is_empty() => format!("Codebase search: `{q}`"),
                        _ => "Codebase search".to_string(),
                    }
                }
                ClaudeToolData::UndoEdit { path, .. } => {
                    if let Some(p) = path.as_ref() {
                        let rel = make_path_relative(p, worktree_path);
                        if rel.is_empty() {
                            "Undo edit".to_string()
                        } else {
                            format!("Undo edit: `{rel}`")
                        }
                    } else {
                        "Undo edit".to_string()
                    }
                }
                _ => {
                    if !description.is_empty() {
                        description.clone()
                    } else {
                        tool_data.get_name().to_string()
                    }
                }
            },
        }
    }

    fn add_token_usage_entry(
        &mut self,
        entry_index_provider: &EntryIndexProvider,
    ) -> json_patch::Patch {
        let entry = NormalizedEntry {
            timestamp: None,
            entry_type: NormalizedEntryType::TokenUsageInfo(crate::logs::TokenUsageInfo {
                total_tokens: self.context_tokens_used,
                model_context_window: self.main_model_context_window,
                input_tokens: Some(self.session_input_tokens),
                output_tokens: Some(self.session_output_tokens),
                cache_read_tokens: Some(self.session_cache_read_tokens),
                cache_creation_tokens: Some(self.session_cache_creation_tokens),
                model: self
                    .main_model_name
                    .clone()
                    .or_else(|| self.model_name.clone()),
            }),
            content: format!(
                "Tokens used: {} / Context window: {}",
                self.context_tokens_used, self.main_model_context_window
            ),
            metadata: None,
        };
        let idx = entry_index_provider.next();
        ConversationPatch::add_normalized_entry(idx, entry)
    }
}

fn add_system_message(
    content: String,
    entry_index_provider: &EntryIndexProvider,
) -> json_patch::Patch {
    let entry = NormalizedEntry {
        timestamp: None,
        entry_type: NormalizedEntryType::SystemMessage,
        content,
        metadata: None,
    };
    let id = entry_index_provider.next();
    ConversationPatch::add_normalized_entry(id, entry)
}

fn extract_model_name(
    processor: &mut ClaudeLogProcessor,
    message: &ClaudeMessage,
    entry_index_provider: &EntryIndexProvider,
) -> Option<json_patch::Patch> {
    if processor.model_name.is_none()
        && let Some(model) = message.model.as_ref()
    {
        processor.model_name = Some(model.clone());
        let entry = NormalizedEntry {
            timestamp: None,
            entry_type: NormalizedEntryType::SystemMessage,
            content: format!("System initialized with model: {model}"),
            metadata: None,
        };
        let id = entry_index_provider.next();
        Some(ConversationPatch::add_normalized_entry(id, entry))
    } else {
        None
    }
}

struct StreamingMessageState {
    role: String,
    contents: HashMap<usize, StreamingContentState>,
}

impl StreamingMessageState {
    fn new(role: String) -> Self {
        Self {
            role,
            contents: HashMap::new(),
        }
    }

    fn content_block_start(&mut self, index: usize, content_block: ClaudeContentItem) {
        if let Some(state) = StreamingContentState::from_content_block(content_block) {
            self.contents.insert(index, state);
        }
    }

    fn apply_content_block_delta(
        &mut self,
        index: usize,
        delta: &ClaudeContentBlockDelta,
        worktree_path: &str,
        entry_index_provider: &EntryIndexProvider,
        last_assistant_message: &mut Option<String>,
    ) -> Option<json_patch::Patch> {
        if let std::collections::hash_map::Entry::Vacant(e) = self.contents.entry(index) {
            let new_state = StreamingContentState::from_delta(delta)?;
            e.insert(new_state);
        }

        let entry_state = self.contents.get_mut(&index)?;
        entry_state.apply_content_delta(delta);

        let content_item = entry_state.to_content_item();
        let entry = ClaudeLogProcessor::content_item_to_normalized_entry(
            &content_item,
            &self.role,
            worktree_path,
            last_assistant_message,
        )?;

        if let Some(existing_index) = entry_state.entry_index {
            Some(ConversationPatch::replace(existing_index, entry))
        } else {
            let entry_index = entry_index_provider.next();
            entry_state.entry_index = Some(entry_index);
            Some(ConversationPatch::add_normalized_entry(entry_index, entry))
        }
    }

    fn content_entry_index(&self, content_index: usize) -> Option<usize> {
        self.contents
            .get(&content_index)
            .and_then(|s| s.entry_index)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum StreamingContentKind {
    Text,
    Thinking,
}

struct StreamingContentState {
    kind: StreamingContentKind,
    buffer: String,
    entry_index: Option<usize>,
}

impl StreamingContentState {
    fn from_content_block(content_block: ClaudeContentItem) -> Option<Self> {
        match content_block {
            ClaudeContentItem::Text { text } => Some(Self {
                kind: StreamingContentKind::Text,
                buffer: text,
                entry_index: None,
            }),
            ClaudeContentItem::Thinking { thinking } => Some(Self {
                kind: StreamingContentKind::Thinking,
                buffer: thinking,
                entry_index: None,
            }),
            _ => None,
        }
    }

    fn from_delta(delta: &ClaudeContentBlockDelta) -> Option<Self> {
        match delta {
            ClaudeContentBlockDelta::TextDelta { .. } => Some(Self {
                kind: StreamingContentKind::Text,
                buffer: String::new(),
                entry_index: None,
            }),
            ClaudeContentBlockDelta::ThinkingDelta { .. } => Some(Self {
                kind: StreamingContentKind::Thinking,
                buffer: String::new(),
                entry_index: None,
            }),
            _ => None,
        }
    }

    fn apply_content_delta(&mut self, delta: &ClaudeContentBlockDelta) {
        match (self.kind, delta) {
            (StreamingContentKind::Text, ClaudeContentBlockDelta::TextDelta { text }) => {
                self.buffer.push_str(text);
            }
            (
                StreamingContentKind::Thinking,
                ClaudeContentBlockDelta::ThinkingDelta { thinking },
            ) => {
                self.buffer.push_str(thinking);
            }
            // Signature deltas are sent at the end of thinking blocks for verification;
            // they don't contain display content so we ignore them.
            (StreamingContentKind::Thinking, ClaudeContentBlockDelta::SignatureDelta { .. }) => {}
            _ => {
                tracing::warn!(
                    "Mismatched content types: delta {:?}, kind {:?}",
                    delta,
                    self.kind
                );
            }
        }
    }

    fn to_content_item(&self) -> ClaudeContentItem {
        match self.kind {
            StreamingContentKind::Text => ClaudeContentItem::Text {
                text: self.buffer.clone(),
            },
            StreamingContentKind::Thinking => ClaudeContentItem::Thinking {
                thinking: self.buffer.clone(),
            },
        }
    }
}

/// Record `type` values that appear only in Claude's interactive-mode session
/// transcript (`~/.claude/projects/<encoded-cwd>/<uuid>.jsonl`) and not in the
/// headless `--output-format=stream-json` protocol. These are session
/// bookkeeping entries with no user-facing content, so the log normalizer skips
/// them (otherwise they would each render as an "Unrecognized JSON message").
///
/// `queue-operation` records track queued-prompt bookkeeping (the user queuing
/// or removing a queued prompt; observed `operation` values `enqueue` and
/// `remove`) and carry no content worth rendering, so they are skipped too.
pub fn is_transcript_only_record_type(record_type: &str) -> bool {
    matches!(
        record_type,
        "mode"
            | "permission-mode"
            | "file-history-snapshot"
            | "attachment"
            | "ai-title"
            | "last-prompt"
            | "agent-name"
            | "summary"
            | "queue-operation"
    )
}

// Data structures for parsing Claude's JSON output format
#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClaudeJson {
    System {
        subtype: Option<String>,
        session_id: Option<String>,
        cwd: Option<String>,
        tools: Option<Vec<serde_json::Value>>,
        model: Option<String>,
        #[serde(default, rename = "apiKeySource")]
        api_key_source: Option<String>,
        status: Option<String>,
        #[serde(default)]
        slash_commands: Vec<String>,
        #[serde(default)]
        plugins: Vec<ClaudePlugin>,
        #[serde(default)]
        agents: Vec<String>,
        #[serde(default)]
        task_id: Option<String>,
        #[serde(default)]
        tool_use_id: Option<String>,
        #[serde(default)]
        description: Option<String>,
        #[serde(default)]
        task_type: Option<String>,
        #[serde(default)]
        prompt: Option<String>,
        #[serde(default)]
        summary: Option<String>,
        #[serde(default)]
        last_tool_name: Option<String>,
        /// Wall-clock duration of a completed turn (interactive `turn_duration`
        /// system record), in milliseconds.
        #[serde(default, rename = "durationMs")]
        duration_ms: Option<u64>,
    },
    Assistant {
        message: ClaudeMessage,
        session_id: Option<String>,
        #[serde(default)]
        uuid: Option<String>,
        #[serde(default)]
        parent_tool_use_id: Option<String>,
    },
    User {
        message: ClaudeMessage,
        session_id: Option<String>,
        #[serde(default)]
        uuid: Option<String>,
        #[serde(default)]
        parent_tool_use_id: Option<String>,
        #[serde(default, rename = "isSynthetic")]
        is_synthetic: bool,
        #[serde(default, rename = "isReplay")]
        is_replay: bool,
    },
    ToolUse {
        id: String,
        tool_name: String,
        #[serde(flatten)]
        tool_data: ClaudeToolData,
        session_id: Option<String>,
    },
    ToolResult {
        result: serde_json::Value,
        is_error: Option<bool>,
        session_id: Option<String>,
    },
    StreamEvent {
        event: ClaudeStreamEvent,
        #[serde(default)]
        session_id: Option<String>,
        #[serde(default)]
        parent_tool_use_id: Option<String>,
        #[serde(default)]
        uuid: Option<String>,
    },
    Result {
        #[serde(default)]
        subtype: Option<String>,
        #[serde(default, alias = "isError")]
        is_error: Option<bool>,
        #[serde(default, alias = "durationMs")]
        duration_ms: Option<u64>,
        #[serde(default)]
        result: Option<serde_json::Value>,
        #[serde(default)]
        error: Option<String>,
        #[serde(default, alias = "numTurns")]
        num_turns: Option<u32>,
        #[serde(default, alias = "sessionId")]
        session_id: Option<String>,
        #[serde(default, alias = "modelUsage")]
        model_usage: Option<HashMap<String, ClaudeModelUsage>>,
        #[serde(default)]
        usage: Option<ClaudeUsage>,
    },
    ApprovalRequested {
        tool_call_id: String,
        tool_name: String,
        approval_id: String,
    },
    ApprovalResponse {
        tool_call_id: String,
        tool_name: String,
        approval_status: ApprovalStatus,
    },
    QuestionResponse {
        tool_call_id: String,
        tool_name: String,
        question_status: QuestionStatus,
    },
    ControlRequest {
        request_id: String,
        request: ControlRequestType,
    },
    ControlResponse {
        response: ControlResponseType,
    },
    ControlCancelRequest {
        request_id: String,
    },
    RateLimitEvent {
        #[serde(default)]
        session_id: Option<String>,
        #[serde(default)]
        rate_limit_info: Option<serde_json::Value>,
    },
    ToolProgress {
        #[serde(default)]
        tool_use_id: Option<String>,
        #[serde(default)]
        tool_name: Option<String>,
        #[serde(default)]
        elapsed_time_seconds: Option<serde_json::Value>,
        #[serde(default)]
        session_id: Option<String>,
        #[serde(default)]
        parent_tool_use_id: Option<String>,
    },
    // Catch-all for unknown message types
    #[serde(untagged)]
    Unknown {
        #[serde(flatten)]
        data: HashMap<String, serde_json::Value>,
    },
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ClaudePlugin {
    pub name: String,
    pub path: PathBuf,
}

#[derive(Deserialize, Serialize, Debug, Clone, PartialEq)]
pub struct ClaudeMessage {
    pub id: Option<String>,
    #[serde(rename = "type")]
    pub message_type: Option<String>,
    pub role: String,
    pub model: Option<String>,
    pub content: ClaudeMessageContent,
    pub stop_reason: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, Clone, PartialEq)]
#[serde(untagged)]
pub enum ClaudeMessageContent {
    Array(Vec<ClaudeContentItem>),
    Text(String),
}

impl ClaudeMessageContent {
    fn items(&self) -> impl Iterator<Item = &ClaudeContentItem> {
        match self {
            ClaudeMessageContent::Array(items) => items.iter(),
            ClaudeMessageContent::Text(_) => [].iter(),
        }
    }

    fn as_text(&self) -> Option<&String> {
        match self {
            ClaudeMessageContent::Text(s) => Some(s),
            _ => None,
        }
    }
}

#[derive(Deserialize, Serialize, Debug, Clone, PartialEq)]
#[serde(tag = "type")]
pub enum ClaudeContentItem {
    // The original attachment is already rendered from the submitted message.
    // Accept echoed blocks without retaining their source in normalized logs.
    #[serde(rename = "image")]
    Image,
    #[serde(rename = "text")]
    Text { text: String },
    #[serde(rename = "thinking")]
    Thinking { thinking: String },
    #[serde(rename = "tool_use")]
    ToolUse {
        id: String,
        #[serde(flatten)]
        tool_data: ClaudeToolData,
    },
    #[serde(rename = "tool_result")]
    ToolResult {
        tool_use_id: String,
        content: serde_json::Value,
        is_error: Option<bool>,
    },
}

#[derive(Deserialize, Serialize, Debug, Clone, PartialEq)]
#[serde(tag = "type")]
pub enum ClaudeStreamEvent {
    #[serde(rename = "message_start")]
    MessageStart { message: ClaudeMessage },
    #[serde(rename = "content_block_start")]
    ContentBlockStart {
        index: usize,
        content_block: ClaudeContentItem,
    },
    #[serde(rename = "content_block_delta")]
    ContentBlockDelta {
        index: usize,
        delta: ClaudeContentBlockDelta,
    },
    #[serde(rename = "content_block_stop")]
    ContentBlockStop { index: usize },
    #[serde(rename = "message_delta")]
    MessageDelta {
        #[serde(default)]
        delta: Option<ClaudeMessageDelta>,
        #[serde(default)]
        usage: Option<ClaudeUsage>,
    },
    #[serde(rename = "message_stop")]
    MessageStop,
    #[serde(other)]
    Unknown,
}

#[derive(Deserialize, Serialize, Debug, Clone, PartialEq)]
#[serde(tag = "type")]
pub enum ClaudeContentBlockDelta {
    #[serde(rename = "text_delta")]
    TextDelta { text: String },
    #[serde(rename = "thinking_delta")]
    ThinkingDelta { thinking: String },
    #[serde(rename = "signature_delta")]
    SignatureDelta {
        #[serde(default)]
        signature: String,
    },
    #[serde(other)]
    Unknown,
}

#[derive(Deserialize, Serialize, Debug, Clone, PartialEq, Default)]
pub struct ClaudeMessageDelta {
    #[serde(default)]
    pub stop_reason: Option<String>,
    #[serde(default)]
    pub stop_sequence: Option<String>,
}

#[derive(Deserialize, Serialize, Debug, Clone, PartialEq, Default)]
pub struct ClaudeUsage {
    #[serde(default)]
    pub input_tokens: Option<u64>,
    #[serde(default)]
    pub output_tokens: Option<u64>,
    #[serde(default, rename = "cache_creation_input_tokens")]
    pub cache_creation_input_tokens: Option<u64>,
    #[serde(default, rename = "cache_read_input_tokens")]
    pub cache_read_input_tokens: Option<u64>,
    #[serde(default)]
    pub service_tier: Option<String>,
}

/// Per-model usage statistics from result message
#[derive(Deserialize, Serialize, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeModelUsage {
    #[serde(default)]
    pub context_window: Option<u32>,
}

/// Structured tool data for Claude tools based on real samples
#[derive(Deserialize, Serialize, Debug, Clone, PartialEq)]
#[serde(tag = "name", content = "input")]
pub enum ClaudeToolData {
    #[serde(rename = "TodoWrite", alias = "todo_write")]
    TodoWrite { todos: Vec<ClaudeTodoItem> },
    #[serde(rename = "Task", alias = "task", alias = "Agent")]
    Task {
        subagent_type: Option<String>,
        description: Option<String>,
        prompt: Option<String>,
        #[serde(default)]
        run_in_background: Option<bool>,
    },
    #[serde(rename = "Glob", alias = "glob")]
    Glob {
        #[serde(alias = "filePattern")]
        pattern: String,
        #[serde(default)]
        path: Option<String>,
        #[serde(default)]
        limit: Option<u32>,
    },
    #[serde(rename = "LS", alias = "list_directory", alias = "ls")]
    LS { path: String },
    #[serde(rename = "Read", alias = "read")]
    Read {
        #[serde(alias = "path")]
        file_path: String,
    },
    #[serde(rename = "Bash", alias = "bash")]
    Bash {
        #[serde(alias = "cmd", alias = "command_line")]
        command: String,
        #[serde(default)]
        description: Option<String>,
        #[serde(default)]
        run_in_background: Option<bool>,
        #[serde(default)]
        timeout: Option<u64>,
    },
    #[serde(rename = "Grep", alias = "grep")]
    Grep {
        pattern: String,
        #[serde(default)]
        output_mode: Option<String>,
        #[serde(default)]
        path: Option<String>,
    },
    ExitPlanMode {
        #[serde(default)]
        plan: String,
    },
    #[serde(rename = "Edit", alias = "edit_file")]
    Edit {
        #[serde(alias = "path")]
        file_path: String,
        #[serde(alias = "old_str")]
        old_string: Option<String>,
        #[serde(alias = "new_str")]
        new_string: Option<String>,
    },
    #[serde(rename = "MultiEdit", alias = "multi_edit")]
    MultiEdit {
        #[serde(alias = "path")]
        file_path: String,
        edits: Vec<ClaudeEditItem>,
    },
    #[serde(rename = "Write", alias = "create_file", alias = "write_file")]
    Write {
        #[serde(alias = "path")]
        file_path: String,
        content: String,
    },
    #[serde(rename = "NotebookEdit", alias = "notebook_edit")]
    NotebookEdit {
        notebook_path: String,
        new_source: String,
        edit_mode: String,
        #[serde(default)]
        cell_id: Option<String>,
    },
    #[serde(rename = "WebFetch", alias = "read_web_page")]
    WebFetch {
        url: String,
        #[serde(default)]
        prompt: Option<String>,
    },
    #[serde(rename = "WebSearch", alias = "web_search")]
    WebSearch {
        query: String,
        #[serde(default)]
        num_results: Option<u32>,
    },
    // Amp-only utilities for better UX
    #[serde(rename = "Oracle", alias = "oracle")]
    Oracle {
        #[serde(default)]
        task: Option<String>,
        #[serde(default)]
        files: Option<Vec<String>>,
        #[serde(default)]
        context: Option<String>,
    },
    #[serde(rename = "Mermaid", alias = "mermaid")]
    Mermaid { code: String },
    #[serde(rename = "CodebaseSearchAgent", alias = "codebase_search_agent")]
    CodebaseSearchAgent {
        #[serde(default)]
        query: Option<String>,
        #[serde(default)]
        path: Option<String>,
        #[serde(default)]
        include: Option<Vec<String>>,
        #[serde(default)]
        exclude: Option<Vec<String>>,
        #[serde(default)]
        limit: Option<u32>,
    },
    #[serde(rename = "UndoEdit", alias = "undo_edit")]
    UndoEdit {
        #[serde(default, alias = "file_path")]
        path: Option<String>,
        #[serde(default)]
        steps: Option<u32>,
    },
    #[serde(rename = "TodoRead", alias = "todo_read")]
    TodoRead {},
    #[serde(rename = "EnterPlanMode", alias = "enter_plan_mode")]
    EnterPlanMode {},
    #[serde(rename = "TaskCreate")]
    TodoTaskCreate {
        #[serde(default)]
        subject: String,
        #[serde(default)]
        description: Option<String>,
        #[serde(default, rename = "activeForm")]
        active_form: Option<String>,
    },
    #[serde(rename = "TaskUpdate")]
    TodoTaskUpdate {
        #[serde(rename = "taskId", alias = "id", alias = "task_id")]
        task_id: String,
        #[serde(default)]
        status: Option<String>,
        #[serde(default)]
        subject: Option<String>,
        #[serde(default, rename = "activeForm", alias = "active_form")]
        active_form: Option<String>,
    },
    AskUserQuestion {
        questions: Vec<AskUserQuestionInputItem>,
    },
    #[serde(untagged)]
    Unknown {
        #[serde(flatten)]
        data: std::collections::HashMap<String, serde_json::Value>,
    },
}

// Helper structs for parsing tool_result content and generic tool input
#[derive(Deserialize, Serialize, Debug, Clone, PartialEq)]
struct ClaudeToolResultTextItem {
    text: String,
}

#[derive(Deserialize, Serialize, Debug, Clone, PartialEq)]
struct ClaudeToolWithInput {
    #[serde(default)]
    input: serde_json::Value,
}

// Amp's claude-compatible Bash tool_result content format
// Example content (often delivered as a JSON string):
//   {"output":"...","exitCode":0}
#[derive(Deserialize, Serialize, Debug, Clone, PartialEq)]
struct AmpBashResult {
    #[serde(default)]
    output: String,
    #[serde(rename = "exitCode")]
    exit_code: i32,
}

#[derive(Debug, Clone)]
struct ClaudeToolCallInfo {
    entry_index: usize,
    tool_name: String,
    tool_data: ClaudeToolData,
    content: String,
}

/// A single question from AskUserQuestion tool input.
#[derive(Deserialize, Serialize, Debug, Clone, PartialEq)]
pub struct AskUserQuestionInputItem {
    pub question: String,
    pub header: String,
    pub options: Vec<AskUserQuestionInputOption>,
    #[serde(rename = "multiSelect")]
    pub multi_select: bool,
}

/// An option for an AskUserQuestion question.
#[derive(Deserialize, Serialize, Debug, Clone, PartialEq)]
pub struct AskUserQuestionInputOption {
    pub label: String,
    pub description: String,
}

#[derive(Deserialize, Serialize, Debug, Clone, PartialEq)]
pub struct ClaudeTodoItem {
    #[serde(default)]
    pub id: Option<String>,
    pub content: String,
    pub status: String,
    #[serde(default)]
    pub priority: Option<String>,
    #[serde(default, rename = "activeForm", alias = "active_form")]
    pub active_form: Option<String>,
}

#[derive(Deserialize, Serialize, Debug, Clone, PartialEq)]
pub struct ClaudeEditItem {
    pub old_string: Option<String>,
    pub new_string: Option<String>,
}

impl ClaudeToolData {
    pub fn get_name(&self) -> &str {
        match self {
            ClaudeToolData::TodoWrite { .. } => "TodoWrite",
            ClaudeToolData::Task { .. } => "Task",
            ClaudeToolData::Glob { .. } => "Glob",
            ClaudeToolData::LS { .. } => "LS",
            ClaudeToolData::Read { .. } => "Read",
            ClaudeToolData::Bash { .. } => "Bash",
            ClaudeToolData::Grep { .. } => "Grep",
            ClaudeToolData::ExitPlanMode { .. } => "ExitPlanMode",
            ClaudeToolData::Edit { .. } => "Edit",
            ClaudeToolData::MultiEdit { .. } => "MultiEdit",
            ClaudeToolData::Write { .. } => "Write",
            ClaudeToolData::NotebookEdit { .. } => "NotebookEdit",
            ClaudeToolData::WebFetch { .. } => "WebFetch",
            ClaudeToolData::WebSearch { .. } => "WebSearch",
            ClaudeToolData::TodoRead { .. } => "TodoRead",
            ClaudeToolData::EnterPlanMode { .. } => "EnterPlanMode",
            ClaudeToolData::TodoTaskCreate { .. } => "TaskCreate",
            ClaudeToolData::TodoTaskUpdate { .. } => "TaskUpdate",
            ClaudeToolData::Oracle { .. } => "Oracle",
            ClaudeToolData::Mermaid { .. } => "Mermaid",
            ClaudeToolData::CodebaseSearchAgent { .. } => "CodebaseSearchAgent",
            ClaudeToolData::UndoEdit { .. } => "UndoEdit",
            ClaudeToolData::AskUserQuestion { .. } => "AskUserQuestion",
            ClaudeToolData::Unknown { data } => data
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::logs::utils::{EntryIndexProvider, patch::extract_normalized_entry_from_patch};

    fn override_config(model_id: Option<&str>) -> ExecutorConfig {
        ExecutorConfig {
            executor: BaseCodingAgent::ClaudeCode,
            variant: None,
            model_id: model_id.map(str::to_string),
            agent_id: None,
            reasoning_id: None,
            permission_policy: None,
        }
    }

    #[test]
    fn headed_seed_prompt_telegram_gate_truth_table() {
        const BASE: &str = "Implement the feature.";
        const BRANCH: &str = "vk/9999-foo";

        // (telegram_channel = true, resume = false): initial seed launch with the
        // option on -> the reporting instruction is appended.
        let enabled = build_headed_seed_prompt(BASE, true, false, BRANCH);
        let expected = format!(
            "{BASE}{}",
            TELEGRAM_REPORT_INSTRUCTION_TEMPLATE.replace("{branch}", BRANCH)
        );
        assert_eq!(enabled, expected);
        // The literal branch name and the reporting directive must both be present.
        assert!(enabled.contains("vk/9999-foo"));
        assert!(enabled.contains(
            "Report your progress to BOTH your console/transcript output AND your Telegram channel"
        ));

        // Every other combination returns the prompt byte-identical.
        // (true, resume = true): a resumed follow-up -> NOT appended (initial-only).
        assert_eq!(build_headed_seed_prompt(BASE, true, true, BRANCH), BASE);
        // (false, _): option off -> never appended, regardless of resume.
        assert_eq!(build_headed_seed_prompt(BASE, false, false, BRANCH), BASE);
        assert_eq!(build_headed_seed_prompt(BASE, false, true, BRANCH), BASE);
    }

    #[test]
    fn native_prompt_suggestion_is_hidden_and_scoped() {
        let mut args = vec!["@anthropic-ai/claude-code@latest".to_string(), "-p".into()];
        assert!(super::should_request_prediction(&args, "check", false));
        assert!(!super::should_request_prediction(
            &args,
            "<!-- hivekanban:auto-tick -->",
            false
        ));
        assert!(!super::should_request_prediction(&[], "check", false));
        args.push("--prompt-suggestions=false".into());
        assert!(!super::should_request_prediction(&args, "check", false));
        let mut processor = ClaudeLogProcessor::new();
        let idx = EntryIndexProvider::test_new();
        let long = "Review both changes and preserve the existing restrictions. ".repeat(8);
        let event: ClaudeJson = serde_json::from_value(
            serde_json::json!({"type":"prompt_suggestion","suggestion":long}),
        )
        .unwrap();
        let entries = patches_to_entries(&processor.normalize_entries(&event, "/repo", &idx));
        assert_eq!(
            entries[0].metadata.as_ref().unwrap()["prompt_suggestion"],
            long.trim()
        );
        for (payload, valid) in [
            (
                r#"{"type":"prompt_suggestion","suggestion":"Review the patch"}"#,
                true,
            ),
            (r#"{"type":"prompt_suggestion","suggestion":"x\ny"}"#, false),
            (
                r#"{"type":"prompt_suggestion","suggestion":"child","parent_tool_use_id":"a"}"#,
                false,
            ),
        ] {
            let event: ClaudeJson = serde_json::from_str(payload).unwrap();
            let entries = patches_to_entries(&processor.normalize_entries(&event, "/repo", &idx));
            if valid {
                assert!(matches!(
                    entries[0].entry_type,
                    NormalizedEntryType::TurnComplete
                ));
                assert_eq!(
                    entries[0].metadata.as_ref().unwrap()["prompt_suggestion"],
                    "Review the patch"
                );
                assert!(entries[0].content.is_empty());
            } else {
                assert!(entries.is_empty());
            }
        }
    }

    #[test]
    fn headed_local_binary_defaults_on() {
        // Deserializing an empty headed config leaves `local_binary` unset, and
        // the accessor treats unset as enabled — so a headed session spawns the
        // operator's local `claude` install by default rather than the pinned
        // npx package the headless path uses.
        let headed: ClaudeCodeHeaded = serde_json::from_str("{}").unwrap();
        assert_eq!(headed.local_binary, None);
        assert!(headed.local_binary_enabled());

        // Explicit values are honoured (disable to fall back to the npx package).
        let off: ClaudeCodeHeaded = serde_json::from_str(r#"{"local_binary": false}"#).unwrap();
        assert!(!off.local_binary_enabled());
        let on: ClaudeCodeHeaded = serde_json::from_str(r#"{"local_binary": true}"#).unwrap();
        assert!(on.local_binary_enabled());

        // The local binary is the bare `claude` command (resolved on PATH); the
        // container swaps it in via `base_command_override`.
        assert_eq!(LOCAL_CLAUDE_BINARY, "claude");
    }

    #[test]
    fn headed_open_terminal_defaults_on() {
        // Missing field: the serde default makes `open_terminal` true, so a
        // headed session opens a terminal window unless the operator opts out.
        // (The field is a bool — not Option — so schemars emits `default: true`
        // and the UI checkbox renders checked.)
        let headed: ClaudeCodeHeaded = serde_json::from_str("{}").unwrap();
        assert!(headed.open_terminal);
        assert!(headed.open_terminal_enabled());

        // Explicit values are honoured.
        let off: ClaudeCodeHeaded = serde_json::from_str(r#"{"open_terminal": false}"#).unwrap();
        assert!(!off.open_terminal_enabled());
        let on: ClaudeCodeHeaded = serde_json::from_str(r#"{"open_terminal": true}"#).unwrap();
        assert!(on.open_terminal_enabled());
    }

    #[test]
    fn default_model_sentinel_omits_model_flag() {
        // Sentinel + blank values mean "use Claude's default" (omit --model).
        assert!(is_default_model(DEFAULT_MODEL_ID));
        assert!(is_default_model(""));
        assert!(is_default_model("   "));
        assert!(!is_default_model("opus"));
        assert!(!is_default_model("opus[1m]"));

        // The discovered default selection is the sentinel, and it appears in the
        // model list (so the UI can show/select "Default (latest)").
        let opts = default_discovered_options();
        assert_eq!(
            opts.model_selector.default_model.as_deref(),
            Some(DEFAULT_MODEL_ID)
        );
        assert!(
            opts.model_selector
                .models
                .iter()
                .any(|m| m.id == DEFAULT_MODEL_ID && !m.reasoning_options.is_empty()),
            "Default option should exist and keep effort options"
        );

        // apply_overrides: sentinel -> no model; a real id -> set verbatim.
        let mut cc: ClaudeCode = serde_json::from_value(serde_json::json!({})).unwrap();
        cc.apply_overrides(&override_config(Some(DEFAULT_MODEL_ID)));
        assert!(cc.model.is_none(), "sentinel must omit --model");

        let mut cc2: ClaudeCode = serde_json::from_value(serde_json::json!({})).unwrap();
        cc2.apply_overrides(&override_config(Some("opus")));
        assert_eq!(cc2.model.as_deref(), Some("opus"));
    }

    #[test]
    fn normalizes_delivery_receipt_without_replaying_user_input() {
        let event: ClaudeJson=serde_json::from_value(serde_json::json!({"type":"hivekanban_image_delivery","delivery":{"transport":"claude_stdin","native":1,"links":2},"ok":true})).unwrap();
        let patches = ClaudeLogProcessor::new().normalize_entries(
            &event,
            "/repo",
            &EntryIndexProvider::test_new(),
        );
        let entries = patches_to_entries(&patches);
        assert_eq!(entries.len(), 1);
        assert_eq!(
            entries[0].metadata.as_ref().unwrap()["image_delivery"]["native"],
            1
        );
    }

    #[test]
    fn image_replay_is_recognized_without_echoing_the_prompt_or_image() {
        for replay in [true, false] {
            let line = serde_json::json!({
                "type": "user", "isReplay": replay, "parent_tool_use_id": null,
                "message": {"role": "user", "content": [
                    {"type":"text","text":"check the screenshot"},
                    {"type":"image","source":{"type":"base64","media_type":"image/png","data":"YWJj"}}
                ]}
            }).to_string();
            let redacted = crate::agent_input::redact_images(&line);
            for input in [line.as_str(), redacted.as_ref()] {
                let event: ClaudeJson = serde_json::from_str(input).unwrap();
                assert!(matches!(event, ClaudeJson::User { is_replay, .. } if is_replay == replay));
                assert!(!serde_json::to_string(&event).unwrap().contains("source"));
                let mut processor = ClaudeLogProcessor::new();
                let idx = EntryIndexProvider::test_new();
                assert!(
                    processor
                        .normalize_entries(&event, "/repo", &idx)
                        .is_empty()
                );
            }
        }
    }

    #[test]
    fn image_block_preserves_adjacent_assistant_text() {
        let event: ClaudeJson = serde_json::from_value(serde_json::json!({
            "type":"assistant","message":{"role":"assistant","content":[
                {"type":"image","source":{"type":"base64","data":"YWJj"}},
                {"type":"text","text":"done"}
            ]}
        }))
        .unwrap();
        let mut processor = ClaudeLogProcessor::new();
        let idx = EntryIndexProvider::test_new();
        let entries = patches_to_entries(&processor.normalize_entries(&event, "/repo", &idx));
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].content, "done");
    }

    /// Interactive-mode transcript records (camelCase `sessionId`, extra fields)
    /// must deserialize into the existing `ClaudeJson` variants so the headless
    /// normalizer can render them unchanged — and the bookkeeping-only record
    /// types must be skipped instead of rendered as "Unrecognized JSON message".
    #[test]
    fn transcript_records_map_to_claude_json() {
        // A real interactive transcript assistant line (trimmed): camelCase
        // sessionId, message payload identical to headless stream-json.
        let line = r#"{"type":"assistant","sessionId":"11111111-1111-1111-1111-111111111111","uuid":"u1","parentUuid":"p0","cwd":"/repo","gitBranch":"vk/x","timestamp":"2026-01-01T00:00:00Z","message":{"id":"m1","type":"message","role":"assistant","model":"claude-opus-4-8","content":[{"type":"text","text":"hello"}],"stop_reason":"end_turn"}}"#;
        let parsed: ClaudeJson = serde_json::from_str(line).expect("transcript assistant parses");
        assert!(
            matches!(parsed, ClaudeJson::Assistant { .. }),
            "transcript assistant should map to ClaudeJson::Assistant, got {parsed:?}"
        );

        let mut processor = ClaudeLogProcessor::new();
        let idx = EntryIndexProvider::test_new();
        let patches = processor.normalize_entries(&parsed, "/repo", &idx);
        let entries = patches_to_entries(&patches);
        assert!(
            entries.iter().any(
                |e| matches!(e.entry_type, NormalizedEntryType::AssistantMessage)
                    && e.content.contains("hello")
            ),
            "assistant text should normalize, got {entries:?}"
        );

        // Interactive-only bookkeeping types are skipped by the normalizer.
        for t in [
            "mode",
            "permission-mode",
            "file-history-snapshot",
            "ai-title",
            "last-prompt",
        ] {
            assert!(
                is_transcript_only_record_type(t),
                "{t} should be treated as transcript-only"
            );
        }
        assert!(!is_transcript_only_record_type("assistant"));
        assert!(!is_transcript_only_record_type("user"));

        // A bookkeeping record produces no rendered entry.
        let mode_line = r#"{"type":"permission-mode","permissionMode":"bypassPermissions","sessionId":"11111111-1111-1111-1111-111111111111"}"#;
        let mode_json: ClaudeJson = serde_json::from_str(mode_line).unwrap();
        let mut p2 = ClaudeLogProcessor::new();
        let mode_patches =
            p2.normalize_entries(&mode_json, "/repo", &EntryIndexProvider::test_new());
        assert!(
            patches_to_entries(&mode_patches).is_empty(),
            "permission-mode record should be skipped"
        );

        // queue-operation records (queued-prompt bookkeeping) are skipped for
        // every operation value — keyed on the record `type`, not `operation`.
        assert!(is_transcript_only_record_type("queue-operation"));
        for op_line in [
            r#"{"type":"queue-operation","operation":"enqueue","content":"do the thing","sessionId":"11111111-1111-1111-1111-111111111111","timestamp":"2026-01-01T00:00:00Z"}"#,
            r#"{"type":"queue-operation","operation":"remove","content":"do the thing","sessionId":"11111111-1111-1111-1111-111111111111","timestamp":"2026-01-01T00:00:01Z"}"#,
        ] {
            let qj: ClaudeJson = serde_json::from_str(op_line).unwrap();
            assert!(
                matches!(qj, ClaudeJson::Unknown { .. }),
                "queue-operation should stay on the Unknown path, got {qj:?}"
            );
            let mut pq = ClaudeLogProcessor::new();
            let q_patches = pq.normalize_entries(&qj, "/repo", &EntryIndexProvider::test_new());
            assert!(
                patches_to_entries(&q_patches).is_empty(),
                "queue-operation record should be skipped: {op_line}"
            );
        }

        // Headless stream-json heartbeat frames update a single non-visible
        // Heartbeat slot in-place rather than rendering Unrecognized JSON message.
        for heartbeat in ["keep_alive", "keep-alive", "ping"] {
            assert!(
                !is_transcript_only_record_type(heartbeat),
                "{heartbeat} should route to HeartbeatTracker instead of silent skip"
            );
            assert!(
                crate::logs::utils::is_heartbeat_record_type(heartbeat),
                "{heartbeat} must be recognized as a heartbeat"
            );
        }
        let ka_json: ClaudeJson = serde_json::from_str(r#"{"type":"keep_alive"}"#).unwrap();
        let mut p_ka = ClaudeLogProcessor::new();
        let ka_idx = EntryIndexProvider::test_new();
        let ka_patches_1 = p_ka.normalize_entries(&ka_json, "/repo", &ka_idx);
        let ka_entries_1 = patches_to_entries(&ka_patches_1);
        assert_eq!(ka_entries_1.len(), 1);
        assert!(matches!(
            ka_entries_1[0].entry_type,
            NormalizedEntryType::Heartbeat { count: 1 }
        ));
        let ka_patches_2 = p_ka.normalize_entries(&ka_json, "/repo", &ka_idx);
        let ka_entries_2 = patches_to_entries(&ka_patches_2);
        assert!(matches!(
            ka_entries_2[0].entry_type,
            NormalizedEntryType::Heartbeat { count: 2 }
        ));

        // Regression: a genuinely unknown type still renders one "Unrecognized
        // JSON message" entry.
        assert!(!is_transcript_only_record_type("totally-made-up"));
        let unknown_line =
            r#"{"type":"totally-made-up","sessionId":"11111111-1111-1111-1111-111111111111"}"#;
        let unknown_json: ClaudeJson = serde_json::from_str(unknown_line).unwrap();
        let mut p3 = ClaudeLogProcessor::new();
        let unknown_patches =
            p3.normalize_entries(&unknown_json, "/repo", &EntryIndexProvider::test_new());
        let unknown_entries = patches_to_entries(&unknown_patches);
        assert_eq!(
            unknown_entries.len(),
            1,
            "unknown type should render exactly one entry, got {unknown_entries:?}"
        );
        assert!(
            unknown_entries[0]
                .content
                .contains("Unrecognized JSON message"),
            "unknown type should render an Unrecognized JSON message entry, got {unknown_entries:?}"
        );

        let steer_line = r#"{"type":"hivekanban_user_steer","content":"Focus on tests","timestamp":"2026-12-09T00:00:00Z"}"#;
        let steer_json: ClaudeJson = serde_json::from_str(steer_line).unwrap();
        let mut p_steer = ClaudeLogProcessor::new();
        let steer_patches =
            p_steer.normalize_entries(&steer_json, "/repo", &EntryIndexProvider::test_new());
        let steer_entries = patches_to_entries(&steer_patches);
        assert_eq!(steer_entries.len(), 1);
        assert!(matches!(
            steer_entries[0].entry_type,
            NormalizedEntryType::UserMessage
        ));
        assert_eq!(steer_entries[0].content, "Focus on tests");
        assert_eq!(
            steer_entries[0].metadata,
            Some(serde_json::json!({ "steer": true }))
        );
    }

    #[test]
    fn test_tool_progress_updates_in_place_and_completes_on_tool_result() {
        let mut processor = ClaudeLogProcessor::new();
        let provider = EntryIndexProvider::test_new();

        let tool_use: ClaudeJson = serde_json::from_str(
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"cargo test"}}]}}"#,
        )
        .unwrap();
        let _ = processor.normalize_entries(&tool_use, "/repo", &provider);

        let p1: ClaudeJson = serde_json::from_str(
            r#"{"type":"tool_progress","tool_use_id":"toolu_1-heartbeat-0","parent_tool_use_id":"toolu_1","tool_name":"Bash","elapsed_time_seconds":90,"heartbeat":true,"session_id":"sess_1"}"#,
        )
        .unwrap();
        let patches1 = processor.normalize_entries(&p1, "/repo", &provider);
        let entries1 = patches_to_entries(&patches1);
        assert_eq!(entries1.len(), 2);
        assert_eq!(entries1[0].content, "Bash running (90s)...");
        assert!(matches!(
            entries1[1].entry_type,
            NormalizedEntryType::Heartbeat { count: 1 }
        ));
        assert_eq!(
            ClaudeLogProcessor::extract_session_id(&p1),
            Some("sess_1".to_string())
        );

        let p2: ClaudeJson = serde_json::from_str(
            r#"{"type":"tool_progress","tool_use_id":"toolu_1-heartbeat-1","parent_tool_use_id":"toolu_1","tool_name":"Bash","elapsed_time_seconds":150.4,"heartbeat":true}"#,
        )
        .unwrap();
        assert!(
            matches!(p2, ClaudeJson::ToolProgress { .. }),
            "p2 was {p2:?}"
        );
        let patches2 = processor.normalize_entries(&p2, "/repo", &provider);
        assert_eq!(patches2.len(), 2);
        let (idx2, entry2) = extract_normalized_entry_from_patch(&patches2[0]).unwrap();
        let (idx1, _) = extract_normalized_entry_from_patch(&patches1[0]).unwrap();
        assert_eq!(idx2, idx1);
        assert_eq!(entry2.content, "Bash running (150s)...");
        let (hb_idx1, _) = extract_normalized_entry_from_patch(&patches1[1]).unwrap();
        let (hb_idx2, hb_entry2) = extract_normalized_entry_from_patch(&patches2[1]).unwrap();
        assert_eq!(hb_idx2, hb_idx1);
        assert!(matches!(
            hb_entry2.entry_type,
            NormalizedEntryType::Heartbeat { count: 2 }
        ));

        let tool_result: ClaudeJson = serde_json::from_str(
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"ok","is_error":false}]}}"#,
        )
        .unwrap();
        let patches3 = processor.normalize_entries(&tool_result, "/repo", &provider);
        let completed = patches3
            .iter()
            .filter_map(extract_normalized_entry_from_patch)
            .find(|(idx, _)| *idx == idx1)
            .expect("progress entry should be updated on ToolResult");
        assert_eq!(completed.1.content, "Bash completed (150s)");
    }

    #[test]
    fn test_background_bash_task_notification_keeps_command_run() {
        let mut processor = ClaudeLogProcessor::new();
        let provider = EntryIndexProvider::test_new();

        let tool_use: ClaudeJson = serde_json::from_str(
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_bg_1","name":"Bash","input":{"command":"cargo test --lib","run_in_background":true}}]}}"#,
        )
        .unwrap();
        let _ = processor.normalize_entries(&tool_use, "/repo", &provider);

        let progress: ClaudeJson = serde_json::from_str(
            r#"{"type":"tool_progress","tool_use_id":"toolu_bg_1-heartbeat-0","parent_tool_use_id":"toolu_bg_1","tool_name":"Bash","elapsed_time_seconds":30,"heartbeat":true}"#,
        )
        .unwrap();
        let _ = processor.normalize_entries(&progress, "/repo", &provider);

        let notification: ClaudeJson = serde_json::from_str(
            r#"{"type":"system","subtype":"task_notification","tool_use_id":"toolu_bg_1","status":"completed","summary":"Background command \"cargo test --lib\" completed"}"#,
        )
        .unwrap();
        let patches = processor.normalize_entries(&notification, "/repo", &provider);
        let entries = patches_to_entries(&patches);
        assert!(matches!(
            &entries[0].entry_type,
            NormalizedEntryType::ToolUse {
                action_type: ActionType::CommandRun { command, .. },
                status: ToolStatus::Success,
                ..
            } if command == "cargo test --lib"
        ));
        assert_eq!(entries[1].content, "Bash completed (30s)");
    }

    fn patches_to_entries(patches: &[json_patch::Patch]) -> Vec<NormalizedEntry> {
        patches
            .iter()
            .filter_map(|patch| extract_normalized_entry_from_patch(patch).map(|(_, entry)| entry))
            .collect()
    }

    fn normalize_helper(
        processor: &mut ClaudeLogProcessor,
        json: &ClaudeJson,
        worktree: &str,
    ) -> Vec<NormalizedEntry> {
        let provider = EntryIndexProvider::test_new();
        let patches = processor.normalize_entries(json, worktree, &provider);
        patches_to_entries(&patches)
    }

    fn normalize(json: &ClaudeJson, worktree: &str) -> Vec<NormalizedEntry> {
        let mut processor = ClaudeLogProcessor::new();
        normalize_helper(&mut processor, json, worktree)
    }

    #[test]
    fn test_claude_json_parsing() {
        let system_json =
            r#"{"type":"system","subtype":"init","session_id":"abc123","model":"claude-sonnet-4"}"#;
        let parsed: ClaudeJson = serde_json::from_str(system_json).unwrap();

        // System messages no longer extract session_id
        assert_eq!(ClaudeLogProcessor::extract_session_id(&parsed), None);

        let entries = normalize(&parsed, "");
        assert_eq!(entries.len(), 0);

        let assistant_json = r#"
        {"type":"assistant","message":{"type":"message","role":"assistant","model":"claude-sonnet-4-20250514","content":[{"type":"text","text":"Hi! I'm Claude Code."}]}}"#;
        let parsed: ClaudeJson = serde_json::from_str(assistant_json).unwrap();
        let entries = normalize(&parsed, "");

        assert_eq!(entries.len(), 2);
        assert!(matches!(
            entries[0].entry_type,
            NormalizedEntryType::SystemMessage
        ));
        assert_eq!(
            entries[0].content,
            "System initialized with model: claude-sonnet-4-20250514"
        );
    }

    #[test]
    fn test_assistant_message_parsing() {
        let assistant_json = r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hello world"}]},"session_id":"abc123"}"#;
        let parsed: ClaudeJson = serde_json::from_str(assistant_json).unwrap();

        let entries = normalize(&parsed, "");
        assert_eq!(entries.len(), 1);
        assert!(matches!(
            entries[0].entry_type,
            NormalizedEntryType::AssistantMessage
        ));
        assert_eq!(entries[0].content, "Hello world");
    }

    #[test]
    fn turn_duration_emits_seconds_and_turn_complete_marker() {
        // turn_duration -> a visible "Turn completed in X.Xs" system message,
        // then the (invisible) TurnComplete marker as the LAST entry.
        let turn_duration =
            r#"{"type":"system","subtype":"turn_duration","durationMs":22404,"messageCount":17}"#;
        let entries = normalize(&serde_json::from_str(turn_duration).unwrap(), "");
        assert!(
            entries.iter().any(
                |e| matches!(e.entry_type, NormalizedEntryType::SystemMessage)
                    && e.content == "Turn completed in 22.4s"
            ),
            "should render the duration in seconds, got {entries:?}"
        );
        assert!(
            matches!(
                entries.last().map(|e| &e.entry_type),
                Some(NormalizedEntryType::TurnComplete)
            ),
            "TurnComplete marker must be the last entry, got {entries:?}"
        );

        // A plain assistant end_turn no longer emits the marker on its own (the
        // marker now rides on the trailing turn_duration record).
        let end_turn = r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"done"}],"stop_reason":"end_turn"}}"#;
        let entries = normalize(&serde_json::from_str(end_turn).unwrap(), "");
        assert!(
            !entries
                .iter()
                .any(|e| matches!(e.entry_type, NormalizedEntryType::TurnComplete)),
            "assistant end_turn alone must not emit a TurnComplete marker"
        );
    }

    #[test]
    fn test_result_message_emits_final_text_if_not_seen() {
        let result_json = r#"{"type":"result","subtype":"success","is_error":false,"duration_ms":6059,"result":"Final result"}"#;
        let parsed: ClaudeJson = serde_json::from_str(result_json).unwrap();

        let entries = normalize(&parsed, "");
        assert_eq!(entries.len(), 1);
        assert!(matches!(
            entries[0].entry_type,
            NormalizedEntryType::AssistantMessage
        ));
        assert_eq!(entries[0].content, "Final result");
    }

    #[test]
    fn test_thinking_content() {
        let thinking_json = r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"thinking","thinking":"Let me think about this..."}]}}"#;
        let parsed: ClaudeJson = serde_json::from_str(thinking_json).unwrap();

        let entries = normalize(&parsed, "");
        assert_eq!(entries.len(), 1);
        assert!(matches!(
            entries[0].entry_type,
            NormalizedEntryType::Thinking
        ));
        assert_eq!(entries[0].content, "Let me think about this...");
    }

    #[test]
    fn test_todo_tool_empty_list() {
        // Test TodoWrite with empty todo list
        let empty_data = ClaudeToolData::TodoWrite { todos: vec![] };

        let action_type =
            ClaudeLogProcessor::extract_action_type(&empty_data, "/tmp/test-worktree");
        let result = ClaudeLogProcessor::generate_concise_content(
            &empty_data,
            &action_type,
            "/tmp/test-worktree",
        );

        assert_eq!(result, "TODO list updated");
    }

    #[test]
    fn test_glob_tool_content_extraction() {
        // Test Glob with pattern and path
        let glob_data = ClaudeToolData::Glob {
            pattern: "**/*.ts".to_string(),
            path: Some("/tmp/test-worktree/src".to_string()),
            limit: None,
        };

        let action_type = ClaudeLogProcessor::extract_action_type(&glob_data, "/tmp/test-worktree");
        let result = ClaudeLogProcessor::generate_concise_content(
            &glob_data,
            &action_type,
            "/tmp/test-worktree",
        );

        assert_eq!(result, "**/*.ts");
    }

    #[test]
    fn test_glob_tool_pattern_only() {
        // Test Glob with pattern only
        let glob_data = ClaudeToolData::Glob {
            pattern: "*.js".to_string(),
            path: None,
            limit: None,
        };

        let action_type = ClaudeLogProcessor::extract_action_type(&glob_data, "/tmp/test-worktree");
        let result = ClaudeLogProcessor::generate_concise_content(
            &glob_data,
            &action_type,
            "/tmp/test-worktree",
        );

        assert_eq!(result, "*.js");
    }

    #[test]
    fn test_ls_tool_content_extraction() {
        // Test LS with path
        let ls_data = ClaudeToolData::LS {
            path: "/tmp/test-worktree/components".to_string(),
        };

        let action_type = ClaudeLogProcessor::extract_action_type(&ls_data, "/tmp/test-worktree");
        let result = ClaudeLogProcessor::generate_concise_content(
            &ls_data,
            &action_type,
            "/tmp/test-worktree",
        );

        assert_eq!(result, "List directory: components");
    }

    #[test]
    fn test_path_relative_conversion() {
        // Test with relative path (should remain unchanged)
        let relative_result = make_path_relative("src/main.rs", "/tmp/test-worktree");
        assert_eq!(relative_result, "src/main.rs");

        // Test with absolute path (should become relative if possible)
        let test_worktree = "/tmp/test-worktree";
        let absolute_path = format!("{test_worktree}/src/main.rs");
        let absolute_result = make_path_relative(&absolute_path, test_worktree);
        assert_eq!(absolute_result, "src/main.rs");
    }

    #[tokio::test]
    async fn test_streaming_patch_generation() {
        use std::sync::Arc;

        use workspace_utils::msg_store::MsgStore;

        let executor = ClaudeCode {
            claude_code_router: Some(false),
            plan: None,
            approvals: None,
            model: None,
            effort: None,
            agent: None,
            append_prompt: AppendPrompt::default(),
            dangerously_skip_permissions: None,
            cmd: crate::command::CmdOverrides {
                base_command_override: None,
                additional_params: None,
                env: None,
            },
            approvals_service: None,
            disable_api_key: None,
        };
        let msg_store = Arc::new(MsgStore::new());
        let current_dir = std::path::PathBuf::from("/tmp/test-worktree");

        // Push some test messages
        msg_store.push_stdout(
            r#"{"type":"system","subtype":"init","session_id":"test123"}"#.to_string(),
        );
        msg_store.push_stdout(r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hello"}]}}"#.to_string());
        msg_store.push_finished();

        // Start normalization (this spawns async task)
        executor.normalize_logs(msg_store.clone(), &current_dir);

        // Give some time for async processing
        tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;

        // Check that the history now contains patch messages
        let history = msg_store.get_history();
        let patch_count = history
            .iter()
            .filter(|msg| matches!(msg, workspace_utils::log_msg::LogMsg::JsonPatch(_)))
            .count();
        assert!(
            patch_count > 0,
            "Expected JsonPatch messages to be generated from streaming processing"
        );
    }

    #[test]
    fn interactive_resume_command_has_resume_flag_and_no_empty_positional() {
        let claude = ClaudeCode {
            append_prompt: AppendPrompt::default(),
            claude_code_router: Some(false),
            plan: None,
            approvals: None,
            model: None,
            effort: None,
            agent: None,
            dangerously_skip_permissions: None,
            disable_api_key: None,
            cmd: crate::command::CmdOverrides {
                base_command_override: None,
                additional_params: None,
                env: None,
            },
            approvals_service: None,
        };
        let uuid = "11111111-1111-1111-1111-111111111111";

        // The resume command binds the session via --resume and carries NO
        // trailing positional (an empty positional would be read by Claude as a
        // one-shot print query instead of an interactive resume).
        let resume = claude.build_interactive_resume_command(uuid).unwrap();
        let resume_dbg = format!("{resume:?}");
        assert!(resume_dbg.contains("--resume"));
        assert!(resume_dbg.contains(uuid));
        assert!(
            !resume_dbg.contains("\"\""),
            "resume command must not contain an empty positional arg: {resume_dbg}"
        );

        // Contrast: build_interactive_command with an empty prompt DOES leave a
        // trailing empty positional — which is exactly why the resume variant
        // exists.
        let seeded = claude.build_interactive_command(uuid, "", true).unwrap();
        assert!(format!("{seeded:?}").contains("\"\""));
    }

    #[test]
    fn headed_approval_settings_embeds_command_and_denylist_matcher() {
        // approvals (Supervised) mode: approvals == true, plan == false.
        let settings =
            headed_approval_settings("curl -sS http://x/req --data-binary @-", true, false);
        let hook = &settings["hooks"]["PreToolUse"][0];
        // Deny-list matcher mirrors the headless "approvals" mode: safe read-only
        // tools are excluded, everything else is gated.
        let matcher = hook["matcher"].as_str().unwrap();
        assert!(matcher.contains("Read"));
        assert!(matcher.contains("Grep"));
        assert!(matcher.starts_with("^(?!"));
        // The command hook carries our exact curl invocation.
        let cmd = hook["hooks"][0]["command"].as_str().unwrap();
        assert_eq!(cmd, "curl -sS http://x/req --data-binary @-");
        assert_eq!(hook["hooks"][0]["type"].as_str().unwrap(), "command");
    }

    #[test]
    fn headed_approval_settings_plan_mode_gates_only_plan_and_question_tools() {
        // plan mode: only ExitPlanMode/AskUserQuestion are gated (everything else
        // auto-runs; `--permission-mode=plan` already blocks mutations), mirroring
        // the headless plan-mode `get_hooks` matcher.
        let settings =
            headed_approval_settings("curl -sS http://x/req --data-binary @-", false, true);
        let hook = &settings["hooks"]["PreToolUse"][0];
        let matcher = hook["matcher"].as_str().unwrap();
        assert_eq!(matcher, "^(ExitPlanMode|AskUserQuestion)$");
        // Same command-hook wiring regardless of mode.
        let cmd = hook["hooks"][0]["command"].as_str().unwrap();
        assert_eq!(cmd, "curl -sS http://x/req --data-binary @-");
        assert_eq!(hook["hooks"][0]["type"].as_str().unwrap(), "command");
    }

    #[test]
    fn headed_approval_settings_auto_mode_gates_only_ask_user_question() {
        // auto mode: only AskUserQuestion is gated so questionnaires surface in
        // HiveKanban even when the terminal runs hidden.
        let settings =
            headed_approval_settings("curl -sS http://x/req --data-binary @-", false, false);
        let hook = &settings["hooks"]["PreToolUse"][0];
        let matcher = hook["matcher"].as_str().unwrap();
        assert_eq!(matcher, "^AskUserQuestion$");
    }

    #[test]
    fn test_session_id_extraction() {
        let system_json = r#"{"type":"system","session_id":"test-session-123"}"#;
        let parsed: ClaudeJson = serde_json::from_str(system_json).unwrap();

        // System messages no longer extract session_id
        assert_eq!(ClaudeLogProcessor::extract_session_id(&parsed), None);

        let tool_use_json = r#"{"id":"t1","type":"tool_use","tool_name":"read","input":{},"session_id":"another-session"}"#;
        let parsed_tool: ClaudeJson = serde_json::from_str(tool_use_json).unwrap();

        assert_eq!(
            ClaudeLogProcessor::extract_session_id(&parsed_tool),
            Some("another-session".to_string())
        );
    }

    #[test]
    fn test_amp_tool_aliases_create_file_and_edit_file() {
        // Amp "create_file" should deserialize into Write with alias field "path"
        let assistant_with_create = r#"{
            "type":"assistant",
            "message":{
                "role":"assistant",
                "content":[
                    {"type":"tool_use","id":"t1","name":"create_file","input":{"path":"/tmp/work/src/new.txt","content":"hello"}}
                ]
            }
        }"#;
        let parsed: ClaudeJson = serde_json::from_str(assistant_with_create).unwrap();
        let entries = normalize(&parsed, "/tmp/work");
        assert_eq!(entries.len(), 1);
        match &entries[0].entry_type {
            NormalizedEntryType::ToolUse { action_type, .. } => match action_type {
                ActionType::FileEdit { path, .. } => assert_eq!(path, "src/new.txt"),
                other => panic!("Expected FileEdit, got {other:?}"),
            },
            other => panic!("Expected ToolUse, got {other:?}"),
        }

        // Amp "edit_file" should deserialize into Edit with aliases for path/old_str/new_str
        let assistant_with_edit = r#"{
            "type":"assistant",
            "message":{
                "role":"assistant",
                "content":[
                    {"type":"tool_use","id":"t2","name":"edit_file","input":{"path":"/tmp/work/README.md","old_str":"foo","new_str":"bar"}}
                ]
            }
        }"#;
        let parsed_edit: ClaudeJson = serde_json::from_str(assistant_with_edit).unwrap();
        let entries = normalize(&parsed_edit, "/tmp/work");
        assert_eq!(entries.len(), 1);
        match &entries[0].entry_type {
            NormalizedEntryType::ToolUse { action_type, .. } => match action_type {
                ActionType::FileEdit { path, .. } => assert_eq!(path, "README.md"),
                other => panic!("Expected FileEdit, got {other:?}"),
            },
            other => panic!("Expected ToolUse, got {other:?}"),
        }
    }

    #[test]
    fn test_amp_tool_aliases_oracle_mermaid_codebase_undo() {
        // Oracle with task
        let oracle_json = r#"{
            "type":"assistant",
            "message":{
                "role":"assistant",
                "content":[
                    {"type":"tool_use","id":"t1","name":"oracle","input":{"task":"Assess project status"}}
                ]
            }
        }"#;
        let parsed: ClaudeJson = serde_json::from_str(oracle_json).unwrap();
        let entries = normalize(&parsed, "/tmp/work");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].content, "Oracle: `Assess project status`");

        // Mermaid with code
        let mermaid_json = r#"{
            "type":"assistant",
            "message":{
                "role":"assistant",
                "content":[
                    {"type":"tool_use","id":"t2","name":"mermaid","input":{"code":"graph TD; A-->B;"}}
                ]
            }
        }"#;
        let parsed: ClaudeJson = serde_json::from_str(mermaid_json).unwrap();
        let entries = normalize(&parsed, "/tmp/work");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].content, "Mermaid diagram");

        // CodebaseSearchAgent with query
        let csa_json = r#"{
            "type":"assistant",
            "message":{
                "role":"assistant",
                "content":[
                    {"type":"tool_use","id":"t3","name":"codebase_search_agent","input":{"query":"TODO markers"}}
                ]
            }
        }"#;
        let parsed: ClaudeJson = serde_json::from_str(csa_json).unwrap();
        let entries = normalize(&parsed, "/tmp/work");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].content, "Codebase search: `TODO markers`");

        // UndoEdit shows file path when available
        let undo_json = r#"{
            "type":"assistant",
            "message":{
                "role":"assistant",
                "content":[
                    {"type":"tool_use","id":"t4","name":"undo_edit","input":{"path":"README.md"}}
                ]
            }
        }"#;
        let parsed: ClaudeJson = serde_json::from_str(undo_json).unwrap();
        let entries = normalize(&parsed, "/tmp/work");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].content, "Undo edit: `README.md`");
    }

    #[test]
    fn test_amp_bash_and_task_content() {
        // Bash with alias field cmd
        let bash_json = r#"{
            "type":"assistant",
            "message":{
                "role":"assistant",
                "content":[
                    {"type":"tool_use","id":"t1","name":"bash","input":{"cmd":"echo hello"}}
                ]
            }
        }"#;
        let parsed: ClaudeJson = serde_json::from_str(bash_json).unwrap();
        let entries = normalize(&parsed, "/tmp/work");
        assert_eq!(entries.len(), 1);
        // Content should display the command
        assert_eq!(entries[0].content, "echo hello");

        // Task content should include description/prompt wrapped in backticks
        let task_json = r#"{
            "type":"assistant",
            "message":{
                "role":"assistant",
                "content":[
                    {"type":"tool_use","id":"t2","name":"task","input":{"subagent_type":"Task","prompt":"Add header to README"}}
                ]
            }
        }"#;
        let parsed: ClaudeJson = serde_json::from_str(task_json).unwrap();
        let entries = normalize(&parsed, "/tmp/work");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].content, "Task: `Add header to README`");
    }

    #[test]
    fn test_task_description_or_prompt_backticks() {
        // When description present, use it
        let with_desc = r#"{
            "type":"assistant",
            "message":{
                "role":"assistant",
                "content":[
                    {"type":"tool_use","id":"t3","name":"Task","input":{
                        "subagent_type":"Task",
                        "prompt":"Fallback prompt",
                        "description":"Primary description"
                    }}
                ]
            }
        }"#;
        let parsed: ClaudeJson = serde_json::from_str(with_desc).unwrap();
        let entries = normalize(&parsed, "/tmp/work");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].content, "Task: `Primary description`");

        // When description missing, fall back to prompt
        let no_desc = r#"{
            "type":"assistant",
            "message":{
                "role":"assistant",
                "content":[
                    {"type":"tool_use","id":"t4","name":"Task","input":{
                        "subagent_type":"Task",
                        "prompt":"Only prompt"
                    }}
                ]
            }
        }"#;
        let parsed: ClaudeJson = serde_json::from_str(no_desc).unwrap();
        let entries = normalize(&parsed, "/tmp/work");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].content, "Task: `Only prompt`");
    }

    #[test]
    fn test_tool_result_parsing_ignored() {
        let tool_result_json = r#"{"type":"tool_result","result":"File content here","is_error":false,"session_id":"test123"}"#;
        let parsed: ClaudeJson = serde_json::from_str(tool_result_json).unwrap();

        // Test session ID extraction from ToolResult still works
        assert_eq!(
            ClaudeLogProcessor::extract_session_id(&parsed),
            Some("test123".to_string())
        );

        // ToolResult messages should be ignored (produce no entries) until proper support is added
        let entries = normalize(&parsed, "");
        assert_eq!(entries.len(), 0);
    }

    #[test]
    fn test_content_item_tool_result_ignored() {
        let assistant_with_tool_result = r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_result","tool_use_id":"tool_123","content":"Operation completed","is_error":false}]}}"#;
        let parsed: ClaudeJson = serde_json::from_str(assistant_with_tool_result).unwrap();

        // ToolResult content items should be ignored (produce no entries) until proper support is added
        let entries = normalize(&parsed, "");
        assert_eq!(entries.len(), 0);
    }

    #[test]
    fn test_api_key_source_warning() {
        // Test with ANTHROPIC_API_KEY - should generate warning
        let system_with_env_key = r#"{"type":"system","subtype":"init","apiKeySource":"ANTHROPIC_API_KEY","session_id":"test123"}"#;
        let parsed: ClaudeJson = serde_json::from_str(system_with_env_key).unwrap();
        let entries = normalize(&parsed, "");

        assert_eq!(entries.len(), 1);
        assert!(matches!(
            entries[0].entry_type,
            NormalizedEntryType::ErrorMessage {
                error_type: NormalizedEntryError::Other,
            },
        ));
        assert_eq!(
            entries[0].content,
            "Claude Code + ANTHROPIC_API_KEY detected. Usage will be billed via Anthropic pay-as-you-go instead of your Claude subscription. If this is unintended, please select the `disable_api_key` checkbox in the conding-agent-configurations settings page."
        );

        // Test with managed API key source - should not generate warning
        let system_with_managed_key = r#"{"type":"system","subtype":"init","apiKeySource":"/login managed key","session_id":"test123"}"#;
        let parsed_managed: ClaudeJson = serde_json::from_str(system_with_managed_key).unwrap();
        let entries_managed = normalize(&parsed_managed, "");

        assert_eq!(entries_managed.len(), 0); // No warning for managed key

        // Test with other apiKeySource values - should not generate warning
        let system_other_key = r#"{"type":"system","subtype":"init","apiKeySource":"OTHER_KEY","session_id":"test123"}"#;
        let parsed_other: ClaudeJson = serde_json::from_str(system_other_key).unwrap();
        let entries_other = normalize(&parsed_other, "");

        assert_eq!(entries_other.len(), 0); // No warning for other keys

        // Test with missing apiKeySource - should not generate warning
        let system_no_key = r#"{"type":"system","subtype":"init","session_id":"test123"}"#;
        let parsed_no_key: ClaudeJson = serde_json::from_str(system_no_key).unwrap();
        let entries_no_key = normalize(&parsed_no_key, "");

        assert_eq!(entries_no_key.len(), 0); // No warning when field is missing
    }

    #[test]
    fn test_mixed_content_with_thinking_ignores_tool_result() {
        let complex_assistant_json = r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"thinking","thinking":"I need to read the file first"},{"type":"text","text":"I'll help you with that"},{"type":"tool_result","tool_use_id":"tool_789","content":"Success","is_error":false}]}}"#;
        let parsed: ClaudeJson = serde_json::from_str(complex_assistant_json).unwrap();

        let entries = normalize(&parsed, "");
        // Only thinking and text entries should be processed, tool_result ignored
        assert_eq!(entries.len(), 2);

        // Check thinking entry
        assert!(matches!(
            entries[0].entry_type,
            NormalizedEntryType::Thinking
        ));
        assert_eq!(entries[0].content, "I need to read the file first");

        // Check assistant message
        assert!(matches!(
            entries[1].entry_type,
            NormalizedEntryType::AssistantMessage
        ));
        assert_eq!(entries[1].content, "I'll help you with that");

        // ToolResult entry is ignored - no third entry
    }

    #[test]
    fn test_control_request_with_permission_suggestions() {
        let control_request_json = r#"{"type":"control_request","request_id":"f559d907-b139-475b-addd-79c05591eb99","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"./gradlew :web:testApi","timeout":300000,"description":"Run API tests"},"permission_suggestions":[{"type":"addRules","rules":[{"toolName":"Bash","ruleContent":"./gradlew :web:testApi:"}],"behavior":"allow","destination":"localSettings"}],"tool_use_id":"toolu_014PR3WXsJfiftSCbjcjEbeM"}}"#;
        let parsed: ClaudeJson = serde_json::from_str(control_request_json).unwrap();
        assert!(matches!(parsed, ClaudeJson::ControlRequest { .. }));
    }

    #[tokio::test]
    async fn test_background_subagent_hung_finalizes_to_timed_out_and_orders_stderr_last() {
        use workspace_utils::msg_store::MsgStore;

        let executor = ClaudeCode {
            claude_code_router: Some(false),
            plan: None,
            approvals: None,
            model: None,
            effort: None,
            agent: None,
            append_prompt: AppendPrompt::default(),
            dangerously_skip_permissions: None,
            cmd: crate::command::CmdOverrides {
                base_command_override: None,
                additional_params: None,
                env: None,
            },
            approvals_service: None,
            disable_api_key: None,
        };
        let msg_store = Arc::new(MsgStore::new());
        let current_dir = std::path::PathBuf::from("/tmp/test-worktree");

        msg_store.push_stdout(format!(
            "{}\n",
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"task_bg_1","name":"Task","input":{"subagent_type":"general-purpose","description":"Implement backup backend","prompt":"Implement backup","run_in_background":true}}]}}"#
        ));
        msg_store.push_stdout(format!(
            "{}\n",
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"task_bg_1","content":"Async agent launched successfully.","is_error":false}]}}"#
        ));
        msg_store.push_stdout(format!(
            "{}\n",
            r#"{"type":"assistant","parent_tool_use_id":"task_bg_1","message":{"role":"assistant","content":[{"type":"tool_use","id":"child_bash_1","name":"Bash","input":{"command":"find / -iname '*mockup*'"}}]}}"#
        ));
        msg_store.push_stdout(format!(
            "{}\n",
            r#"{"type":"result","subtype":"success","is_error":false,"result":"Main turn done."}"#
        ));
        msg_store.push(workspace_utils::log_msg::LogMsg::Stderr(
            "Background tasks still running 10m after the last turn (subagent \"Implement backup backend\"); stopping the session.\n".to_string(),
        ));
        msg_store.push_finished();

        for handle in executor.normalize_logs(msg_store.clone(), &current_dir) {
            handle.await.unwrap();
        }

        let mut latest = std::collections::BTreeMap::new();
        for msg in msg_store.get_history() {
            if let workspace_utils::log_msg::LogMsg::JsonPatch(patch) = msg
                && let Some((idx, entry)) =
                    crate::logs::utils::patch::extract_normalized_entry_from_patch(&patch)
            {
                latest.insert(idx, entry);
            }
        }

        let entries: Vec<NormalizedEntry> = latest.into_values().collect();
        let task_pos = entries
            .iter()
            .position(|e| {
                matches!(
                    e.entry_type,
                    NormalizedEntryType::ToolUse {
                        action_type: ActionType::TaskCreate { .. },
                        ..
                    }
                )
            })
            .expect("expected TaskCreate entry");
        let err_pos = entries
            .iter()
            .position(|e| matches!(e.entry_type, NormalizedEntryType::ErrorMessage { .. }))
            .expect("expected ErrorMessage entry");
        assert!(
            err_pos > task_pos,
            "stderr error (pos {err_pos}) must appear after task entry (pos {task_pos})"
        );

        match &entries[task_pos].entry_type {
            NormalizedEntryType::ToolUse {
                status,
                action_type: ActionType::TaskCreate { steps, .. },
                ..
            } => {
                assert!(
                    matches!(status, ToolStatus::TimedOut),
                    "expected TimedOut, got {status:?}"
                );
                let steps = steps.as_ref().expect("expected child step");
                assert_eq!(steps[0].status.as_deref(), Some("failed"));
            }
            other => panic!("unexpected entry: {other:?}"),
        }
    }

    #[tokio::test]
    async fn test_bg_wait_system_event_emits_background_wait_message() {
        use workspace_utils::msg_store::MsgStore;

        let executor = ClaudeCode {
            claude_code_router: Some(false),
            plan: None,
            approvals: None,
            model: None,
            effort: None,
            agent: None,
            append_prompt: AppendPrompt::default(),
            dangerously_skip_permissions: None,
            cmd: crate::command::CmdOverrides {
                base_command_override: None,
                additional_params: None,
                env: None,
            },
            approvals_service: None,
            disable_api_key: None,
        };
        let msg_store = Arc::new(MsgStore::new());
        let current_dir = std::path::PathBuf::from("/tmp/test-worktree");

        msg_store.push_stdout(format!(
            "{}\n",
            r#"{"type":"system","subtype":"hivekanban_bg_wait","summary":"Waiting for 1 background task(s) to finish"}"#
        ));
        msg_store.push_finished();

        for handle in executor.normalize_logs(msg_store.clone(), &current_dir) {
            handle.await.unwrap();
        }

        let entries: Vec<NormalizedEntry> = msg_store
            .get_history()
            .into_iter()
            .filter_map(|msg| match msg {
                workspace_utils::log_msg::LogMsg::JsonPatch(patch) => {
                    crate::logs::utils::patch::extract_normalized_entry_from_patch(&patch)
                        .map(|(_, entry)| entry)
                }
                _ => None,
            })
            .collect();

        assert!(entries.iter().any(|e| {
            matches!(e.entry_type, NormalizedEntryType::SystemMessage)
                && e.content == "Waiting for 1 background task(s) to finish"
        }));
    }

    #[test]
    fn test_background_subagent_task_notification_success_and_stopped() {
        let mut processor = ClaudeLogProcessor::new();
        let provider = EntryIndexProvider::test_new();

        let launch: ClaudeJson = serde_json::from_str(
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"task_bg_ok","name":"Task","input":{"subagent_type":"explore","description":"Scan crate","run_in_background":true}},{"type":"tool_use","id":"task_bg_stop","name":"Task","input":{"subagent_type":"explore","description":"Stopped task","run_in_background":true}}]}}"#,
        )
        .unwrap();
        let _ = processor.normalize_entries(&launch, "/repo", &provider);

        let bg_ack: ClaudeJson = serde_json::from_str(
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"task_bg_ok","content":"Async agent launched successfully.","is_error":false},{"type":"tool_result","tool_use_id":"task_bg_stop","content":"Async agent launched successfully.","is_error":false}]}}"#,
        )
        .unwrap();
        let ack_entries =
            patches_to_entries(&processor.normalize_entries(&bg_ack, "/repo", &provider));
        assert!(ack_entries.iter().all(|e| matches!(
            e.entry_type,
            NormalizedEntryType::ToolUse {
                status: ToolStatus::Created,
                ..
            }
        )));

        let notif_ok: ClaudeJson = serde_json::from_str(
            r#"{"type":"system","subtype":"task_notification","tool_use_id":"task_bg_ok","status":"completed","summary":"Found 3 files"}"#,
        )
        .unwrap();
        let ok_entries =
            patches_to_entries(&processor.normalize_entries(&notif_ok, "/repo", &provider));
        match &ok_entries[0].entry_type {
            NormalizedEntryType::ToolUse {
                status,
                action_type:
                    ActionType::TaskCreate {
                        description,
                        result: Some(res),
                        ..
                    },
                ..
            } => {
                assert!(matches!(status, ToolStatus::Success));
                assert_eq!(description, "Task: `Scan crate`");
                assert_eq!(res.value.as_str(), Some("Found 3 files"));
            }
            other => panic!("expected TaskCreate success, got {other:?}"),
        }

        let notif_stop: ClaudeJson = serde_json::from_str(
            r#"{"type":"system","subtype":"task_notification","tool_use_id":"task_bg_stop","status":"stopped","summary":"Timed out"}"#,
        )
        .unwrap();
        let stop_entries =
            patches_to_entries(&processor.normalize_entries(&notif_stop, "/repo", &provider));
        assert!(matches!(
            stop_entries[0].entry_type,
            NormalizedEntryType::ToolUse {
                status: ToolStatus::TimedOut,
                ..
            }
        ));
    }

    #[tokio::test]
    async fn test_bash_guard_hook_blocks_find_root_and_allows_scoped() {
        let (_reader, writer) = tokio::io::duplex(64);
        let client = ClaudeAgentClient::new(
            LogWriter::new(writer),
            None,
            false,
            false,
            None,
            crate::env::RepoContext::default(),
            String::new(),
            CancellationToken::new(),
        );

        let deny_res = client
            .on_hook_callback(
                BASH_GUARD_CALLBACK_ID.to_string(),
                serde_json::json!({
                    "tool_name": "Bash",
                    "tool_input": { "command": "find / -iname '*mockup*' 2>/dev/null | head" }
                }),
                None,
            )
            .await
            .unwrap();
        assert_eq!(
            deny_res
                .pointer("/hookSpecificOutput/permissionDecision")
                .and_then(|v| v.as_str()),
            Some("deny")
        );

        let allow_res = client
            .on_hook_callback(
                BASH_GUARD_CALLBACK_ID.to_string(),
                serde_json::json!({
                    "tool_name": "Bash",
                    "tool_input": { "command": "find . -iname '*mockup*'" }
                }),
                None,
            )
            .await
            .unwrap();
        assert_eq!(
            allow_res
                .pointer("/hookSpecificOutput/permissionDecision")
                .and_then(|v| v.as_str()),
            Some("allow")
        );
    }

    #[test]
    fn test_claude_enter_plan_mode_and_stateful_task_checklist() {
        let mut processor = ClaudeLogProcessor::new();
        let msg_store = MsgStore::new();
        let provider = EntryIndexProvider::start_from(&msg_store);

        let enter_json: ClaudeJson = serde_json::from_str(
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"t_enter","name":"EnterPlanMode","input":{}}]}}"#,
        )
        .unwrap();
        let enter_entries =
            patches_to_entries(&processor.normalize_entries(&enter_json, "/repo", &provider));
        assert!(matches!(
            enter_entries[0].entry_type,
            NormalizedEntryType::ToolUse {
                action_type: ActionType::Other { ref description },
                ..
            } if description == "Enter plan mode"
        ));

        let create_1: ClaudeJson = serde_json::from_str(
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"t_c1","name":"TaskCreate","input":{"subject":"Audit API"}}]}}"#,
        )
        .unwrap();
        let create_2: ClaudeJson = serde_json::from_str(
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"t_c2","name":"TaskCreate","input":{"subject":"Run tests"}}]}}"#,
        )
        .unwrap();
        let update_1: ClaudeJson = serde_json::from_str(
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"t_u1","name":"TaskUpdate","input":{"taskId":"1","status":"in_progress"}}]}}"#,
        )
        .unwrap();
        let _ = processor.normalize_entries(&create_1, "/repo", &provider);
        let _ = processor.normalize_entries(&create_2, "/repo", &provider);
        let entries =
            patches_to_entries(&processor.normalize_entries(&update_1, "/repo", &provider));
        match &entries[0].entry_type {
            NormalizedEntryType::ToolUse {
                action_type: ActionType::TodoManagement { todos, .. },
                ..
            } => {
                assert_eq!(todos.len(), 2);
                assert_eq!(todos[0].content, "Audit API");
                assert_eq!(todos[0].status, "in_progress");
                assert_eq!(todos[1].content, "Run tests");
                assert_eq!(todos[1].status, "pending");
            }
            other => panic!("expected TodoManagement, got {other:?}"),
        }
    }

    #[test]
    fn test_claude_bash_output_and_kill_shell_preserve_bg_task_metadata() {
        let mut processor = ClaudeLogProcessor::new();
        let msg_store = MsgStore::new();
        let provider = EntryIndexProvider::start_from(&msg_store);

        let bash_out_use: ClaudeJson = serde_json::from_str(
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"bo_1","name":"BashOutput","input":{"bash_id":"bash_4"}}]}}"#,
        )
        .unwrap();
        let bash_out_res: ClaudeJson = serde_json::from_str(
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"bo_1","content":"Vite ready at :3105","is_error":false}]}}"#,
        )
        .unwrap();
        let kill_use: ClaudeJson = serde_json::from_str(
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"ks_1","name":"KillShell","input":{"shell_id":"bash_4"}}]}}"#,
        )
        .unwrap();

        let _ = processor.normalize_entries(&bash_out_use, "/repo", &provider);
        let res_entries =
            patches_to_entries(&processor.normalize_entries(&bash_out_res, "/repo", &provider));
        assert!(matches!(
            res_entries[0].entry_type,
            NormalizedEntryType::ToolUse {
                action_type: ActionType::Tool {
                    arguments: Some(ref args),
                    result: Some(_),
                    ..
                },
                ..
            } if args["__bg_task"]["short_id"] == "bash_4" && args["__bg_task"]["task_state"] == "done"
        ));

        let kill_entries =
            patches_to_entries(&processor.normalize_entries(&kill_use, "/repo", &provider));
        assert!(matches!(
            kill_entries[0].entry_type,
            NormalizedEntryType::ToolUse {
                action_type: ActionType::Tool {
                    arguments: Some(ref args),
                    ..
                },
                ..
            } if args["__bg_task"]["operation"] == "kill" && args["__bg_task"]["short_id"] == "bash_4"
        ));
    }

    #[test]
    fn test_claude_todo_active_form_and_report_intent_preserve_focus() {
        let mut processor = ClaudeLogProcessor::new();
        let msg_store = MsgStore::new();
        let provider = EntryIndexProvider::start_from(&msg_store);

        let todo_write: ClaudeJson = serde_json::from_str(
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tw_1","name":"TodoWrite","input":{"todos":[{"content":"Audit auth","status":"completed"},{"content":"Run unit tests","status":"in_progress","activeForm":"Running unit tests"}]}}]}}"#,
        )
        .unwrap();
        let tw_entries =
            patches_to_entries(&processor.normalize_entries(&todo_write, "/repo", &provider));
        assert_eq!(tw_entries[0].content, "Focus: Running unit tests");

        let task_create: ClaudeJson = serde_json::from_str(
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tc_1","name":"TaskCreate","input":{"subject":"Fix retry handler","activeForm":"Fixing retry handler"}}]}}"#,
        )
        .unwrap();
        let _ = processor.normalize_entries(&task_create, "/repo", &provider);

        let task_update: ClaudeJson = serde_json::from_str(
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tu_1","name":"TaskUpdate","input":{"taskId":"1","status":"in_progress","activeForm":"Patching 401 refresh retry"}}]}}"#,
        )
        .unwrap();
        let tu_entries =
            patches_to_entries(&processor.normalize_entries(&task_update, "/repo", &provider));
        assert_eq!(tu_entries[0].content, "Focus: Patching 401 refresh retry");

        let focus_use: ClaudeJson = serde_json::from_str(
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"ri_1","name":"report_intent","input":{"intent":"Inspecting token store"}}]}}"#,
        )
        .unwrap();
        let focus_res: ClaudeJson = serde_json::from_str(
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"ri_1","content":"ok","is_error":false}]}}"#,
        )
        .unwrap();
        let _ = processor.normalize_entries(&focus_use, "/repo", &provider);
        let focus_entries =
            patches_to_entries(&processor.normalize_entries(&focus_res, "/repo", &provider));
        assert!(matches!(
            focus_entries[0].entry_type,
            NormalizedEntryType::ToolUse {
                action_type: ActionType::Other { ref description },
                ..
            } if description == "Focus: Inspecting token store"
        ));
    }

    #[test]
    fn empty_exit_plan_mode_backfills_from_claude_plan_write() {
        let mut processor = ClaudeLogProcessor::new();
        let msg_store = MsgStore::new();
        let index = EntryIndexProvider::start_from(&msg_store);

        let write_json: ClaudeJson = serde_json::from_value(serde_json::json!({
            "type": "assistant",
            "message": {
                "role": "assistant",
                "content": [{
                    "type": "tool_use",
                    "id": "tu_write",
                    "name": "Write",
                    "input": {
                        "file_path": "/Users/dev/.claude/plans/lbl3-plan.md",
                        "content": "# LBL3 Plan\n\n## Steps\n- Step 1"
                    }
                }]
            }
        }))
        .unwrap();
        let _ = processor.normalize_entries(&write_json, "/repo", &index);

        // Claude Code v2.1+ emits ExitPlanMode with empty `{}` input
        let exit_json: ClaudeJson = serde_json::from_value(serde_json::json!({
            "type": "assistant",
            "message": {
                "role": "assistant",
                "content": [{
                    "type": "tool_use",
                    "id": "tu_exit",
                    "name": "ExitPlanMode",
                    "input": {}
                }]
            }
        }))
        .unwrap();
        let exit_patches = processor.normalize_entries(&exit_json, "/repo", &index);
        assert!(!exit_patches.is_empty());

        let stored = processor.tool_map.get("tu_exit").unwrap();
        match &stored.tool_data {
            ClaudeToolData::ExitPlanMode { plan } => {
                assert!(plan.contains("# LBL3 Plan"));
            }
            other => panic!("Expected ExitPlanMode, got {other:?}"),
        }
    }
}

#[cfg(test)]
mod captain_args_tests {
    use super::{
        CAPTAIN_AGENTS_ENV, CAPTAIN_ALLOWED_TOOLS, CAPTAIN_DISALLOWED_TOOLS,
        CAPTAIN_MCP_CONFIG_ENV, captain_args,
    };
    use crate::env::{ExecutionEnv, RepoContext};

    #[test]
    fn no_captain_env_adds_nothing() {
        let env = ExecutionEnv::new(RepoContext::default(), false, String::new());
        assert!(captain_args(&env).is_empty());
    }

    #[test]
    fn captain_env_adds_agents_and_allowlist() {
        let mut env = ExecutionEnv::new(RepoContext::default(), false, String::new());
        env.insert(CAPTAIN_AGENTS_ENV, "{\"a\":1}");
        env.insert(CAPTAIN_MCP_CONFIG_ENV, "{\"m\":1}");
        let args = captain_args(&env);
        assert_eq!(&args[..2], &["--agents", r#"{"a":1}"#]);
        assert!(args[2].contains("mcp__hivekanban__get_issue"));
        assert!(args[2].contains("mcp__hivekanban__advance_card_flow"));
        assert!(!args[2].contains("mcp__codemap"));
        assert!(!args[2].contains("respond_to_approval"));
    }

    #[test]
    fn captain_env_allows_injected_mcp_servers() {
        let mut env = ExecutionEnv::new(RepoContext::default(), false, String::new());
        env.insert(CAPTAIN_AGENTS_ENV, "{\"a\":1}");
        env.insert(CAPTAIN_MCP_CONFIG_ENV, "{\"m\":1}");
        env.mcp_servers
            .push(crate::mcp_registry::InjectedMcpServer {
                name: "codemap".to_string(),
                transport: "stdio".to_string(),
                command: Some("npx".to_string()),
                args: vec![],
                url: None,
                headers: Default::default(),
                env: Default::default(),
                instructions: None,
            });
        let args = captain_args(&env);
        assert_eq!(&args[..2], &["--agents", r#"{"a":1}"#]);
        assert!(args[2].contains("mcp__hivekanban__get_issue"));
        assert!(args[2].contains("mcp__hivekanban__advance_card_flow"));
        assert!(!args[2].contains("mcp__codemap"));
        assert!(!args[2].contains("respond_to_approval"));
    }

    #[test]
    fn captain_planning_restricts_mutations_without_mcp_env() {
        let mut env = ExecutionEnv::new(RepoContext::default(), false, String::new());
        env.captain_read_only = true;
        let args = captain_args(&env);
        assert!(
            args.iter()
                .any(|a| a == &format!("--allowedTools={CAPTAIN_ALLOWED_TOOLS}"))
        );
        assert!(
            args.iter()
                .any(|a| a == &format!("--disallowedTools={CAPTAIN_DISALLOWED_TOOLS}"))
        );
        assert!(CAPTAIN_ALLOWED_TOOLS.contains("WebFetch"));
        assert!(CAPTAIN_ALLOWED_TOOLS.contains("WebSearch"));
        assert!(CAPTAIN_DISALLOWED_TOOLS.contains("Bash"));
        assert!(CAPTAIN_DISALLOWED_TOOLS.contains("Edit"));
    }
}
