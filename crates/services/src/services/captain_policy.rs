//! Owner settings shared by Captain instructions and the session API.
use anyhow::{Result, ensure};
use executors::profile::{ExecutorConfigs, ExecutorProfileId};
use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;
use std::{fs, io::ErrorKind, path::PathBuf};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PlanningMode {
    #[default]
    Auto,
    Always,
    Manual,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Policy {
    #[serde(default)]
    pub rules: super::captain_routing::Rules,
    #[serde(default)]
    pub remediation: super::remediation::Settings,
    pub launch: Option<ExecutorProfileId>,
    pub escalation: Option<ExecutorProfileId>,
    pub enabled: bool,
    pub design: Option<String>,
    pub implementation: Option<String>,
    pub review: Option<String>,
    pub qa: Option<String>,
    pub proactive: bool,
    pub threshold: u8,
    pub handoff: bool,
    pub quota: bool,
    pub limit: u8,
    #[serde(default)]
    pub planning_mode: PlanningMode,
    pub mockup_approval: bool,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            rules: Default::default(),
            remediation: Default::default(),
            launch: None,
            escalation: None,
            enabled: true,
            design: Some("ANTIGRAVITY".into()),
            implementation: Some("CODEX".into()),
            review: Some("CLAUDE_CODE".into()),
            qa: None,
            proactive: true,
            threshold: 85,
            handoff: true,
            quota: true,
            limit: 3,
            planning_mode: PlanningMode::Auto,
            mockup_approval: true,
        }
    }
}

fn path() -> PathBuf {
    utils::assets::asset_dir().join("captain-policy.json")
}

impl Policy {
    fn validate(&self) -> Result<()> {
        self.remediation.validate()?;
        ensure!(
            (1..=10).contains(&self.rules.max_files) && self.rules.followups <= 2,
            "Invalid tier limits"
        );
        for (phase, v) in &self.rules.variants {
            ensure!(
                self.phase_agent(phase).is_some()
                    && !v.is_empty()
                    && v.len() <= 100
                    && v == &executors::profile::canonical_variant_key(v),
                "Invalid phase variant"
            );
        }
        ensure!(
            (70..=95).contains(&self.threshold),
            "Threshold must be 70–95%"
        );
        ensure!((1..=10).contains(&self.limit), "Limit must be 1–10");
        let targets = super::context_handoff::targets();
        for (phase, agents) in &self.rules.models {
            ensure!(
                super::captain_routing::PHASES.contains(&phase.as_str()),
                "Invalid model phase"
            );
            for (agent, models) in agents {
                ensure!(targets.contains(agent), "Unknown model executor");
                for id in [&models.native, &models.router].into_iter().flatten() {
                    ensure!(
                        !id.is_empty()
                            && id.len() <= 512
                            && id.trim() == id
                            && !id.starts_with('-')
                            && !id.chars().any(char::is_control),
                        "Invalid phase model"
                    );
                }
            }
        }
        for name in [&self.design, &self.implementation, &self.review, &self.qa]
            .into_iter()
            .flatten()
        {
            ensure!(targets.contains(name), "Unknown executor");
        }
        Ok(())
    }
    pub fn read() -> Result<Self> {
        let policy: Self = match fs::read(path()) {
            Ok(bytes) => serde_json::from_slice(&bytes)?,
            Err(e) if e.kind() == ErrorKind::NotFound => Self::default(),
            Err(e) => return Err(e.into()),
        };
        policy.validate()?;
        Ok(policy)
    }
    pub fn current() -> Self {
        Self::read().unwrap_or_else(|e| {
            tracing::warn!(%e,"Invalid Captain settings, suspending adaptive routing");
            Self {
                enabled: false,
                ..Self::default()
            }
        })
    }
    pub fn save(&self) -> Result<()> {
        self.validate()?;
        let profiles = ExecutorConfigs::get_cached();
        if let Some(profile) = &self.launch {
            ensure!(
                profile.executor.supports_captain(),
                "Unsupported Captain executor"
            );
            let mut config = executors::profile::ExecutorConfig::from(profile.clone());
            executors::permissions::resolve(&mut config, None, false, &profiles)
                .map_err(anyhow::Error::msg)?;
            executors::permissions::validate_captain(&config).map_err(anyhow::Error::msg)?;
        }
        for profile in self.launch.iter().chain(self.escalation.iter()) {
            ensure!(
                profile.executor.to_string() != "QA_MOCK"
                    && profiles.get_coding_agent(profile).is_some(),
                "Missing profile {profile}"
            );
        }
        let available = super::captain_routing::profiles();
        for (phase, v) in &self.rules.variants {
            let name = self.phase_agent(phase).unwrap_or_default();
            ensure!(
                v == "DEFAULT" || available.get(name).is_some_and(|vs| vs.contains(v)),
                "Missing variant {name}/{v}"
            );
        }
        let dest = path();
        let mut file = tempfile::NamedTempFile::new_in(dest.parent().unwrap())?;
        serde_json::to_writer_pretty(&mut file, self)?;
        file.persist(dest)?;
        Ok(())
    }

