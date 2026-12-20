use std::{collections::HashMap, path::Path, process::Stdio, sync::Arc, time::Duration};

use async_trait::async_trait;
use futures::StreamExt;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tokio::process::Command;
use ts_rs::TS;
use workspace_utils::{
    command_ext::GroupSpawnNoWindowExt, msg_store::MsgStore, path::make_path_relative,
};

use crate::{
    command::{CmdOverrides, CommandBuildError, CommandBuilder, apply_overrides},
    env::ExecutionEnv,
    executor_discovery::ExecutorDiscoveredOptions,
    executors::{
        AppendPrompt, AvailabilityInfo, BaseCodingAgent, ExecutorError, SpawnedChild,
        StandardCodingAgentExecutor,
    },
    logs::{
        ActionType, CommandExitStatus, CommandRunResult, NormalizedEntry, NormalizedEntryError,
        NormalizedEntryType, TokenUsageInfo, ToolResult, ToolStatus,
        plain_text_processor::PlainTextLogProcessor,
        utils::{
            EntryIndexProvider,
            patch::{self, add_normalized_entry, replace_normalized_entry},
            shell_command_parsing::CommandCategory,
        },
    },
    model_selector::{ModelInfo, ModelSelectorConfig, PermissionPolicy},
    profile::ExecutorConfig,
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS, JsonSchema)]
pub struct Antigravity {
    #[serde(skip)]
    #[ts(skip)]
    pub runtime_policy: Option<PermissionPolicy>,
    #[serde(default)]
    pub append_prompt: AppendPrompt,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(
        title = "Dangerously Skip Permissions",
        description = "Auto-approve tools (--dangerously-skip-permissions) outside read-only and managed turns. This can allow writes outside the workspace."
    )]
    pub dangerously_skip_permissions: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(
        title = "Sandbox",
        description = "Restrict AGY terminal access (--sandbox). Linked worktree Git operations may be blocked."
    )]
    pub sandbox: Option<bool>,
    #[serde(flatten)]
    pub cmd: CmdOverrides,
}

// Inspect each component without following symlinks. On Windows canonicalize
// can add a verbatim prefix even to a normal directory.
fn safe_output_root(root: &Path) -> bool {
    root.is_absolute()
        && root.to_str().is_some()
        && !root
            .components()
            .any(|c| c == std::path::Component::ParentDir)
        && root.ancestors().all(|part| {
            part.symlink_metadata().is_ok_and(|meta| {
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
                    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                        return false;
                    }
                }
                meta.is_dir()
            })
        })
}

impl Antigravity {
    fn launch_permissions(&self, env: &ExecutionEnv) -> (bool, bool) {
        let protected = env.captain_read_only || env.get("HIVEKANBAN_MANAGED_STAGE").is_some();
        (
            protected || self.sandbox.unwrap_or_default(),
            !protected && self.dangerously_skip_permissions.unwrap_or_default(),
        )
    }

    pub(crate) fn build_command_builder(
        &self,
        env: &ExecutionEnv,
    ) -> Result<CommandBuilder, CommandBuildError> {
        let mut builder = CommandBuilder::new(resolve_agy_binary().to_string_lossy().into_owned())
            .params(["--output-format=stream-json"]);
        let planning = env.planning_crew || self.runtime_policy == Some(PermissionPolicy::Plan);
        let (sandbox, skip) = self.launch_permissions(env);
        builder = builder.extend_params(["--no-server"]);
        if sandbox {
            builder = builder.extend_params(["--sandbox"]);
        }
        if skip {
            builder = builder.extend_params(["--dangerously-skip-permissions"]);
        }
        builder = builder.extend_params(["--mode", if planning { "plan" } else { "auto" }]);
        if let Some(model) = &self.model {
            builder = builder.extend_params(["--model", model.as_str()]);
        }
        if let Some(effort) = &self.effort {
            builder = builder.extend_params(["--effort", effort.as_str()]);
        }
        let mut seen = std::collections::HashSet::new();
        for dir in env.skill_dirs.iter().chain(&env.additional_dirs) {
            if !seen.insert(dir) {
                continue;
            }
            builder = builder.extend_params(["--add-dir", &dir.to_string_lossy()]);
        }
        let auto = !planning
            && !env.captain_read_only
            && self.runtime_policy != Some(PermissionPolicy::Supervised);
        // Rebuild the workspace for each process, including --conversation.
        // Grant only host-allocated leaf directories, never the shared parent.
        if auto
            && !env.agy_captain_mcp
            && let Some(roots) = &env.crew_output_dirs
        {
            for root in roots {
                if !safe_output_root(root) {
                    return Err(CommandBuildError::InvalidShellParams(
                        "Unsafe AGY output directory".into(),
                    ));
                }
                if seen.insert(root) {
                    builder = builder.extend_params(["--add-dir", &root.to_string_lossy()]);
                }
            }
        }
        if env.agy_captain_mcp && !auto {
            return Err(CommandBuildError::InvalidShellParams(
                "AGY Captain supports Auto only".into(),
            ));
        }
        if auto && !env.mcp_servers.is_empty() {
            // Recompute on resume from this run's scoped injection, never from
            // the merged workspace file (which can include user or stale MCPs).
            let mut allow = std::collections::BTreeSet::new();
            for server in &env.mcp_servers {
                if !crate::plugins::valid_name(&server.name) {
                    return Err(CommandBuildError::InvalidShellParams(
                        "Invalid MCP server name for AGY permissions. Use letters, digits, '-' or '_'.".into(),
                    ));
                }
                allow.insert(format!("mcp({}/*)", server.name));
            }
            let settings = serde_json::json!({"permissions": {"allow": allow}}).to_string();
            builder = builder.extend_params(["--settings", &settings]);
        }
        apply_overrides(builder, &self.cmd)
    }

    async fn spawn_with_args(
        &self,
        current_dir: &Path,
        program: std::path::PathBuf,
        args: Vec<String>,
        prompt: &str,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        let planning = env.planning_crew || self.runtime_policy == Some(PermissionPolicy::Plan);
        let (sandbox, skip) = self.launch_permissions(env);
        let matches_flag = |flag: &str, enabled: bool| {
            let mut flags = args.iter().filter(|a| a.starts_with(flag));
            flags.next().map(String::as_str) == enabled.then_some(flag) && flags.next().is_none()
        };
        if self.runtime_policy == Some(PermissionPolicy::Supervised)
            || (planning && args.iter().any(|arg| arg.starts_with("--settings")))
            || args
                .iter()
                .filter(|a| a.as_str() == "--mode" || a.starts_with("--mode="))
                .count()
                != 1
            || !matches_flag("--sandbox", sandbox)
            || !matches_flag("--dangerously-skip-permissions", skip)
        {
            return Err(ExecutorError::Io(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "Conflicting AGY permission flags. Configure permissions in the agent profile.",
            )));
        }
        if !planning
            && !env.captain_read_only
            && !env.mcp_servers.is_empty()
            && args
                .iter()
                .filter(|arg| arg.starts_with("--settings"))
                .count()
                != 1
        {
            return Err(ExecutorError::Io(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "Conflicting AGY MCP settings",
            )));
        }
        if !env.mcp_servers.is_empty() {
            inject_agy_workspace_mcp(current_dir, &env.mcp_servers, &env.vars)?;
        }

        let mcp_instructions = crate::mcp_registry::format_mcp_instructions(&env.mcp_servers)
            .map(|s| format!("{s}\n\n"))
            .unwrap_or_default();
        // AGY 1.5.30 rejects image blocks on stdin. Workspace uploads are staged
        // under .vibe-attachments by FileService for both initial and resumed turns.
        let image_hint = if crate::agent_input::AgentInput::has_images(prompt) {
            "Open the attached workspace images with your image viewer before answering. If unavailable, report that explicitly.\n"
        } else {
            ""
        };
        let combined_prompt = format!(
            "{}{}{image_hint}{}",
            crate::plugins::skills_catalog(&env.skill_dirs).unwrap_or_default(),
            mcp_instructions,
            self.append_prompt.combine_prompt(prompt)
        );

        let mut command = Command::new(program);
        command
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .current_dir(current_dir)
            .args(&args)
            .arg(format!("--print={combined_prompt}"));

        env.clone()
            .with_profile(&self.cmd)
            .apply_to_command(&mut command);

        let child = command.group_spawn_no_window()?;

        Ok(child.into())
    }
}

