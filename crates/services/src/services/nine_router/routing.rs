//! Route agent runs through the embedded 9router by role (ADR-028).
//!
//! Each run gets a role (orchestrator or Plan → planner, review → reviewer,
//! everything else → coder). When routing is on, Claude Code is pointed at
//! 9router through its process environment and, unless the user picked a
//! model, runs on the role's combo (`--model <combo>`; Claude warns about an
//! unrecognized model name but passes it through). Claude's own model aliases
//! map onto combos too, so background/sub-agent calls stay on the right tier:
//! opus/fable → planner, sonnet → coder, haiku → fast.
//!
//! Environment, not `--settings`: Claude Code ignores auth variables given
//! through `--settings` and falls back to its OAuth login (verified with
//! Claude Code 2.1.306), while process env takes effect.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{ComboRole, NineRouterSettings, base_url};

/// Combo name per role. `None` leaves that role on the agent's own default.
#[derive(Clone, Debug, Default, Serialize, Deserialize, TS, PartialEq, Eq)]
pub struct RoleCombos {
    #[serde(default)]
    pub planner: Option<String>,
    #[serde(default)]
    pub coder: Option<String>,
    #[serde(default)]
    pub reviewer: Option<String>,
    #[serde(default)]
    pub fast: Option<String>,
}

pub fn launch_role(planning: bool, review: bool, captain: bool) -> ComboRole {
    if planning {
        ComboRole::Planner
    } else if review {
        ComboRole::Reviewer
    } else if captain {
        ComboRole::Planner
    } else {
        ComboRole::Coder
    }
}

/// Common to the launch path and the settings preview. A phase never pins Plan.
pub fn model_choices(
    config: &executors::profile::ExecutorConfig,
    profiles: &executors::profile::ExecutorConfigs,
    policy: &crate::services::captain_policy::Policy,
    planning: bool,
    routed: bool,
) -> (Option<String>, Option<String>) {
    use executors::executors::{StandardCodingAgentExecutor, claude};
    let explicit = |s: &String| !s.trim().is_empty() && s != claude::DEFAULT_MODEL_ID;
    let configured = config.model_id.clone().filter(explicit).or_else(|| {
        profiles
            .get_coding_agent_with_fallback(&config.profile_id())
            .and_then(|a| a.get_preset_options().model_id)
            .filter(explicit)
    });
    let phase = config
        .crew_phase
        .as_deref()
        .filter(|_| !planning && configured.is_none())
        .and_then(|phase| policy.phase_model(phase, config.executor, routed))
        .map(str::to_owned);
    (configured, phase)
}

pub fn agent_route(
    base: executors::executors::BaseCodingAgent,
    router: &NineRouterSettings,
    role: ComboRole,
    pinned: bool,
) -> Option<AgentRoute> {
    use executors::executors::BaseCodingAgent::*;
    if !router.routes_crew(base) {
        return None;
    }
    match base {
        Codex => codex_route(router, role, pinned),
        ClaudeCode | ClaudeCodeHeaded => claude_route(router, role, pinned),
        _ => openai_compat_route(router, role, pinned),
    }
}

impl RoleCombos {
    /// Only decorate the launch copy, after validating the plain policy IDs.
    pub fn attach_fallbacks(&mut self, saved: &Self, live: &[String], supported: &[String]) {
        for (slot, role) in [
            (&mut self.planner, ComboRole::Planner),
            (&mut self.coder, ComboRole::Coder),
            (&mut self.reviewer, ComboRole::Reviewer),
            (&mut self.fast, ComboRole::Fast),
        ] {
            if let (Some(policy), Some(combo)) = (slot, saved.get(role))
                && policy.starts_with("auto/")
                && supported.contains(policy)
                && super::valid_combo_name(combo)
                && live.iter().any(|id| id == combo)
            {
                policy.push('~');
                policy.push_str(combo);
            }
        }
    }

