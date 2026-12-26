//! Model selection is scoped to the first Captain turn on a staged handoff.
use super::*;
use crate::routes::execution_processes::observed_models;
use executors::{
    executors::{BaseCodingAgent as Agent, StandardCodingAgentExecutor},
    model_selector::PermissionPolicy,
    profile::ExecutorConfigs,
};
use futures_util::StreamExt;
use services::services::{
    captain_policy::Policy,
    nine_router::{self, ComboRole, NineRouterSettings},
};

#[derive(Serialize)]
pub(super) struct Choices {
    routed: bool,
    ids: Vec<String>,
    observed_models: Vec<String>,
    recommended: Option<String>,
}

struct Handoff {
    reason: String,
    source_turn: Option<Uuid>,
    consumed: bool,
}

async fn handoff_for(pool: &sqlx::SqlitePool, target: Uuid) -> Result<Option<Handoff>, ApiError> {
    let row = sqlx::query_as::<_, (String, Option<Uuid>, bool)>(
        "SELECT c.handoff_reason,(SELECT e.id FROM execution_processes e
         WHERE e.session_id=c.source AND e.run_reason='codingagent' AND e.dropped=0
         ORDER BY e.rowid DESC LIMIT 1), c.consumed_by IS NOT NULL
         FROM context_checkpoints c WHERE c.target=? AND c.kind='handoff'
         AND c.handoff_reason IS NOT NULL ORDER BY c.rowid DESC LIMIT 1",
    )
    .bind(target)
    .fetch_optional(pool)
    .await?;
    Ok(row.map(|(reason, source_turn, consumed)| Handoff {
        reason,
        source_turn,
        consumed,
    }))
}

async fn native(config: &ExecutorConfig) -> Vec<(String, Vec<String>)> {
    let Some(agent) = ExecutorConfigs::get_cached().get_coding_agent(&config.profile_id()) else {
        return vec![];
    };
    let Ok(mut stream) = agent.discover_options(None, None).await else {
        return vec![];
    };
    while let Some(patch) = stream.next().await {
        let patch = serde_json::json!(patch);
        let Some(value) = patch.pointer("/0/value") else {
            continue;
        };
        if value["loading_models"] == true {
            continue;
        }
        let Ok(selector) = serde_json::from_value::<executors::model_selector::ModelSelectorConfig>(
            value["model_selector"].clone(),
        ) else {
            continue;
        };
        return selector
            .models
            .into_iter()
            .filter_map(|m| {
                let name = m.id.trim();
                if name.is_empty()
                    || matches!(name.to_ascii_lowercase().as_str(), "default" | "auto")
                {
                    return None;
                }
                let id = match m
                    .provider_id
                    .filter(|p| !p.is_empty() && !name.starts_with(&format!("{p}/")))
                {
                    Some(p) => format!("{p}/{name}"),
                    None => name.to_owned(),
                };
                Some((id, vec![name.to_owned()]))
            })
            .collect();
    }
    vec![]
}

fn same_model(a: &str, b: &str) -> bool {
    fn name(id: &str) -> &str {
        id.rsplit('/').next().unwrap_or(id).trim()
    }
    name(a).eq_ignore_ascii_case(name(b))
}

fn choices(
    mut candidates: Vec<(String, Vec<String>)>,
    observed: Vec<String>,
    router: &NineRouterSettings,
    routed: bool,
    recover: bool,
) -> Choices {
    if routed {
        // Prefer configured roles over unrelated combos, without guessing role names.
        let roles = [
            ComboRole::Coder,
            ComboRole::Reviewer,
            ComboRole::Planner,
            ComboRole::Fast,
        ];
        candidates.sort_by_key(|(id, _)| {
            roles
                .iter()
                .position(|role| router.roles.get(*role) == Some(id))
                .unwrap_or(roles.len())
        });
    }
    let overlap = |m: &str| observed.iter().any(|old| same_model(old, m));
    let recommended = if recover && !observed.is_empty() {
        candidates
            .iter()
            .filter(|(_, members)| members.first().is_some_and(|first| !overlap(first)))
            .min_by_key(|(_, members)| members.iter().any(|id| overlap(id)))
            .map(|(id, _)| id.clone())
    } else {
        None
    };
    Choices {
        routed,
        ids: candidates.into_iter().map(|(id, _)| id).collect(),
        observed_models: observed,
        recommended,
    }
}