#[async_trait]
impl StandardCodingAgentExecutor for Antigravity {
    fn apply_overrides(&mut self, executor_config: &ExecutorConfig) {
        if let Some(model_id) = &executor_config.model_id {
            self.model = Some(model_id.clone());
        }
        if let Some(reasoning_id) = &executor_config.reasoning_id {
            self.effort = Some(reasoning_id.clone());
        }
        self.runtime_policy = executor_config.permission_policy.clone();
    }

    async fn spawn(
        &self,
        current_dir: &Path,
        prompt: &str,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        let command_parts = self.build_command_builder(env)?.build_initial()?;
        let (program, args) = command_parts.into_resolved().await?;
        self.spawn_with_args(current_dir, program, args, prompt, env)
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
        let command_parts = self
            .build_command_builder(env)?
            .build_follow_up(&["--conversation".to_string(), session_id.to_string()])?;
        let (program, args) = command_parts.into_resolved().await?;
        self.spawn_with_args(current_dir, program, args, prompt, env)
            .await
    }

    fn normalize_logs(
        &self,
        msg_store: Arc<MsgStore>,
        current_dir: &Path,
    ) -> Vec<tokio::task::JoinHandle<()>> {
        let entry_index_provider = EntryIndexProvider::start_from(&msg_store);
        let h1 = normalize_agy_logs(
            msg_store.clone(),
            current_dir.to_path_buf(),
            entry_index_provider.clone(),
        );
        let h2 = normalize_agy_stderr_logs(msg_store.clone(), entry_index_provider);

        crate::logs::wrap_normalizer_handles(msg_store, vec![h1, h2])
    }

    fn default_mcp_config_path(&self) -> Option<std::path::PathBuf> {
        dirs::home_dir().map(|home| home.join(".gemini").join("config").join("mcp_config.json"))
    }

    fn get_preset_options(&self) -> ExecutorConfig {
        ExecutorConfig {
            executor: BaseCodingAgent::Antigravity,
            variant: None,
            model_id: self.model.clone(),
            agent_id: None,
            reasoning_id: self.effort.clone(),
            permission_policy: Some(
                self.runtime_policy
                    .clone()
                    .unwrap_or(PermissionPolicy::Auto),
            ),
        }
    }

    fn get_availability_info(&self) -> AvailabilityInfo {
        let settings_path = dirs::home_dir().map(|home| {
            home.join(".gemini")
                .join("antigravity-cli")
                .join("settings.json")
        });
        if let Some(path) = settings_path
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

    async fn discover_options(
        &self,
        _workdir: Option<&Path>,
        _repo_path: Option<&Path>,
    ) -> Result<futures::stream::BoxStream<'static, json_patch::Patch>, ExecutorError> {
        let models =
            tokio::time::timeout(std::time::Duration::from_secs(10), discover_agy_models())
                .await
                .unwrap_or_default();

        let options = ExecutorDiscoveredOptions {
            model_selector: ModelSelectorConfig {
                models,
                default_model: None,
                permissions: vec![PermissionPolicy::Auto, PermissionPolicy::Plan],
                ..Default::default()
            },
            ..Default::default()
        };

        Ok(Box::pin(futures::stream::once(async move {
            patch::executor_discovered_options(options)
        })))
    }
}

fn resolve_agy_binary() -> std::path::PathBuf {
    if let Some(home) = dirs::home_dir() {
        let local_bin =
            home.join(".local")
                .join("bin")
                .join(if cfg!(windows) { "agy.exe" } else { "agy" });
        if local_bin.is_file() {
            return local_bin;
        }
    }
    std::path::PathBuf::from("agy")
}

async fn discover_agy_models() -> Vec<ModelInfo> {
    let bin = resolve_agy_binary();
    let Ok(output) = Command::new(bin).arg("models").output().await else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut models = Vec::new();
    for raw_line in stdout.lines() {
        // Spinner lines use '\r'; take the final segment after '\r'
        let line = raw_line.rsplit('\r').next().unwrap_or("").trim();
        if line.is_empty() || line.contains("Fetching available models") {
            continue;
        }
        let mut parts = line.splitn(2, char::is_whitespace);
        let Some(id) = parts.next().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let name = parts
            .next()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(id);
        models.push(ModelInfo {
            id: id.to_string(),
            name: name.to_string(),
            provider_id: None,
            reasoning_options: vec![],
        });
    }
    models
}

#[derive(Debug, Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
enum AgyEvent {
    Init {
        #[serde(default)]
        conversation_id: Option<String>,
        #[serde(default)]
        init: Option<AgyInit>,
    },
    StepUpdate {
        step_update: AgyStepUpdate,
    },
    Result {
        result: AgyResult,
    },
}

#[derive(Debug, Deserialize)]
struct AgyInit {
    #[serde(default)]
    model: Option<String>,
}

#[derive(Debug, Deserialize)]
struct AgyUsage {
    #[serde(default)]
    input_tokens: u32,
    #[serde(default)]
    output_tokens: u32,
    #[serde(default)]
    cache_read_tokens: u32,
}

#[derive(Debug, Deserialize)]
struct AgyStepUpdate {
    #[serde(default)]
    conversation_id: Option<String>,
    step_index: u64,
    #[serde(default)]
    state: String,
    #[serde(default)]
    step_type: String,
    #[serde(default)]
    text_delta: Option<String>,
    #[serde(default)]
    tool_name: Option<String>,
    #[serde(default)]
    tool_info: Option<AgyToolInfo>,
    #[serde(default)]
    usage: Option<AgyUsage>,
}

