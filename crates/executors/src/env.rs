use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, OnceLock},
};

use git::GitService;
use tokio::process::Command;

use crate::command::CmdOverrides;

/// Repository context for executor operations
#[derive(Debug, Clone, Default)]
pub struct RepoContext {
    pub workspace_root: PathBuf,
    /// Names of repositories in the workspace (subdirectory names)
    pub repo_names: Vec<String>,
}

impl RepoContext {
    pub fn new(workspace_root: PathBuf, repo_names: Vec<String>) -> Self {
        Self {
            workspace_root,
            repo_names,
        }
    }

    pub fn repo_paths(&self) -> Vec<PathBuf> {
        self.repo_names
            .iter()
            .map(|name| self.workspace_root.join(name))
            .collect()
    }

    /// Check all repos for uncommitted changes.
    /// Returns a formatted string describing any uncommitted changes found,
    /// or an empty string if all repos are clean.
    pub async fn check_uncommitted_changes(&self) -> String {
        let repo_paths = self.repo_paths();
        if repo_paths.is_empty() {
            return String::new();
        }

        tokio::task::spawn_blocking(move || {
            let git = GitService::new();
            let mut all_status = String::new();

            for repo_path in &repo_paths {
                // Skip if not a git repository
                if !repo_path.join(".git").exists() {
                    continue;
                }

                match git.get_worktree_status(repo_path) {
                    Ok(status) if !status.entries.is_empty() => {
                        let mut status_output = String::new();
                        for entry in &status.entries {
                            status_output.push(entry.staged);
                            status_output.push(entry.unstaged);
                            status_output.push(' ');
                            status_output.push_str(&String::from_utf8_lossy(&entry.path));
                            status_output.push('\n');
                        }
                        all_status.push_str(&format!(
                            "\n{}:\n{}",
                            repo_path.display(),
                            status_output
                        ));
                    }
                    _ => {}
                }
            }

            all_status
        })
        .await
        .unwrap_or_default()
    }
}

/// Redacted environment hints, never an assertion that a cache was hit.
/// Cargo configuration, nested scripts and shell overrides can change these.
#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct BuildHints {
    pub rust_wrapper: &'static str,
    pub cargo_target_override: bool,
    pub node_cache_override: bool,
    pub python_cache_override: bool,
    pub go_cache_override: bool,
}

impl BuildHints {
    fn capture(env: &ExecutionEnv) -> Self {
        let lookup = |key: &str| {
            env.get(key)
                .map(std::ffi::OsString::from)
                .or_else(|| std::env::var_os(key))
        };
        let configured = |keys: &[&str]| {
            keys.iter()
                .any(|key| lookup(key).is_some_and(|v| !v.is_empty()))
        };
        let wrapper = lookup("RUSTC_WRAPPER").or_else(|| lookup("CARGO_BUILD_RUSTC_WRAPPER"));
        let rust_wrapper = match wrapper {
            None => "delegated",
            Some(value) if value.is_empty() => "disabled",
            Some(value)
                if matches!(
                    std::path::Path::new(&value)
                        .file_name()
                        .and_then(|s| s.to_str()),
                    Some("sccache" | "sccache.exe")
                ) =>
            {
                "sccache"
            }
            Some(_) => "custom",
        };
        Self {
            rust_wrapper,
            cargo_target_override: configured(&["CARGO_TARGET_DIR", "CARGO_BUILD_TARGET_DIR"]),
            node_cache_override: configured(&[
                "npm_config_cache",
                "NPM_CONFIG_CACHE",
                "YARN_CACHE_FOLDER",
                "npm_config_store_dir",
            ]),
            python_cache_override: configured(&["PIP_CACHE_DIR", "UV_CACHE_DIR"]),
            go_cache_override: configured(&["GOCACHE", "GOMODCACHE"]),
        }
    }
}

/// Environment variables to inject into executor processes
#[derive(Clone)]
pub struct ExecutionEnv {
    pub build_hints: Arc<OnceLock<BuildHints>>,
    /// Transient turn input only. Never exported to child environment variables.
    pub images: Vec<crate::agent_input::NativeImage>,
    pub(crate) image_links: usize,
    pub vars: HashMap<String, String>,
    pub mcp_servers: Vec<crate::mcp_registry::InjectedMcpServer>,
    pub skill_dirs: Vec<PathBuf>,
    pub additional_dirs: Vec<PathBuf>,
    pub runtime_config_path: Option<PathBuf>,
    pub repo_context: RepoContext,
    pub commit_reminder: bool,
    pub commit_reminder_prompt: String,
    /// Explicit planning mode only. The Captain role itself does not change permissions.
    pub captain_plan: bool,
    /// Set only by the launcher when it binds the local Captain endpoint.
    pub agy_captain_mcp: bool,
    // Internal flags only. Never sourced from profile variables.
    pub planning_crew: bool,
    /// Host-selected artifacts and scratch roots. Never infer grants from profile variables.
    pub crew_output_dirs: Option<[PathBuf; 2]>,
    pub approved_resume: bool,
    /// Opt in to the executor’s own next-prompt event for interactive owner requests.
    pub native_prompt_suggestions: bool,
}

impl std::fmt::Debug for ExecutionEnv {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ExecutionEnv")
            .field("vars", &"[REDACTED]")
            .field("repo_context", &self.repo_context)
            .field("commit_reminder", &self.commit_reminder)
            .field("commit_reminder_prompt", &self.commit_reminder_prompt)
            .field("captain_plan", &self.captain_plan)
            .finish()
    }
}

impl ExecutionEnv {
    /// Count only links left in this request before memory and skills are injected.
    pub fn take_image_input(&mut self, input: crate::agent_input::AgentInput) -> String {
        self.image_links = input.link_count();
        self.images = input.images;
        input.text
    }