impl Handoff {
    fn recovery(&self) -> bool {
        matches!(self.reason.as_str(), "stall" | "quota")
    }

    async fn discover(
        &self,
        deployment: &DeploymentImpl,
        config: &ExecutorConfig,
        router: &NineRouterSettings,
    ) -> Result<Choices, ApiError> {
        let observed = match self.source_turn {
            Some(id) => observed_models(&deployment.db().pool, id).await?,
            None => vec![],
        };
        let routed = router.routes_crew(config.executor);
        let mut candidates = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            if routed {
                nine_router::handoff_combos(router, self.reason == "quota").await
            } else {
                native(config).await
            }
        })
        .await
        .unwrap_or_default();
        // Never replace a pinned model. During native recovery preserve the
        // existing overlap filter and use verified cards only as a tiebreaker.
        if !routed
            && self.recovery()
            && let Some(source) = self.source_turn
        {
            let preferred=sqlx::query_scalar::<_,String>(
             "WITH measured AS (
               SELECT h.issue,h.execution,h.verdict,MIN(u.model) AS name,h.recorded
               FROM hive_runs h JOIN hive_learning l ON l.project=h.project AND l.enabled=1
               JOIN usage_events u ON u.execution=h.execution
               WHERE h.project=(SELECT project FROM hive_runs WHERE execution=?)
                 AND h.executor=? AND h.verdict IN ('pass','fail')
               GROUP BY h.execution HAVING COUNT(DISTINCT u.model)=1 AND SUM(u.source!='cli')=0
             ), recent AS (
               SELECT *,ROW_NUMBER() OVER(PARTITION BY issue,name ORDER BY recorded DESC) AS pos FROM measured
             )
             SELECT name FROM recent WHERE pos=1 AND name NOT IN ('auto','unknown','default','multiple')
             GROUP BY name HAVING COUNT(*)>=3 AND SUM(verdict='pass')*2>COUNT(*)
             ORDER BY (SUM(verdict='pass')+1.0)/(COUNT(*)+2) DESC,COUNT(*) DESC,name")
             .bind(source).bind(config.executor.to_string()).fetch_all(&deployment.db().pool).await.unwrap_or_default();
            candidates.sort_by_key(|(id, _)| {
                preferred
                    .iter()
                    .position(|name| name == id)
                    .unwrap_or(usize::MAX)
            });
        }
        Ok(choices(
            candidates,
            observed,
            router,
            routed,
            self.recovery(),
        ))
    }
}

pub(super) async fn options(
    deployment: &DeploymentImpl,
    session: &Session,
) -> Result<Option<Choices>, ApiError> {
    let Some(handoff) = handoff_for(&deployment.db().pool, session.id).await? else {
        return Ok(None);
    };
    if handoff.consumed {
        return Ok(None);
    }
    let Some(agent) = session
        .executor
        .as_deref()
        .and_then(|s| s.parse::<Agent>().ok())
    else {
        return Ok(None);
    };
    let router = deployment.config().read().await.nine_router.clone();
    handoff
        .discover(deployment, &ExecutorConfig::new(agent), &router)
        .await
        .map(Some)
}

fn pinned(config: &ExecutorConfig, policy: &Policy, routed: bool) -> bool {
    config.permission_policy == Some(PermissionPolicy::Plan)
        || config.variant.as_deref() == Some("PLAN")
        || config
            .crew_phase
            .as_deref()
            .is_some_and(|p| policy.phase_model(p, config.executor, routed).is_some())
        || ExecutorConfigs::get_cached()
            .get_coding_agent_with_fallback(&config.profile_id())
            .is_some_and(|agent| {
                let preset = agent.get_preset_options();
                preset.permission_policy == Some(PermissionPolicy::Plan)
                    || preset
                        .model_id
                        .as_deref()
                        .is_some_and(|m| !matches!(m.trim(), "default" | "auto" | ""))
            })
}