#[derive(Debug, Deserialize)]
struct AgyToolInfo {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    parameters: Option<serde_json::Value>,
    #[serde(default)]
    output: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
struct AgyResult {
    #[serde(default)]
    conversation_id: Option<String>,
    #[serde(default)]
    status: String,
    #[serde(default)]
    response: Option<String>,
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    usage: Option<AgyUsage>,
}

#[derive(Default)]
struct AgyLogState {
    session_pushed: bool,
    streamed_any_response: bool,
    model: Option<String>,
    model_context_window: u32,
    last_context_tokens: u32,
    session_input_tokens: u32,
    session_output_tokens: u32,
    session_cache_read_tokens: u32,
    active_text_steps: HashMap<u64, (usize, String)>,
    active_tool_steps: HashMap<u64, usize>,
    heartbeat: crate::logs::utils::HeartbeatTracker,
}

fn agy_context_window(model: Option<&str>) -> u32 {
    match model {
        Some(m) if m.to_ascii_lowercase().contains("claude") => 200_000,
        _ => 1_000_000,
    }
}

impl AgyLogState {
    fn maybe_push_session_id(&mut self, msg_store: &Arc<MsgStore>, id: Option<&str>) {
        if !self.session_pushed
            && let Some(id) = id
            && !id.is_empty()
        {
            msg_store.push_session_id(id.to_string());
            self.session_pushed = true;
        }
    }

    fn emit_token_usage(&self, msg_store: &Arc<MsgStore>, index_provider: &EntryIndexProvider) {
        let context_window = if self.model_context_window > 0 {
            self.model_context_window
        } else {
            1_000_000
        };
        add_normalized_entry(
            msg_store,
            index_provider,
            NormalizedEntry {
                timestamp: None,
                entry_type: NormalizedEntryType::TokenUsageInfo(TokenUsageInfo {
                    total_tokens: self.last_context_tokens,
                    model_context_window: context_window,
                    input_tokens: Some(self.session_input_tokens),
                    output_tokens: Some(self.session_output_tokens),
                    cache_read_tokens: Some(self.session_cache_read_tokens),
                    cache_creation_tokens: None,
                    model: self.model.clone(),
                }),
                content: format!(
                    "Tokens used: {} / Context window: {}",
                    self.last_context_tokens, context_window
                ),
                metadata: None,
            },
        );
    }

    fn process_line(
        &mut self,
        line: &str,
        msg_store: &Arc<MsgStore>,
        index_provider: &EntryIndexProvider,
        worktree_path: &str,
    ) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return;
        }
        let safe_line = crate::agent_input::redact_images(trimmed);
        let trimmed = safe_line.as_ref();
        let Ok(event) = serde_json::from_str::<AgyEvent>(trimmed) else {
            if serde_json::from_str::<serde_json::Value>(trimmed)
                .ok()
                .is_some_and(|v| crate::logs::utils::is_heartbeat_json(&v))
            {
                self.heartbeat.emit(msg_store, index_provider);
            }
            return;
        };

        match event {
            AgyEvent::Init {
                conversation_id,
                init,
            } => {
                self.maybe_push_session_id(msg_store, conversation_id.as_deref());
                let model = init.and_then(|i| i.model);
                self.model = model.clone().filter(|m| !m.is_empty());
                self.model_context_window = agy_context_window(model.as_deref());
                if let Some(model) = model
                    && !model.is_empty()
                {
                    add_normalized_entry(
                        msg_store,
                        index_provider,
                        NormalizedEntry {
                            timestamp: None,
                            entry_type: NormalizedEntryType::SystemMessage,
                            content: format!("Model: {model}"),
                            metadata: None,
                        },
                    );
                }
            }
            AgyEvent::StepUpdate { step_update } => {
                self.maybe_push_session_id(msg_store, step_update.conversation_id.as_deref());
                match step_update.step_type.as_str() {
                    "agent_response" => {
                        let usage = step_update.usage;
                        self.handle_agent_response(
                            step_update.step_index,
                            &step_update.state,
                            step_update.text_delta.as_deref(),
                            msg_store,
                            index_provider,
                        );
                        if let Some(u) = usage {
                            self.last_context_tokens = u
                                .input_tokens
                                .saturating_add(u.cache_read_tokens)
                                .saturating_add(u.output_tokens);
                            self.session_input_tokens =
                                self.session_input_tokens.saturating_add(u.input_tokens);
                            self.session_output_tokens =
                                self.session_output_tokens.saturating_add(u.output_tokens);
                            self.session_cache_read_tokens = self
                                .session_cache_read_tokens
                                .saturating_add(u.cache_read_tokens);
                            self.emit_token_usage(msg_store, index_provider);
                        }
                    }
                    "tool" => {
                        self.handle_tool_step(step_update, msg_store, index_provider, worktree_path)
                    }
                    _ => {}
                }
            }
            AgyEvent::Result { result } => {
                self.maybe_push_session_id(msg_store, result.conversation_id.as_deref());
                if let Some(u) = result.usage {
                    self.session_input_tokens = u.input_tokens;
                    self.session_output_tokens = u.output_tokens;
                    self.session_cache_read_tokens = u.cache_read_tokens;
                    if self.last_context_tokens == 0 {
                        self.last_context_tokens = u
                            .input_tokens
                            .saturating_add(u.cache_read_tokens)
                            .saturating_add(u.output_tokens);
                    }
                    self.emit_token_usage(msg_store, index_provider);
                }
                if result.status == "SUCCESS" {
                    if !self.streamed_any_response
                        && let Some(resp) = result.response
                        && !resp.trim().is_empty()
                    {
                        add_normalized_entry(
                            msg_store,
                            index_provider,
                            NormalizedEntry {
                                timestamp: None,
                                entry_type: NormalizedEntryType::AssistantMessage,
                                content: resp,
                                metadata: None,
                            },
                        );
                    }
                } else {
                    let msg = result
                        .error
                        .or(result.response)
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| {
                            format!("Antigravity finished with status {}", result.status)
                        });
                    add_normalized_entry(
                        msg_store,
                        index_provider,
                        NormalizedEntry {
                            timestamp: None,
                            entry_type: NormalizedEntryType::ErrorMessage {
                                error_type: NormalizedEntryError::Other,
                            },
                            content: msg,
                            metadata: None,
                        },
                    );
                }
            }
        }
    }

    fn handle_agent_response(
        &mut self,
        step_index: u64,
        state: &str,
        text_delta: Option<&str>,
        msg_store: &Arc<MsgStore>,
        index_provider: &EntryIndexProvider,
    ) {
        if let Some(delta) = text_delta
            && !delta.is_empty()
        {
            self.streamed_any_response = true;
            if let Some((entry_idx, acc)) = self.active_text_steps.get_mut(&step_index) {
                acc.push_str(delta);
                replace_normalized_entry(
                    msg_store,
                    *entry_idx,
                    NormalizedEntry {
                        timestamp: None,
                        entry_type: NormalizedEntryType::AssistantMessage,
                        content: acc.clone(),
                        metadata: None,
                    },
                );
            } else {
                let acc = delta.to_string();
                let entry_idx = add_normalized_entry(
                    msg_store,
                    index_provider,
                    NormalizedEntry {
                        timestamp: None,
                        entry_type: NormalizedEntryType::AssistantMessage,
                        content: acc.clone(),
                        metadata: None,
                    },
                );
                self.active_text_steps.insert(step_index, (entry_idx, acc));
            }
        }
        if state == "DONE" {
            self.active_text_steps.remove(&step_index);
        }
    }

    fn handle_tool_step(
        &mut self,
        step: AgyStepUpdate,
        msg_store: &Arc<MsgStore>,
        index_provider: &EntryIndexProvider,
        worktree_path: &str,
    ) {
        let info = step.tool_info;
        let raw_name = step
            .tool_name
            .or_else(|| info.as_ref().and_then(|i| i.name.clone()))
            .unwrap_or_else(|| "tool".to_string());
        let params = info.as_ref().and_then(|i| i.parameters.clone());
        let output_str = info
            .as_ref()
            .and_then(|i| i.output.as_ref())
            .map(value_to_string);

        let status = match step.state.as_str() {
            "DONE" => ToolStatus::Success,
            "ERROR" | "FAILED" => ToolStatus::Failed,
            _ => ToolStatus::Created,
        };

        let (action_type, content) =
            build_agy_tool_action(&raw_name, params, output_str, worktree_path);
        let display_tool_name = match &action_type {
            ActionType::Tool { tool_name, .. } => tool_name.clone(),
            _ => raw_name,
        };
        let entry = NormalizedEntry {
            timestamp: None,
            entry_type: NormalizedEntryType::ToolUse {
                tool_name: display_tool_name,
                action_type,
                status,
            },
            content,
            metadata: None,
        };

        if let Some(&entry_idx) = self.active_tool_steps.get(&step.step_index) {
            replace_normalized_entry(msg_store, entry_idx, entry);
        } else {
            let entry_idx = add_normalized_entry(msg_store, index_provider, entry);
            self.active_tool_steps.insert(step.step_index, entry_idx);
        }
        if matches!(step.state.as_str(), "DONE" | "ERROR" | "FAILED") {
            self.active_tool_steps.remove(&step.step_index);
        }
    }
}

