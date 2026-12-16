//! One row per execution. Native totals take precedence over proxy fragments.
use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use utils::log_msg::LogMsg;

use super::*;

#[derive(Debug, Default, Serialize, sqlx::FromRow)]
pub struct Meter {
    pub input: Option<i64>,
    pub output: Option<i64>,
    pub cache_read: Option<i64>,
    pub cache_write: Option<i64>,
    pub cost: Option<f64>,
    pub measured: i64,
    pub executions: i64,
    #[sqlx(default)]
    pub model: Option<String>,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TokenBudgetLimits {
    pub captain_tokens: u64,
    pub crew_tokens: u64,
    pub card_tokens: u64,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq)]
pub struct ScopeUsageSummary {
    pub used_tokens: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_write_tokens: i64,
    pub cache_read_tokens: i64,
    pub cost_usd: Option<f64>,
    pub executions: i64,
    pub next_release_at: Option<DateTime<Utc>>,
    pub next_release_tokens: i64,
    pub unblocks_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct IssueUsageSummary {
    pub issue_id: Uuid,
    pub simple_id: String,
    pub title: String,
    pub status_name: String,
    pub crew_used_tokens: i64,
    pub captain_single_tokens: i64,
    pub card_used_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub cost_usd: Option<f64>,
    pub executions: i64,
    pub primary_executor: Option<String>,
    pub primary_model: Option<String>,
    pub crew_next_release_at: Option<DateTime<Utc>>,
    pub crew_next_release_tokens: i64,
    pub crew_unblocks_at: Option<DateTime<Utc>>,
    pub card_next_release_at: Option<DateTime<Utc>>,
    pub card_next_release_tokens: i64,
    pub card_unblocks_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ModelUsageRow {
    pub key: String,
    pub executor: Option<String>,
    pub model: Option<String>,
    pub captain_tokens: i64,
    pub crew_tokens: i64,
    pub used_tokens: i64,
    pub cache_read_tokens: i64,
    pub cost_usd: Option<f64>,
    pub executions: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HourlyUsageBucket {
    pub hour_start: DateTime<Utc>,
    pub captain_tokens: i64,
    pub crew_tokens: i64,
    pub cache_read_tokens: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ProjectUsageSnapshot {
    pub project_id: Uuid,
    pub generated_at: DateTime<Utc>,
    pub captain_workspace_id: Option<Uuid>,
    pub limits: TokenBudgetLimits,
    pub captain: ScopeUsageSummary,
    pub crew_total: ScopeUsageSummary,
    pub project_total: ScopeUsageSummary,
    pub issues: Vec<IssueUsageSummary>,
    pub models: Vec<ModelUsageRow>,
    pub hourly: Vec<HourlyUsageBucket>,
}

fn non_empty(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn extract_cli_model(event: &Value, history: &[LogMsg]) -> Option<String> {
    if let Some(model) = non_empty(event["model"].as_str()) {
        return Some(model);
    }
    if let Some(map) = event
        .get("modelUsage")
        .or_else(|| event.get("model_usage"))
        .and_then(Value::as_object)
    {
        let best = map
            .iter()
            .filter(|(k, _)| !k.trim().is_empty())
            .max_by_key(|(_, v)| {
                let inp = v["inputTokens"]
                    .as_i64()
                    .or_else(|| v["input_tokens"].as_i64())
                    .unwrap_or(0);
                let out = v["outputTokens"]
                    .as_i64()
                    .or_else(|| v["output_tokens"].as_i64())
                    .unwrap_or(0);
                inp + out
            })
            .map(|(k, _)| k.trim().to_string());
        if best.is_some() {
            return best;
        }
    }
    for msg in history.iter().rev() {
        let LogMsg::Stdout(raw) = msg else { continue };
        if !raw.contains("\"model\"") {
            continue;
        }
        for line in raw.lines().rev() {
            let Ok(v) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if let Some(model) =
                non_empty(v["message"]["model"].as_str()).or_else(|| non_empty(v["model"].as_str()))
            {
                return Some(model);
            }
        }
    }
    None
}

pub fn cli_total(history: &[LogMsg]) -> Option<Meter> {
    for msg in history.iter().rev() {
        let LogMsg::Stdout(line) = msg else { continue };
        if !line.contains("\"usage\"") {
            continue;
        }
        for line in line.lines().rev() {
            let Ok(event) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            let usage = &event["usage"];
            let count = |key: &str| usage[key].as_i64().filter(|n| *n >= 0);
            let read = count("cache_read_input_tokens").or_else(|| count("cached_input_tokens"));
            let Some(mut input) = count("input_tokens") else {
                continue;
            };
            let Some(output) = count("output_tokens") else {
                continue;
            };
            match event["type"].as_str() {
                Some("result") if event["subtype"].is_string() => (),
                Some("turn.completed") => input = (input - read.unwrap_or(0)).max(0),
                _ => continue,
            }
            return Some(Meter {
                input: Some(input),
                output: Some(output),
                cache_read: read,
                cache_write: count("cache_creation_input_tokens"),
                cost: event["total_cost_usd"].as_f64().filter(|n| *n >= 0.),
                measured: 1,
                executions: 1,
                model: extract_cli_model(&event, history),
            });
        }
    }
    None
}

pub async fn record_cli(pool: &SqlitePool, id: Uuid, m: Meter) -> Result<()> {
    sqlx::query("INSERT INTO remediation_usage(execution,input,output,cost,cache_read,cache_write,model,source)
 VALUES(?,?,?,?,?,?,?,'cli') ON CONFLICT(execution) DO UPDATE SET input=excluded.input,output=excluded.output,
 cost=coalesce(excluded.cost,cost),cache_read=coalesce(excluded.cache_read,cache_read),cache_write=coalesce(excluded.cache_write,cache_write),model=coalesce(excluded.model,model),source='cli'")
 .bind(id).bind(m.input).bind(m.output).bind(m.cost).bind(m.cache_read).bind(m.cache_write).bind(m.model).execute(pool).await?;
    Ok(())
}

pub async fn proxy(
    pool: &SqlitePool,
    id: Uuid,
    u: &crate::services::llm_inspector::ResponseUsageSnapshot,
) -> Result<()> {
    if !u.has_usage {
        return Ok(());
    }
    let model = non_empty(u.model.as_deref());
    sqlx::query("INSERT INTO remediation_usage(execution,input,output,cost,cache_read,cache_write,model,source)
 VALUES(?,?,?,?,?,?,?,'proxy') ON CONFLICT(execution) DO UPDATE SET input=coalesce(input,0)+excluded.input,
 output=coalesce(output,0)+excluded.output,cost=cost+excluded.cost,cache_read=coalesce(cache_read,0)+excluded.cache_read,
 cache_write=coalesce(cache_write,0)+excluded.cache_write,model=coalesce(excluded.model,model) WHERE source='proxy'")
 .bind(id).bind(i64::from(if u.cache_in_input {u.input_tokens.saturating_sub(u.cache_read_tokens)}else{u.input_tokens})).bind(i64::from(u.output_tokens)).bind(u.cost_usd)
 .bind(i64::from(u.cache_read_tokens)).bind(i64::from(u.cache_creation_tokens)).bind(model).execute(pool).await?;
    Ok(())
}

// A multi-card tick is charged to the Captain only. Never duplicate its cost across cards.
pub async fn card_meter(pool: &SqlitePool, issue: Uuid, captain: bool) -> Result<Meter> {
    Ok(sqlx::query_as("SELECT sum(u.input) input,sum(u.output) output,sum(u.cache_read) cache_read,sum(u.cache_write) cache_write,
 CASE WHEN count(u.cost)=count(*) THEN sum(u.cost) END cost,count(u.input) measured,count(*) executions FROM
 (SELECT e.id AS execution FROM execution_processes e JOIN sessions s ON e.session_id=s.id JOIN issue_workspaces iw ON iw.workspace_id=s.workspace_id WHERE iw.issue_id=?1 AND NOT ?2 AND NOT EXISTS(SELECT 1 FROM captain_turns c WHERE c.execution=e.id) UNION ALL SELECT execution FROM captain_turns WHERE issue=?1 AND ?2) r
 LEFT JOIN remediation_usage u ON u.execution=r.execution").bind(issue).bind(captain).fetch_one(pool).await?)
}

// Soft limits between turns in a rolling 24h window. Cache reads do not count as new input.
pub async fn recent(pool: &SqlitePool, owner: Uuid, role: &str) -> Result<i64> {
    let sql = match role {
        "captain" => {
            "SELECT coalesce(sum(u.input+u.output+coalesce(u.cache_write,0)),0) FROM sessions s JOIN execution_processes e ON e.session_id=s.id JOIN remediation_usage u ON u.execution=e.id WHERE s.workspace_id=? AND datetime(e.started_at)>=datetime('now','-1 day')"
        }
        "crew" => {
            "SELECT coalesce(sum(u.input+u.output+coalesce(u.cache_write,0)),0) FROM issue_workspaces iw JOIN sessions s ON s.workspace_id=iw.workspace_id JOIN execution_processes e ON s.id=e.session_id JOIN remediation_usage u ON u.execution=e.id WHERE iw.issue_id=? AND NOT EXISTS(SELECT 1 FROM captain_turns c WHERE c.execution=e.id) AND datetime(e.started_at)>=datetime('now','-1 day')"
        }
        "card" => {
            "SELECT coalesce(sum(u.input+u.output+coalesce(u.cache_write,0)),0) FROM (SELECT e.id AS execution FROM execution_processes e JOIN sessions s ON e.session_id=s.id JOIN issue_workspaces iw ON iw.workspace_id=s.workspace_id WHERE iw.issue_id=?1 UNION SELECT execution FROM captain_turns WHERE issue=?1) r JOIN execution_processes e ON e.id=r.execution JOIN remediation_usage u ON u.execution=e.id WHERE datetime(e.started_at)>=datetime('now','-1 day')"
        }
        _ => anyhow::bail!("Unknown meter"),
    };
    Ok(sqlx::query_scalar(sql).bind(owner).fetch_one(pool).await?)
}

pub async fn card_limited(pool: &SqlitePool, issue: Uuid, cfg: &Settings) -> Result<bool> {
    Ok(
        (cfg.card_tokens > 0 && recent(pool, issue, "card").await? >= cfg.card_tokens as i64)
            || (cfg.crew_tokens > 0
                && recent(pool, issue, "crew").await? >= cfg.crew_tokens as i64),
    )
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct UsageExecRow {
    execution_id: Uuid,
    started_at: DateTime<Utc>,
    input: Option<i64>,
    output: Option<i64>,
    cache_read: Option<i64>,
    cache_write: Option<i64>,
    cost: Option<f64>,
    usage_model: Option<String>,
    session_executor: Option<String>,
    executor_action: Option<String>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct IssueUsageExecRow {
    issue_id: Uuid,
    simple_id: String,
    title: String,
    status_name: String,
    execution_id: Uuid,
    started_at: DateTime<Utc>,
    input: Option<i64>,
    output: Option<i64>,
    cache_read: Option<i64>,
    cache_write: Option<i64>,
    cost: Option<f64>,
    usage_model: Option<String>,
    session_executor: Option<String>,
    executor_action: Option<String>,
    is_captain_turn: bool,
}

#[derive(Debug, Clone)]
struct NormalizedExec {
    execution_id: Uuid,
    started_at: DateTime<Utc>,
    used_tokens: i64,
    input_tokens: i64,
    output_tokens: i64,
    cache_write_tokens: i64,
    cache_read_tokens: i64,
    cost: Option<f64>,
    executor: Option<String>,
    model: Option<String>,
    is_captain_turn: bool,
}

fn parse_executor_and_model(
    executor_action: Option<&str>,
    session_executor: Option<&str>,
    usage_model: Option<&str>,
) -> (Option<String>, Option<String>) {
    let mut executor_label = non_empty(session_executor);
    let mut model = non_empty(usage_model);

    if let Some(raw) = executor_action
        && let Ok(action) = serde_json::from_str::<executors::actions::ExecutorAction>(raw)
        && let Some(cfg) = action.executor_config()
    {
        let base = cfg.executor.to_string();
        executor_label = Some(match non_empty(cfg.variant.as_deref()) {
            Some(variant) if !variant.eq_ignore_ascii_case("DEFAULT") => {
                format!("{base}:{variant}")
            }
            _ => base,
        });
        if model.is_none() {
            model = non_empty(cfg.model_id.as_deref());
        }
    }

    (executor_label, model)
}

fn normalize_exec(
    execution_id: Uuid,
    started_at: DateTime<Utc>,
    input: Option<i64>,
    output: Option<i64>,
    cache_read: Option<i64>,
    cache_write: Option<i64>,
    cost: Option<f64>,
    usage_model: Option<&str>,
    session_executor: Option<&str>,
    executor_action: Option<&str>,
    is_captain_turn: bool,
) -> NormalizedExec {
    let (used_tokens, input_tokens, output_tokens, cache_write_tokens) = match (input, output) {
        (Some(inp), Some(out)) => {
            let cw = cache_write.unwrap_or(0).max(0);
            let inp = inp.max(0);
            let out = out.max(0);
            (inp + out + cw, inp, out, cw)
        }
        _ => (0, 0, 0, 0),
    };
    let (executor, model) =
        parse_executor_and_model(executor_action, session_executor, usage_model);
    NormalizedExec {
        execution_id,
        started_at,
        used_tokens,
        input_tokens,
        output_tokens,
        cache_write_tokens,
        cache_read_tokens: cache_read.unwrap_or(0).max(0),
        cost,
        executor,
        model,
        is_captain_turn,
    }
}

fn summarize_scope(events: &[&NormalizedExec], limit: u64) -> ScopeUsageSummary {
    let mut summary = ScopeUsageSummary::default();
    if events.is_empty() {
        return summary;
    }

    let mut cost_sum = 0.0_f64;
    let mut all_have_cost = true;
    let mut sorted: Vec<(DateTime<Utc>, i64)> = Vec::with_capacity(events.len());

    for ev in events {
        summary.used_tokens += ev.used_tokens;
        summary.input_tokens += ev.input_tokens;
        summary.output_tokens += ev.output_tokens;
        summary.cache_write_tokens += ev.cache_write_tokens;
        summary.cache_read_tokens += ev.cache_read_tokens;
        summary.executions += 1;
        match ev.cost {
            Some(c) => cost_sum += c,
            None => all_have_cost = false,
        }
        if ev.used_tokens > 0 {
            sorted.push((ev.started_at, ev.used_tokens));
        }
    }
    if all_have_cost {
        summary.cost_usd = Some(cost_sum);
    }

    sorted.sort_by_key(|(ts, _)| *ts);
    if let Some((oldest_ts, _)) = sorted.first().copied() {
        let day = Duration::days(1);
        summary.next_release_at = Some(oldest_ts + day);
        let window_end = oldest_ts + Duration::minutes(15);
        summary.next_release_tokens = sorted
            .iter()
            .take_while(|(ts, _)| *ts <= window_end)
            .map(|(_, tok)| *tok)
            .sum();

        if limit > 0 && summary.used_tokens >= limit as i64 {
            let mut remaining = summary.used_tokens;
            for (ts, tok) in &sorted {
                remaining -= *tok;
                if remaining < limit as i64 {
                    summary.unblocks_at = Some(*ts + day);
                    break;
                }
            }
        }
    }

    summary
}

pub async fn project_snapshot(
    pool: &SqlitePool,
    project_id: Uuid,
    captain_workspace_id: Option<Uuid>,
    cfg: &Settings,
) -> Result<ProjectUsageSnapshot> {
    let now = Utc::now();

    let captain_rows: Vec<UsageExecRow> = match captain_workspace_id {
        Some(ws_id) => {
            sqlx::query_as(
                "SELECT e.id AS execution_id, e.started_at, u.input, u.output, u.cache_read, u.cache_write, u.cost,
                        u.model AS usage_model, s.executor AS session_executor, e.executor_action
                 FROM sessions s
                 JOIN execution_processes e ON e.session_id = s.id
                 JOIN remediation_usage u ON u.execution = e.id
                 WHERE s.workspace_id = ?
                   AND datetime(e.started_at) >= datetime('now', '-1 day')",
            )
            .bind(ws_id)
            .fetch_all(pool)
            .await?
        }
        None => Vec::new(),
    };

    let issue_rows: Vec<IssueUsageExecRow> = sqlx::query_as(
        "SELECT i.id AS issue_id, i.simple_id, i.title, ps.name AS status_name,
                e.id AS execution_id, e.started_at, u.input, u.output, u.cache_read, u.cache_write, u.cost,
                u.model AS usage_model, s.executor AS session_executor, e.executor_action,
                EXISTS(SELECT 1 FROM captain_turns c WHERE c.execution = e.id) AS is_captain_turn
         FROM issues i
         JOIN project_statuses ps ON ps.id = i.status_id
         JOIN issue_workspaces iw ON iw.issue_id = i.id
         JOIN sessions s ON s.workspace_id = iw.workspace_id
         JOIN execution_processes e ON e.session_id = s.id
         JOIN remediation_usage u ON u.execution = e.id
         WHERE i.project_id = ?
           AND datetime(e.started_at) >= datetime('now', '-1 day')
         UNION ALL
         SELECT i.id AS issue_id, i.simple_id, i.title, ps.name AS status_name,
                e.id AS execution_id, e.started_at, u.input, u.output, u.cache_read, u.cache_write, u.cost,
                u.model AS usage_model, s.executor AS session_executor, e.executor_action,
                1 AS is_captain_turn
         FROM issues i
         JOIN project_statuses ps ON ps.id = i.status_id
         JOIN captain_turns c ON c.issue = i.id
         JOIN execution_processes e ON e.id = c.execution
         JOIN sessions s ON s.id = e.session_id
         JOIN remediation_usage u ON u.execution = e.id
         WHERE i.project_id = ?
           AND datetime(e.started_at) >= datetime('now', '-1 day')",
    )
    .bind(project_id)
    .bind(project_id)
    .fetch_all(pool)
    .await?;

    let captain_execs: Vec<NormalizedExec> = captain_rows
        .into_iter()
        .map(|r| {
            normalize_exec(
                r.execution_id,
                r.started_at,
                r.input,
                r.output,
                r.cache_read,
                r.cache_write,
                r.cost,
                r.usage_model.as_deref(),
                r.session_executor.as_deref(),
                r.executor_action.as_deref(),
                true,
            )
        })
        .collect();

    struct IssueAcc {
        simple_id: String,
        title: String,
        status_name: String,
        crew_by_exec: HashMap<Uuid, NormalizedExec>,
        card_by_exec: HashMap<Uuid, NormalizedExec>,
    }

    let mut issue_map: HashMap<Uuid, IssueAcc> = HashMap::new();
    let mut crew_by_exec: HashMap<Uuid, NormalizedExec> = HashMap::new();

    for r in issue_rows {
        let ev = normalize_exec(
            r.execution_id,
            r.started_at,
            r.input,
            r.output,
            r.cache_read,
            r.cache_write,
            r.cost,
            r.usage_model.as_deref(),
            r.session_executor.as_deref(),
            r.executor_action.as_deref(),
            r.is_captain_turn,
        );
        let acc = issue_map.entry(r.issue_id).or_insert_with(|| IssueAcc {
            simple_id: r.simple_id,
            title: r.title,
            status_name: r.status_name,
            crew_by_exec: HashMap::new(),
            card_by_exec: HashMap::new(),
        });
        acc.card_by_exec
            .entry(ev.execution_id)
            .or_insert_with(|| ev.clone());
        if !ev.is_captain_turn {
            acc.crew_by_exec
                .entry(ev.execution_id)
                .or_insert_with(|| ev.clone());
            crew_by_exec.entry(ev.execution_id).or_insert(ev);
        }
    }

    let captain_refs: Vec<&NormalizedExec> = captain_execs.iter().collect();
    let crew_refs: Vec<&NormalizedExec> = crew_by_exec.values().collect();

    let mut project_by_exec: HashMap<Uuid, &NormalizedExec> = HashMap::new();
    for ev in &captain_execs {
        project_by_exec.entry(ev.execution_id).or_insert(ev);
    }
    for ev in crew_by_exec.values() {
        project_by_exec.entry(ev.execution_id).or_insert(ev);
    }
    let project_refs: Vec<&NormalizedExec> = project_by_exec.values().copied().collect();

    let captain = summarize_scope(&captain_refs, cfg.captain_tokens);
    let crew_total = summarize_scope(&crew_refs, 0);
    let project_total = summarize_scope(&project_refs, 0);

    let mut issues: Vec<IssueUsageSummary> = issue_map
        .into_iter()
        .map(|(issue_id, acc)| {
            let crew_list: Vec<&NormalizedExec> = acc.crew_by_exec.values().collect();
            let card_list: Vec<&NormalizedExec> = acc.card_by_exec.values().collect();
            let crew_summary = summarize_scope(&crew_list, cfg.crew_tokens);
            let card_summary = summarize_scope(&card_list, cfg.card_tokens);

            let primary = acc
                .crew_by_exec
                .values()
                .max_by_key(|e| e.started_at)
                .or_else(|| acc.card_by_exec.values().max_by_key(|e| e.started_at));

            IssueUsageSummary {
                issue_id,
                simple_id: acc.simple_id,
                title: acc.title,
                status_name: acc.status_name,
                crew_used_tokens: crew_summary.used_tokens,
                captain_single_tokens: (card_summary.used_tokens - crew_summary.used_tokens).max(0),
                card_used_tokens: card_summary.used_tokens,
                cache_read_tokens: card_summary.cache_read_tokens,
                cache_write_tokens: card_summary.cache_write_tokens,
                cost_usd: card_summary.cost_usd,
                executions: card_summary.executions,
                primary_executor: primary.and_then(|p| p.executor.clone()),
                primary_model: primary.and_then(|p| p.model.clone()),
                crew_next_release_at: crew_summary.next_release_at,
                crew_next_release_tokens: crew_summary.next_release_tokens,
                crew_unblocks_at: crew_summary.unblocks_at,
                card_next_release_at: card_summary.next_release_at,
                card_next_release_tokens: card_summary.next_release_tokens,
                card_unblocks_at: card_summary.unblocks_at,
            }
        })
        .collect();

    issues.sort_by(|a, b| {
        b.card_used_tokens
            .cmp(&a.card_used_tokens)
            .then_with(|| b.crew_used_tokens.cmp(&a.crew_used_tokens))
            .then_with(|| a.simple_id.cmp(&b.simple_id))
    });

    // Rolling 24h hourly buckets ending at `now`.
    let window_start = now - Duration::hours(24);
    let mut hourly: Vec<HourlyUsageBucket> = (0..24)
        .map(|i| HourlyUsageBucket {
            hour_start: window_start + Duration::hours(i),
            captain_tokens: 0,
            crew_tokens: 0,
            cache_read_tokens: 0,
        })
        .collect();

    let mut seen_hourly_execs: HashSet<Uuid> = HashSet::new();
    for (is_captain, ev) in captain_execs
        .iter()
        .map(|e| (true, e))
        .chain(crew_by_exec.values().map(|e| (false, e)))
    {
        if !seen_hourly_execs.insert(ev.execution_id) {
            continue;
        }
        let elapsed_secs = (ev.started_at - window_start).num_seconds();
        let idx = (elapsed_secs / 3600).clamp(0, 23) as usize;
        if is_captain {
            hourly[idx].captain_tokens += ev.used_tokens;
        } else {
            hourly[idx].crew_tokens += ev.used_tokens;
        }
        hourly[idx].cache_read_tokens += ev.cache_read_tokens;
    }

    // Breakdown by executor + model across deduplicated project executions.
    struct ModelAcc {
        executor: Option<String>,
        model: Option<String>,
        captain_tokens: i64,
        crew_tokens: i64,
        used_tokens: i64,
        cache_read_tokens: i64,
        cost_sum: f64,
        all_have_cost: bool,
        executions: i64,
    }
    let mut model_map: BTreeMap<String, ModelAcc> = BTreeMap::new();
    let mut seen_model_execs: HashSet<Uuid> = HashSet::new();
    for (is_captain, ev) in captain_execs
        .iter()
        .map(|e| (true, e))
        .chain(crew_by_exec.values().map(|e| (false, e)))
    {
        if !seen_model_execs.insert(ev.execution_id) {
            continue;
        }
        let key = format!(
            "{}::{}",
            ev.executor.as_deref().unwrap_or(""),
            ev.model.as_deref().unwrap_or("")
        );
        let acc = model_map.entry(key).or_insert_with(|| ModelAcc {
            executor: ev.executor.clone(),
            model: ev.model.clone(),
            captain_tokens: 0,
            crew_tokens: 0,
            used_tokens: 0,
            cache_read_tokens: 0,
            cost_sum: 0.0,
            all_have_cost: true,
            executions: 0,
        });
        if is_captain {
            acc.captain_tokens += ev.used_tokens;
        } else {
            acc.crew_tokens += ev.used_tokens;
        }
        acc.used_tokens += ev.used_tokens;
        acc.cache_read_tokens += ev.cache_read_tokens;
        acc.executions += 1;
        match ev.cost {
            Some(c) => acc.cost_sum += c,
            None => acc.all_have_cost = false,
        }
    }

    let mut models: Vec<ModelUsageRow> = model_map
        .into_iter()
        .map(|(key, acc)| ModelUsageRow {
            key,
            executor: acc.executor,
            model: acc.model,
            captain_tokens: acc.captain_tokens,
            crew_tokens: acc.crew_tokens,
            used_tokens: acc.used_tokens,
            cache_read_tokens: acc.cache_read_tokens,
            cost_usd: acc.all_have_cost.then_some(acc.cost_sum),
            executions: acc.executions,
        })
        .collect();
    models.sort_by(|a, b| {
        b.used_tokens
            .cmp(&a.used_tokens)
            .then_with(|| a.key.cmp(&b.key))
    });

    Ok(ProjectUsageSnapshot {
        project_id,
        generated_at: now,
        captain_workspace_id,
        limits: TokenBudgetLimits {
            captain_tokens: cfg.captain_tokens,
            crew_tokens: cfg.crew_tokens,
            card_tokens: cfg.card_tokens,
        },
        captain,
        crew_total,
        project_total,
        issues,
        models,
        hourly,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn native_total_replaces_proxy_and_cache_is_not_double_counted() {
        let (pool, id) = super::super::tests::fixture().await;
        sqlx::query(
            "INSERT INTO execution_processes(id,session_id,status) VALUES(?1,?1,'completed')",
        )
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO captain_turns VALUES(?1,?1)")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        let u = crate::services::llm_inspector::ResponseUsageSnapshot {
            has_usage: true,
            model: Some("claude-sonnet-4-5".into()),
            input_tokens: 100,
            cache_in_input: true,
            cache_read_tokens: 40,
            ..Default::default()
        };
        proxy(&pool, id, &u).await.unwrap();
        assert_eq!(recent(&pool, id, "card").await.unwrap(), 60);
        let msg=LogMsg::Stdout(json!({"type":"result","subtype":"success","model":"claude-sonnet-4-5","usage":{"input_tokens":13,"output_tokens":5,"cache_read_input_tokens":321},"total_cost_usd":0.5}).to_string());
        record_cli(&pool, id, cli_total(&[msg]).unwrap())
            .await
            .unwrap();
        proxy(&pool, id, &u).await.unwrap();
        let m = card_meter(&pool, id, true).await.unwrap();
        assert_eq!(
            (m.input, m.output, m.cache_read, m.cost),
            (Some(13), Some(5), Some(321), Some(0.5))
        );
        assert_eq!(recent(&pool, id, "card").await.unwrap(), 18);
        assert_eq!(recent(&pool, id, "crew").await.unwrap(), 0);
        assert_eq!(recent(&pool, id, "captain").await.unwrap(), 18);
        // Ordinary Crew runs are metered even without a remediation reservation.
        sqlx::query("DELETE FROM captain_turns")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(recent(&pool, id, "crew").await.unwrap(), 18);
        assert_eq!(recent(&pool, id, "card").await.unwrap(), 18);
        let cfg = Settings {
            card_tokens: 18,
            ..Default::default()
        };
        assert!(card_limited(&pool, id, &cfg).await.unwrap());
        assert!(!card_limited(&pool, id, &Settings::default()).await.unwrap());
        sqlx::query("UPDATE execution_processes SET started_at=datetime('now','-25 hours')")
            .execute(&pool)
            .await
            .unwrap();
        assert!(!card_limited(&pool, id, &cfg).await.unwrap());
    }

    #[test]
    fn codex_includes_cached_input_and_ignores_tool_events() {
        let turn=LogMsg::Stdout(json!({"type":"turn.completed","usage":{"input_tokens":66,"output_tokens":3,"cached_input_tokens":44}}).to_string());
        let tool = LogMsg::Stdout(
            json!({"type":"item.completed","usage":{"input_tokens":99,"output_tokens":4}})
                .to_string(),
        );
        let m = cli_total(&[turn, tool]).unwrap();
        assert_eq!(
            (m.input, m.cache_read, m.output),
            (Some(22), Some(44), Some(3))
        );
    }

    #[test]
    fn cli_total_extracts_model_from_model_usage_or_assistant_history() {
        let assistant = LogMsg::Stdout(
            json!({"type":"assistant","message":{"model":"claude-opus-4-6","content":[]}})
                .to_string(),
        );
        let result = LogMsg::Stdout(
            json!({
                "type":"result",
                "subtype":"success",
                "modelUsage":{"claude-haiku-4-5":{"inputTokens":10,"outputTokens":2},"claude-opus-4-6":{"inputTokens":100,"outputTokens":40}},
                "usage":{"input_tokens":110,"output_tokens":42}
            })
            .to_string(),
        );
        let m = cli_total(&[assistant, result]).unwrap();
        assert_eq!(m.model.as_deref(), Some("claude-opus-4-6"));
    }

    #[tokio::test]
    async fn project_snapshot_matches_recent_counters_and_avoids_double_counting() {
        let (pool, id) = super::super::tests::fixture().await;

        let cap_ws = Uuid::new_v4();
        let cap_sess = Uuid::new_v4();
        sqlx::query("INSERT INTO workspaces(id,branch,kind,captain_project_id) VALUES(?,'cap','orchestrator',?)")
            .bind(cap_ws)
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO sessions(id,workspace_id,executor) VALUES(?,?,'CLAUDE_CODE')")
            .bind(cap_sess)
            .bind(cap_ws)
            .execute(&pool)
            .await
            .unwrap();

        // 1) Captain turn attributed to single issue `id`: 100 input + 20 output + 30 cache_write = 150 (cache_read 500 ignored)
        let cap_exec_single = Uuid::new_v4();
        sqlx::query("INSERT INTO execution_processes(id,session_id,status,started_at) VALUES(?,?,'completed',datetime('now','-2 hours'))")
            .bind(cap_exec_single)
            .bind(cap_sess)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO captain_turns(execution,issue) VALUES(?,?)")
            .bind(cap_exec_single)
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        record_cli(
            &pool,
            cap_exec_single,
            Meter {
                input: Some(100),
                output: Some(20),
                cache_read: Some(500),
                cache_write: Some(30),
                cost: Some(0.15),
                measured: 1,
                executions: 1,
                model: Some("claude-sonnet-4-5".into()),
            },
        )
        .await
        .unwrap();

        // 2) Multi-card Captain turn (no issue): 200 input + 50 output = 250
        let cap_exec_multi = Uuid::new_v4();
        sqlx::query("INSERT INTO execution_processes(id,session_id,status,started_at) VALUES(?,?,'completed',datetime('now','-1 hours'))")
            .bind(cap_exec_multi)
            .bind(cap_sess)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO captain_turns(execution,issue) VALUES(?,NULL)")
            .bind(cap_exec_multi)
            .execute(&pool)
            .await
            .unwrap();
        record_cli(
            &pool,
            cap_exec_multi,
            Meter {
                input: Some(200),
                output: Some(50),
                cache_read: Some(1000),
                cache_write: None,
                cost: Some(0.25),
                measured: 1,
                executions: 1,
                model: Some("claude-sonnet-4-5".into()),
            },
        )
        .await
        .unwrap();

        // 3) Crew turn on issue `id`: 70 input + 10 output = 80 (cache_read 300 ignored)
        let crew_exec = Uuid::new_v4();
        sqlx::query("UPDATE sessions SET executor='CODEX' WHERE id=?")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO execution_processes(id,session_id,status,started_at) VALUES(?,?,'completed',datetime('now','-30 minutes'))")
            .bind(crew_exec)
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        record_cli(
            &pool,
            crew_exec,
            Meter {
                input: Some(70),
                output: Some(10),
                cache_read: Some(300),
                cache_write: None,
                cost: Some(0.08),
                measured: 1,
                executions: 1,
                model: Some("gpt-5.4".into()),
            },
        )
        .await
        .unwrap();

        let cfg = Settings {
            captain_tokens: 300,
            crew_tokens: 80,
            card_tokens: 500,
        };
        let snap = project_snapshot(&pool, id, Some(cap_ws), &cfg)
            .await
            .unwrap();

        assert_eq!(
            snap.captain.used_tokens,
            recent(&pool, cap_ws, "captain").await.unwrap()
        );
        assert_eq!(snap.captain.used_tokens, 400);
        assert_eq!(
            snap.crew_total.used_tokens,
            recent(&pool, id, "crew").await.unwrap()
        );
        assert_eq!(snap.crew_total.used_tokens, 80);
        // Project total = Captain (400) + Crew (80) = 480 (no double-count of cap_exec_single).
        assert_eq!(snap.project_total.used_tokens, 480);
        assert_eq!(snap.project_total.cache_read_tokens, 1800);
        // Captain is over 300 limit; releasing the oldest 150-token turn drops remaining to 250 < 300.
        assert!(snap.captain.next_release_at.is_some());
        assert!(snap.captain.unblocks_at.is_some());
        assert_eq!(snap.captain.unblocks_at, snap.captain.next_release_at);

        assert_eq!(snap.issues.len(), 1);
        let row = &snap.issues[0];
        assert_eq!(
            row.crew_used_tokens,
            recent(&pool, id, "crew").await.unwrap()
        );
        assert_eq!(
            row.card_used_tokens,
            recent(&pool, id, "card").await.unwrap()
        );
        assert_eq!(row.captain_single_tokens, 150);
        assert_eq!(row.card_used_tokens, 230);
        assert!(row.crew_unblocks_at.is_some());
        assert!(row.card_unblocks_at.is_none());

        assert_eq!(snap.hourly.len(), 24);
        let hourly_sum: i64 = snap
            .hourly
            .iter()
            .map(|h| h.captain_tokens + h.crew_tokens)
            .sum();
        assert_eq!(hourly_sum, 480);
        assert_eq!(snap.models.len(), 2);
        assert_eq!(snap.models[0].model.as_deref(), Some("claude-sonnet-4-5"));
        assert_eq!(snap.models[0].used_tokens, 400);
        assert_eq!(snap.models[1].model.as_deref(), Some("gpt-5.4"));
        assert_eq!(snap.models[1].used_tokens, 80);
    }
}
