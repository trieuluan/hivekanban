use std::{path::Path, sync::Arc};

use async_trait::async_trait;
use command_group::AsyncGroupChild;
use derivative::Derivative;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tokio::process::Command;
use ts_rs::TS;
use workspace_utils::{command_ext::GroupSpawnNoWindowExt, msg_store::MsgStore};

use crate::{
    approvals::ExecutorApprovalService,
    command::{CmdOverrides, CommandBuildError, CommandBuilder, apply_overrides},
    env::ExecutionEnv,
    executor_discovery::ExecutorDiscoveredOptions,
    executors::{
        AppendPrompt, AvailabilityInfo, BaseCodingAgent, ExecutorError, ExecutorExitResult,
        SpawnedChild, StandardCodingAgentExecutor,
        opencode::{
            sdk::{LogWriter, RunConfig, generate_server_password, run_session, run_slash_command},
            slash_commands::OpencodeSlashCommand,
            wait_for_server_url,
        },
    },
    logs::utils::patch,
    model_selector::{ModelInfo, ModelProvider, ModelSelectorConfig, PermissionPolicy},
    profile::ExecutorConfig,
    stdout_dup::create_stdout_pipe_writer,
};

#[derive(Derivative, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[derivative(Debug, PartialEq)]
pub struct MimoCode {
    #[serde(default)]
    pub append_prompt: AppendPrompt,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", alias = "mode")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub yolo: Option<bool>,
    #[serde(flatten)]
    pub cmd: CmdOverrides,
    #[serde(skip)]
    #[ts(skip)]
    #[derivative(Debug = "ignore", PartialEq = "ignore")]
    pub approvals: Option<Arc<dyn ExecutorApprovalService>>,
}

fn mimo_in_path() -> bool {
    std::env::var_os("PATH")
        .map(|paths| {
            std::env::split_paths(&paths).any(|dir| {
                #[cfg(windows)]
                {
                    dir.join("mimo.exe").is_file()
                        || dir.join("mimo.cmd").is_file()
                        || dir.join("mimo").is_file()
                }
                #[cfg(not(windows))]
                {
                    dir.join("mimo").is_file()
                }
            })
        })
        .unwrap_or(false)
}

fn resolve_mimo_binary() -> String {
    if mimo_in_path() {
        return "mimo".to_string();
    }
    if let Some(home) = dirs::home_dir() {
        let local_bin = home.join(".mimocode").join("bin").join("mimo");
        if local_bin.is_file() {
            return local_bin.to_string_lossy().into_owned();
        }
    }
    "mimo".to_string()
}

fn merge_hiverouter_provider_config(
    existing: Option<&str>,
    base_url: &str,
    api_key: &str,
    model_id: &str,
    full_model: &str,
) -> String {
    let mut root: serde_json::Value = existing
        .and_then(|s| serde_json::from_str(s).ok())
        .filter(|v: &serde_json::Value| v.is_object())
        .unwrap_or_else(|| serde_json::json!({}));

    let provider_entry = serde_json::json!({
        "npm": "@ai-sdk/openai-compatible",
        "name": "HiveRouter",
        "options": {
            "baseURL": base_url,
            "apiKey": api_key,
        },
        "models": {
            model_id: {
                "name": model_id,
            }
        }
    });

    if let Some(obj) = root.as_object_mut() {
        let providers = obj
            .entry("provider")
            .or_insert_with(|| serde_json::json!({}));
        if let Some(p_obj) = providers.as_object_mut() {
            p_obj.insert("hiverouter".to_string(), provider_entry);
        }
        obj.insert(
            "model".to_string(),
            serde_json::Value::String(full_model.to_string()),
        );
    }

    root.to_string()
}