fn value_to_string(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::String(s) => s.clone(),
        other => serde_json::to_string_pretty(other).unwrap_or_else(|_| other.to_string()),
    }
}

fn extract_str_param(params: Option<&serde_json::Value>, keys: &[&str]) -> Option<String> {
    let map = params?.as_object()?;
    for key in keys {
        if let Some(val) = map.get(*key).and_then(|v| v.as_str())
            && !val.is_empty()
        {
            return Some(val.to_string());
        }
    }
    None
}

fn build_agy_tool_action(
    tool_name: &str,
    params: Option<serde_json::Value>,
    output: Option<String>,
    worktree_path: &str,
) -> (ActionType, String) {
    let p_ref = params.as_ref();
    match tool_name {
        "read_file" | "view_file" | "view_image" | "read_image" => {
            let raw_path = extract_str_param(
                p_ref,
                &[
                    "Path",
                    "path",
                    "AbsolutePath",
                    "ImagePath",
                    "file_path",
                    "image_path",
                ],
            )
            .unwrap_or_default();
            let path = make_path_relative(&raw_path, worktree_path);
            let content = format!("`{path}`");
            (ActionType::FileRead { path }, content)
        }
        "write_file"
        | "edit_file"
        | "write_to_file"
        | "replace_file_content"
        | "multi_replace_file_content" => {
            let raw_path =
                extract_str_param(p_ref, &["Path", "path", "TargetFile"]).unwrap_or_default();
            let path = make_path_relative(&raw_path, worktree_path);
            let content = format!("`{path}`");
            (
                ActionType::FileEdit {
                    path,
                    changes: Vec::new(),
                },
                content,
            )
        }
        "run_command" => {
            let command = extract_str_param(p_ref, &["CommandLine", "command"]).unwrap_or_default();
            let content = format!("`{command}`");
            let result = output.map(|out| CommandRunResult {
                exit_status: Some(CommandExitStatus::Success { success: true }),
                output: Some(out),
            });
            (
                ActionType::CommandRun {
                    command,
                    result,
                    category: CommandCategory::default(),
                },
                content,
            )
        }
        "grep_search" | "find_by_name" | "search_web" => {
            let query = extract_str_param(p_ref, &["Query", "query", "Pattern", "pattern"])
                .unwrap_or_default();
            let content = format!("`{query}`");
            (ActionType::Search { query }, content)
        }
        "invoke_subagent" => {
            let subagent_type =
                extract_str_param(p_ref, &["TypeName", "type_name", "Role", "role"]);
            let role = extract_str_param(p_ref, &["Role", "role"]);
            let prompt = extract_str_param(p_ref, &["Prompt", "prompt", "description"]);
            let description = match (role, prompt) {
                (Some(r), Some(p)) => format!("{r} — {p}"),
                (Some(r), None) => r,
                (None, Some(p)) => p,
                (None, None) => "Subagent task".to_string(),
            };
            let content = subagent_type
                .clone()
                .unwrap_or_else(|| "Subagent".to_string());
            (
                ActionType::TaskCreate {
                    description,
                    subagent_type,
                    result: output.map(ToolResult::markdown),
                    steps: None,
                },
                content,
            )
        }
        "call_mcp_tool" => {
            let server = extract_str_param(
                p_ref,
                &["ServerName", "server_name", "server", "mcp_server"],
            );
            let mcp_tool = extract_str_param(p_ref, &["ToolName", "tool_name", "tool", "name"]);
            let formatted_name = match (server, mcp_tool) {
                (Some(s), Some(t)) => format!("mcp:{s}:{t}"),
                (None, Some(t)) => format!("mcp:{t}"),
                (Some(s), None) => format!("mcp:{s}"),
                (None, None) => "call_mcp_tool".to_string(),
            };
            let arguments = p_ref
                .and_then(|v| v.as_object())
                .and_then(|map| {
                    ["Arguments", "arguments", "args", "input", "params"]
                        .iter()
                        .find_map(|k| map.get(*k).cloned())
                })
                .or(params);
            if let Some((action, label)) = crate::logs::try_plan_action_from_tool(
                &formatted_name,
                arguments.as_ref(),
                output.as_deref(),
            )
            .or_else(|| crate::logs::try_todo_action_from_tool(&formatted_name, arguments.as_ref()))
            .or_else(|| {
                crate::logs::try_mode_or_focus_action_from_tool(&formatted_name, arguments.as_ref())
            })
            .or_else(|| {
                crate::logs::try_background_task_action_from_tool(
                    &formatted_name,
                    arguments.as_ref(),
                    output.clone().map(ToolResult::markdown),
                )
            }) {
                (action, label)
            } else {
                (
                    ActionType::Tool {
                        tool_name: formatted_name.clone(),
                        arguments,
                        result: output.map(ToolResult::markdown),
                    },
                    formatted_name,
                )
            }
        }
        _ => {
            if let Some((action, label)) =
                crate::logs::try_plan_action_from_tool(tool_name, p_ref, output.as_deref())
                    .or_else(|| crate::logs::try_todo_action_from_tool(tool_name, p_ref))
                    .or_else(|| crate::logs::try_mode_or_focus_action_from_tool(tool_name, p_ref))
                    .or_else(|| {
                        crate::logs::try_background_task_action_from_tool(
                            tool_name,
                            p_ref,
                            output.clone().map(ToolResult::markdown),
                        )
                    })
            {
                (action, label)
            } else {
                (
                    ActionType::Tool {
                        tool_name: tool_name.to_string(),
                        arguments: params,
                        result: output.map(ToolResult::markdown),
                    },
                    tool_name.to_string(),
                )
            }
        }
    }
}

// EX_NOPERM distinguishes a silent headless denial from an ordinary CLI failure.
pub const PERMISSION_EXIT: i64 = 77;

fn headless_denial(line: &str) -> bool {
    line.starts_with("jetski: no output produced")
        && line.contains("permission")
        && line.contains("headless")
        && line.contains("auto-denied")
}