    pub fn instructions(&self) -> String {
        let mut out = String::from(
            "\n\n## Adaptive orchestration (replaces previous adaptive instructions)\n",
        );

        if !self.enabled {
            out.push_str("Adaptive routing is off. Use ordinary board dispatch. Do not autonomously switch executors or pre-compact.");
            return out;
        }
        out.push_str(&format!(
            "Owner settings: {}\n",
            serde_json::to_string(self).unwrap()
        ));
        out.push_str("At dispatch and on Crew completion, decide the next necessary phase from the card and actual evidence. Keep small tasks on one CLI. For substantial work prefer the configured design, implementation, review and QA executors, in that order only where needed. Null means choose by capability. Respect explicit owner choices, project policy, installed executors, budget and allowed targets. Use start_workspace for the first phase. Record phase and acceptance evidence on the issue. Do not repeat completed phases. Check verification and QA evidence before Review. Wait for owner approval before Done. Never merge or push implicitly.\n");
        out.push_str(&self.rules.instructions(self.handoff));
        out.push_str("Planning policy supersedes older instructions requiring PLAN for every design. For new cards omit plan_first on create_issue unless the owner requests a plan. On start_workspace pass plan_first=true for an explicit owner planning request or false for explicit direct execution. Otherwise omit plan_first and variant. Preserve pending reviews and never restart an approved plan. Use phase=design for mockups. Mark complex_design only for major redesigns or broad UX audits and complex_task for complex features, schema changes or architectural refactors.\n");
        out.push_str(match self.planning_mode {
            PlanningMode::Auto => "Auto: assess the scope. Plan complex work. Use direct execution for routine fixes, single-screen mockups and small revisions.\n",
            PlanningMode::Always => "Always: plan new work by default. Do not plan again during implementation of an approved plan.\n",
            PlanningMode::Manual => "Manual: only plan on explicit owner instruction. Never infer PLAN from complexity, a mockup or a failed attempt.\n",
        });
        if self.mockup_approval {
            out.push_str("Mockup approval is independent of planning. For direct design, delegate artifacts only (mockup.html and screenshots), no source edits. Verify and show the result, put the card In Review and acknowledge any non-plan receipt as awaiting_owner. Wait for explicit owner approval of that revision before any implementation or handoff, including follow-ups. For Plan-First include the mockup in plan review and accept one explicit approval for both.\n");
        } else {
            out.push_str("No extra mockup approval. Respect the requested scope, any explicit review request, pending plans and final owner approval.\n");
        }
        if self.proactive {
            out.push_str("Before large follow-ups check context_status. If automatic is enabled and measured usage is at least 70% but below threshold, consider one focused context_compact. Respect cooldown, pending checkpoints and deferred work. Skip if switching.\n");
        }
        if self.handoff {
            out.push_str("An approved plan selects the initial executor. Keep the approved scope, permissions and workspace. On the staged target, context_policy.handoff_models lists valid model_id choices. Prefer Auto (omit model_id) for a stall or quota switch. Use only a listed ID for a deliberate first-turn override. Honour owner pins. Verify observed_models after launch and report any overlap rather than retrying blindly. Before switching inspect context_policy, phase_targets, remaining_handoffs, running state, queue and checkpoints. A null phase_targets means stay on this CLI. If the next phase target is already active use run_session_prompt directly. Reuse staged sessions. If a checkpoint is stale, inspect the latest work and stage a fresh handoff from the active source. When switching is beneficial and idle, use context_preview then context_handoff with reason=phase. Include the approved design path, goals and checks in focus. Use run_session_prompt on the returned session_id with the actual next task and artifact paths. If at limit, stay on the current executor or ask the owner.\n");
            if self.rules.escalate {
                out.push_str("Judge progress by changes, tests and acceptance evidence. Keep productive turns. After repeated stalls despite a changed approach, use reason=stall with concrete evidence in focus and an eligible alternative. Check observed_models to avoid repeating the same ineffective model. Do not switch on a turn count alone, after an owner stop, or against a card directive. Never bypass a block via create_session.\n");
            }
            if self.quota {
                out.push_str("Only on confirmed quota exhaustion, consider an available alternative using reason=quota. Avoid retry loops and re-check partial results first.");
            } else {
                out.push_str("Stop and report quota exhaustion. Do not switch because of quota.");
            }
        } else {
            out.push_str("Stay on one executor. Do not use context_handoff.");
        }
        out
    }

    pub fn recommendations(&self, allowed: &[String], used: i64) -> serde_json::Value {
        if !self.enabled || !self.handoff || used >= i64::from(self.limit) {
            return serde_json::Value::Null;
        }
        let choose = |role: &Option<String>| role.clone().filter(|v| allowed.contains(v));
        serde_json::json!({
            "design": choose(&self.design),
            "implementation":choose(&self.implementation),
            "review":choose(&self.review),
            "qa":choose(&self.qa)
        })
    }