fn configured_mimo_providers() -> std::collections::HashSet<String> {
    let mut set = std::collections::HashSet::new();
    let Some(home) = dirs::home_dir() else {
        return set;
    };
    let auth_path = home
        .join(".local")
        .join("share")
        .join("mimocode")
        .join("auth.json");
    if let Ok(raw) = std::fs::read_to_string(auth_path)
        && let Ok(serde_json::Value::Object(map)) = serde_json::from_str(&raw)
    {
        set.extend(map.keys().cloned());
    }
    let cfg_path = home.join(".config").join("mimocode").join("mimocode.json");
    if let Ok(raw) = std::fs::read_to_string(cfg_path)
        && let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw)
        && let Some(providers) = val.get("provider").and_then(|v| v.as_object())
    {
        set.extend(providers.keys().cloned());
    }
    set
}

fn parse_mimo_models_output(
    raw: &str,
    allowed_providers: &std::collections::HashSet<String>,
) -> (Vec<ModelProvider>, Vec<ModelInfo>) {
    let mut providers = Vec::new();
    let mut seen_providers = std::collections::HashSet::new();
    let mut models = Vec::new();
    let filter_by_auth = !allowed_providers.is_empty();

    for line in raw.lines() {
        let token = line.split_whitespace().next().unwrap_or("").trim();
        if !token.contains('/') {
            continue;
        }
        let Some((provider_id, model_name)) = token.split_once('/') else {
            continue;
        };
        if provider_id.is_empty() || model_name.is_empty() {
            continue;
        }
        if filter_by_auth && !allowed_providers.contains(provider_id) {
            continue;
        }
        if seen_providers.insert(provider_id.to_string()) {
            providers.push(ModelProvider {
                id: provider_id.to_string(),
                name: provider_id.to_string(),
            });
        }
        models.push(ModelInfo {
            id: token.to_string(),
            name: token.to_string(),
            provider_id: Some(provider_id.to_string()),
            reasoning_options: Vec::new(),
        });
    }

    (providers, models)
}

impl MimoCode {
    pub fn resolve_effective_model(&self, env: &ExecutionEnv) -> Option<String> {
        let is_routed = env.get("OPENAI_BASE_URL").is_some();
        match &self.model {
            Some(m) if is_routed && !m.contains('/') => Some(format!("hiverouter/{m}")),
            Some(m)
                if !is_routed
                    && (m.starts_with("hiverouter/")
                        || matches!(m.as_str(), "planner" | "coder" | "reviewer" | "fast")) =>
            {
                None
            }
            Some(m) => Some(m.clone()),
            None => None,
        }
    }

    pub fn prepare_env(&self, env: &ExecutionEnv) -> ExecutionEnv {
        let mut prepared = env.clone().with_profile(&self.cmd);
        if prepared.captain_read_only {
            prepared.insert(
                "MIMOCODE_PERMISSION",
                crate::executors::opencode::CAPTAIN_OPENCODE_PERMISSION,
            );
        } else if !prepared.planning_crew
            && !self.yolo.unwrap_or(true)
            && prepared.get("MIMOCODE_PERMISSION").is_none()
        {
            prepared.insert(
                "MIMOCODE_PERMISSION",
                r#"{"edit":"ask","bash":"ask","webfetch":"ask","doom_loop":"ask","external_directory":"ask","question":"allow"}"#,
            );
        }
        let mut merged = prepared
            .get("MIMOCODE_CONFIG_CONTENT")
            .cloned()
            .unwrap_or_default();
        if let Some(base_url) = prepared.get("OPENAI_BASE_URL").cloned() {
            let api_key = prepared
                .get("OPENAI_API_KEY")
                .cloned()
                .unwrap_or_else(|| "hivekanban-local".to_string());
            let effective_model = self
                .resolve_effective_model(&prepared)
                .unwrap_or_else(|| "hiverouter/coder".to_string());
            let model_id = effective_model
                .strip_prefix("hiverouter/")
                .unwrap_or(&effective_model);
            let existing = (!merged.is_empty()).then_some(merged.as_str());
            merged = merge_hiverouter_provider_config(
                existing,
                &base_url,
                &api_key,
                model_id,
                &effective_model,
            );
        }
        if !prepared.mcp_servers.is_empty() {
            let existing = (!merged.is_empty()).then_some(merged.as_str());
            merged = crate::mcp_registry::opencode_config(&prepared.mcp_servers, existing);
        }
        if !prepared.skill_dirs.is_empty() {
            let existing = (!merged.is_empty()).then_some(merged.as_str());
            merged = crate::plugins::opencode_skills_config(&prepared.skill_dirs, existing);
        }
        if !merged.is_empty() {
            prepared.insert("MIMOCODE_CONFIG_CONTENT", &merged);
        }
        prepared
    }

