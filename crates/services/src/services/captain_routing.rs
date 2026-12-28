//! Captain launch preferences. Eligibility facts come from the Captain, never from matching prose.
use std::collections::BTreeMap;

use anyhow::{Result, ensure};
use executors::{
    executors::BaseCodingAgent as Agent,
    profile::{ExecutorConfigs, canonical_variant_key, parse_executor_and_variant},
};
use serde::{Deserialize, Serialize};

use super::captain_policy::{PlanningMode, Policy};

pub const PHASES: [&str; 4] = ["design", "implementation", "review", "qa"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub struct Rules {
    /// Phase -> executor -> native/router model. Absent entries mean automatic.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub models: BTreeMap<String, BTreeMap<String, PhaseModels>>,
    pub variants: BTreeMap<String, String>,
    pub economy: bool,
    pub max_files: u8,
    pub escalate: bool,
    pub followups: u8,
    pub overrides: bool,
    pub tag: bool,
    pub run_log: bool,
    pub notes: bool,
}
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub struct PhaseModels {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub native: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub router: Option<String>,
}

impl Default for Rules {
    fn default() -> Self {
        Self {
            models: BTreeMap::new(),
            variants: BTreeMap::new(),
            economy: true,
            max_files: 3,
            escalate: true,
            followups: 1,
            overrides: true,
            tag: true,
            run_log: true,
            notes: true,
        }
    }
}

pub fn profiles() -> BTreeMap<String, Vec<String>> {
    ExecutorConfigs::get_cached()
        .executors
        .into_iter()
        .map(|(agent, p)| {
            let mut names: Vec<_> = p
                .configurations
                .into_keys()
                .filter(|k| k != "DEFAULT")
                .collect();
            names.sort();
            (agent.to_string(), names)
        })
        .collect()
}

impl Rules {
    pub fn instructions(&self, handoff: bool) -> String {
        let mut out = String::from(
            "\n## Captain dispatch rules\nUse these structured rules over conflicting legacy global tier instructions. Preserve owner approvals and project restrictions. Choose the best eligible executor and method. Pass phase (design, implementation, review, qa) to request configured defaults, or omit it for an explicit choice. Card directives and owner limits still apply. On run_session_prompt pass phase and the intended variant (DEFAULT for the base profile), including after handoff. Use review only to assess existing code or evidence without editing, qa to collect evidence, implementation for changes or fixes. Separate assessment from edits when needed. Model selection is automatic. Check get_execution.observed_models when diagnosing repeated failures. Switching CLI alone may reuse the same model. On every phase (design, implementation, review, qa), match installed On-Demand Skills for Crew against the card's actual work surface rather than attaching skills only on design cards, and pass fitting `skills` to `start_workspace`.\n",
        );
        if self.overrides {
            out.push_str("Read standalone card lines Execution agent: X [variant] before Tier: fast/design/design-plan/strong. Respect these explicit directives over automatic choices.\n");
        }
        if self.economy {
            out.push_str("For implementation estimate file count, mark docs_only if applicable. Set simple_verified=true only for non-UI work with an automated check and no long resume, browser or complex MCP. Use CLAUDE_CODE FAST only if eligible and configured.\n");
        }
        if self.escalate {
            out.push_str(&format!("After {} unsuccessful follow-ups on any executor, assess remaining work and context_policy.escalation. Change method or select an eligible alternative within budget. ",self.followups));
            out.push_str(if handoff {"Use context_preview then context_handoff for executor changes, or run_session_prompt with variant on the same idle executor. If blocked, ask owner. Never create another worktree to retry.\n"} else {"When a switch is needed ask the owner. Never open another worktree to retry.\n"});
        }
        if self.tag {
            out.push_str("When creating cards use create_issue tags with exactly one existing tag: bug (fix), feature (new work), research (investigation), debug (diagnosis), or design for pure UX if available. If none fits, ask owner.\n");
        }
        if self.run_log {
            out.push_str("Before In Review append or update one line in the issue description: Run log: <executor>/<variant>, pass|fail, follow-ups=N, escalated=yes|no. Preserve other text.\n");
        }
        if self.notes {
            out.push_str("For design request mockup-notes.md for technical notes and policy. Keep mockup surfaces clean.\n");
        }
        out
    }
}

#[derive(Deserialize)]
pub struct Dispatch {
    pub executor: Agent,
    pub variant: Option<String>,
    pub phase: Option<String>,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub complex_design: bool,
    #[serde(default)]
    pub simple_verified: bool,
    #[serde(default)]
    pub docs_only: bool,
    pub file_count: Option<u16>,
    #[serde(default)]
    pub plan_first: Option<bool>,
    #[serde(default)]
    pub pending_plan: bool,
    #[serde(default)]
    pub complex_task: bool,
    #[serde(default)]
    pub approved: bool,
}
#[derive(Serialize, Debug, PartialEq)]
pub struct Route {
    pub executor: Agent,
    pub variant: Option<String>,
    pub reason: &'static str,
    pub plan_first: bool,
    pub mockup_approval: bool,
}
fn directive(text: &str, key: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let (k, v) = line.trim().split_once(':')?;
        k.trim()
            .eq_ignore_ascii_case(key)
            .then(|| v.trim().replace("\\_", "_"))
    })
}
pub(super) fn card_agent(text: &str) -> Result<Option<(Agent, Option<String>)>> {
    directive(text, "Execution agent")
        .map(|value| {
            let (agent, v) = parse_executor_and_variant(&value)
                .ok_or_else(|| anyhow::anyhow!("Unknown execution agent on card"))?;
            Ok((
                agent,
                v.or_else(|| {
                    value
                        .trim_end_matches(')')
                        .to_ascii_uppercase()
                        .ends_with("DEFAULT")
                        .then(|| "DEFAULT".into())
                }),
            ))
        })
        .transpose()
}
impl Policy {
    pub fn phase_model(&self, phase: &str, agent: Agent, routed: bool) -> Option<&str> {
        let name = agent.to_string();
        if !self.enabled || self.phase_agent(phase)? != name {
            return None;
        }
        let models = self.rules.models.get(phase)?.get(&name)?;
        if routed {
            models.router.as_deref()
        } else {
            models.native.as_deref()
        }
    }

