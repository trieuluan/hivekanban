//! Final synthesis consumes no execution grant and never schedules another check.
use super::*;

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

// Resolve only a tracked regular file in the linked Crew checkout. Do not read
// its contents or let a proposal supply a Git revision, pathspec or command.
pub(super) async fn source_blob(pool: &SqlitePool, ws: Uuid, path: &str) -> Result<String> {
    use db::models::{workspace::Workspace, workspace_repo::WorkspaceRepo};
    use std::path::Path;
    ensure!(
        path.len() <= 240
            && path.split('/').all(|part| !part.is_empty()
                && !part.starts_with(['.', '-'])
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)))
            && matches!(
                path.rsplit_once('.').map(|(_, ext)| ext),
                Some(
                    "rs" | "ts"
                        | "tsx"
                        | "js"
                        | "go"
                        | "py"
                        | "java"
                        | "kt"
                        | "swift"
                        | "md"
                        | "sql"
                        | "yaml"
                        | "yml"
                        | "toml"
                        | "json"
                        | "dart"
                        | "cs"
                        | "cpp"
                        | "c"
                        | "h"
                        | "rb"
                        | "php"
                )
            ),
        "Expected a relative tracked source or fixture path"
    );
    let repos = WorkspaceRepo::find_repos_for_workspace(pool, ws).await?;
    let [repo] = repos.as_slice() else {
        anyhow::bail!("Expected one linked checkout")
    };
    let workspace = Workspace::find_by_id(pool, ws)
        .await?
        .context("Missing workspace")?;
    let root = Path::new(
        workspace
            .container_ref
            .as_deref()
            .context("Missing checkout")?,
    )
    .canonicalize()?;
    let dir = root.join(&repo.name).canonicalize()?;
    ensure!(
        dir.parent() == Some(root.as_path()) && dir.join(".git").is_file(),
        "Expected an isolated worktree"
    );
    let (_, head) = environment::linked_heads(&repo.path, &dir).await?;
    let line = crate::services::verification::git(&dir, &["ls-tree", &head, "--", path]).await?;
    let (meta, name) = line.split_once('\t').context("Missing tracked source")?;
    let fields: Vec<_> = meta.split_whitespace().collect();
    ensure!(
        name == path && matches!(fields.as_slice(), ["100644" | "100755", "blob", _]),
        "Expected a regular tracked file"
    );
    Ok(fields[2].into())
}