    pub fn build_command_builder(
        &self,
        _env: &ExecutionEnv,
    ) -> Result<CommandBuilder, CommandBuildError> {
        let builder = CommandBuilder::new(resolve_mimo_binary()).extend_params([
            "serve",
            "--hostname",
            "127.0.0.1",
            "--port",
            "0",
        ]);
        apply_overrides(builder, &self.cmd)
    }

    async fn spawn_server_process(
        &self,
        current_dir: &Path,
        env: &ExecutionEnv,
    ) -> Result<(AsyncGroupChild, String, ExecutionEnv), ExecutorError> {
        let prepared_env = self.prepare_env(env);
        let command_parts = self.build_command_builder(&prepared_env)?.build_initial()?;
        let (program_path, args) = command_parts.into_resolved().await?;

        let server_password = generate_server_password();

        let mut command = Command::new(program_path);
        command
            .kill_on_drop(true)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .current_dir(current_dir)
            .env("NPM_CONFIG_LOGLEVEL", "error")
            .env("NODE_NO_WARNINGS", "1")
            .env("NO_COLOR", "1")
            .env("MIMOCODE_SERVER_USERNAME", "opencode")
            .env("MIMOCODE_SERVER_PASSWORD", &server_password)
            .args(&args);

        prepared_env.apply_to_command(&mut command);

        let child = command.group_spawn_no_window()?;

        Ok((child, server_password, prepared_env))
    }

    async fn spawn_inner(
        &self,
        current_dir: &Path,
        prompt: &str,
        resume_session: Option<&str>,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        let slash_command = OpencodeSlashCommand::parse(prompt);
        let combined_prompt = if slash_command.is_some() {
            prompt.to_string()
        } else {
            self.append_prompt.combine_prompt(prompt)
        };

        let (mut child, server_password, prepared_env) =
            self.spawn_server_process(current_dir, env).await?;
        let server_stdout = child.inner().stdout.take().ok_or_else(|| {
            ExecutorError::Io(std::io::Error::other("MiMo Code server missing stdout"))
        })?;

        let stdout = create_stdout_pipe_writer(&mut child)?;
        let log_writer = LogWriter::new(stdout);

        let (exit_signal_tx, exit_signal_rx) = tokio::sync::oneshot::channel();
        let cancel = tokio_util::sync::CancellationToken::new();

        let directory = current_dir.to_string_lossy().to_string();
        let approvals = self.approvals.clone();
        let model = self.resolve_effective_model(&prepared_env);
        let model_variant = self.variant.clone();
        let agent = self.agent.clone();
        let auto_approve = self.yolo.unwrap_or(true);
        let resume_session_id = resume_session.map(str::to_string);
        let models_cache_key = serde_json::to_string(&self.cmd).unwrap_or_default();
        let cancel_for_task = cancel.clone();
        let commit_reminder = prepared_env.commit_reminder;
        let commit_reminder_prompt = prepared_env.commit_reminder_prompt.clone();
        let repo_context = prepared_env.repo_context.clone();

        tokio::spawn(async move {
            let base_url = match wait_for_server_url(server_stdout, Some(log_writer.clone())).await
            {
                Ok(url) => url,
                Err(err) => {
                    let _ = log_writer
                        .log_error(format!("MiMo Code startup error: {err}"))
                        .await;
                    let _ = exit_signal_tx.send(ExecutorExitResult::Failure);
                    return;
                }
            };

            let config = RunConfig {
                base_url,
                directory,
                prompt: combined_prompt,
                resume_session_id,
                model,
                model_variant,
                agent,
                approvals,
                auto_approve,
                captain_read_only: prepared_env.captain_read_only,
                server_password,
                models_cache_key,
                commit_reminder,
                commit_reminder_prompt,
                repo_context,
            };

            let result = match slash_command {
                Some(command) => {
                    run_slash_command(config, log_writer.clone(), command, cancel_for_task).await
                }
                None => run_session(config, log_writer.clone(), cancel_for_task).await,
            };
            let exit_result = match result {
                Ok(()) => ExecutorExitResult::Success,
                Err(err) => {
                    let _ = log_writer
                        .log_error(format!("MiMo Code executor error: {err}"))
                        .await;
                    ExecutorExitResult::Failure
                }
            };
            let _ = exit_signal_tx.send(exit_result);
        });

        Ok(SpawnedChild {
            child,
            exit_signal: Some(exit_signal_rx),
            cancel: Some(cancel),
            steer: None,
        })
    }
}

