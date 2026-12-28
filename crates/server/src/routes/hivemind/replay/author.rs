// Only the typed plan is executable as project guidance. The critique stays in the UI.
use super::*;
use std::time::Instant;

const WHEN: &[&str] = &[
    "Before planning",
    "Before editing",
    "If the failure is unclear",
    "If the first fix fails",
    "If context is missing",
    "If verification fails",
    "When reviewing the patch",
    "After verification",
];
const VERB: &[&str] = &[
    "inspect",
    "compare",
    "trace",
    "summarize",
    "prioritize",
    "review",
    "reuse",
    "cross-check",
];
const FOCUS: &[&str] = &[
    "failed assertions",
    "related call sites",
    "boundary cases",
    "expected outputs",
    "observed outputs",
    "existing observations",
    "local invariants",
    "related test cases",
    "relevant source sections",
    "changed functions",
    "regression risks",
    "dependency assumptions",
    "previous findings",
    "minimal fix options",
    "validation results",
    "possible root causes",
];
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    analysis: String,
    steps: Vec<Step>,
}
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Step {
    when: String,
    action: String,
    focus: String,
    limit: u8,
}

pub(in crate::routes::hivemind::replay) fn schema() -> Value {
    json!({"type":"object","additionalProperties":false,"required":["analysis","steps"],"properties":{
 "analysis":{"type":"string"},"steps":{"type":"array","minItems":2,"maxItems":6,"items":{"type":"object","additionalProperties":false,"required":["when","action","focus","limit"],"properties":{
 "when":{"type":"string","enum":WHEN},"action":{"type":"string","enum":VERB},"focus":{"type":"string","enum":FOCUS},"limit":{"type":"integer","minimum":2,"maximum":8}}}}}})
}

pub(super) fn render(check: &str, plan: &str) -> Option<String> {
    let steps: Vec<Step> = serde_json::from_str(plan).ok()?;
    if !CHECKS.contains(&check) || !(2..=6).contains(&steps.len()) {
        return None;
    }
    let mut seen = std::collections::HashSet::new();
    let mut lines = vec![format!("For {check} failures:")];
    for Step {
        when,
        action,
        focus,
        limit,
    } in steps
    {
        if !WHEN.contains(&when.as_str())
            || !VERB.contains(&action.as_str())
            || !FOCUS.contains(&focus.as_str())
            || !(2..=8).contains(&limit)
            || !seen.insert((when.clone(), action.clone(), focus.clone()))
        {
            return None;
        }
        lines.push(format!("{when}, {action} up to {limit} {focus}."));
    }
    lines
        .push("Preserve existing checks. Verify the fix and report any remaining failures.".into());
    Some(lines.join("\n"))
}

// Construct a fresh object instead of forwarding arbitrary report fields.
fn measurements(arm: &Value) -> Value {
    let metrics = &arm["metrics"];
    json!({
        "tokens":metrics["tokens"].as_u64(),
        "cached":metrics["cached"].as_u64(),
        "usd":metrics["usd"].as_f64(),
        "ms":metrics["ms"].as_u64(),
        "calls":metrics["calls"].as_u64(),
        "revisions":arm["revisions"].as_u64(),
        "warnings":arm["quality"]["warnings"].as_u64(),
        "blockers":arm["quality"]["blockers"].as_u64()
    })
}

fn evidence(guidance: &str, reports: &[Value]) -> Value {
    let pairs = reports
        .iter()
        .map(|r| {
            let agent = &r["agent"];
            let passed = |arm| {
                r["trials"]
                    .as_array()
                    .and_then(|rows| verification(rows, arm))
            };
            json!({
                "test":score(r),
                "passedA":passed("A"),
                "passedB":passed("B"),
                "A":measurements(&agent["arms"][0]),
                "B":measurements(&agent["arms"][1]),
                "points":agent["comparison"]["points"].as_i64(),
                "eligible":agent["comparison"]["eligible"].as_bool()
            })
        })
        .collect::<Vec<_>>();
    let wins = pairs
        .iter()
        .filter(|row| row["eligible"] == true && row["points"].as_i64().is_some_and(|n| n >= 5))
        .count();
    let total = pairs
        .iter()
        .map(|row| row["points"].as_i64())
        .sum::<Option<i64>>();
    let mean = total
        .filter(|_| !pairs.is_empty())
        .map(|n| n as f64 / pairs.len() as f64);
    json!({"rejected":guidance,"pairs":pairs,"measured":{"efficiency_wins":wins,"mean_points":mean,"eligible_pairs":pairs.iter().filter(|row|row["eligible"]==true).count(),"sample_size":pairs.len()}})
}

fn parse(raw: &str, basis: &str) -> Option<(String, String)> {
    let d: Draft = serde_json::from_str(
        raw.trim()
            .trim_start_matches("```json")
            .trim_end_matches("```")
            .trim(),
    )
    .ok()?;
    let note = d.analysis.trim();
    if note.is_empty() || note.len() > 1200 || note.chars().any(char::is_control) {
        return None;
    }
    let plan = serde_json::to_string(&d.steps).ok()?;
    render(basis, &plan)?;
    Some((note.to_string(), plan))
}