    /// Filter a launch copy only. Never replace a user's explicit phase choice.
    pub fn validate_launch(
        &mut self,
        combos: &[String],
        selected: Option<&str>,
    ) -> anyhow::Result<()> {
        if let Some(name) = selected
            && !combos.iter().any(|id| id == name)
        {
            anyhow::bail!(
                "HiveRouter combo '{name}' is unavailable. Choose another combo or Auto in Captain settings."
            );
        }
        for slot in [
            &mut self.planner,
            &mut self.coder,
            &mut self.reviewer,
            &mut self.fast,
        ] {
            if let Some(name) = slot.as_deref()
                && !combos.iter().any(|id| id == name.trim())
            {
                tracing::warn!(combo = name, "Ignoring unavailable HiveRouter role mapping");
                *slot = None;
            }
        }
        Ok(())
    }

    pub fn get(&self, role: ComboRole) -> Option<&str> {
        match role {
            ComboRole::Planner => self.planner.as_deref(),
            ComboRole::Coder => self.coder.as_deref(),
            ComboRole::Reviewer => self.reviewer.as_deref(),
            ComboRole::Fast => self.fast.as_deref(),
        }
        .map(str::trim)
        .filter(|s| !s.is_empty())
    }
}

/// What the host should do for one routed agent run.
#[derive(Clone, Debug, PartialEq)]
pub struct AgentRoute {
    pub role: ComboRole,
    /// Model to run on (the role's combo), when the user did not pick one.
    pub model: Option<String>,
    /// Environment variables for the Claude Code process.
    pub env: Vec<(String, String)>,
}

/// Routing decision for a Claude Code run, or `None` when routing is off.
/// `explicit_model` is a model the user chose for this run/profile; it is
/// never replaced.
pub fn claude_route(
    settings: &NineRouterSettings,
    role: ComboRole,
    explicit_model: bool,
) -> Option<AgentRoute> {
    if !settings.route_agents {
        return None;
    }
    let roles = &settings.roles;
    let mut env = vec![
        ("ANTHROPIC_BASE_URL".to_string(), base_url(settings.port)),
        // 9router accepts loopback requests without a key; a placeholder keeps
        // Claude Code from sending the user's own Anthropic credentials to it.
        (
            "ANTHROPIC_AUTH_TOKEN".to_string(),
            "hivekanban-local".to_string(),
        ),
    ];
    for (var, alias_role) in [
        ("ANTHROPIC_DEFAULT_OPUS_MODEL", ComboRole::Planner),
        ("ANTHROPIC_DEFAULT_FABLE_MODEL", ComboRole::Planner),
        ("ANTHROPIC_DEFAULT_SONNET_MODEL", ComboRole::Coder),
        ("ANTHROPIC_DEFAULT_HAIKU_MODEL", ComboRole::Fast),
        ("ANTHROPIC_SMALL_FAST_MODEL", ComboRole::Fast),
    ] {
        if let Some(combo) = roles.get(alias_role) {
            env.push((var.to_string(), combo.to_string()));
        }
    }
    Some(AgentRoute {
        role,
        model: (!explicit_model)
            .then(|| roles.get(role).map(str::to_string))
            .flatten(),
        env,
    })
}

/// Routing decision for a Codex run, or `None` when routing is off. Codex is
/// pointed at 9router through a custom provider (root `-c` overrides added
/// by the executor), so no API key or ChatGPT login is involved; the role's
/// combo becomes the model unless the user chose one.
pub fn codex_route(
    settings: &NineRouterSettings,
    role: ComboRole,
    explicit_model: bool,
) -> Option<AgentRoute> {
    if !settings.route_agents {
        return None;
    }
    Some(AgentRoute {
        role,
        model: (!explicit_model)
            .then(|| settings.roles.get(role).map(str::to_string))
            .flatten(),
        env: vec![(
            executors::executors::codex::ROUTER_BASE_URL_ENV.to_string(),
            base_url(settings.port),
        )],
    })
}