#[async_trait]
impl StandardCodingAgentExecutor for MimoCode {
    fn apply_overrides(&mut self, executor_config: &ExecutorConfig) {
        if let Some(model_id) = executor_config.model_id.as_ref() {
            self.model = Some(model_id.clone());
        }
        if let Some(agent_id) = executor_config.agent_id.as_ref() {
            self.agent = Some(agent_id.clone());
        }
        if let Some(permission_policy) = executor_config.permission_policy.clone() {
            if matches!(permission_policy, PermissionPolicy::Plan) {
                self.agent = Some("plan".into());
            }
            self.yolo = Some(matches!(permission_policy, PermissionPolicy::Auto));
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
        self.spawn_inner(current_dir, prompt, None, env).await
    }

    async fn spawn_follow_up(
        &self,
        current_dir: &Path,
        prompt: &str,
        session_id: &str,
        _reset_to_message_id: Option<&str>,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        self.spawn_inner(current_dir, prompt, Some(session_id), env)
            .await
    }

    fn normalize_logs(
        &self,
        msg_store: Arc<MsgStore>,
        worktree_path: &Path,
    ) -> Vec<tokio::task::JoinHandle<()>> {
        crate::executors::opencode::normalize_logs::normalize_logs(msg_store, worktree_path)
    }

    fn default_mcp_config_path(&self) -> Option<std::path::PathBuf> {
        dirs::home_dir().map(|home| home.join(".config").join("mimocode").join("mimocode.json"))
    }

    fn get_availability_info(&self) -> AvailabilityInfo {
        if let Some(home) = dirs::home_dir() {
            let auth_path = home
                .join(".local")
                .join("share")
                .join("mimocode")
                .join("auth.json");
            if let Ok(meta) = std::fs::metadata(&auth_path) {
                let last_auth_timestamp = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0);
                return AvailabilityInfo::LoginDetected {
                    last_auth_timestamp,
                };
            }
            if home.join(".mimocode").join("bin").join("mimo").is_file() {
                return AvailabilityInfo::InstallationFound;
            }
        }
        if mimo_in_path() {
            AvailabilityInfo::InstallationFound
        } else {
            AvailabilityInfo::NotFound
        }
    }

    fn get_preset_options(&self) -> ExecutorConfig {
        ExecutorConfig {
            executor: BaseCodingAgent::MimoCode,
            variant: self.variant.clone(),
            model_id: self.model.clone(),
            agent_id: self.agent.clone(),
            reasoning_id: None,
            permission_policy: Some(if self.yolo.unwrap_or(false) {
                PermissionPolicy::Auto
            } else {
                PermissionPolicy::Supervised
            }),
        }
    }