    pub fn check_switch(&self, reason: &str) -> Result<()> {
        ensure!(self.enabled && self.handoff, "Captain handoff is disabled");
        ensure!(
            reason != "captain-quota" || self.quota,
            "Automatic quota switching is disabled"
        );
        ensure!(
            reason != "captain-stall" || self.rules.escalate,
            "Crew escalation is disabled"
        );
        Ok(())
    }
}

// A card can have multiple workspaces. Count the full chain, not just this session.
pub async fn handoffs(conn: &mut SqliteConnection, workspace: Uuid) -> Result<i64> {
    Ok(sqlx::query_scalar(concat!(
        "SELECT COUNT(*) FROM context_checkpoints c
        JOIN sessions s ON s.id=c.source WHERE c.kind='handoff' AND
        (s.workspace_id=? OR s.workspace_id IN (SELECT workspace_id FROM issue_workspaces
        WHERE issue_id=(SELECT issue_id FROM issue_workspaces WHERE workspace_id=?)))
        AND NOT (",
        super::context_handoff::stale_handoff!(),
        ")"
    ))
    .bind(workspace)
    .bind(workspace)
    .fetch_one(conn)
    .await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recommendations_are_limited_to_allowed_destinations() {
        let p = Policy::default();
        let allowed = vec!["CODEX".to_string()];
        let result = p.recommendations(&allowed, 2);
        assert_eq!(result["implementation"], "CODEX");
        assert!(result["design"].is_null());
        assert!(p.recommendations(&allowed, 3).is_null());
    }
    #[tokio::test]
    async fn handoff_count_follows_card_and_excludes_other_actions() {
        let mut conn: SqliteConnection =
            <SqliteConnection as sqlx::Connection>::connect("sqlite::memory:")
                .await
                .unwrap();
        sqlx::raw_sql("CREATE TABLE issue_workspaces(workspace_id BLOB,issue_id INTEGER);
        CREATE TABLE sessions(id INTEGER,workspace_id BLOB);
        CREATE TABLE context_checkpoints(source INTEGER,kind TEXT,consumed_by BLOB,created_at TEXT);
        CREATE TABLE execution_processes(session_id INTEGER,run_reason TEXT,dropped INTEGER,started_at TEXT);
        INSERT INTO context_checkpoints(source,kind) VALUES(1,'handoff'),(2,'handoff'),(1,'compact'),(3,'handoff');")
        .execute(&mut conn).await.unwrap();
        let workspaces = [Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4()];
        for (i, w) in workspaces.iter().enumerate() {
            sqlx::query("INSERT INTO sessions VALUES(?,?)")
                .bind(i as i64 + 1)
                .bind(w)
                .execute(&mut conn)
                .await
                .unwrap();
            if i < 2 {
                sqlx::query("INSERT INTO issue_workspaces VALUES(?,1)")
                    .bind(w)
                    .execute(&mut conn)
                    .await
                    .unwrap();
            }
        }
        assert_eq!(handoffs(&mut conn, workspaces[1]).await.unwrap(), 2);
        assert_eq!(handoffs(&mut conn, workspaces[2]).await.unwrap(), 1);
    }
    #[test]
    fn validates_phase_model_keys_and_identifiers() {
        let mut p = Policy::default();
        for (phase, agent, model, valid) in [
            ("qa", "CODEX", "provider/model", true),
            ("invalid", "CODEX", "model", false),
            ("review", "UNKNOWN", "model", false),
            ("review", "CODEX", "--invalid", false),
            ("review", "CODEX", "a\nb", false),
        ] {
            p.rules.models =
                serde_json::from_value(serde_json::json!({(phase):{(agent):{"native":model}}}))
                    .unwrap();
            assert_eq!(p.validate().is_ok(), valid);
        }
    }

    #[test]
    fn owner_controls() {
        let mut p = Policy::default();
        p.validate().unwrap();
        assert!(p.instructions().contains("plan_first=true"));
        for target in super::super::context_handoff::targets() {
            p.qa = Some(target);
            p.validate().unwrap();
        }
        p.quota = false;
        assert!(p.check_switch("captain-quota").is_err());
        assert!(p.check_switch("captain-handoff").is_ok());
        assert!(p.check_switch("captain-stall").is_ok());
        assert!(p.instructions().contains("reason=stall"));
        p.rules.escalate = false;
        assert!(p.check_switch("captain-stall").is_err());
        assert!(!p.instructions().contains("reason=stall"));
        p.handoff = false;
        assert!(p.check_switch("captain-handoff").is_err());
        assert!(!p.instructions().contains("reason=phase"));
        p.enabled = false;
        assert!(!p.instructions().contains("start_workspace"));
        p.limit = 0;
        assert!(p.validate().is_err());
        p.limit = 1;
        p.threshold = 99;
        assert!(p.validate().is_err());
        p.threshold = 85;
        p.qa = Some("unknown".into());
        assert!(p.validate().is_err());
    }
}