/// Routing decision for OpenAI/Anthropic/Gemini-compatible CLIs (OpenCode,
/// QwenCode, Droid, Gemini) when `route_agents` is enabled.
pub fn openai_compat_route(
    settings: &NineRouterSettings,
    role: ComboRole,
    explicit_model: bool,
) -> Option<AgentRoute> {
    if !settings.route_agents {
        return None;
    }
    let v1_url = base_url(settings.port);
    let root_url = format!("http://127.0.0.1:{}", settings.port);
    Some(AgentRoute {
        role,
        model: (!explicit_model)
            .then(|| settings.roles.get(role).map(str::to_string))
            .flatten(),
        env: vec![
            ("OPENAI_BASE_URL".to_string(), v1_url.clone()),
            ("OPENAI_API_KEY".to_string(), "hivekanban-local".to_string()),
            ("ANTHROPIC_BASE_URL".to_string(), v1_url),
            (
                "ANTHROPIC_AUTH_TOKEN".to_string(),
                "hivekanban-local".to_string(),
            ),
            ("GOOGLE_GEMINI_BASE_URL".to_string(), root_url.clone()),
            ("GEMINI_API_BASE_URL".to_string(), root_url),
            ("GEMINI_API_KEY".to_string(), "hivekanban-local".to_string()),
        ],
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn crew_switches_roles_at_launch_and_keeps_helper_policy() {
        let mut cfg = settings(true);
        cfg.roles.planner = Some("auto/high".into());
        cfg.roles.coder = Some("auto/middle".into());
        let plan = launch_role(true, false, false);
        let coding = launch_role(false, false, false);
        for route in [claude_route, codex_route] {
            assert_eq!(
                route(&cfg, plan, false).unwrap().model.as_deref(),
                Some("auto/high")
            );
            assert_eq!(
                route(&cfg, coding, false).unwrap().model.as_deref(),
                Some("auto/middle")
            );
            assert!(route(&cfg, plan, true).unwrap().model.is_none());
        }
        assert_eq!(launch_role(false, true, false), ComboRole::Reviewer);
        assert_eq!(launch_role(false, false, true), ComboRole::Planner);
    }

    use super::*;

    #[test]
    fn generated_plan_and_turn_pin_are_independent_of_default() {
        use executors::{
            executors::{BaseCodingAgent, CodingAgent},
            profile::{ExecutorConfig, ExecutorConfigs},
        };
        let mut profiles = ExecutorConfigs::from_defaults();
        let agent = BaseCodingAgent::Codex;
        let default = profiles
            .executors
            .get_mut(&agent)
            .unwrap()
            .configurations
            .get_mut("DEFAULT")
            .unwrap();
        let CodingAgent::Codex(c) = default else {
            panic!()
        };
        c.model = Some("private-default".into());
        let mut cfg = ExecutorConfig::new(agent);
        let policy = crate::services::captain_policy::Policy::default();
        assert_eq!(
            model_choices(&cfg, &profiles, &policy, false, true)
                .0
                .as_deref(),
            Some("private-default")
        );
        executors::permissions::resolve(&mut cfg, None, true, &profiles).unwrap();
        assert_eq!(
            model_choices(&cfg, &profiles, &policy, true, true),
            (None, None)
        );
        cfg.model_id = Some("specific".into());
        assert_eq!(
            model_choices(&cfg, &profiles, &policy, true, true)
                .0
                .as_deref(),
            Some("specific")
        );
        let mut router = settings(true);
        router.bypassed_agents.push(agent);
        assert!(agent_route(agent, &router, ComboRole::Planner, false).is_none());
    }
    fn settings(route: bool) -> NineRouterSettings {
        NineRouterSettings {
            route_agents: route,
            roles: RoleCombos {
                planner: Some("planner".into()),
                coder: Some("coder".into()),
                reviewer: Some(" ".into()),
                fast: Some("fast".into()),
            },
            ..Default::default()
        }
    }

    #[test]
    fn off_means_no_route() {
        assert!(claude_route(&settings(false), ComboRole::Coder, false).is_none());
    }

    #[test]
    fn fallback_is_role_specific_and_requires_live_support() {
        let mut roles = RoleCombos {
            planner: Some("auto/fast".into()),
            coder: Some("auto/fast".into()),
            fast: Some("fast".into()),
            ..Default::default()
        };
        let previous = RoleCombos {
            planner: Some("removed".into()),
            coder: Some("custom".into()),
            ..Default::default()
        };
        let live = ["custom".into(), "fast".into(), "auto/fast".into()];
        roles.attach_fallbacks(&previous, &live, &[]);
        assert_eq!(roles.get(ComboRole::Coder), Some("auto/fast"));
        roles.attach_fallbacks(&previous, &live, &["auto/fast".into()]);
        assert_eq!(roles.get(ComboRole::Coder), Some("auto/fast~custom"));
        assert_eq!(roles.get(ComboRole::Planner), Some("auto/fast"));
        assert_eq!(roles.get(ComboRole::Fast), Some("fast"));
    }

    #[test]
    fn launch_uses_only_live_mappings_and_preserves_shared_combos() {
        let mut roles = RoleCombos {
            planner: Some("team-a".into()),
            coder: Some(" team-a ".into()),
            reviewer: Some("deleted".into()),
            fast: None,
        };
        let live = ["team-a".into(), "reviewer".into(), "fast".into()];
        assert!(roles.validate_launch(&live, Some("deleted")).is_err());
        roles.validate_launch(&live, Some("team-a")).unwrap();
        assert_eq!(roles.get(ComboRole::Planner), Some("team-a"));
        assert_eq!(roles.get(ComboRole::Coder), Some("team-a"));
        assert_eq!(roles.get(ComboRole::Reviewer), None);
        assert_eq!(roles.get(ComboRole::Fast), None);
        roles.validate_launch(&[], None).unwrap();
        assert_eq!(roles, RoleCombos::default());
        assert!(roles.validate_launch(&[], Some("team-a")).is_err());
    }

    #[test]
    fn picks_role_combo_unless_user_chose_a_model() {
        let r = claude_route(&settings(true), ComboRole::Planner, false).unwrap();
        assert_eq!(r.model.as_deref(), Some("planner"));
        let env = |k: &str| r.env.iter().find(|(v, _)| v == k).map(|(_, x)| x.as_str());
        assert_eq!(env("ANTHROPIC_BASE_URL"), Some("http://127.0.0.1:20128/v1"));
        assert_eq!(env("ANTHROPIC_DEFAULT_SONNET_MODEL"), Some("coder"));
        assert_eq!(env("ANTHROPIC_DEFAULT_FABLE_MODEL"), Some("planner"));
        assert_eq!(env("ANTHROPIC_DEFAULT_HAIKU_MODEL"), Some("fast"));

        let kept = claude_route(&settings(true), ComboRole::Coder, true).unwrap();
        assert_eq!(kept.model, None);
    }

    #[test]
    fn codex_route_points_at_router_and_uses_role_combo() {
        let r = codex_route(&settings(true), ComboRole::Coder, false).unwrap();
        assert_eq!(r.model.as_deref(), Some("coder"));
        assert_eq!(
            r.env,
            vec![(
                executors::executors::codex::ROUTER_BASE_URL_ENV.to_string(),
                "http://127.0.0.1:20128/v1".to_string()
            )]
        );
        assert!(codex_route(&settings(false), ComboRole::Coder, false).is_none());
        assert_eq!(
            codex_route(&settings(true), ComboRole::Coder, true)
                .unwrap()
                .model,
            None
        );
    }

    #[test]
    fn blank_role_leaves_default_model() {
        let r = claude_route(&settings(true), ComboRole::Reviewer, false).unwrap();
        assert_eq!(r.model, None);
        // Still routed through 9router.
        assert!(r.env.iter().any(|(k, _)| k == "ANTHROPIC_BASE_URL"));
    }

    #[test]
    fn openai_compat_route_sets_base_urls_and_role_combo() {
        assert!(openai_compat_route(&settings(false), ComboRole::Coder, false).is_none());
        let r = openai_compat_route(&settings(true), ComboRole::Coder, false).unwrap();
        assert_eq!(r.model.as_deref(), Some("coder"));
        let env = |k: &str| {
            r.env
                .iter()
                .find(|(key, _)| key == k)
                .map(|(_, v)| v.as_str())
        };
        assert_eq!(env("OPENAI_BASE_URL"), Some("http://127.0.0.1:20128/v1"));
        assert_eq!(env("ANTHROPIC_BASE_URL"), Some("http://127.0.0.1:20128/v1"));
        assert_eq!(
            env("GOOGLE_GEMINI_BASE_URL"),
            Some("http://127.0.0.1:20128")
        );
    }
}
