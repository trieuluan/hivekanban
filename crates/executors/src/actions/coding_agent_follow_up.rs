use std::{path::Path, sync::Arc};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[cfg(not(feature = "qa-mode"))]
use crate::profile::ExecutorConfigs;
use crate::{
    actions::Executable,
    approvals::ExecutorApprovalService,
    env::ExecutionEnv,
    executors::{BaseCodingAgent, ExecutorError, SpawnedChild, StandardCodingAgentExecutor},
    interactive::InteractiveTmuxConfig,
    profile::ExecutorConfig,
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
pub struct CodingAgentFollowUpRequest {
    pub prompt: String,
    pub session_id: String,
    #[serde(default)]
    pub reset_to_message_id: Option<String>,
    /// Unified executor identity + overrides
    #[serde(alias = "executor_profile_id", alias = "profile_variant_label")]
    pub executor_config: ExecutorConfig,
    /// Optional relative path to execute the agent in (relative to container_ref).
    /// If None, uses the container_ref directory directly.
    #[serde(default)]
    pub working_dir: Option<String>,
    /// When set, resume the agent in an interactive terminal (detached tmux
    /// session) instead of the headless `-p` protocol. Backward compatible.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interactive: Option<InteractiveTmuxConfig>,
}

impl CodingAgentFollowUpRequest {
    pub fn effective_dir(&self, current_dir: &Path) -> std::path::PathBuf {
        match &self.working_dir {
            Some(rel_path) => current_dir.join(rel_path),
            None => current_dir.to_path_buf(),
        }
    }

    pub fn base_executor(&self) -> BaseCodingAgent {
        self.executor_config.executor
    }
}

#[async_trait]
impl Executable for CodingAgentFollowUpRequest {
    #[cfg_attr(feature = "qa-mode", allow(unused_variables))]
    async fn spawn(
        &self,
        current_dir: &Path,
        approvals: Arc<dyn ExecutorApprovalService>,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        let effective_dir = self.effective_dir(current_dir);

        #[cfg(feature = "qa-mode")]
        {
            tracing::info!("QA mode: using mock executor for follow-up instead of real agent");
            let executor = crate::executors::qa_mock::QaMockExecutor;
            return executor
                .spawn_follow_up(
                    &effective_dir,
                    &self.prompt,
                    &self.session_id,
                    self.reset_to_message_id.as_deref(),
                    env,
                )
                .await;
        }

        #[cfg(not(feature = "qa-mode"))]
        {
            let configs = ExecutorConfigs::get_cached();
            let mut effective_config = self.executor_config.clone();
            let plan_variant = effective_config
                .variant
                .as_deref()
                .is_some_and(|v| v.trim().eq_ignore_ascii_case("PLAN"));
            if configs.normalize_config_variant(&mut effective_config)
                || plan_variant
                || env.planning_crew
                || effective_config.permission_policy
                    == Some(crate::model_selector::PermissionPolicy::Plan)
            {
                crate::permissions::require_plan_support(effective_config.executor).map_err(
                    |msg| {
                        ExecutorError::Io(std::io::Error::new(
                            std::io::ErrorKind::PermissionDenied,
                            msg,
                        ))
                    },
                )?;
                effective_config.permission_policy =
                    Some(crate::model_selector::PermissionPolicy::Plan);
            }
            let profile_id = effective_config.profile_id();
            let mut agent = configs
                .get_coding_agent(&profile_id)
                .ok_or(ExecutorError::UnknownExecutorType(profile_id.to_string()))?;

            if effective_config.has_overrides() {
                agent.apply_overrides(&effective_config);
            }
            agent.use_approvals(approvals.clone());

            if env.approved_resume {
                if env.planning_crew
                    || env.captain_read_only
                    || effective_config.permission_policy
                        == Some(crate::model_selector::PermissionPolicy::Plan)
                    || env
                        .mcp_servers
                        .iter()
                        .any(|server| !crate::plan_mcp::tools(server).is_empty())
                {
                    return Err(ExecutorError::Io(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        "Implementation cannot resume with a planning sandbox or gateway",
                    )));
                }
                if !has_resume_state(&agent, env, &effective_dir, &self.session_id).await {
                    tracing::info!("No compatible native planning history; using approved handoff");
                    return agent.spawn(&effective_dir, &self.prompt, env).await;
                }
            }

            agent
                .spawn_follow_up(
                    &effective_dir,
                    &self.prompt,
                    &self.session_id,
                    self.reset_to_message_id.as_deref(),
                    env,
                )
                .await
        }
    }
}

