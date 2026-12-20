//! Resolve once before persistence, including queue, checkpoint and automatic turns.
use crate::{
    executors::{BaseCodingAgent as Agent, StandardCodingAgentExecutor},
    model_selector::PermissionPolicy as Mode,
    profile::{ExecutorConfig, ExecutorConfigs},
};

pub const CAPTAIN_READ: &[&str] = &[
    "get_orchestrator_prompt",
    "list_projects",
    "list_repos",
    "list_workspaces",
    "list_sessions",
    "list_issue_priorities",
    "list_issue_tags",
    "list_memories",
    "list_wakeups",
    "list_pending_approvals",
    "context_status",
    "context_policy",
    "context_checkpoints",
    "list_project_statuses",
    "list_issues",
    "get_issue",
    "get_execution",
    "list_tags",
    "list_artifacts",
    "read_artifact",
];
pub const CAPTAIN_FLOW: &[&str] = &[
    "create_issue",
    "update_issue_status",
    "start_workspace",
    "request_plan_revision",
    "endorse_plan_for_owner",
    "begin_card_flow",
    "advance_card_flow",
    "handoff_workspace",
    "acknowledge_review",
];

/// These two endpoints bind requests to their workspace on the server.
/// A registry alias or a same-named external server is not a capability.
pub fn crew_tools(env: &crate::env::ExecutionEnv) -> Vec<(&'static str, &'static str)> {
    if env.planning_crew
        || env.captain_read_only
        || env.vars.contains_key("HIVEKANBAN_MANAGED_STAGE")
    {
        return vec![];
    }
    let Some(workspace) = env
        .vars
        .get("VK_WORKSPACE_ID")
        .and_then(|id| uuid::Uuid::parse_str(id).ok())
    else {
        return vec![];
    };
    [
        ("hivekanban-wakeup", "wakeup", "report_progress"),
        ("hivekanban-preview", "preview", "preview_capabilities"),
    ]
    .into_iter()
    .filter_map(|(server, path, tool)| {
        let mut matches = env.mcp_servers.iter().filter(|s| s.name == server);
        let s = matches.next()?;
        if matches.next().is_some() || s.transport != "http" || s.command.is_some() {
            return None;
        }
        let (port, tail) = s
            .url
            .as_deref()?
            .strip_prefix("http://127.0.0.1:")?
            .split_once('/')?;
        (port.parse::<u16>().is_ok_and(|p| p > 0) && tail == format!("mcp/{path}/{workspace}"))
            .then_some((server, tool))
    })
    .collect()
}

/// Captain v1 requires management MCP on every turn. AGY Plan cannot guarantee it and Supervised
/// cannot request interactive approval. Crew Plan remains independent.
pub fn validate_captain(cfg: &ExecutorConfig) -> Result<(), &'static str> {
    if cfg.executor == Agent::Antigravity
        && (cfg
            .permission_policy
            .as_ref()
            .is_some_and(|p| *p != Mode::Auto)
            || cfg
                .variant
                .as_deref()
                .is_some_and(|v| v.eq_ignore_ascii_case("plan")))
    {
        return Err(
            "AGY Captain supports Auto only. Select Auto or another Captain for Plan or Supervised.",
        );
    }
    Ok(())
}

/// Never silently substitute execution mode for a native plan.
pub fn require_plan_support(agent: Agent) -> Result<(), &'static str> {
    #[cfg(feature = "qa-mode")]
    if agent == Agent::QaMock {
        return Ok(());
    }
    match agent {
        Agent::ClaudeCode
        | Agent::ClaudeCodeHeaded
        | Agent::Codex
        | Agent::Antigravity
        | Agent::Gemini
        | Agent::QwenCode
        | Agent::Opencode
        | Agent::OpencodeHeaded
        | Agent::MimoCode => Ok(()),
        _ => Err("This executor has no supported native Plan mode. Select a different planner."),
    }
}