/// The CLI can exit zero with an empty SUCCESS and a terminal diagnostic
/// on a different pipe. Match both, never an intermediate tool failure.
pub fn permission_failure(store: &MsgStore) -> bool {
    let (stdout, stderr) = store.stdio_tail(16 * 1024);
    strip_ansi_escapes::strip_str(&stderr)
        .lines()
        .any(|line| headless_denial(line.trim()))
        && stdout
            .lines()
            .rev()
            .find_map(|line| match serde_json::from_str::<AgyEvent>(line) {
                Ok(AgyEvent::Result { result }) => Some(result),
                _ => None,
            })
            .is_some_and(|r| {
                r.status == "SUCCESS" && r.response.as_deref().is_none_or(|v| v.trim().is_empty())
            })
}

fn parse_agy_idle_background_status(line: &str) -> Option<String> {
    let trimmed = line.trim();
    let rest = trimmed.strip_prefix("root agent idle; waiting for ")?;
    let count = rest.split_whitespace().next()?;
    if count.chars().all(|c| c.is_ascii_digit()) && rest.contains("background task") {
        Some(format!(
            "Waiting for {count} background task(s) to finish..."
        ))
    } else {
        None
    }
}

fn denied_path(stdout: &str, tool: &str) -> Option<String> {
    stdout.lines().rev().find_map(|line| {
        let event: serde_json::Value = serde_json::from_str(line).ok()?;
        let step = &event["step_update"];
        let info = &step["tool_info"];
        if step["state"] != "ERROR"
            || step["tool_name"] != tool
            || !info["error"]["message"]
                .as_str()?
                .starts_with("permission check failed")
        {
            return None;
        }
        let path = info["parameters"]["Path"].as_str()?;
        (path.len() <= 1024 && !path.chars().any(char::is_control)).then(|| path.to_owned())
    })
}

fn agy_stderr_entry(content: String, store: &MsgStore) -> NormalizedEntry {
    let stripped = strip_ansi_escapes::strip_str(&content);
    let stripped = if let Some(line) = stripped.lines().find(|line| headless_denial(line.trim())) {
        let tool = line
            .split('"')
            .nth(1)
            .filter(|t| {
                !t.is_empty()
                    && t.len() < 96
                    && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            })
            .unwrap_or("tool");
        let (stdout, _) = store.stdio_tail(64 * 1024);
        let target = denied_path(&stdout, tool)
            .map(|p| format!(" ({p})"))
            .unwrap_or_default();
        format!(
            "Antigravity bị từ chối quyền {tool}{target} khi chạy nền vì không thể hỏi xác nhận. Hãy kiểm tra phạm vi quyền của lượt chạy trước khi thử lại."
        )
    } else {
        stripped
    };
    let non_empty: Vec<&str> = stripped
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();

    if !non_empty.is_empty() {
        let idle_msgs: Vec<String> = non_empty
            .iter()
            .filter_map(|l| parse_agy_idle_background_status(l))
            .collect();
        if idle_msgs.len() == non_empty.len() {
            return NormalizedEntry {
                timestamp: None,
                entry_type: NormalizedEntryType::SystemMessage,
                content: idle_msgs.join("\n"),
                metadata: None,
            };
        }
    }

    NormalizedEntry {
        timestamp: None,
        entry_type: NormalizedEntryType::ErrorMessage {
            error_type: NormalizedEntryError::Other,
        },
        content: stripped,
        metadata: None,
    }
}

fn normalize_agy_stderr_logs(
    msg_store: Arc<MsgStore>,
    entry_index_provider: EntryIndexProvider,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut stderr = msg_store.stderr_chunked_stream();
        let history = msg_store.clone();
        let mut processor = PlainTextLogProcessor::builder()
            .normalized_entry_producer(Box::new(move |content| agy_stderr_entry(content, &history)))
            .time_gap(Duration::from_secs(2))
            .index_provider(entry_index_provider)
            .build();

        while let Some(Ok(chunk)) = stderr.next().await {
            for patch in processor.process(chunk) {
                msg_store.push_patch(patch);
            }
        }
    })
}

fn normalize_agy_logs(
    msg_store: Arc<MsgStore>,
    current_dir: std::path::PathBuf,
    entry_index_provider: EntryIndexProvider,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut lines = msg_store.stdout_lines_stream();
        let worktree_path = current_dir.to_string_lossy().into_owned();
        let mut state = AgyLogState::default();

        while let Some(Ok(line)) = lines.next().await {
            state.process_line(&line, &msg_store, &entry_index_provider, &worktree_path);
        }
    })
}