pub(super) async fn select(
    deployment: &DeploymentImpl,
    session: &Session,
    config: &mut ExecutorConfig,
) -> Result<(), ApiError> {
    let handoff = handoff_for(&deployment.db().pool, session.id).await?;
    let explicit = config.model_id.is_some();
    let Some(handoff) = handoff else {
        if explicit {
            return Err(ApiError::Conflict(
                "Model selection requires a staged Captain handoff.".into(),
            ));
        }
        return Ok(());
    };
    if handoff.consumed && explicit {
        return Err(ApiError::Conflict(
            "The handoff has already started. Continue the current turn without model_id.".into(),
        ));
    }
    // Keep the selected model for a continuation of the same phase only.
    // A new phase or variant uses its own profile and role as usual.
    let previous = if handoff.consumed {
        let Some(previous) =
            ExecutionProcess::latest_config(&deployment.db().pool, session.id).await?
        else {
            return Ok(());
        };
        if previous.crew_phase != config.crew_phase
            || previous.variant != config.variant
            || previous.model_id.is_none()
            || previous.executor != config.executor
        {
            return Ok(());
        }
        Some(previous)
    } else {
        None
    };
    if !explicit && !handoff.recovery() && previous.is_none() {
        return Ok(());
    }
    let policy = Policy::current();
    let router = deployment.config().read().await.nine_router.clone();
    if policy
        .check_switch(&format!("captain-{}", handoff.reason))
        .is_err()
        || pinned(config, &policy, router.routes_crew(config.executor))
    {
        if explicit {
            return Err(ApiError::Conflict(
                "Owner settings or profile govern this model. Omit model_id.".into(),
            ));
        }
        return Ok(());
    }
    let choices = handoff.discover(deployment, config, &router).await?;
    apply(config, choices, previous)
}