/// CLI state is scoped to the implementation profile's home and checkout.
/// Inspect a bounded prefix. Never copy or modify the original transcript.
#[cfg(not(feature = "qa-mode"))]
async fn has_resume_state(
    agent: &crate::executors::CodingAgent,
    env: &ExecutionEnv,
    cwd: &Path,
    id: &str,
) -> bool {
    use crate::executors::CodingAgent;
    use std::path::PathBuf;
    let Ok(uuid) = uuid::Uuid::parse_str(id) else {
        return false;
    };
    if uuid.is_nil() || uuid.to_string() != id {
        return false;
    }
    let cmd = match agent {
        CodingAgent::Antigravity(a) => &a.cmd,
        CodingAgent::ClaudeCode(c) => &c.cmd,
        // Codex has a pre-turn thread/resume handshake instead.
        CodingAgent::Codex(_) => return true,
        _ => return false,
    };
    let var = |key: &str| {
        cmd.env
            .as_ref()
            .and_then(|e| e.get(key))
            .or_else(|| env.get(key))
            .map(PathBuf::from)
    };
    let Some(home) = var("HOME").or_else(dirs::home_dir) else {
        return false;
    };
    let path = match agent {
        CodingAgent::Antigravity(a) => {
            // Without an explicit model the CLI may retain the planner's selection.
            if a.model.as_deref().is_none_or(|m| m.trim().is_empty()) {
                return false;
            }
            home.join(".gemini/antigravity-cli/conversations")
                .join(format!("{uuid}.db"))
        }
        CodingAgent::ClaudeCode(_) => {
            let root = var("CLAUDE_CONFIG_DIR")
                .or_else(|| std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from))
                .unwrap_or_else(|| home.join(".claude"));
            let Ok(dir) = cwd.canonicalize() else {
                return false;
            };
            root.join("projects")
                .join(crate::interactive::claude_project_dir_name(&dir))
                .join(format!("{uuid}.jsonl"))
        }
        _ => return false,
    };
    if !path.is_absolute()
        || !path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() > 0)
    {
        return false;
    }
    if matches!(agent, CodingAgent::Antigravity(_)) {
        use sqlx::ConnectOptions;
        // Plan has exited. Inspect its immutable snapshot without creating WAL sidecars.
        let Ok(mut db) = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(path)
            .read_only(true)
            .immutable(true)
            .connect()
            .await
        else {
            return false;
        };
        return sqlx::query_scalar::<_,bool>(
            "SELECT EXISTS(SELECT 1 FROM trajectory_meta WHERE cascade_id = ?) AND EXISTS(SELECT 1 FROM steps)"
        ).bind(id).fetch_one(&mut db).await.unwrap_or(false);
    }
    use tokio::io::AsyncReadExt;
    let Ok(file) = tokio::fs::File::open(path).await else {
        return false;
    };
    let mut prefix = Vec::new();
    if file.take(65536).read_to_end(&mut prefix).await.is_err() {
        return false;
    }
    prefix.split(|b| *b == b'\n').any(|line| {
        serde_json::from_slice::<serde_json::Value>(line)
            .is_ok_and(|event| event["sessionId"].as_str() == Some(id))
    })
}

#[cfg(all(test, not(feature = "qa-mode")))]
mod tests {
    use super::*;
    use crate::executors::CodingAgent;

    #[tokio::test]
    async fn approval_checks_native_state_in_implementation_home() {
        let home = tempfile::tempdir().unwrap();
        let mut env = ExecutionEnv::new(Default::default(), false, String::new());
        env.insert("HOME", home.path().to_string_lossy());
        env.insert(
            "CLAUDE_CONFIG_DIR",
            home.path().join(".claude").to_string_lossy(),
        );
        let id = uuid::Uuid::new_v4();
        let cwd = home.path().canonicalize().unwrap();
        let agy = CodingAgent::Antigravity(
            serde_json::from_str(r#"{"model":"gemini-4-hydrogen-medium"}"#).unwrap(),
        );
        let claude = CodingAgent::ClaudeCode(serde_json::from_str("{}").unwrap());
        let db = home
            .path()
            .join(".gemini/antigravity-cli/conversations")
            .join(format!("{id}.db"));
        let transcript = crate::interactive::claude_transcript_path(home.path(), &cwd, id);
        let sid = id.to_string();
        for (agent, path) in [(&agy, &db), (&claude, &transcript)] {
            assert!(!has_resume_state(agent, &env, &cwd, &sid).await);
            assert!(!has_resume_state(agent, &env, &cwd, "../bad").await);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "invalid").unwrap();
            assert!(!has_resume_state(agent, &env, &cwd, &sid).await);
            std::fs::remove_file(path).unwrap();
        }
        std::fs::write(&transcript, format!(r#"{{"sessionId":"{id}"}}"#)).unwrap();
        assert!(has_resume_state(&claude, &env, &cwd, &sid).await);
        use sqlx::ConnectOptions;
        let mut conn = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(&db)
            .create_if_missing(true)
            .connect()
            .await
            .unwrap();
        sqlx::raw_sql("CREATE TABLE trajectory_meta(cascade_id TEXT); CREATE TABLE steps(idx INTEGER); INSERT INTO steps VALUES(0); INSERT INTO trajectory_meta VALUES('wrong');").execute(&mut conn).await.unwrap();
        assert!(!has_resume_state(&agy, &env, &cwd, &sid).await);
        sqlx::query("UPDATE trajectory_meta SET cascade_id=?")
            .bind(&sid)
            .execute(&mut conn)
            .await
            .unwrap();
        assert!(has_resume_state(&agy, &env, &cwd, &sid).await);
    }
}