    pub fn new(
        repo_context: RepoContext,
        commit_reminder: bool,
        commit_reminder_prompt: String,
    ) -> Self {
        Self {
            build_hints: Default::default(),
            images: Vec::new(),
            image_links: 0,
            vars: HashMap::new(),
            mcp_servers: Vec::new(),
            skill_dirs: Vec::new(),
            additional_dirs: Vec::new(),
            runtime_config_path: None,
            repo_context,
            commit_reminder,
            commit_reminder_prompt,
            captain_plan: false,
            agy_captain_mcp: false,

            planning_crew: false,
            crew_output_dirs: None,
            approved_resume: false,
            native_prompt_suggestions: false,
        }
    }

    /// Insert an environment variable
    pub fn insert(&mut self, key: impl Into<String>, value: impl Into<String>) {
        self.vars.insert(key.into(), value.into());
    }

    /// Merge additional vars into this env. Incoming keys overwrite existing ones.
    pub fn merge(&mut self, other: &HashMap<String, String>) {
        self.vars
            .extend(other.iter().map(|(k, v)| (k.clone(), v.clone())));
    }

    /// Return a new env with overrides applied. Overrides take precedence.
    pub fn with_overrides(mut self, overrides: &HashMap<String, String>) -> Self {
        self.merge(overrides);
        self
    }

    /// Return a new env with profile env from CmdOverrides merged in.
    pub fn with_profile(self, cmd: &CmdOverrides) -> Self {
        if let Some(ref profile_env) = cmd.env {
            let mut env = self;
            for (key, value) in profile_env {
                if matches!(
                    key.as_str(),
                    "HIVEKANBAN_RUN_SOCKET"
                        | "HIVEKANBAN_RUN_SUPERVISOR"
                        | "HIVEKANBAN_QA_SERVER"
                        | "HIVEKANBAN_BROWSER_DRIVER"
                        | "HIVEKANBAN_BROWSER_COMPAT"
                ) {
                    continue;
                }
                if !key.starts_with("HIVEKANBAN_MCP_") || !env.vars.contains_key(key) {
                    env.insert(key, value);
                }
            }
            env
        } else {
            self
        }
    }

    /// Apply all environment variables to a Command
    pub fn apply_to_command(&self, command: &mut Command) {
        self.build_hints.get_or_init(|| BuildHints::capture(self));
        for (key, value) in &self.vars {
            command.env(key, value);
        }
    }

    pub fn contains_key(&self, key: &str) -> bool {
        self.vars.contains_key(key)
    }

    pub fn get(&self, key: &str) -> Option<&String> {
        self.vars.get(key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_overrides_runtime_env() {
        let mut base = ExecutionEnv::new(RepoContext::default(), false, String::new());
        base.insert("VK_PROJECT_NAME", "runtime");
        base.insert("FOO", "runtime");

        let mut profile = HashMap::new();
        profile.insert("FOO".to_string(), "profile".to_string());
        profile.insert("BAR".to_string(), "profile".to_string());

        let merged = base.with_overrides(&profile);

        assert_eq!(merged.vars.get("VK_PROJECT_NAME").unwrap(), "runtime");
        assert_eq!(merged.vars.get("FOO").unwrap(), "profile"); // overrides
        assert_eq!(merged.vars.get("BAR").unwrap(), "profile");
    }

    #[test]
    fn profile_cannot_replace_managed_browser() {
        let mut env = ExecutionEnv::new(Default::default(), false, String::new());
        env.insert("HIVEKANBAN_BROWSER_DRIVER", "trusted");
        let profile = CmdOverrides {
            env: Some(HashMap::from([
                ("HIVEKANBAN_BROWSER_DRIVER".into(), "other".into()),
                ("HIVEKANBAN_QA_SERVER".into(), "other".into()),
                ("HIVEKANBAN_BROWSER_COMPAT".into(), "other".into()),
            ])),
            ..Default::default()
        };
        let result = env.with_profile(&profile);
        assert_eq!(result.get("HIVEKANBAN_BROWSER_DRIVER").unwrap(), "trusted");
        assert!(!result.contains_key("HIVEKANBAN_BROWSER_COMPAT"));
        assert!(!result.contains_key("HIVEKANBAN_QA_SERVER"));
    }

    #[test]
    fn profile_cache_settings_are_passive_and_redacted() {
        let mut env = ExecutionEnv::new(Default::default(), false, String::new());
        env.insert("RUSTC_WRAPPER", "sccache");
        let inherited = env.build_hints.clone();
        let env = env.with_profile(&CmdOverrides {
            env: Some(HashMap::from([
                ("RUSTC_WRAPPER".into(), "".into()),
                ("CARGO_TARGET_DIR".into(), "/private/target".into()),
                ("PIP_CACHE_DIR".into(), "/private/pip".into()),
            ])),
            ..Default::default()
        });
        env.apply_to_command(&mut Command::new("fixture"));
        assert_eq!(env.get("RUSTC_WRAPPER").unwrap(), "");
        let hints = inherited.get().unwrap();
        assert_eq!(hints.rust_wrapper, "disabled");
        assert!(hints.cargo_target_override && hints.python_cache_override);
        assert!(!serde_json::to_string(hints).unwrap().contains("private"));
    }

    #[test]
    fn debug_does_not_expose_environment() {
        let mut env = ExecutionEnv::new(RepoContext::default(), false, String::new());
        env.insert("HIVEKANBAN_MCP_TEST_TOKEN", "secret-value");
        assert!(!format!("{env:?}").contains("secret-value"));
    }
}