fn apply(
    config: &mut ExecutorConfig,
    choices: Choices,
    previous: Option<ExecutorConfig>,
) -> Result<(), ApiError> {
    if let Some(id) = &config.model_id {
        if !choices.ids.contains(id) {
            return Err(ApiError::Conflict("Model or combo unavailable. Refresh context_policy on the target or omit model_id.".into()));
        }
    } else {
        config.model_id = previous
            .as_ref()
            .and_then(|last| last.model_id.clone())
            .filter(|id| choices.ids.contains(id))
            .or(choices.recommended);
    }
    // On unphased continuations permission resolution would also inherit
    // the stale model. Retain the permission and agent independently.
    if let Some(last) = previous
        && config.model_id.is_none()
        && config.crew_phase.is_none()
        && config.variant.is_none()
        && config.permission_policy.is_none()
    {
        config.permission_policy = last.permission_policy;
        config.agent_id = config.agent_id.take().or(last.agent_id);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn router() -> NineRouterSettings {
        let mut router = NineRouterSettings {
            route_agents: true,
            ..Default::default()
        };
        router.roles.coder = Some("work-a".into());
        router.roles.reviewer = Some("check-b".into());
        router
    }

    #[test]
    fn stall_avoids_same_model_and_known_fallbacks_with_custom_combo_names() {
        let combos = vec![
            ("unknown".into(), vec![]),
            ("work-a".into(), vec!["provider/a".into()]),
            ("check-b".into(), vec!["b".into(), "other/A".into()]),
            ("other".into(), vec!["org/c".into()]),
        ];
        let seen = vec!["a".into(), "x".into()];
        let pick = choices(combos.clone(), seen.clone(), &router(), true, true);
        assert_eq!(pick.recommended.as_deref(), Some("other"));
        let mut cfg = ExecutorConfig::new(Agent::ClaudeCode);
        apply(&mut cfg, pick, None).unwrap();
        assert_eq!(cfg.model_id.as_deref(), Some("other"));
        assert!(
            choices(combos.clone(), seen, &router(), true, false)
                .recommended
                .is_none()
        );
        assert!(
            choices(combos, vec![], &router(), true, true)
                .recommended
                .is_none()
        );
    }

    #[test]
    fn unavailable_or_unknown_catalogue_never_invents_a_model() {
        let mut cfg = ExecutorConfig::new(Agent::ClaudeCode);
        for candidates in [
            vec![],
            vec![("work-a".into(), vec!["other/a".into()])],
            vec![("unknown".into(), vec![])],
        ] {
            let pick = choices(candidates, vec!["a".into()], &router(), true, true);
            let mut last = ExecutorConfig::new(cfg.executor);
            last.model_id = Some("removed".into());
            last.permission_policy = Some(PermissionPolicy::Supervised);
            apply(&mut cfg, pick, Some(last.clone())).unwrap();
            executors::permissions::resolve(
                &mut cfg,
                Some(&last),
                false,
                &ExecutorConfigs::from_defaults(),
            )
            .unwrap();
            assert_eq!(cfg.permission_policy, last.permission_policy);
            assert!(cfg.model_id.is_none());
        }
        cfg.model_id = Some("removed".into());
        assert!(matches!(
            apply(
                &mut cfg,
                choices(vec![], vec![], &router(), true, true),
                None
            ),
            Err(ApiError::Conflict(_))
        ));
    }

    #[tokio::test]
    async fn native_discovery_uses_executor_catalogue_without_router() {
        let mut cfg = ExecutorConfig::new(Agent::Codex);
        let mut router = router();
        router.bypassed_agents.push(Agent::Codex);
        assert!(!router.routes_crew(cfg.executor));
        assert!(!router.routes_crew(Agent::Antigravity));
        assert!(router.routes_crew(Agent::ClaudeCode));
        let models = native(&cfg).await;
        assert!(models.len() > 1);
        let first = models[0].0.clone();
        let pick = choices(models.clone(), vec![first.clone()], &router, false, true);
        assert_eq!(pick.recommended.as_deref(), Some(models[1].0.as_str()));
        cfg.model_id = Some(first.clone());
        apply(&mut cfg, pick, None).unwrap();
        assert_eq!(cfg.model_id, Some(first));
        cfg.model_id = None;
        let mut last = cfg.clone();
        last.model_id = Some(models[1].0.clone());
        apply(
            &mut cfg,
            choices(models.clone(), vec![], &router, false, false),
            Some(last),
        )
        .unwrap();
        assert_eq!(cfg.model_id, Some(models[1].0.clone()));
        cfg.variant = Some("PLAN".into());
        assert!(pinned(&cfg, &Policy::default(), false));
    }

    #[test]
    fn phase_pins_are_preserved_for_both_transports() {
        let mut policy = Policy::default();
        policy.rules.models = serde_json::from_value(serde_json::json!({
            "implementation": {"CODEX": {"native":"native-a", "router":"custom-b"}}
        }))
        .unwrap();
        let mut cfg = ExecutorConfig::new(Agent::Codex);
        cfg.crew_phase = Some("implementation".into());
        for routed in [false, true] {
            assert!(pinned(&cfg, &policy, routed));
        }
    }

    #[tokio::test]
    async fn only_captain_handoffs_trigger_model_selection() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql("CREATE TABLE context_checkpoints(source BLOB,target BLOB,kind TEXT,consumed_by BLOB);
            CREATE TABLE execution_processes(id BLOB,session_id BLOB,run_reason TEXT,dropped INTEGER);").execute(&pool).await.unwrap();
        let id = Uuid::new_v4();
        sqlx::query("INSERT INTO context_checkpoints VALUES(?1,?1,'handoff',NULL)")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!(
            "../../../../db/migrations/20261225000003_handoff_reason.sql"
        ))
        .execute(&pool)
        .await
        .unwrap();
        assert!(handoff_for(&pool, id).await.unwrap().is_none());
        sqlx::query("INSERT INTO execution_processes VALUES(?1,?1,'codingagent',0)")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        for (reason, recover) in [("handoff", false), ("stall", true), ("quota", true)] {
            sqlx::query("UPDATE context_checkpoints SET handoff_reason=?")
                .bind(reason)
                .execute(&pool)
                .await
                .unwrap();
            let handoff = handoff_for(&pool, id).await.unwrap().unwrap();
            assert_eq!(handoff.source_turn, Some(id));
            assert_eq!(handoff.recovery(), recover);
            assert!(!handoff.consumed);
        }
        sqlx::query("UPDATE context_checkpoints SET consumed_by=?")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        assert!(handoff_for(&pool, id).await.unwrap().unwrap().consumed);
    }
}
