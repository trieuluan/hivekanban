use std::{path::Path, sync::Arc};

use async_trait::async_trait;
use derivative::Derivative;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use workspace_utils::msg_store::MsgStore;

pub use super::acp::AcpAgentHarness;
use crate::{
    approvals::ExecutorApprovalService,
    command::{CmdOverrides, CommandBuildError, CommandBuilder, apply_overrides},
    env::ExecutionEnv,
    executor_discovery::ExecutorDiscoveredOptions,
    executors::{
        AppendPrompt, AvailabilityInfo, BaseCodingAgent, ExecutorError, SpawnedChild,
        StandardCodingAgentExecutor,
    },
    logs::utils::patch,
    model_selector::{ModelInfo, ModelSelectorConfig, PermissionPolicy},
    profile::ExecutorConfig,
};

pub const CAPTAIN_DENIED_TOOLS: &[&str] = &["write", "shell"];

#[derive(Derivative, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[derivative(Debug, PartialEq)]
pub struct Copilot {
    #[serde(default)]
    pub append_prompt: AppendPrompt,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_all_tools: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_tool: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deny_tool: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub add_dir: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disable_mcp_server: Option<Vec<String>>,
    #[serde(flatten)]
    pub cmd: CmdOverrides,
    #[serde(skip)]
    #[ts(skip)]
    #[derivative(Debug = "ignore", PartialEq = "ignore")]
    pub approvals: Option<Arc<dyn ExecutorApprovalService>>,
}

impl Copilot {
    pub(crate) fn build_command_builder(
        &self,
        env: &ExecutionEnv,
    ) -> Result<CommandBuilder, CommandBuildError> {
        let mut builder =
            CommandBuilder::new(crate::versions::profile_command("copilot", &self.cmd));

        if self.allow_all_tools.unwrap_or(false) {
            builder = builder.extend_params(["--allow-all-tools"]);
        }

        if let Some(model) = &self.model {
            builder = builder.extend_params(["--model", model]);
        }

        if let Some(tool) = &self.allow_tool {
            builder = builder.extend_params(["--allow-tool", tool]);
        }

        if let Some(tool) = &self.deny_tool {
            builder = builder.extend_params(["--deny-tool", tool]);
        }

        if env.captain_read_only {
            for tool in CAPTAIN_DENIED_TOOLS {
                builder = builder.extend_params(["--deny-tool", tool]);
            }
        }

        if let Some(dirs) = &self.add_dir {
            for dir in dirs {
                builder = builder.extend_params(["--add-dir", dir]);
            }
        }

        if let Some(servers) = &self.disable_mcp_server {
            for server in servers {
                builder = builder.extend_params(["--disable-mcp-server", server]);
            }
        }

        if !env.mcp_servers.is_empty() {
            builder = builder.extend_params([
                "--additional-mcp-config",
                &crate::mcp_registry::copilot_config(&env.mcp_servers),
            ]);
        }

        for dir in &env.skill_dirs {
            builder = builder.extend_params(["--add-dir", &dir.to_string_lossy()]);
        }
        for dir in &env.additional_dirs {
            if !env.skill_dirs.contains(dir) {
                builder = builder.extend_params(["--add-dir", &dir.to_string_lossy()]);
            }
        }

        builder = builder.extend_params(["--acp"]);

        apply_overrides(builder, &self.cmd)
    }