    pub fn phase_agent(&self, key: &str) -> Option<&str> {
        match key {
            "design" => &self.design,
            "implementation" => &self.implementation,
            "review" => &self.review,
            "qa" => &self.qa,
            _ => return None,
        }
        .as_deref()
    }
    pub fn dispatch(
        &self,
        d: Dispatch,
        default: Agent,
        available: &BTreeMap<String, Vec<String>>,
    ) -> Result<Route> {
        let rules = &self.rules;
        let configured = |agent: Agent, v: &str| {
            available
                .get(&agent.to_string())
                .is_some_and(|vs| vs.iter().any(|s| s == v))
        };
        let design = d.phase.as_deref() == Some("design")
            || (self.enabled
                && rules.overrides
                && directive(&d.description, "Tier").is_some_and(|t| {
                    matches!(t.to_ascii_lowercase().as_str(), "design" | "design-plan")
                }));
        let automatic = self.enabled
            && match self.planning_mode {
                PlanningMode::Auto => d.complex_design || d.complex_task,
                PlanningMode::Always => true,
                PlanningMode::Manual => false,
            };
        // Existing reviews are authoritative. A fresh owner choice takes
        // precedence over presets, which may also request planning independently of Auto.
        let profiles = ExecutorConfigs::get_cached();
        let planning = |agent: Agent, preset: Option<&str>| {
            d.pending_plan
                || (!d.approved
                    && d.plan_first.unwrap_or_else(|| {
                        automatic || preset.is_some_and(|v| profiles.is_plan_preset(agent, v))
                    }))
        };
        let route = |agent: Agent, variant: Option<String>, reason| -> Result<Route> {
            ensure!(agent.to_string() != "QA_MOCK", "Unsupported Captain target");
            let plan_first = planning(agent, variant.as_deref());
            let variant = if plan_first {
                profiles.plan_variant(agent)
            } else {
                variant
                    .map(canonical_variant_key)
                    .filter(|v| v != "DEFAULT" && !profiles.is_plan_preset(agent, v))
            };
            if let Some(v) = &variant {
                ensure!(configured(agent, v), "Missing variant {agent}/{v}");
            }
            Ok(Route {
                executor: agent,
                variant,
                reason,
                plan_first,
                mockup_approval: self.enabled && self.mockup_approval && design && !d.approved,
            })
        };
        if !self.enabled {
            return route(d.executor, d.variant, "manual");
        }
        if d.variant.is_some() {
            return route(d.executor, d.variant, "manual");
        }
        if rules.overrides {
            if let Some((agent, preset)) = card_agent(&d.description)? {
                return route(agent, preset, "card");
            }
            match directive(&d.description, "Tier")
                .unwrap_or_default()
                .to_ascii_lowercase()
                .as_str()
            {
                "fast" if configured(Agent::ClaudeCode, "FAST") => {
                    return route(Agent::ClaudeCode, Some("FAST".into()), "tier");
                }
                "design" => return route(Agent::Antigravity, None, "tier"),
                "plan" => return route(d.executor, Some("PLAN".into()), "tier"),
                "design-plan" => return route(Agent::Antigravity, Some("PLAN".into()), "tier"),
                "strong" => {
                    return match &self.escalation {
                        Some(profile) => route(profile.executor, profile.variant.clone(), "tier"),
                        None => route(default, None, "tier"),
                    };
                }
                _ => {}
            }
        }
        let Some(phase) = d.phase.as_deref() else {
            return route(d.executor, d.variant, "manual");
        };
        ensure!(PHASES.contains(&phase), "Unknown Captain phase");
        let agent = match self.phase_agent(phase) {
            Some(name) => {
                parse_executor_and_variant(name)
                    .ok_or_else(|| anyhow::anyhow!("Invalid phase executor"))?
                    .0
            }
            None => d.executor,
        };
        let preset = rules.variants.get(phase).cloned();
        if rules.economy
            && preset.is_none()
            && phase == "implementation"
            && !planning(agent, None)
            && d.simple_verified
            && !d.complex_design
            && (d.docs_only
                || d.file_count
                    .is_some_and(|n| n > 0 && n <= u16::from(rules.max_files)))
            && configured(Agent::ClaudeCode, "FAST")
        {
            return route(Agent::ClaudeCode, Some("FAST".into()), "economy");
        }
        route(agent, preset, "phase")
    }
}