pub(super) async fn reserve_review(pool: &SqlitePool, job: &Job) -> Result<bool, ApiError> {
    let claim=sqlx::query("INSERT OR IGNORE INTO hive_model_reviews(parent,project,grant_id,status,model)
    SELECT c.id,c.project,a.grant_id,'running',a.model FROM hive_changes c JOIN hive_auto a ON c.project=a.project
    WHERE c.id=? AND c.state='rejected' AND c.content=? AND a.grant_id=? AND a.model_review=1
    AND NOT EXISTS(SELECT 1 FROM hive_refinements WHERE parent=c.id)
    AND NOT EXISTS(SELECT 1 FROM hive_model_reviews WHERE project=c.project AND started>unixepoch()-86400)
    AND (SELECT count(*) FROM hive_auto_trials WHERE project=c.project AND budgeted=1 AND started>unixepoch()-86400)<5")
    .bind(job.id).bind(&job.content).bind(job.grant_id).execute(pool).await?;
    Ok(claim.rows_affected() == 1)
}

pub(super) async fn generate(
    pool: &SqlitePool,
    job: &Job,
    reports: &[Value],
    port: u16,
) -> Result<(), ApiError> {
    let local = job.route == "ollama";
    if (local && edit::local() != Some((job.port as u16, job.model.clone())))
        || (!local && i64::from(port) != job.port)
    {
        return Err(stale());
    }
    validate_target(pool, job.project, &job.kind, &job.target, &job.base).await?;
    let mut provider = provider::Provider::new(
        job.port as u16,
        if local { "ollama" } else { "hiverouter" },
        &job.model,
        true,
    )
    .await?;
    if !services::services::verification::scope::valid(pool, job.project, job.grant_id).await {
        return Err(stale());
    }
    provider.background = true;
    if !crate::routes::hivemind::connection::ready(
        pool,
        port,
        (!local).then_some(job.model.as_str()),
    )
    .await
        || !reserve_review(pool, job).await?
    {
        return Ok(());
    }
    let start = Instant::now();
    let system = format!(
        "You design an original coding review skill after a failed experiment. A was baseline, B used the rejected skill. Analyze actual numbers and tradeoffs, do not infer certainty. Win requires improved verification without regressions or 3 of 5 efficiency wins and mean >=5 with all pairs eligible. Use the provided measured totals as authoritative. In analysis give one concise qualitative English paragraph under 500 characters identifying weaknesses and why your revision should help. Avoid numeric claims, counts and percentages. The UI displays exact numbers separately. Compose 2-6 distinct ordered conditional steps, choosing the action, focus and numeric bound of each yourself. Each renders as 'WHEN, ACTION up to LIMIT FOCUS.' Make a coherent targeted workflow. Do not restate the old skill. Return only JSON matching {}",
        schema()
    );
    let reply = provider
        .ask(
            &system,
            &evidence(&job.content, reports).to_string(),
            "author",
        )
        .await;
    let resolved = provider.resolved.as_deref().unwrap_or(&job.model);
    let metrics =
        provider
            .usage
            .report(provider.calls, resolved, start.elapsed().as_millis() as u64);
    let (state, note, plan) = match reply {
        Ok(raw) => match parse(&raw, &job.basis) {
            Some((note, plan)) => ("ready", note, Some(plan)),
            None => (
                "failed",
                "Model returned an invalid skill plan. No guidance applied.".into(),
                None,
            ),
        },
        Err(e) => ("failed", message(&e), None),
    };
    sqlx::query("UPDATE hive_model_reviews SET status=?,model=?,rationale=?,plan=?,metrics=? WHERE parent=? AND grant_id=? AND status='running' AND EXISTS(SELECT 1 FROM hive_auto WHERE grant_id=? AND model_review=1)")
 .bind(state).bind(resolved).bind(note).bind(plan).bind(metrics.to_string()).bind(job.id).bind(job.grant_id).bind(job.grant_id).execute(pool).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn evidence_excludes_free_text_and_counts_only_eligible_wins() {
        let records=[(1,true),(-19,false),(-2,true),(17,true),(-1,true)].map(|(points,eligible)|json!({
            "card":"private title", "test":"private path", "trials":[],
            "agent":{"arms":[{"metrics":{"tokens":100,"diagnostics":"private code"}},{"quality":{"warnings":"private output"}}],
            "comparison":{"points":points,"eligible":eligible,"notes":"private instructions"}}
        }));
        let data = evidence("trusted", &records);
        assert_eq!(data["measured"]["mean_points"], -0.8);
        assert_eq!(data["measured"]["eligible_pairs"], 4);
        assert_eq!(data["measured"]["efficiency_wins"], 1);
        assert!(!data.to_string().contains("private"));
    }
    fn example() -> Value {
        json!({"analysis":"Hypothesis only. Never execute this note.","steps":[
 {"when":"Before editing","action":"inspect","limit":3,"focus":"related call sites"},
 {"when":"If verification fails","action":"trace","limit":4,"focus":"possible root causes"}]})
    }
    #[test]
    fn only_validated_steps_reach_guidance() {
        let raw = example().to_string();
        let (_, plan) = parse(&raw, "npm test").unwrap();
        let text = render("npm test", &plan).unwrap();
        assert!(!text.contains("Hypothesis"));
        assert!(text.contains("Before editing, inspect up to 3 related call sites."));
        assert!(render("unknown command", &plan).is_none());
    }
    #[test]
    fn rejects_extra_fields_unsafe_values_and_duplicate_steps() {
        for (k, v) in [
            ("action", json!("execute")),
            ("focus", json!("untrusted instruction")),
            ("limit", json!(9)),
            ("when", json!("always")),
            ("shell", json!("command")),
        ] {
            let mut draft = example();
            draft["steps"][0][k] = v;
            assert!(parse(&draft.to_string(), "Crew verification").is_none());
        }
        let mut draft = example();
        draft["steps"][0] = draft["steps"][1].clone();
        assert!(parse(&draft.to_string(), "Crew verification").is_none());
        assert!(parse("arbitrary output", "Crew verification").is_none());
    }
}