    async fn discover_options(
        &self,
        _workdir: Option<&std::path::Path>,
        _repo_path: Option<&std::path::Path>,
    ) -> Result<futures::stream::BoxStream<'static, json_patch::Patch>, ExecutorError> {
        let initial = ExecutorDiscoveredOptions {
            model_selector: ModelSelectorConfig {
                permissions: vec![
                    PermissionPolicy::Auto,
                    PermissionPolicy::Supervised,
                    PermissionPolicy::Plan,
                ],
                ..Default::default()
            },
            ..Default::default()
        }
        .with_loading(true);

        let discovery_stream = async_stream::stream! {
            yield patch::executor_discovered_options(initial);

            let mut providers = Vec::new();
            let mut models = Vec::new();
            let mut error: Option<String> = None;

            let fut = Command::new(resolve_mimo_binary())
                .arg("models")
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .kill_on_drop(true)
                .output();

            match tokio::time::timeout(std::time::Duration::from_secs(10), fut).await {
                Ok(Ok(out)) if out.status.success() => {
                    let stdout = String::from_utf8_lossy(&out.stdout);
                    let allowed = configured_mimo_providers();
                    let (p, m) = parse_mimo_models_output(&stdout, &allowed);
                    providers = p;
                    models = m;
                }
                Ok(Ok(out)) => {
                    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    error = Some(if stderr.is_empty() {
                        format!("mimo models exited with {}", out.status)
                    } else {
                        stderr
                    });
                }
                Ok(Err(err)) => {
                    error = Some(format!("Failed to run mimo models: {err}"));
                }
                Err(_) => {
                    error = Some("Timed out loading MiMo models".to_string());
                }
            }

            let final_options = ExecutorDiscoveredOptions {
                model_selector: ModelSelectorConfig {
                    providers,
                    models,
                    permissions: vec![
                    PermissionPolicy::Auto,
                    PermissionPolicy::Supervised,
                ],
                    ..Default::default()
                },
                error,
                ..Default::default()
            }
            .with_loading(false);
            yield patch::executor_discovered_options(final_options);
        };

        Ok(Box::pin(discovery_stream))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::env::RepoContext;

    fn empty_env() -> ExecutionEnv {
        ExecutionEnv::new(
            RepoContext::new("/tmp".into(), vec![]),
            false,
            String::new(),
        )
    }

    #[test]
    fn prepare_env_sets_mimocode_permission_only_when_supervised() {
        let base = empty_env();

        let supervised = MimoCode {
            append_prompt: AppendPrompt::default(),
            model: None,
            variant: None,
            agent: None,
            yolo: Some(false),
            cmd: CmdOverrides::default(),
            approvals: None,
        };
        let sup_env = supervised.prepare_env(&base);
        assert!(sup_env.get("MIMOCODE_PERMISSION").is_some());

        let auto = MimoCode {
            yolo: Some(true),
            ..supervised.clone()
        };
        assert!(auto.prepare_env(&base).get("MIMOCODE_PERMISSION").is_none());

        let default_auto = MimoCode {
            yolo: None,
            ..supervised
        };
        assert!(
            default_auto
                .prepare_env(&base)
                .get("MIMOCODE_PERMISSION")
                .is_none()
        );
    }

    #[test]
    fn prepare_env_sets_captain_read_and_web_permission_even_with_yolo() {
        let mut base = empty_env();
        base.captain_read_only = true;
        let captain_mimo = MimoCode {
            append_prompt: AppendPrompt::default(),
            model: None,
            variant: None,
            agent: None,
            yolo: Some(true),
            cmd: CmdOverrides::default(),
            approvals: None,
        };
        let env = captain_mimo.prepare_env(&base);
        let raw = env
            .get("MIMOCODE_PERMISSION")
            .expect("captain must set MIMOCODE_PERMISSION");
        let parsed: serde_json::Value = serde_json::from_str(raw).unwrap();
        assert_eq!(parsed["webfetch"], "allow");
        assert_eq!(parsed["websearch"], "allow");
        assert_eq!(parsed["edit"], "deny");
        assert_eq!(parsed["bash"], "deny");
    }
}