/// Suggestions are consumed by the Captain only after confirming an unresolved defect.
pub fn escalation(
    status: &serde_json::Value,
    last: &executors::profile::ExecutorProfileId,
    failed: bool,
    default: Agent,
    profiles: &BTreeMap<String, Vec<String>>,
) -> Option<serde_json::Value> {
    let policy = &status["captain_policy"];
    let rules = &policy["rules"];
    if !policy["enabled"].as_bool()? || !rules["escalate"].as_bool()? {
        return None;
    }
    if status["remediation"]["held"] == true || status["remediation"]["planning"] == true {
        return None;
    }
    let fast = last.executor == Agent::ClaudeCode && last.variant.as_deref() == Some("FAST");
    let design = last.executor == Agent::Antigravity && last.variant.is_none();
    if !failed {
        return None;
    }
    let target = &policy["escalation"];
    let default = if target.is_null() {
        default
    } else {
        serde_json::from_value::<Agent>(target["executor"].clone()).ok()?
    };
    let variant = target["variant"].as_str().unwrap_or("DEFAULT");
    let available = variant == "DEFAULT"
        || profiles
            .get(&default.to_string())
            .is_some_and(|names| names.iter().any(|name| name == variant));
    let can_switch = status["phase_targets"].is_object()
        && status["targets"]
            .as_array()
            .is_some_and(|targets| targets.iter().any(|t| t == &default.to_string()));
    let different =
        last.executor != default || last.variant.as_deref().unwrap_or("DEFAULT") != variant;
    let technical = (different && available && (last.executor == default || can_switch))
        .then(|| serde_json::json!({"executor":default,"variant":variant}));
    let layout = (design && policy["planning_mode"] != "manual")
        .then(|| serde_json::json!({"executor":last.executor,"plan_first":true}));
    Some(serde_json::json!({"technical":technical,"layout":layout,"stop_fast":fast}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn available() -> BTreeMap<String, Vec<String>> {
        BTreeMap::from([
            ("CLAUDE_CODE".into(), vec!["FAST".into(), "PLAN".into()]),
            ("CODEX".into(), vec!["PLAN".into()]),
            ("ANTIGRAVITY".into(), vec!["PLAN".into()]),
        ])
    }
    fn input() -> Dispatch {
        serde_json::from_value(json!({"executor":"CLAUDE_CODE","phase":"implementation","file_count":3,"simple_verified":true})).unwrap()
    }
    #[test]
    fn phase_models_are_scoped_to_executor_transport_and_phase() {
        let mut policy = Policy::default();
        let rules: Rules = serde_json::from_value(json!({"models":{"review":{
            "CLAUDE_CODE":{"native":"sonnet","router":"quality"},
            "CODEX":{"native":"another"}
        }}}))
        .unwrap();
        policy.rules = rules;
        let policy_json = serde_json::to_string(&policy).unwrap();
        let mut p: Policy = serde_json::from_str(&policy_json).unwrap();
        assert_eq!(
            p.phase_model("review", Agent::ClaudeCode, true),
            Some("quality")
        );
        assert_eq!(
            p.phase_model("review", Agent::ClaudeCode, false),
            Some("sonnet")
        );
        assert_eq!(p.phase_model("review", Agent::Codex, false), None);
        assert_eq!(
            p.phase_model("implementation", Agent::ClaudeCode, true),
            None
        );
        p.review = None;
        assert_eq!(p.phase_model("review", Agent::ClaudeCode, true), None);
        p.review = Some("CODEX".into());
        assert_eq!(p.phase_model("review", Agent::Codex, true), None);
        assert_eq!(
            p.phase_model("review", Agent::Codex, false),
            Some("another")
        );
        p.enabled = false;
        assert_eq!(p.phase_model("review", Agent::Codex, false), None);
    }

    #[test]
    fn old_settings_and_all_targets() {
        let mut old = serde_json::to_value(Policy::default()).unwrap();
        for key in ["rules", "launch", "escalation", "planning_mode"] {
            old.as_object_mut().unwrap().remove(key);
        }
        let mut p: Policy = serde_json::from_value(old).unwrap();
        assert_eq!(p, Policy::default());
        for agent in super::super::context_handoff::targets() {
            p.review = Some(agent.clone());
            let d = Dispatch {
                phase: Some("review".into()),
                ..input()
            };
            assert_eq!(
                p.dispatch(d, Agent::Codex, &available())
                    .unwrap()
                    .executor
                    .to_string(),
                agent
            );
        }
    }
    #[test]
    fn planning_and_mockup_review_are_independent() {
        let design = || Dispatch {
            phase: Some("design".into()),
            ..input()
        };
        let mut p = Policy::default();
        for mode in [
            PlanningMode::Auto,
            PlanningMode::Manual,
            PlanningMode::Always,
        ] {
            p.planning_mode = mode;
            for approval in [true, false] {
                p.mockup_approval = approval;
                for complex in [true, false] {
                    for requested in [None, Some(true), Some(false)] {
                        let d = Dispatch {
                            complex_design: complex,
                            plan_first: requested,
                            ..design()
                        };
                        let r = p.dispatch(d, Agent::Codex, &available()).unwrap();
                        let expected = requested.unwrap_or(
                            mode == PlanningMode::Always || (mode == PlanningMode::Auto && complex),
                        );
                        assert_eq!(r.mockup_approval, approval);
                        assert_eq!(r.plan_first, expected);
                        assert_eq!(r.variant.as_deref(), expected.then_some("PLAN"));
                    }
                }
            }
        }
    }

    #[test]
    fn native_plan_and_owner_controls_precede_automatic_routing() {
        let mut p = Policy::default();
        let choose = |p: &Policy, d| p.dispatch(d, Agent::Codex, &available()).unwrap();
        let native = choose(
            &p,
            Dispatch {
                complex_task: true,
                ..input()
            },
        );
        assert!(native.plan_first);
        assert_eq!(native.executor, Agent::Codex);
        assert_eq!(native.variant.as_deref(), Some("PLAN"));
        assert!(!native.mockup_approval);
        p.planning_mode = PlanningMode::Always;
        assert!(
            !choose(
                &p,
                Dispatch {
                    approved: true,
                    ..input()
                }
            )
            .plan_first
        );
        assert!(
            choose(
                &p,
                Dispatch {
                    variant: Some("DEFAULT".into()),
                    ..input()
                }
            )
            .plan_first
        );
        p.planning_mode = PlanningMode::Auto;
        for explicit in [None, Some(false), Some(true)] {
            let route = choose(
                &p,
                Dispatch {
                    complex_task: true,
                    description: "Execution agent: CLAUDE_CODE DEFAULT".into(),
                    plan_first: explicit,
                    ..input()
                },
            );
            assert_eq!(route.plan_first, explicit.unwrap_or(true));
            assert_eq!(route.executor, Agent::ClaudeCode);
        }
        p.planning_mode = PlanningMode::Manual;
        assert!(
            choose(
                &p,
                Dispatch {
                    description: "Tier: design-plan".into(),
                    ..input()
                }
            )
            .plan_first
        );
        assert!(
            choose(
                &p,
                Dispatch {
                    pending_plan: true,
                    plan_first: Some(false),
                    ..input()
                }
            )
            .plan_first
        );
        assert!(
            !choose(
                &p,
                Dispatch {
                    complex_task: true,
                    ..input()
                }
            )
            .plan_first
        );
        p.enabled = false;
        p.planning_mode = PlanningMode::Always;
        let disabled = choose(
            &p,
            Dispatch {
                phase: Some("design".into()),
                ..input()
            },
        );
        assert!(!disabled.plan_first && !disabled.mockup_approval);
    }

    #[test]
    fn strong_tier_uses_the_configured_escalation_profile() {
        let p = Policy {
            escalation: Some(executors::profile::ExecutorProfileId::with_variant(
                Agent::Antigravity,
                "PLAN".into(),
            )),
            ..Policy::default()
        };
        let route = p
            .dispatch(
                Dispatch {
                    description: "Tier: strong".into(),
                    ..input()
                },
                Agent::Codex,
                &available(),
            )
            .unwrap();
        assert_eq!(route.executor, Agent::Antigravity);
        assert!(route.plan_first);
        assert_eq!(route.variant.as_deref(), Some("PLAN"));
    }
    #[test]
    fn economy_requires_known_safe_inputs() {
        let p = Policy::default();
        let choose = |d| p.dispatch(d, Agent::Codex, &available()).unwrap().reason;
        assert_eq!(choose(input()), "economy");
        assert_eq!(
            choose(Dispatch {
                file_count: Some(4),
                ..input()
            }),
            "phase"
        );
        assert_eq!(
            choose(Dispatch {
                file_count: None,
                ..input()
            }),
            "phase"
        );
        assert_eq!(
            choose(Dispatch {
                docs_only: true,
                file_count: None,
                ..input()
            }),
            "economy"
        );
        assert_eq!(
            choose(Dispatch {
                simple_verified: false,
                ..input()
            }),
            "phase"
        );
        assert_eq!(
            choose(Dispatch {
                plan_first: Some(true),
                ..input()
            }),
            "phase"
        );
        assert_eq!(
            p.dispatch(input(), Agent::Codex, &BTreeMap::new())
                .unwrap()
                .reason,
            "phase"
        );
    }
    #[test]
    fn missing_optional_fast_uses_phase() {
        let policy = Policy::default();
        let route = policy
            .dispatch(
                Dispatch {
                    description: "Tier: fast".into(),
                    ..input()
                },
                Agent::Codex,
                &BTreeMap::new(),
            )
            .unwrap();
        assert_eq!(route.reason, "phase");
        assert!(route.variant.is_none());
    }

    #[test]
    fn directives_precede_tiers_and_phases() {
        let mut p = Policy::default();
        let d = || Dispatch {
            description: "Tier: fast\nExecution agent: ANTIGRAVITY PLAN".into(),
            ..input()
        };
        let r = p.dispatch(d(), Agent::Codex, &available()).unwrap();
        assert_eq!(r.executor, Agent::Antigravity);
        assert!(r.plan_first);
        assert_eq!(r.variant.as_deref(), Some("PLAN"));
        p.rules.overrides = false;
        assert_eq!(
            p.dispatch(d(), Agent::Codex, &available()).unwrap().reason,
            "economy"
        );
        p.rules.variants.insert("design".into(), "DEFAULT".into());
        let design = Dispatch {
            phase: Some("design".into()),
            complex_design: true,
            ..input()
        };
        let routed = p.dispatch(design, Agent::Codex, &available()).unwrap();
        assert!(routed.plan_first);
        assert_eq!(routed.variant.as_deref(), Some("PLAN"));
        p.enabled = false;
        assert_eq!(
            p.dispatch(d(), Agent::Codex, &available()).unwrap().reason,
            "manual"
        );
    }
    #[test]
    fn escalation_obeys_owner_hold_and_switch_budget() {
        let mut s = json!({"captain_policy":Policy::default(),"targets":["CODEX"],"phase_targets":{},"remediation":{"held":false}});
        let fast =
            executors::profile::ExecutorProfileId::with_variant(Agent::ClaudeCode, "FAST".into());
        let suggest =
            |s: &serde_json::Value| escalation(s, &fast, true, Agent::Codex, &available());
        assert_eq!(suggest(&s).unwrap()["technical"]["executor"], "CODEX");
        let codex = executors::profile::ExecutorConfig::new(Agent::Codex).profile_id();
        assert!(escalation(&s, &codex, false, Agent::ClaudeCode, &available()).is_none());
        s["targets"] = json!(["CLAUDE_CODE"]);
        assert_eq!(
            escalation(&s, &codex, true, Agent::ClaudeCode, &available()).unwrap()["technical"]["executor"],
            "CLAUDE_CODE"
        );
        assert!(
            escalation(&s, &codex, true, Agent::Codex, &available()).unwrap()["technical"]
                .is_null()
        );
        s["captain_policy"]["escalation"] = json!({"executor":"ANTIGRAVITY","variant":"PLAN"});
        s["targets"] = json!(["ANTIGRAVITY"]);
        assert_eq!(
            suggest(&s).unwrap()["technical"],
            s["captain_policy"]["escalation"]
        );
        s["captain_policy"]["escalation"]["variant"] = json!("MISSING");
        assert!(suggest(&s).unwrap()["technical"].is_null());
        s["captain_policy"]["escalation"] = serde_json::Value::Null;
        s["targets"] = json!(["CODEX"]);
        s["phase_targets"] = serde_json::Value::Null;
        assert!(suggest(&s).unwrap()["technical"].is_null());
        s["remediation"]["held"] = json!(true);
        assert!(suggest(&s).is_none());
        s["remediation"] = json!({"planning":true});
        assert!(suggest(&s).is_none());
    }
}