fn inject_agy_workspace_mcp(
    workspace_dir: &Path,
    servers: &[crate::mcp_registry::InjectedMcpServer],
    resolved_vars: &std::collections::HashMap<String, String>,
) -> Result<(), ExecutorError> {
    let agents_dir = workspace_dir.join(".agents");
    std::fs::create_dir_all(&agents_dir)?;
    let config_path = agents_dir.join("mcp_config.json");
    let existing = std::fs::read_to_string(&config_path).ok();
    let merged =
        crate::mcp_registry::antigravity_config(servers, existing.as_deref(), Some(resolved_vars));
    std::fs::write(&config_path, merged)?;
    crate::runtime_ignore::sync_git_info_exclude(workspace_dir);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_mcp(name: &str) -> crate::mcp_registry::InjectedMcpServer {
        crate::mcp_registry::InjectedMcpServer {
            name: name.into(),
            transport: "http".into(),
            command: None,
            args: vec![],
            url: Some("http://localhost/private".into()),
            headers: Default::default(),
            env: Default::default(),
            instructions: None,
        }
    }

    #[test]
    fn crew_output_grants_are_scoped_to_auto_start_and_resume() {
        let mut agent: Antigravity = serde_json::from_str("{}").unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let dirs = [root.join("artifacts"), root.join("scratch")];
        for d in &dirs {
            std::fs::create_dir(d).unwrap();
        }
        let mut env = ExecutionEnv::new(Default::default(), false, String::new());
        env.insert("HIVEKANBAN_ARTIFACTS_DIR", "/untrusted");
        env.crew_output_dirs = Some(dirs.clone());
        env.mcp_servers = vec![test_mcp("codemap")];
        for (plan, captain, policy) in [
            (false, false, None),
            (true, false, None),
            (false, true, None),
            (false, false, Some(PermissionPolicy::Plan)),
        ] {
            env.planning_crew = plan;
            env.captain_read_only = captain;
            agent.runtime_policy = policy;
            let builder = agent.build_command_builder(&env).unwrap();
            for cmd in [
                builder.build_initial().unwrap(),
                builder
                    .build_follow_up(&["--conversation".into(), "id".into()])
                    .unwrap(),
            ] {
                let actual = cmd
                    .args()
                    .windows(2)
                    .filter(|a| a[0] == "--add-dir")
                    .map(|a| std::path::PathBuf::from(&a[1]))
                    .collect::<Vec<_>>();
                if plan || captain || agent.runtime_policy.is_some() {
                    assert!(actual.is_empty())
                } else {
                    assert_eq!(actual, dirs)
                }
                assert_eq!(cmd.args().iter().any(|a| a == "--sandbox"), captain);
            }
        }
        #[cfg(unix)]
        {
            agent.runtime_policy = None;
            let link = root.join("link");
            std::os::unix::fs::symlink(&root, &link).unwrap();
            env.crew_output_dirs = Some([link, dirs[1].clone()]);
            assert!(agent.build_command_builder(&env).is_err());
        }
    }

    #[test]
    #[ignore = "set HD_AGY_DENIAL_LOG to a local artifact write denial recording"]
    fn agy_replay_artifact_denial() {
        let history = MsgStore::new();
        let recording =
            std::fs::read_to_string(std::env::var("HD_AGY_DENIAL_LOG").unwrap()).unwrap();
        for line in recording.lines() {
            history.push(serde_json::from_str(line).unwrap());
        }
        assert!(permission_failure(&history));
        let (_, stderr) = history.stdio_tail(16384);
        let entry = agy_stderr_entry(stderr, &history);
        assert!(
            entry.content.contains("write_file") && entry.content.contains("visual-comparison.md")
        );
        assert!(!entry.content.contains("kế hoạch"));
    }

    #[test]
    fn agy_plan_and_auto_use_profile_permissions() {
        let mut env = ExecutionEnv::new(Default::default(), false, String::new());
        for plan in [false, true] {
            env.planning_crew = plan;
            for sandbox in [false, true] {
                for skip in [false, true] {
                    let agent: Antigravity = serde_json::from_value(
                        serde_json::json!({"sandbox":sandbox,"dangerously_skip_permissions":skip}),
                    )
                    .unwrap();
                    let cmd = agent
                        .build_command_builder(&env)
                        .unwrap()
                        .build_initial()
                        .unwrap();
                    assert!(
                        cmd.args()
                            .windows(2)
                            .any(|args| args == ["--mode", if plan { "plan" } else { "auto" }])
                    );
                    for (key, expected) in [
                        ("--sandbox", sandbox),
                        ("--dangerously-skip-permissions", skip),
                    ] {
                        assert_eq!(
                            cmd.args().iter().filter(|s| s.as_str() == key).count(),
                            usize::from(expected)
                        );
                    }
                }
            }
        }
    }
    #[test]
    fn agy_denial_identifies_artifact_without_plan_or_bypass_advice() {
        let store = MsgStore::new();
        store.push_stdout(r#"{"event":"step_update","step_update":{"step_index":401,"state":"ERROR","tool_name":"write_file","tool_info":{"parameters":{"Path":"/artifacts/visual-comparison.md"},"error":{"message":"permission check failed for write_file"}}}}"#);
        let msg=agy_stderr_entry(r#"jetski: no output produced — a tool required the "write_file" permission that headless mode cannot prompt for, so it was auto-denied. --dangerously-skip-permissions"#.into(), &store).content;
        assert!(msg.contains("write_file") && msg.contains("/artifacts/visual-comparison.md"));
        assert!(!msg.contains("kế hoạch") && !msg.contains("--dangerously"));
    }

    #[test]
    fn auto_grants_only_current_injection_for_both_roles() {
        let agent: Antigravity = serde_json::from_str("{}").unwrap();
        for captain in [false, true] {
            let mut env = ExecutionEnv::new(Default::default(), false, String::new());
            env.agy_captain_mcp = captain;
            let base = if captain {
                "hivekanban"
            } else {
                "hivekanban-memory"
            };
            env.mcp_servers = vec![test_mcp(base), test_mcp(base)];
            let mut extra = test_mcp("demo_2");
            extra.transport = "stdio".into();
            extra.command = Some("fixture".into());
            extra.url = None;
            env.mcp_servers.push(extra);
            for initial in [true, false] {
                let builder = agent.build_command_builder(&env).unwrap();
                let cmd = if initial {
                    builder.build_initial()
                } else {
                    builder.build_follow_up(&["--conversation".into(), "existing".into()])
                }
                .unwrap();
                let mut expected = vec![format!("mcp({base}/*)")];
                if initial {
                    expected.insert(0, "mcp(demo_2/*)".into());
                }
                let settings = serde_json::json!({"permissions":{"allow":expected}}).to_string();
                assert!(
                    cmd.args()
                        .windows(2)
                        .any(|a| a == ["--settings", &settings])
                );
                assert!(!cmd.args().iter().any(|a| a == "--sandbox"));
                env.mcp_servers.pop();
            }
        }
    }

    #[test]
    fn mcp_grants_exclude_plan_and_reject_permission_patterns() {
        let mut agent: Antigravity = serde_json::from_str("{}").unwrap();
        let mut env = ExecutionEnv::new(Default::default(), false, String::new());
        for name in ["", "*", "bad/*", "bad)"] {
            env.mcp_servers = vec![test_mcp(name)];
            assert!(agent.build_command_builder(&env).is_err());
        }
        env.mcp_servers = vec![test_mcp("demo")];
        for planning_crew in [true, false] {
            env.planning_crew = planning_crew;
            agent.runtime_policy = (!planning_crew).then_some(PermissionPolicy::Plan);
            let cmd = agent
                .build_command_builder(&env)
                .unwrap()
                .build_initial()
                .unwrap();
            assert!(cmd.args().windows(2).any(|a| a == ["--mode", "plan"]));
            assert!(!cmd.args().iter().any(|a| a == "--sandbox"));
            assert!(!cmd.args().iter().any(|a| a == "--settings"));
        }
        env.agy_captain_mcp = true;
        assert!(agent.build_command_builder(&env).is_err());
    }

    #[test]
    fn captain_uses_sandbox_and_project_dirs_on_start_and_resume() {
        let agent: Antigravity = serde_json::from_str(r#"{"sandbox":true}"#).unwrap();
        let mut env = ExecutionEnv::new(Default::default(), false, String::new());
        env.skill_dirs.push("skills".into());
        env.additional_dirs = vec!["repo one".into(), "skills".into(), "repo two".into()];
        assert!(
            !agent
                .build_command_builder(&env)
                .unwrap()
                .build_initial()
                .unwrap()
                .args()
                .iter()
                .any(|a| a == "--settings")
        );
        env.agy_captain_mcp = true;
        env.mcp_servers.push(test_mcp("hivekanban"));
        let builder = agent.build_command_builder(&env).unwrap();
        for cmd in [
            builder.build_initial().unwrap(),
            builder
                .build_follow_up(&["--conversation".into(), "existing".into()])
                .unwrap(),
        ] {
            let args = cmd.args();
            assert!(args.windows(2).any(|a| a
                == [
                    "--settings",
                    r#"{"permissions":{"allow":["mcp(hivekanban/*)"]}}"#
                ]));
            assert!(args.iter().any(|a| a == "--sandbox"));
            assert!(
                !args
                    .iter()
                    .any(|a| a.starts_with("--dangerously-skip-permissions"))
            );
            assert!(args.windows(2).any(|a| a == ["--mode", "auto"]));
            assert_eq!(
                args.windows(2)
                    .filter(|a| a[0] == "--add-dir")
                    .map(|a| a[1].as_str())
                    .collect::<Vec<_>>(),
                ["skills", "repo one", "repo two"]
            );
        }
    }

    #[tokio::test]
    #[ignore = "set HD_AGY_REPLAY_LOG to a local long AGY JSONL recording"]
    async fn long_response_survives_reconnect() {
        use crate::logs::utils::patch::extract_normalized_entry_from_patch;
        use futures::FutureExt;
        use workspace_utils::log_msg::LogMsg;

        let store = Arc::new(MsgStore::new());
        let index = EntryIndexProvider::start_from(&store);
        let mut state = AgyLogState::default();
        let mut raw = String::new();
        for line in std::fs::read_to_string(std::env::var("HD_AGY_REPLAY_LOG").unwrap())
            .unwrap()
            .lines()
        {
            if let LogMsg::Stdout(chunk) = serde_json::from_str(line).unwrap() {
                raw.push_str(&chunk);
            }
        }
        let mut live = store.normalized_stream();
        let mut expected = String::new();
        let mut final_response = String::new();
        let mut checkpoints = 0;
        let mut answer_id = None;
        let mut cumulative = 0usize;
        for line in raw.lines() {
            let event: serde_json::Value = serde_json::from_str(line).unwrap();
            store.push_stdout(format!("{line}\n"));
            state.process_line(line, &store, &index, "/repo");
            if let Some(response) = event["result"]["response"].as_str() {
                final_response = response.into();
            }
            if let Some(delta) = event["step_update"]["text_delta"].as_str() {
                expected.push_str(delta);
                cumulative += expected.len();
                if expected.len() >= (checkpoints + 1) * 32000 {
                    checkpoints += 1;
                    live = store.normalized_stream();
                    let mut answers = 0;
                    while let Some(Some(Ok(LogMsg::JsonPatch(p)))) = live.next().now_or_never() {
                        let (id, entry) = extract_normalized_entry_from_patch(&p).unwrap();
                        if matches!(entry.entry_type, NormalizedEntryType::AssistantMessage) {
                            assert_eq!(*answer_id.get_or_insert(id), id);
                            assert!(entry.content == expected);
                            answers += 1;
                        }
                    }
                    assert_eq!(answers, 1);
                }
            }
        }
        store.push_finished();
        assert!(checkpoints >= 3 && cumulative > 100 * 1024 * 1024 && final_response == expected);
        let mut replay = store.normalized_stream();
        for stream in [&mut live, &mut replay] {
            let mut answers = 0;
            while let Some(Ok(LogMsg::JsonPatch(p))) = stream.next().await {
                let (id, entry) = extract_normalized_entry_from_patch(&p).unwrap();
                if matches!(entry.entry_type, NormalizedEntryType::AssistantMessage) {
                    assert_eq!(Some(id), answer_id);
                    assert!(entry.content == final_response);
                    answers += 1;
                }
            }
            assert_eq!(answers, 1);
        }
        let retained = store
            .get_history()
            .iter()
            .map(LogMsg::approx_bytes)
            .sum::<usize>();
        assert!(retained < 10 * 1024 * 1024);
        eprintln!(
            "reconnects={checkpoints} cumulative={cumulative} stored={retained} final_chars={}",
            final_response.chars().count()
        );
    }

    #[test]
    fn normalizes_agy_init_text_tool_and_result_events() {
        let msg_store = Arc::new(MsgStore::new());
        let index_provider = EntryIndexProvider::start_from(&msg_store);
        let mut state = AgyLogState::default();
        let worktree = "/repo";

        state.process_line(
            r#"{"event":"init","conversation_id":"conv-123","init":{"model":"gemini-4-hydrogen-medium"}}"#,
            &msg_store,
            &index_provider,
            worktree,
        );
        state.process_line(
            r#"{"event":"step_update","step_update":{"conversation_id":"conv-123","step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"/repo/src/main.rs"}}}}"#,
            &msg_store,
            &index_provider,
            worktree,
        );
        state.process_line(
            r#"{"event":"step_update","step_update":{"conversation_id":"conv-123","step_index":2,"state":"DONE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"/repo/src/main.rs"},"output":"fn main() {}"}}}"#,
            &msg_store,
            &index_provider,
            worktree,
        );
        state.process_line(
            r#"{"event":"step_update","step_update":{"conversation_id":"conv-123","step_index":3,"state":"ACTIVE","step_type":"agent_response","text_delta":"Hello "}}"#,
            &msg_store,
            &index_provider,
            worktree,
        );
        state.process_line(
            r#"{"event":"step_update","step_update":{"conversation_id":"conv-123","step_index":3,"state":"ACTIVE","step_type":"agent_response","text_delta":"world"}}"#,
            &msg_store,
            &index_provider,
            worktree,
        );
        state.process_line(
            r#"{"event":"step_update","step_update":{"conversation_id":"conv-123","step_index":3,"state":"DONE","step_type":"agent_response","usage":{"input_tokens":1200,"output_tokens":300,"cache_read_tokens":5000}}}"#,
            &msg_store,
            &index_provider,
            worktree,
        );
        state.process_line(
            r#"{"event":"result","result":{"conversation_id":"conv-123","status":"SUCCESS","response":"Hello world","usage":{"input_tokens":1200,"output_tokens":300,"cache_read_tokens":5000}}}"#,
            &msg_store,
            &index_provider,
            worktree,
        );

        let history = msg_store.get_history();
        assert!(history.iter().any(|m| {
            matches!(m, workspace_utils::log_msg::LogMsg::SessionId(id) if id == "conv-123")
        }));
        let patches: Vec<_> = history
            .iter()
            .filter_map(|m| match m {
                workspace_utils::log_msg::LogMsg::JsonPatch(p) => Some(p),
                _ => None,
            })
            .collect();
        // History contains the final tool and assistant state plus init and two usage entries.
        assert_eq!(patches.len(), 5);
    }

    #[test]
    fn agy_empty_success_requires_terminal_permission_diagnostic() {
        use workspace_utils::log_msg::LogMsg::{Stderr, Stdout};
        let denial = r#"jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied."#;
        let result = r#"{"event":"result","result":{"status":"SUCCESS","response":""}}"#;
        let history = MsgStore::new();
        history.push(Stdout(result[..12].into()));
        history.push(Stderr(denial[..10].into()));
        history.push(Stdout(result[12..].into()));
        assert!(!permission_failure(&history));
        history.push(Stderr(denial[10..].into()));
        assert!(permission_failure(&history));
        assert!(
            agy_stderr_entry(denial.into(), &history)
                .content
                .contains("command")
        );
        history.push(Stdout(format!(
            "\n{}",
            result.replace(r#""""#, r#""plan""#)
        )));
        assert!(!permission_failure(&history));
        let unrelated = MsgStore::new();
        unrelated.push_stdout(denial);
        unrelated.push_stdout(result);
        assert!(!permission_failure(&unrelated));
    }

    #[test]
    fn test_agy_stderr_idle_status_is_system_message() {
        let entry = agy_stderr_entry(
            "root agent idle; waiting for 1 background task(s) to finish\n".to_string(),
            &MsgStore::new(),
        );
        assert!(matches!(
            entry.entry_type,
            NormalizedEntryType::SystemMessage
        ));
        assert_eq!(
            entry.content,
            "Waiting for 1 background task(s) to finish..."
        );

        let err_entry =
            agy_stderr_entry("fatal: permission denied\n".to_string(), &MsgStore::new());
        assert!(matches!(
            err_entry.entry_type,
            NormalizedEntryType::ErrorMessage { .. }
        ));
    }

    #[test]
    fn test_agy_invoke_subagent_maps_to_task_create() {
        let params = serde_json::json!({
            "TypeName": "research",
            "Role": "Codebase Researcher",
            "Prompt": "Inspect executors"
        });
        let (action, content) = build_agy_tool_action(
            "invoke_subagent",
            Some(params),
            Some("Done".to_string()),
            "/repo",
        );
        assert_eq!(content, "research");
        match action {
            ActionType::TaskCreate {
                description,
                subagent_type,
                result,
                ..
            } => {
                assert_eq!(subagent_type.as_deref(), Some("research"));
                assert_eq!(description, "Codebase Researcher — Inspect executors");
                assert!(result.is_some());
            }
            other => panic!("expected TaskCreate, got {other:?}"),
        }
    }

    #[test]
    fn agy_image_viewers_produce_file_reads() {
        for name in ["view_image", "read_image"] {
            let (action, _) = build_agy_tool_action(
                name,
                Some(serde_json::json!({"ImagePath":"/repo/img.png"})),
                None,
                "/repo",
            );
            assert!(matches!(action,ActionType::FileRead{path} if path=="img.png"));
        }
    }

    #[test]
    fn test_agy_call_mcp_tool_parses_server_and_tool_name() {
        let params = serde_json::json!({
            "ServerName": "tauri-mcp",
            "ToolName": "take_screenshot",
            "Arguments": { "fullPage": true }
        });
        let (action, content) = build_agy_tool_action(
            "call_mcp_tool",
            Some(params),
            Some("ok".to_string()),
            "/repo",
        );
        assert_eq!(content, "mcp:tauri-mcp:take_screenshot");
        match action {
            ActionType::Tool {
                tool_name,
                arguments,
                ..
            } => {
                assert_eq!(tool_name, "mcp:tauri-mcp:take_screenshot");
                assert_eq!(arguments.unwrap()["fullPage"], true);
            }
            other => panic!("expected Tool, got {other:?}"),
        }
    }

    #[test]
    fn test_inject_agy_workspace_mcp_merges_and_excludes() {
        let dir = tempfile::tempdir().unwrap();
        let agents_dir = dir.path().join(".agents");
        std::fs::create_dir_all(&agents_dir).unwrap();
        std::fs::write(
            agents_dir.join("mcp_config.json"),
            r#"{"mcpServers":{"existing":{"command":"echo","args":["hi"]}}}"#,
        )
        .unwrap();

        let servers = vec![
            crate::mcp_registry::InjectedMcpServer {
                name: "tauri-mcp".to_string(),
                transport: "stdio".to_string(),
                command: Some("npx".to_string()),
                args: vec!["-y".to_string(), "tauri-mcp".to_string()],
                url: None,
                headers: Default::default(),
                env: [("API_KEY".to_string(), "MY_KEY_VAR".to_string())]
                    .into_iter()
                    .collect(),
                instructions: None,
            },
            crate::mcp_registry::InjectedMcpServer {
                name: "hivekanban".to_string(),
                transport: "http".to_string(),
                command: None,
                args: vec![],
                url: Some("http://127.0.0.1:3001/mcp".to_string()),
                headers: Default::default(),
                env: Default::default(),
                instructions: None,
            },
        ];
        let vars = [("MY_KEY_VAR".to_string(), "secret-123".to_string())]
            .into_iter()
            .collect();

        inject_agy_workspace_mcp(dir.path(), &servers, &vars).unwrap();

        let written = std::fs::read_to_string(agents_dir.join("mcp_config.json")).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&written).unwrap();
        assert_eq!(parsed["mcpServers"]["existing"]["command"], "echo");
        assert_eq!(parsed["mcpServers"]["tauri-mcp"]["command"], "npx");
        assert_eq!(
            parsed["mcpServers"]["tauri-mcp"]["env"]["API_KEY"],
            "secret-123"
        );
        assert_eq!(
            parsed["mcpServers"]["hivekanban"]["serverUrl"],
            "http://127.0.0.1:3001/mcp"
        );
    }

    #[test]
    fn test_agy_exit_plan_mode_update_steps_and_focus() {
        let plan_params = serde_json::json!({
            "plan": "## Kế hoạch\n\n- Đọc `lib.rs`\n- Sửa UI"
        });
        let (plan_action, plan_content) =
            build_agy_tool_action("exit_plan_mode", Some(plan_params), None, "/repo");
        assert_eq!(plan_content, "Plan");
        assert!(
            matches!(plan_action, ActionType::PlanPresentation { plan } if plan.contains("## Kế hoạch"))
        );

        let steps_params = serde_json::json!({
            "steps": [
                { "title": "Bước 1", "status": "done" },
                { "title": "Bước 2", "status": "in_progress" },
                { "title": "Bước 3", "status": "skipped" },
                { "title": "Bước 4", "status": "failed" },
                { "title": "Bước 5", "status": "pending" }
            ]
        });
        let (todo_action, _) =
            build_agy_tool_action("update_steps", Some(steps_params), None, "/repo");
        match todo_action {
            ActionType::TodoManagement { todos, .. } => {
                assert_eq!(todos.len(), 5);
                assert_eq!(todos[0].status, "completed");
                assert_eq!(todos[1].status, "in_progress");
                assert_eq!(todos[2].status, "cancelled");
                assert_eq!(todos[3].status, "failed");
                assert_eq!(todos[4].status, "pending");
            }
            other => panic!("expected TodoManagement, got {other:?}"),
        }

        let focus_params = serde_json::json!({ "focus": "Kiểm tra IPC" });
        let (focus_action, focus_content) =
            build_agy_tool_action("update_focus", Some(focus_params), None, "/repo");
        assert_eq!(focus_content, "Focus: Kiểm tra IPC");
        assert!(
            matches!(focus_action, ActionType::Other { description } if description == "Focus: Kiểm tra IPC")
        );

        let enter_params = serde_json::json!({ "reason": "Tạo plan trước" });
        let (enter_action, enter_content) =
            build_agy_tool_action("enter_plan_mode", Some(enter_params), None, "/repo");
        assert_eq!(enter_content, "Enter plan mode: Tạo plan trước");
        assert!(
            matches!(enter_action, ActionType::Other { description } if description == "Enter plan mode: Tạo plan trước")
        );

        let rich_enter_params = serde_json::json!({
            "reason": "Status report at plan review cadence:\n- Done:\n  - Added YTCS_DATA_DIR override\n- Remaining:\n  - Fix .bak-pill-btn"
        });
        let (rich_action, rich_content) =
            build_agy_tool_action("enter_plan_mode", Some(rich_enter_params), None, "/repo");
        assert_eq!(rich_content, "Plan checkpoint");
        assert!(
            matches!(rich_action, ActionType::PlanPresentation { plan } if plan.contains("plan review cadence"))
        );

        let bg_params = serde_json::json!({
            "Action": "status",
            "TaskId": "conv-1/task-714"
        });
        let (bg_action, bg_content) = build_agy_tool_action(
            "manage_task",
            Some(bg_params),
            Some("Status: DONE\ntest result: ok".to_string()),
            "/repo",
        );
        assert_eq!(bg_content, "Check background task #task-714");
        assert!(
            matches!(bg_action, ActionType::Tool { arguments: Some(ref a), .. } if a["__bg_task"]["short_id"] == "task-714")
        );
    }
}