async fn check(plan: &Resolution, asking: bool) -> Result<()> {
    ensure!(
        matches!(
            plan.cause.as_str(),
            "setup" | "isolation" | "dependency" | "permission" | "service_change"
        ),
        "Classify the blocker"
    );
    ensure!(
        asking == matches!(plan.cause.as_str(), "permission" | "service_change"),
        "Only new authority can request a decision"
    );
    ensure!(
        plan.service.is_some() == (plan.cause == "service_change"),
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
    fact(&plan.next_step)?;
    fact(&plan.wake_when)?;
    if let Some(review) = &plan.offline_review {
        ensure!(
            !asking
                && matches!(plan.cause.as_str(), "setup" | "isolation")
                && review.blob.is_none(),
            "Offline review requires a separate source question. Omit server fields."
        );
        fact(&review.question)?;
    }
    if let Some(plan) = &plan.service {
        for value in [&plan.impact, &plan.restore, &plan.verify, &plan.started_at] {
            fact(value)?;
        }
        ensure!(
            (7..=64).contains(&plan.revision.len())
                && plan.revision.bytes().all(|b| b.is_ascii_hexdigit()),
            "Observed revision required"
        );
        utils::worktree_guard::verify_restore_target(
            &plan.container_id,
            &plan.image,
            &plan.started_at,
            &plan.revision,
        )
        .await
        .context(
            "Cannot verify local restore target. Keep service running and report await_evidence",
        )?;
    }
    Ok(())
}
pub(super) async fn guard(f: &Finding, scope: &str) -> Result<()> {
    if !f.resolution.is_empty() {
        let plan: Resolution = serde_json::from_str(&f.resolution)?;
        if plan.service.is_some() {
            return check(&plan, true).await;
        }
    }
    if f.grant_once && !f.restore_plan.is_empty() {
        return check(&serde_json::from_str::<Resolution>(&f.restore_plan)?, true).await;
    }
    ensure!(
        !interruption(scope),
        "Service interruption requires a verified restore plan"
    );
    Ok(())
}

pub(super) fn interrupts(b: &DecisionBrief) -> bool {
    b.options.iter().any(|o| {
        o.action.trim().eq_ignore_ascii_case("resume")
            && (interruption(&o.scope) || interruption(&o.label))
    })
}
pub(super) async fn expansion(f: &Finding, r: &Report, sanitized: &str) -> Result<String> {
    let brief: DecisionBrief = serde_json::from_str(sanitized)?;
    let interrupts = interrupts(&brief) || interruption(&brief.title);
    if let Some(plan) = &r.resolution {
        ensure!(
            !interrupts || plan.service.is_some(),
            "Service change requires a verified restore plan"
        );
        check(plan, true).await?;
        return Ok(serde_json::to_string(plan)?);
    }
    ensure!(
        !interrupts,
        "Service change requires resolution.cause=service_change, next_step, wake_when and verified service metadata with rollback"
    );
    if !matches!(
        f.strategy.as_str(),
        "preflight_blocked" | "investigation_blocked"
    ) {
        return Ok(String::new());
    }
    // Older clients cannot send resolution. Summarize only an unambiguous
    // proposal. The actual scope remains in the validated, versioned brief.
    let mut choices = brief.options.iter().filter(|o| o.action == "resume");
    let choice = choices
        .next()
        .context("Supply a resume option with the new scope")?;
    ensure!(
        choices.next().is_none() && brief.options.iter().any(|o| o.action == "pause"),
        "Supply resolution (cause permission, next_step, wake_when) or one resume option and a pause option"
    );
    let label = &choice.label;
    let (next_step, wake_when) = if brief.locale.as_deref() == Some("vi") {
        (
            format!("Đề nghị duyệt phương án {label}"),
            format!("Chờ chủ dự án duyệt phạm vi mới cho {label}"),
        )
    } else {
        (
            format!("Request approval for {label}"),
            format!("Owner approves the new scope for {label}"),
        )
    };
    let plan = Resolution {
        dependency: None,
        offline_review: None,
        cause: "permission".into(),
        next_step,
        wake_when,
        service: None,
    };
    check(&plan, true).await?;
    Ok(serde_json::to_string(&plan)?)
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
    check(plan, false).await?;
    if let Some(dependency) = plan.dependency {
        ensure!(
            f.strategy == "preflight_blocked" && f.inspectable,
            "Only reserved local preflight can watch runtime dependencies"
        );
        let current: Value = f
            .runtime_profile
            .as_deref()
            .and_then(|raw| serde_json::from_str(raw).ok())
            .unwrap_or_default();
        ensure!(
            !discovery::ready(dependency, &current),
            "Dependency already satisfied. Read context_status."
        );
    }
    let mut saved = serde_json::to_value(plan)?;
    if let Some(review) = &plan.offline_review {
        ensure!(
            f.strategy == "investigation_blocked",
            "Keep reserved preflight. Omit offline_review."
        );
        let blob = source_blob(pool, s.workspace_id, &review.path)
            .await
            .context("Source unavailable. Park without offline_review.")?;
        saved["offline_review"]["blob"] = json!(blob);
    }
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    if matches!(
        plan.dependency,
        Some(api_types::remediation::Dependency::SubIssues)
    ) {
        ensure!(
            plan.cause == "dependency" && plan.offline_review.is_none(),
            "Use a separate required-work dependency"
        );
        let children = super::coordination::children(&mut tx, issue).await?;
        ensure!(
            children.iter().any(|v| !v.terminal),
            "First delegate required work to a direct child. Related cards are independent."
        );
        saved["required"] = json!(children.iter().map(|v| v.id).collect::<Vec<_>>());
    }
    if !f.resolution.is_empty() {
        let previous: Value = serde_json::from_str(&f.resolution)?;
        ensure!(
            plan.dependency.is_some()
                && previous["dependency"].is_null()
                && matches!(
                    previous["cause"].as_str(),
                    Some("dependency" | "setup" | "isolation")
                )
                && previous["offline_review"].is_null()
                && f.offline_setup.is_empty()
                && f.pending_inspection().is_none(),
            "Only refine an untyped wait once. Never replace a decision."
        );
    }
    let update=sqlx::query("UPDATE remediation_findings SET resolution=?, notice_count=2 WHERE issue=? AND code=? AND version=? AND grant_session=? AND strategy=? AND paused=0 AND resolution=?")
    .bind(saved.to_string()).bind(issue).bind(&f.code).bind(f.version).bind(s.id).bind(&f.strategy).bind(&f.resolution).execute(&mut *tx).await?;
    ensure!(
        update.rows_affected() == 1,
        "Resolution already recorded or stale"
    );
    tx.commit().await?;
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
        assert!(check(&invalid, true).await.is_err());
        let same: Resolution = serde_json::from_value(
            json!({"cause":"setup","next_step":"Wait for input","wake_when":"wait for input"}),
        )
        .unwrap();
        assert!(check(&same, false).await.is_err());
    }
}
