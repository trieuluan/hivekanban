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
    "schedule_wakeup",
    "cancel_wakeup",
];

/// These two endpoints bind requests to their workspace on the server.
/// A registry alias or a same-named external server is not a capability.
pub fn crew_tools(env: &crate::env::ExecutionEnv) -> Vec<(&'static str, &'static str)> {
    if env.planning_crew || env.captain_plan || env.vars.contains_key("HIVEKANBAN_MANAGED_STAGE") {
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

/// Only the local board gets role-based grants. Owner decisions remain interactive.
pub fn captain_tools(plan: bool) -> impl Iterator<Item = &'static str> {
    CAPTAIN_READ
        .iter()
        .chain(CAPTAIN_FLOW.iter().filter(move |_| !plan))
        .copied()
}

pub fn validate_captain(cfg: &ExecutorConfig) -> Result<(), &'static str> {
    if !cfg.executor.supports_captain() {
        return Err("Executor does not support Captain.");
    }
    Ok(())
}

pub(crate) fn is_captain_endpoint(url: &str) -> bool {
    url.strip_prefix("http://127.0.0.1:")
        .and_then(|s| s.split_once("/mcp/captain/"))
        .is_some_and(|(port, id)| port.parse::<u16>().is_ok() && uuid::Uuid::parse_str(id).is_ok())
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
        || cfg.permission_policy == Some(Mode::Plan)
        || cfg
            .variant
            .as_deref()
            .is_some_and(|v| v.eq_ignore_ascii_case("PLAN"));
    let explicit_variant = cfg.variant.is_some();
    if let Some(last) = previous.filter(|p| {
        p.executor == cfg.executor && !explicit_variant && cfg.permission_policy.is_none() && !plan
    }) {
        // A phase starts with its own profile. Do not carry FAST or a model
        // pin into review, or silently relax an existing approval requirement.
        if cfg.crew_phase.is_some() {
            if last.permission_policy == Some(Mode::Supervised) {
                cfg.permission_policy = Some(Mode::Supervised);
            }
        } else {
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
    // Legacy PLAN is a request for restricted planning, never authority
    // to select an unchecked model. Native Plan is enforced on Default too.
    if plan {
        cfg.variant = profiles.plan_variant(cfg.executor);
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
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_marked_plan_presets_are_eligible() {
        let mut profiles = ExecutorConfigs::from_defaults();
        let mut cfg = ExecutorConfig::new(Agent::Codex);
        let mut agent = profiles.get_coding_agent(&cfg.profile_id()).unwrap();
        profiles
            .executors
            .get_mut(&cfg.executor)
            .unwrap()
            .set_variant("PLAN".into(), agent.clone())
            .unwrap();
        cfg.variant = Some("PLAN".into());
        resolve(&mut cfg, None, true, &profiles).unwrap();
        assert_eq!(cfg.variant, None);
        assert_eq!(cfg.permission_policy, Some(Mode::Plan));
        agent.apply_overrides(&cfg);
        profiles
            .executors
            .get_mut(&cfg.executor)
            .unwrap()
            .set_variant("STRATEGY".into(), agent)
            .unwrap();
        cfg.model_id = Some("explicit".into());
        resolve(&mut cfg, None, true, &profiles).unwrap();
        assert_eq!(cfg.variant.as_deref(), Some("STRATEGY"));
        assert_eq!(cfg.model_id.as_deref(), Some("explicit"));
    }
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
    fn captain_plan_grants_only_board_reads() {
        let mut cfg = ExecutorConfig::new(Agent::Antigravity);
        cfg.permission_policy = Some(Mode::Plan);
        assert!(validate_captain(&cfg).is_ok());
        assert!(captain_tools(true).all(|t| CAPTAIN_READ.contains(&t)));
        assert!(captain_tools(false).any(|t| t == "start_workspace"));
        assert!(!captain_tools(false).any(|t| t == "respond_to_approval"));
        cfg.permission_policy = Some(Mode::Supervised);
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
    fn agy_supports_supervised_and_rejects_unknown_profiles() {
        let profiles = ExecutorConfigs::get_cached();
        let mut cfg = ExecutorConfig::new(Agent::Antigravity);
        cfg.permission_policy = Some(Mode::Supervised);
        assert!(resolve(&mut cfg, None, false, &profiles).is_ok());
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
    fn changing_phase_drops_fast_but_preserves_supervision() {
        let profiles = ExecutorConfigs::from_defaults();
        let mut last = ExecutorConfig::new(Agent::Codex);
        last.variant = Some("FAST".into());
        last.model_id = Some("fast".into());
        last.permission_policy = Some(Mode::Supervised);
        for phase in ["review", "implementation"] {
            let mut next = ExecutorConfig::new(last.executor);
            next.crew_phase = Some(phase.into());
            resolve(&mut next, Some(&last), false, &profiles).unwrap();
            assert_eq!(next.permission_policy, Some(Mode::Supervised));
            assert!(next.variant.is_none() && next.model_id.is_none());
            last = next;
        }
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