/// A resolved UI mode is a lossy summary. Reapplying an unchanged mode
/// can turn a custom autonomy level into full access or suppress prompts.
pub fn apply_profile_overrides(agent: &mut crate::executors::CodingAgent, cfg: &ExecutorConfig) {
    let mut overrides = cfg.clone();
    if overrides.permission_policy != Some(Mode::Plan)
        && overrides.permission_policy == agent.get_preset_options().permission_policy
    {
        overrides.permission_policy = None;
    }
    if overrides.has_overrides() {
        agent.apply_overrides(&overrides);
    }
}

pub fn resolve(
    cfg: &mut ExecutorConfig,
    previous: Option<&ExecutorConfig>,
    planning: bool,
    profiles: &ExecutorConfigs,
) -> Result<(), &'static str> {
    let plan = planning
        || cfg
            .variant
            .as_deref()
            .is_some_and(|v| v.eq_ignore_ascii_case("PLAN"));
    let explicit_variant = cfg.variant.is_some();
    if let Some(last) = previous.filter(|p| {
        p.executor == cfg.executor && !explicit_variant && cfg.permission_policy.is_none() && !plan
    }) {
        cfg.variant = last.variant.clone();
        cfg.permission_policy = last.permission_policy.clone();
        if cfg.model_id.is_none() {
            cfg.model_id = last.model_id.clone();
            cfg.reasoning_id = last.reasoning_id.clone();
        }
        if cfg.agent_id.is_none() {
            cfg.agent_id = last.agent_id.clone();
        }
    }

    let plan = plan
        || cfg
            .variant
            .as_deref()
            .is_some_and(|v| v.trim().eq_ignore_ascii_case("PLAN"));
    if plan || cfg.permission_policy == Some(Mode::Plan) {
        require_plan_support(cfg.executor)?;
    }
    if require_plan_support(cfg.executor).is_err() {
        return Ok(());
    }
    if let Some(v) = cfg.variant.as_deref()
        && !v.eq_ignore_ascii_case("PLAN")
        && !v.eq_ignore_ascii_case("DEFAULT")
        && !v.trim().is_empty()
        && !profiles.has_variant(cfg.executor, &v.trim().to_ascii_uppercase())
    {
        return Err("Unknown permission profile. Select an installed profile.");
    }
    let dropped_plan = profiles.normalize_config_variant(cfg);
    let agent = profiles
        .get_coding_agent(&cfg.profile_id())
        .ok_or("Executor profile unavailable")?;
    let preset = agent.get_preset_options().permission_policy;
    if plan || dropped_plan || preset == Some(Mode::Plan) || cfg.variant.as_deref() == Some("PLAN")
    {
        cfg.permission_policy = Some(Mode::Plan);
    } else if cfg.permission_policy.is_none() {
        cfg.permission_policy = preset;
    }
    if cfg.executor == Agent::Antigravity && cfg.permission_policy == Some(Mode::Supervised) {
        return Err(
            "AGY cannot request interactive approvals. Select Plan or a supervised executor.",
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_plan_keeps_executor_and_selects_plan_agent() {
        let profiles = ExecutorConfigs::from_defaults();
        for id in [
            Agent::Gemini,
            Agent::QwenCode,
            Agent::Opencode,
            Agent::OpencodeHeaded,
            Agent::MimoCode,
            Agent::Antigravity,
            Agent::ClaudeCode,
            Agent::ClaudeCodeHeaded,
            Agent::Codex,
        ] {
            let mut cfg = ExecutorConfig::new(id);
            resolve(&mut cfg, None, true, &profiles).unwrap();
            assert_eq!(cfg.permission_policy, Some(Mode::Plan));
            let mut agent = profiles.get_coding_agent(&cfg.profile_id()).unwrap();
            apply_profile_overrides(&mut agent, &cfg);
            if matches!(id, Agent::Opencode | Agent::MimoCode) {
                assert_eq!(agent.get_preset_options().agent_id.as_deref(), Some("plan"));
            }
        }
    }
    #[test]
    fn unsupported_planners_never_fall_back_to_auto() {
        let profiles = ExecutorConfigs::get_cached();
        for agent in [Agent::Amp, Agent::CursorAgent, Agent::Droid, Agent::Copilot] {
            let mut cfg = ExecutorConfig::new(agent);
            cfg.permission_policy = Some(Mode::Auto);
            assert!(resolve(&mut cfg, None, true, &profiles).is_err());
            assert!(resolve(&mut cfg, None, false, &profiles).is_ok());
            cfg.permission_policy = Some(Mode::Plan);
            assert!(resolve(&mut cfg, None, false, &profiles).is_err());
            cfg.permission_policy = None;
            assert!(resolve(&mut cfg, None, false, &profiles).is_ok());
            let mut last = cfg.clone();
            last.variant = Some("PLAN".into());
            assert!(resolve(&mut cfg, Some(&last), false, &profiles).is_err());
        }
    }

    #[test]
    fn agy_captain_only_accepts_auto() {
        let mut cfg = ExecutorConfig::new(Agent::Antigravity);
        assert!(validate_captain(&cfg).is_ok());
        for mode in [Mode::Plan, Mode::Supervised] {
            cfg.permission_policy = Some(mode);
            assert!(validate_captain(&cfg).is_err());
        }
        cfg.permission_policy = Some(Mode::Auto);
        assert!(validate_captain(&cfg).is_ok());
        cfg.variant = Some("plan".into());
        assert!(validate_captain(&cfg).is_err());
        cfg.executor = Agent::Codex;
        assert!(validate_captain(&cfg).is_ok());
    }

    #[test]
    fn crew_tools_check_binding_and_plan() {
        let mut env = crate::env::ExecutionEnv::new(Default::default(), false, String::new());
        let id = uuid::Uuid::new_v4();
        env.insert("VK_WORKSPACE_ID", id.to_string());
        env.mcp_servers
            .push(crate::mcp_registry::InjectedMcpServer {
                name: "hivekanban-wakeup".into(),
                transport: "http".into(),
                command: None,
                args: vec![],
                url: Some(format!("http://127.0.0.1:3172/mcp/wakeup/{id}")),
                headers: Default::default(),
                env: Default::default(),
                instructions: None,
            });
        assert_eq!(
            crew_tools(&env),
            vec![("hivekanban-wakeup", "report_progress")]
        );
        env.planning_crew = true;
        assert!(crew_tools(&env).is_empty());
        env.planning_crew = false;
        env.insert("VK_WORKSPACE_ID", uuid::Uuid::new_v4().to_string());
        assert!(crew_tools(&env).is_empty());
    }
    #[test]
    fn unsupported_modes_and_unknown_profiles_do_not_fall_back_to_auto() {
        let profiles = ExecutorConfigs::get_cached();
        let mut cfg = ExecutorConfig::new(Agent::Antigravity);
        cfg.permission_policy = Some(Mode::Supervised);
        assert!(resolve(&mut cfg, None, false, &profiles).is_err());
        cfg.variant = Some("STALE_PROFILE_XYZ".into());
        assert!(resolve(&mut cfg, None, false, &profiles).is_err());
    }
    #[test]
    fn explicit_plan_wins_and_no_cross_agent_inheritance() {
        let profiles = ExecutorConfigs::get_cached();
        let mut prior = ExecutorConfig::new(Agent::ClaudeCode);
        prior.model_id = Some("other".into());
        prior.permission_policy = Some(Mode::Auto);
        let mut next = ExecutorConfig::new(Agent::Codex);
        resolve(&mut next, Some(&prior), true, &profiles).unwrap();
        assert_eq!(next.permission_policy, Some(Mode::Plan));
        assert_eq!(next.model_id, None);
    }
    #[test]
    fn follow_up_preserves_policy_and_model() {
        let mut last = ExecutorConfig::new(Agent::Codex);
        last.permission_policy = Some(Mode::Supervised);
        last.model_id = Some("test".into());
        let mut cfg = ExecutorConfig::new(last.executor);
        resolve(&mut cfg, Some(&last), false, &ExecutorConfigs::get_cached()).unwrap();
        assert_eq!(cfg.permission_policy, last.permission_policy);
        assert_eq!(cfg.model_id, last.model_id);
    }
}
