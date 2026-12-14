//! Final synthesis consumes no execution grant and never schedules another check.
use super::*;

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Resolution {
    cause: String,
    next_step: String,
    wake_when: String,
    service: Option<Restore>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Restore {
    container_id: String,
    image: String,
    started_at: String,
    revision: String,
    impact: String,
    restore: String,
    verify: String,
}

pub(super) fn interruption(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.split([',', '.', ';', '\n']).any(|part| {
        !["do not ", "don't ", "never ", "không ", "without "]
            .iter()
            .any(|k| part.trim().starts_with(k))
            && [
                "restart runner",
                "restart service",
                "restart container",
                "docker restart",
                "compose restart",
                "restart the runner",
                "stop runner",
                "stop service",
                "stop container",
                "docker stop",
                "compose stop",
                "docker pause",
                "shutdown",
                "shut down",
                "recreate container",
                "recreate service",
                "compose down",
                "dừng runner",
                "dừng dịch vụ",
                "dừng container",
                "khởi động lại",
                "tắt runner",
            ]
            .iter()
            .any(|term| part.contains(term))
    })
}

impl Resolution {
    async fn check(&self, asking: bool) -> Result<()> {
        ensure!(
            matches!(
                self.cause.as_str(),
                "setup" | "isolation" | "dependency" | "permission" | "service_change"
            ),
            "Classify the blocker"
        );
        ensure!(
            asking == matches!(self.cause.as_str(), "permission" | "service_change"),
            "Only new authority can request a decision"
        );
        ensure!(
            self.service.is_some() == (self.cause == "service_change"),
            "Service changes require restore evidence"
        );
        let mut seen = std::collections::HashSet::new();
        let mut fact = |s: &str| -> Result<()> {
            let clean = sanitize_text(s, 360)?;
            ensure!(
                clean.chars().count() >= 8 && seen.insert(clean.to_lowercase()),
                "Supply distinct, concrete observations and a wake condition"
            );
            Ok(())
        };
        fact(&self.next_step)?;
        fact(&self.wake_when)?;
        if let Some(plan) = &self.service {
            for value in [&plan.impact, &plan.restore, &plan.verify, &plan.started_at] {
                fact(value)?;
            }
            ensure!(
                (7..=64).contains(&plan.revision.len())
                    && plan.revision.bytes().all(|b| b.is_ascii_hexdigit()),
                "Observed revision required"
            );
            utils::worktree_guard::verify_restore_target(&plan.container_id,&plan.image,&plan.started_at,&plan.revision).await.context("Cannot verify local restore target. Keep service running and report await_evidence")?;
        }
        Ok(())
    }
}

pub(super) async fn guard(f: &Finding, scope: &str) -> Result<()> {
    if !f.resolution.is_empty() {
        let plan: Resolution = serde_json::from_str(&f.resolution)?;
        if plan.service.is_some() {
            return plan.check(true).await;
        }
    }
    if f.grant_once && !f.restore_plan.is_empty() {
        return serde_json::from_str::<Resolution>(&f.restore_plan)?
            .check(true)
            .await;
    }
    ensure!(
        !interruption(scope),
        "Service interruption requires a verified restore plan"
    );
    Ok(())
}

pub(super) fn interrupts(b: &DecisionBrief) -> bool {
    b.options
        .iter()
        .any(|o| o.action.trim().eq_ignore_ascii_case("resume") && interruption(&o.scope))
}
pub(super) async fn expansion(f: &Finding, r: &Report) -> Result<String> {
    let interrupts = r.brief.as_ref().is_some_and(interrupts);
    if let Some(plan) = &r.resolution {
        ensure!(
            !interrupts || plan.service.is_some(),
            "Service change requires a verified restore plan"
        );
        plan.check(true).await?;
        return Ok(serde_json::to_string(plan)?);
    }
    ensure!(
        !interrupts
            && !matches!(
                f.strategy.as_str(),
                "preflight_blocked" | "investigation_blocked"
            ),
        "Supply resolution with the specific new permission and wake condition"
    );
    Ok(String::new())
}

pub(super) async fn park(
    pool: &SqlitePool,
    s: &Session,
    issue: Uuid,
    f: &Finding,
    r: &Report,
) -> Result<Value> {
    ensure!(
        f.kind == "EXTERNAL_LIMIT"
            && r.kind == f.kind
            && f.decision.starts_with("resume:")
            && f.grant_session == Some(s.id)
            && r.review_version == Some(f.version)
            && !f.paused
            && f.local_remaining.is_none()
            && r.brief.is_none()
            && r.proof.is_none()
            && matches!(
                (f.strategy.as_str(), f.grant_once, f.phase.as_deref()),
                ("preflight_blocked", true, None)
                    | ("investigation_blocked", false, Some("reviewing"))
            ),
        "Use the stopped external finding, current version and original session"
    );
    // Clients with a cached tool schema can only send the original evidence
    // string. Accept an explicit object here only. Never infer facts from prose.
    validate_report(r)?;
    let legacy;
    let plan = if let Some(plan) = r.resolution.as_ref() {
        plan
    } else {
        legacy=serde_json::from_str::<Resolution>(&r.evidence).context("Use remediation_await_evidence with session_id, code, review_version, cause (setup, isolation or dependency), next_step, wake_when. If unavailable, retry await_evidence once with evidence as a JSON string containing exactly cause, next_step and wake_when. Never retry unchanged.")?;
        &legacy
    };
    plan.check(false).await?;
    let update=sqlx::query("UPDATE remediation_findings SET resolution=?, notice_count=2 WHERE issue=? AND code=? AND version=? AND grant_session=? AND strategy=? AND paused=0 AND resolution=''")
    .bind(serde_json::to_string(plan)?).bind(issue).bind(&f.code).bind(f.version).bind(s.id).bind(&f.strategy).execute(pool).await?;
    ensure!(
        update.rows_affected() == 1,
        "Resolution already recorded or stale"
    );
    changed_card(issue);
    status(pool, s.workspace_id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn service_scope_requires_a_bound_recovery_plan() {
        assert!(interruption("Tạm dừng runner"));
        assert!(!interruption("Restart the unit tests"));
        assert!(!interruption("Không dừng runner"));
        let invalid:Resolution=serde_json::from_value(json!({"cause":"service_change","next_step":"Stop runner","wake_when":"After permission"})).unwrap();
        assert!(invalid.check(true).await.is_err());
        let same: Resolution = serde_json::from_value(
            json!({"cause":"setup","next_step":"Wait for input","wake_when":"wait for input"}),
        )
        .unwrap();
        assert!(same.check(false).await.is_err());
    }
}