    pub(crate) fn with_skills_env(&self, env: &ExecutionEnv) -> ExecutionEnv {
        if env.skill_dirs.is_empty() {
            return env.clone();
        }
        let mut next = env.clone();
        let existing = next
            .vars
            .get("COPILOT_SKILLS_DIRS")
            .cloned()
            .or_else(|| {
                self.cmd
                    .env
                    .as_ref()
                    .and_then(|map| map.get("COPILOT_SKILLS_DIRS").cloned())
            })
            .or_else(|| std::env::var("COPILOT_SKILLS_DIRS").ok());
        let mut dirs: Vec<String> = existing
            .into_iter()
            .flat_map(|raw| {
                raw.split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .collect();
        for dir in &env.skill_dirs {
            let value = dir.to_string_lossy().into_owned();
            if !dirs.contains(&value) {
                dirs.push(value);
            }
        }
        next.insert("COPILOT_SKILLS_DIRS", dirs.join(","));
        next
    }
}

#[async_trait]
impl StandardCodingAgentExecutor for Copilot {
    fn use_approvals(&mut self, approvals: Arc<dyn ExecutorApprovalService>) {
        self.approvals = Some(approvals);
    }

    fn apply_overrides(&mut self, executor_config: &ExecutorConfig) {
        if let Some(model_id) = &executor_config.model_id {
            self.model = Some(model_id.clone());
        }

        if let Some(permission_policy) = &executor_config.permission_policy {
            self.allow_all_tools = Some(matches!(
                permission_policy,
                crate::model_selector::PermissionPolicy::Auto
                    | crate::model_selector::PermissionPolicy::Plan
            ));
        }
    }

    async fn spawn(
        &self,
        current_dir: &Path,
        prompt: &str,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        let harness = AcpAgentHarness::new();
        let combined_prompt = self.append_prompt.combine_prompt(prompt);
        let copilot_command = self.build_command_builder(env)?.build_initial()?;
        let env = self.with_skills_env(env);
        let mut cmd = self.cmd.clone();
        if !env.skill_dirs.is_empty()
            && let Some(vars) = &mut cmd.env
        {
            vars.remove("COPILOT_SKILLS_DIRS");
        }
        let approvals = if self.allow_all_tools.unwrap_or(false) || env.captain_read_only {
            None
        } else {
            self.approvals.clone()
        };
        harness
            .spawn_with_command(
                current_dir,
                combined_prompt,
                copilot_command,
                &env,
                &cmd,
                approvals,
            )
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
        let harness = AcpAgentHarness::new();
        let combined_prompt = self.append_prompt.combine_prompt(prompt);
        let copilot_command = self.build_command_builder(env)?.build_follow_up(&[])?;
        let env = self.with_skills_env(env);
        let mut cmd = self.cmd.clone();
        if !env.skill_dirs.is_empty()
            && let Some(vars) = &mut cmd.env
        {
            vars.remove("COPILOT_SKILLS_DIRS");
        }
        let approvals = if self.allow_all_tools.unwrap_or(false) || env.captain_read_only {
            None
        } else {
            self.approvals.clone()
        };
        harness
            .spawn_follow_up_with_command(
                current_dir,
                combined_prompt,
                session_id,
                copilot_command,
                &env,
                &cmd,
                approvals,
            )
            .await
    }

    fn normalize_logs(
        &self,
        msg_store: Arc<MsgStore>,
        worktree_path: &Path,
    ) -> Vec<tokio::task::JoinHandle<()>> {
        super::acp::normalize_logs(msg_store, worktree_path)
    }

    fn default_mcp_config_path(&self) -> Option<std::path::PathBuf> {
        dirs::home_dir().map(|home| home.join(".copilot").join("mcp-config.json"))
    }

    fn get_availability_info(&self) -> AvailabilityInfo {
        let mcp_config_found = self
            .default_mcp_config_path()
            .map(|p| p.exists())
            .unwrap_or(false);

        let installation_indicator_found = dirs::home_dir()
            .map(|home| home.join(".copilot").join("config.json").exists())
            .unwrap_or(false);

        if mcp_config_found || installation_indicator_found {
            AvailabilityInfo::InstallationFound
        } else {
            AvailabilityInfo::NotFound
        }
    }

    fn get_preset_options(&self) -> ExecutorConfig {
        ExecutorConfig {
            executor: BaseCodingAgent::Copilot,
            variant: None,
            model_id: self.model.clone(),
            agent_id: None,
            reasoning_id: None,
            permission_policy: Some(crate::model_selector::PermissionPolicy::Auto),
        }
    }

    async fn discover_options(
        &self,
        _workdir: Option<&std::path::Path>,
        _repo_path: Option<&std::path::Path>,
    ) -> Result<futures::stream::BoxStream<'static, json_patch::Patch>, ExecutorError> {
        let options = ExecutorDiscoveredOptions {
            model_selector: ModelSelectorConfig {
                models: [
                    ("gpt-5.4", "GPT-5.4"),
                    ("claude-opus-4.6", "Claude Opus 4.6"),
                    ("claude-opus-4.6-fast", "Claude Opus 4.6 Fast"),
                    ("gpt-5.3-codex", "GPT-5.3 Codex"),
                    ("claude-sonnet-4.6", "Claude Sonnet 4.6"),
                    ("claude-haiku-4.5", "Claude Haiku 4.5"),
                    ("gemini-3-pro-preview", "Gemini 3 Pro Preview"),
                    ("gpt-5.2-codex", "GPT-5.2 Codex"),
                    ("gpt-5.2", "GPT-5.2"),
                    ("gpt-5.1-codex-max", "GPT-5.1 Codex Max"),
                    ("gpt-5.1-codex", "GPT-5.1 Codex"),
                    ("gpt-5.1", "GPT-5.1"),
                    ("gpt-5.1-codex-mini", "GPT-5.1 Codex Mini"),
                    ("gpt-5-mini", "GPT-5 Mini"),
                    ("gpt-4.1", "GPT-4.1"),
                    ("claude-opus-4.5", "Claude Opus 4.5"),
                    ("claude-sonnet-4.5", "Claude Sonnet 4.5"),
                    ("claude-sonnet-4", "Claude Sonnet 4"),
                ]
                .into_iter()
                .map(|(id, name)| ModelInfo {
                    id: id.to_string(),
                    name: name.to_string(),
                    provider_id: None,
                    reasoning_options: vec![],
                })
                .collect(),
                permissions: vec![
                    PermissionPolicy::Auto,
                    PermissionPolicy::Supervised,
                    PermissionPolicy::Plan,
                ],
                ..Default::default()
            },
            ..Default::default()
        };
        Ok(Box::pin(futures::stream::once(async move {
            patch::executor_discovered_options(options)
        })))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::env::RepoContext;

    #[test]
    fn captain_denies_write_and_shell_and_adds_additional_dirs() {
        let copilot = Copilot {
            append_prompt: AppendPrompt::default(),
            model: None,
            allow_all_tools: Some(true),
            allow_tool: None,
            deny_tool: None,
            add_dir: None,
            disable_mcp_server: None,
            cmd: CmdOverrides::default(),
            approvals: None,
        };
        let mut env = ExecutionEnv::new(RepoContext::default(), false, String::new());
        env.captain_read_only = true;
        env.additional_dirs
            .push(std::path::PathBuf::from("/tmp/repo"));
        let args = copilot
            .build_command_builder(&env)
            .unwrap()
            .build_initial()
            .unwrap()
            .args()
            .to_vec();
        assert!(args.iter().any(|a| a == "--allow-all-tools"));
        assert!(args.windows(2).any(|w| w == ["--deny-tool", "write"]));
        assert!(args.windows(2).any(|w| w == ["--deny-tool", "shell"]));
        assert!(args.windows(2).any(|w| w == ["--add-dir", "/tmp/repo"]));
    }

    #[test]
    fn crew_does_not_deny_write_or_shell() {
        let copilot = Copilot {
            append_prompt: AppendPrompt::default(),
            model: None,
            allow_all_tools: Some(true),
            allow_tool: None,
            deny_tool: None,
            add_dir: None,
            disable_mcp_server: None,
            cmd: CmdOverrides::default(),
            approvals: None,
        };
        let env = ExecutionEnv::new(RepoContext::default(), false, String::new());
        let args = copilot
            .build_command_builder(&env)
            .unwrap()
            .build_initial()
            .unwrap()
            .args()
            .to_vec();
        assert!(!args.iter().any(|a| a == "--deny-tool"));
    }
}
