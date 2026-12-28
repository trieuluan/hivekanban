//! Request ledger. Only the selected source contributes to the legacy budget projection.
use super::usage::Meter;
use crate::services::llm_inspector::ResponseUsageSnapshot;
use executors::logs::{NormalizedEntryType, utils::patch::extract_normalized_entry_from_patch};
use serde_json::Value;
use sqlx::SqlitePool;
use std::sync::LazyLock;
use utils::log_msg::LogMsg;
use uuid::Uuid;

static CATALOG: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../meter_prices.json")).expect("embedded meter prices")
});
mod evidence;
mod history;
pub mod pricing;
pub use history::recalculate;

#[derive(Default)]
pub struct Reading {
    pub auxiliary: bool,
    pub usage: Meter,
    pub provider: Option<String>,
    pub route: &'static str,
    pub prices: Option<Value>,
    pub reasoning: i64,
    pub one_hour: i64,
    pub billed: Option<f64>,
    pub partial: bool,
    pub native: Option<String>,
    pub cumulative: Option<f64>,
    pub cumulative_output: Option<i64>,
}

fn rate(v: &Value) -> Option<f64> {
    v.as_f64().filter(|x| x.is_finite() && *x >= 0.)
}
impl Reading {
    fn billing(&self) -> &'static str {
        let provider = self.provider.as_deref().unwrap_or("");
        let name = self.usage.model.as_deref().unwrap_or("");
        let custom = pricing::billing(provider, name);
        let configured = self
            .prices
            .as_ref()
            .and_then(|p| p["billing"].as_str())
            .or(custom.as_deref());
        match configured {
            Some("credits") => "credits",
            Some("local") => "local",
            Some("subscription") => "subscription",
            Some("api") => "api",
            _ if provider.starts_with("xiaomi-token-plan-") => "subscription",
            _ if self.billed.is_some() => "api",
            _ => "unknown",
        }
    }
    /// Reference USD for a single normalized request, before any subscription discount.
    pub fn estimate_usd(&self) -> Option<f64> {
        self.quote().map(|(usd, _, _)| usd)
    }
    fn quote(&self) -> Option<(f64, f64, &'static str)> {
        let u = &self.usage;
        let name = u.model.as_deref()?;
        let provider = self.provider.as_deref().unwrap_or("");
        let (base, basis) = self
            .prices
            .as_ref()
            .filter(|p| rate(&p["input"]).is_some() && rate(&p["output"]).is_some())
            .map(|v| (v.clone(), "router"))
            .or_else(|| pricing::lookup(provider, name))?;
        let input = u.input? as f64;
        let read = u.cache_read.unwrap_or(0) as f64;
        let write = u.cache_write.unwrap_or(0) as f64;
        let hour = (self.one_hour as f64).min(write);
        let output = u.output? as f64;
        let reasoning = (self.reasoning as f64).min(output);
        let long = &base["long_context"];
        let tier = rate(&long["threshold"]).is_some_and(|n| input + read + write > n);
        let price = |k: &str| {
            if tier && !long[k].is_null() {
                rate(&long[k])
            } else {
                rate(&base[k])
            }
        };
        let i = price("input")?;
        let o = price("output")?;
        let cached = price("cached").unwrap_or(i);
        let cost = input * i
            + read * cached
            + (write - hour) * price("cache_creation").unwrap_or(i)
            + hour * price("cache_creation_1h").unwrap_or(i * 2.)
            + output * o
            + reasoning * (price("reasoning").unwrap_or(o) - o);
        cost.is_finite()
            .then_some((cost / 1e6, read * (i - cached).max(0.) / 1e6, basis))
    }
}

pub fn response(u: &ResponseUsageSnapshot) -> Meter {
    let input = u.uncached_input();
    Meter {
        input: Some(input.into()),
        output: Some(u.output_tokens.into()),
        cache_read: Some(u.cache_read_tokens.into()),
        cache_write: Some(u.cache_creation_tokens.into()),
        model: u.model.clone(),
        cost: u.cost_usd,
        measured: 1,
        executions: 1,
    }
}

pub async fn save(pool: &SqlitePool, id: Uuid, request: &str, r: Reading) -> sqlx::Result<()> {
    save_batch(pool, id, "proxy", vec![(request.to_owned(), r)]).await
}

pub async fn native(pool: &SqlitePool, id: Uuid, readings: Vec<Reading>) -> sqlx::Result<()> {
    if readings.is_empty() {
        return Ok(());
    }
    let mut readings = readings;
    if readings.iter().any(|r| r.usage.model.is_none()) {
        let configured=sqlx::query_scalar::<_,Option<String>>("SELECT json_extract(executor_action,'$.typ.executor_config.model_id') FROM execution_processes WHERE id=?")
            .bind(id).fetch_optional(pool).await;
        if let Ok(Some(Some(name))) = configured
            && evidence::concrete(&name)
        {
            for r in &mut readings {
                r.usage.model.get_or_insert_with(|| name.clone());
            }
        }
    }
    save_batch(
        pool,
        id,
        "cli",
        readings
            .into_iter()
            .enumerate()
            .map(|(i, r)| (format!("cli-{i}"), r))
            .collect(),
    )
    .await
}

async fn save_batch(
    pool: &SqlitePool,
    id: Uuid,
    source: &str,
    events: Vec<(String, Reading)>,
) -> sqlx::Result<()> {
    pricing::initialize();
    LazyLock::force(&CATALOG);
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let mut changed = false;
    for (request, r) in events {
        let u = &r.usage;
        let quote = if r.partial { None } else { r.quote() };
        let mut price = u.cost.filter(|_| !r.partial).map(|v| (v, "reported"));
        if let (Some(session), Some(total), Some(output)) =
            (&r.native, r.cumulative, r.cumulative_output)
        {
            // A missing/reset baseline must not charge the entire session. Output
            // continuity also rejects gaps from turns outside this installation.
            let prev=sqlx::query_as::<_,(f64,i64)>("SELECT a.cumulative,a.cumulative_output
            FROM usage_events a JOIN execution_processes e ON a.execution=e.id
            JOIN execution_processes cur ON cur.id=? WHERE a.native_session=?
            AND e.started_at<cur.started_at AND a.cumulative IS NOT NULL AND a.cumulative_output IS NOT NULL
            ORDER BY e.started_at DESC LIMIT 1")
            .bind(id).bind(session).fetch_optional(&mut *tx).await?.unwrap_or((0.,0));
            if price.is_none()
                && total >= prev.0
                && output - prev.1 == u.output.unwrap_or(-1)
                && (output > prev.1 || total == prev.0)
            {
                price = Some((total - prev.0, "session_delta"));
            }
        }
        let (cost, basis) = price
            .or_else(|| quote.map(|(v, _, b)| (v, b)))
            .map_or((None, "unknown"), |(v, b)| (Some(v), b));
        let basis = if r.partial { "partial" } else { basis };
        let billing = r.billing();
        let added=sqlx::query("INSERT INTO usage_events(execution,request,source,route,provider,model,input,output,cache_read,cache_write,estimate,billed,basis,savings,native_session,cumulative,cumulative_output,billing,auxiliary)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(execution,request) DO NOTHING")
        .bind(id).bind(request).bind(source).bind(r.route).bind(r.provider).bind(&u.model)
        .bind(u.input).bind(u.output).bind(u.cache_read).bind(u.cache_write).bind(cost).bind(r.billed)
        .bind(basis).bind(quote.map(|(_,s,_)|s)).bind(r.native).bind(r.cumulative).bind(r.cumulative_output).bind(billing).bind(r.auxiliary)
        .execute(&mut *tx).await?.rows_affected();
        changed |= added > 0;
    }
    if changed {
        project(&mut tx, id).await?;
    }
    tx.commit().await
}

async fn project(tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>, id: Uuid) -> sqlx::Result<()> {
    // Prefer a complete proxy breakdown when it matches native counters.
    // Otherwise keep the final CLI total, including calls outside the inspector.
    sqlx::query("WITH totals AS (
            SELECT execution,source,sum(input) i,sum(output) o,
                   sum(cache_read) r,sum(cache_write) w,
                   CASE WHEN count(DISTINCT model) FILTER (WHERE auxiliary=0)>1 THEN 'multiple' ELSE max(model) FILTER (WHERE auxiliary=0) END m,
                   CASE WHEN count(estimate)=count(*) THEN sum(estimate) END amount,
                   count(billed) billed, max(basis='partial') partial
            FROM usage_events WHERE execution=? GROUP BY source
        )
        INSERT INTO remediation_usage(execution,input,output,cache_read,cache_write,model,cost,source)
        SELECT t.execution,t.i,t.o,t.r,t.w,t.m,t.amount,t.source
        FROM totals t LEFT JOIN totals c ON c.source='cli'
        WHERE true
        ORDER BY CASE
          WHEN t.source='proxy' AND NOT t.partial AND t.i=c.i AND t.o=c.o
               AND coalesce(t.r,0)=coalesce(c.r,0) AND coalesce(t.w,0)=coalesce(c.w,0)
               AND (t.billed>0 OR t.amount IS NOT NULL OR c.amount IS NULL) THEN 0
          WHEN t.source='cli' THEN 1 ELSE 2 END LIMIT 1
        ON CONFLICT(execution) DO UPDATE SET input=excluded.input,output=excluded.output,
          cache_read=excluded.cache_read,cache_write=excluded.cache_write,
          model=excluded.model,cost=excluded.cost,source=excluded.source")
          .bind(id).execute(&mut **tx).await?;
    Ok(())
}

fn count(x: &Value) -> Option<i64> {
    x.as_u64()
        .filter(|n| *n <= u32::MAX as u64)
        .map(|n| n as i64)
}
fn text(x: &Value) -> Option<String> {
    x.as_str()
        .filter(|s| !s.is_empty() && s.len() <= 256)
        .map(str::to_owned)
}

fn turn_models(v: &Value) -> Option<Vec<Reading>> {
    let map = v["model_usage_since_last_result"].as_object()?;
    if map.is_empty() {
        return None;
    }
    let mut rows = Vec::new();
    for (name, x) in map {
        let usage = Meter {
            model: text(&x["canonicalModel"]).or_else(|| Some(name.clone())),
            input: Some(count(&x["inputTokens"])?),
            output: Some(count(&x["outputTokens"])?),
            cache_read: count(&x["cacheReadInputTokens"]),
            cache_write: count(&x["cacheCreationInputTokens"]),
            cost: rate(&x["costUSD"]),
            ..Default::default()
        };
        rows.push(Reading {
            usage,
            provider: text(&x["provider"]),
            route: "unknown",
            reasoning: count(&x["thinkingTokens"]).unwrap_or(0),
            one_hour: count(&x["cacheCreationEphemeral1hInputTokens"]).unwrap_or(0),
            ..Default::default()
        });
    }
    Some(rows)
}

fn normalized(history: &[LogMsg]) -> Option<Meter> {
    history.iter().rev().find_map(|msg| {
        let LogMsg::JsonPatch(p) = msg else {
            return None;
        };
        let (_, entry) = extract_normalized_entry_from_patch(p)?;
        let NormalizedEntryType::TokenUsageInfo(u) = entry.entry_type else {
            return None;
        };
        Some(Meter {
            input: Some(u.input_tokens?.into()),
            output: Some(u.output_tokens?.into()),
            cache_read: u.cache_read_tokens.map(i64::from),
            cache_write: u.cache_creation_tokens.map(i64::from),
            model: u.model,
            ..Default::default()
        })
    })
}

// Read terminal events and request deltas only. Never add context-window snapshots.
pub fn decode(history: &[LogMsg]) -> Vec<Reading> {
    let mut evidence = evidence::Evidence::default();
    let mut codex = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut model = None;
    let mut fallback = None;
    for msg in history {
        let LogMsg::Stdout(raw) = msg else { continue };
        for line in raw.lines() {
            if ![
                "usage",
                "message.updated",
                "assistant",
                "modelID",
                "modelId",
                "\"Usage\"",
                "tokenUsage",
                "token_usage",
                "thread/started",
                "turn/started",
                "\"stats\"",
                "\"init\"",
            ]
            .iter()
            .any(|key| line.contains(key))
            {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            evidence.observe(&v);
            // Stored ACP stdout can be replayed without normalized patches.
            // Each Usage replaces the preceding snapshot for this execution.
            if let Some(u) = v.get("Usage")
                && let (Some(input), Some(output)) =
                    (count(&u["input_tokens"]), count(&u["output_tokens"]))
            {
                fallback = Some(vec![Reading {
                    usage: Meter {
                        input: Some(input),
                        output: Some(output),
                        cache_read: count(&u["cache_read_tokens"]),
                        cache_write: count(&u["cache_creation_tokens"]),
                        model: text(&u["model"]),
                        ..Default::default()
                    },
                    route: "unknown",
                    ..Default::default()
                }]);
                continue;
            }
            if v["method"] == "thread/started"
                || v["method"] == "turn/started"
                || v["type"] == "init"
                || v["event"] == "init"
                || v["event"] == "result"
            {
                model = text(&v["params"]["model"])
                    .or_else(|| text(&v["params"]["thread"]["model"]))
                    .or_else(|| text(&v["model"]))
                    .or_else(|| text(&v["init"]["model"]))
                    .or(model);
            }
            if v["type"] == "result" && v["subtype"].is_string() && v["usage"].is_object() {
                if let Some(rows) = turn_models(&v) {
                    fallback = Some(rows);
                    continue;
                }
                if let Some(mut m) = super::usage::cli_total(std::slice::from_ref(msg)) {
                    let models = v["modelUsage"].as_object();
                    let output = models.and_then(|map| {
                        map.values().try_fold(0i64, |total, x| {
                            total.checked_add(count(&x["outputTokens"])?)
                        })
                    });
                    if let Some(x) = models
                        .filter(|m| m.len() == 1)
                        .and_then(|m| m.values().next())
                    {
                        m.model = text(&x["canonicalModel"]).or(m.model);
                    }
                    fallback = Some(vec![Reading {
                        usage: Meter {
                            cost: rate(&v["usage"]["cost_usd"]),
                            ..m
                        },
                        route: "unknown",
                        native: text(&v["session_id"]),
                        cumulative: rate(&v["total_cost_usd"]),
                        cumulative_output: output,
                        ..Default::default()
                    }]);
                }
            }
            let last = &v["params"]["tokenUsage"]["last"];
            if v["method"] == "thread/tokenUsage/updated"
                && let (Some(input), Some(output), Some(total)) = (
                    count(&last["inputTokens"]),
                    count(&last["outputTokens"]),
                    count(&v["params"]["tokenUsage"]["total"]["totalTokens"]),
                )
                && seen.insert((text(&v["params"]["threadId"]), total))
            {
                let read = count(&last["cachedInputTokens"]).unwrap_or_default();
                let write = count(&last["cacheWriteInputTokens"]).unwrap_or_default();
                codex.push(Reading {
                    usage: Meter {
                        input: Some((input - read - write).max(0)),
                        output: Some(output),
                        cache_read: Some(read),
                        cache_write: Some(write),
                        model: model.clone(),
                        ..Default::default()
                    },
                    reasoning: count(&last["reasoningOutputTokens"]).unwrap_or_default(),
                    route: "unknown",
                    ..Default::default()
                });
            }
            // Stream-json final messages (Droid/Cursor). Session-wide totals
            // use the continuity check above and must never be added per turn.
            if matches!(v["type"].as_str(), Some("result" | "completion"))
                && v["usage"].is_object()
                && !v["subtype"].is_string()
            {
                let u = &v["usage"];
                if let (Some(input), Some(output)) = (
                    count(&u["input_tokens"]).or_else(|| count(&u["inputTokens"])),
                    count(&u["output_tokens"]).or_else(|| count(&u["outputTokens"])),
                ) {
                    fallback = Some(vec![Reading {
                        usage: Meter {
                            input: Some(input),
                            output: Some(output),
                            cache_read: count(&u["cache_read_input_tokens"])
                                .or_else(|| count(&u["cacheReadInputTokens"])),
                            cache_write: count(&u["cache_creation_input_tokens"])
                                .or_else(|| count(&u["cacheCreationInputTokens"])),
                            model: text(&v["model"]).or(model.clone()),
                            cost: rate(&u["cost_usd"]),
                            ..Default::default()
                        },
                        route: "unknown",
                        ..Default::default()
                    }]);
                }
            }
            let u = if v["type"] == "token_usage" {
                &v
            } else if v["event"] == "result" {
                &v["result"]["usage"]
            } else {
                &Value::Null
            };
            if let (Some(i), Some(o)) = (count(&u["input_tokens"]), count(&u["output_tokens"])) {
                fallback = Some(vec![Reading {
                    usage: Meter {
                        input: Some(i),
                        output: Some(o),
                        model: text(&u["model"]).or(model.clone()),
                        cache_read: count(&u["cache_read_tokens"]),
                        cache_write: count(&u["cache_creation_tokens"]),
                        ..Default::default()
                    },
                    route: "unknown",
                    ..Default::default()
                }]);
            }
            if v["type"] == "result"
                && let (Some(i), Some(o)) = (
                    count(&v["stats"]["input_tokens"]),
                    count(&v["stats"]["output_tokens"]),
                )
            {
                let read = count(&v["stats"]["cached"]).unwrap_or(0);
                fallback = Some(vec![Reading {
                    usage: Meter {
                        input: Some((i - read).max(0)),
                        output: Some(o),
                        cache_read: Some(read),
                        model: model.clone(),
                        ..Default::default()
                    },
                    route: "unknown",
                    ..Default::default()
                }]);
            }
        }
    }
    if !codex.is_empty() {
        return codex;
    }
    if !evidence.sdk.is_empty() {
        return evidence.sdk.into_values().collect();
    }
    if let Some(mut rows) = fallback {
        evidence.resolve(&mut rows);
        return rows;
    }
    if !evidence.amp.is_empty() {
        return evidence.amp.into_values().collect();
    }
    let mut rows: Vec<_> = super::usage::cli_total(history)
        .or_else(|| normalized(history))
        .map(|usage| Reading {
            usage,
            route: "unknown",
            ..Default::default()
        })
        .into_iter()
        .collect();
    evidence.resolve(&mut rows);
    rows
}

// Replay is restartable. Keep no prompts, file contents or credentials in the ledger.
pub async fn replay(pool: &SqlitePool) -> anyhow::Result<()> {
    let jobs = sqlx::query_as::<_, (Uuid, Uuid, Option<String>, Option<String>)>(
        "SELECT e.id,e.session_id,u.source,u.model FROM usage_replay b
         JOIN execution_processes e ON e.id=b.execution
         LEFT JOIN remediation_usage u ON u.execution=e.id WHERE b.state='pending'
         ORDER BY e.started_at,e.rowid",
    )
    .fetch_all(pool)
    .await?;
    for (id, session, source, model) in jobs {
        let path = utils::execution_logs::process_log_file_path(session, id);
        let state = if path.metadata().is_ok_and(|m| m.len() <= 64 * 1024 * 1024) {
            let mut readings = tokio::task::spawn_blocking(move || {
                let raw = std::fs::read_to_string(path).unwrap_or_default();
                let msgs = utils::execution_logs::parse_log_jsonl_lossy(id, &raw);
                decode(&msgs)
            })
            .await?;
            if readings.is_empty() {
                "no_usage"
            } else {
                if source.as_deref() == Some("proxy") {
                    // Legacy inspector rows have no request ids. Preserve their totals
                    // when logs are partial, and use a known model only on matching usage.
                    let old=sqlx::query_as::<_,(i64,i64,i64,i64)>("SELECT input,output,coalesce(cache_read,0),coalesce(cache_write,0) FROM remediation_usage WHERE execution=?")
                        .bind(id).fetch_optional(pool).await?;
                    let totals = readings.iter().fold((0, 0, 0, 0), |(i, o, c, w), r| {
                        (
                            i + r.usage.input.unwrap_or(0),
                            o + r.usage.output.unwrap_or(0),
                            c + r.usage.cache_read.unwrap_or(0),
                            w + r.usage.cache_write.unwrap_or(0),
                        )
                    });
                    if old != Some(totals) {
                        readings.clear();
                    } else {
                        for r in &mut readings {
                            if r.usage.model.is_none() {
                                r.usage.model = model.clone()
                            }
                        }
                    }
                }
                if readings.is_empty() {
                    "legacy"
                } else {
                    native(pool, id, readings).await?;
                    "replayed"
                }
            }
        } else {
            "unavailable"
        };
        // Pre-ledger proxy totals lack request boundaries. Only apply a flat,
        // exact model rate and keep the historical attribution visible.
        if source.as_deref() == Some("proxy")
            && state != "replayed"
            && let Some(name) = model.as_deref()
            && CATALOG["models"][name].is_object()
            && CATALOG["models"][name]["long_context"].is_null()
            && let Some(usage) = sqlx::query_as::<_, Meter>(
                "SELECT input,output,cache_read,cache_write,model,NULL cost,1 measured,1 executions
                 FROM remediation_usage WHERE execution=? AND source='proxy'",
            )
            .bind(id)
            .fetch_optional(pool)
            .await?
        {
            let historical = Reading {
                usage,
                route: "unknown",
                ..Default::default()
            };
            if let Some((amount, _, "catalog")) = historical.quote() {
                sqlx::query("UPDATE remediation_usage SET cost=? WHERE execution=? AND cost IS NULL AND source='proxy'")
                    .bind(amount).bind(id).execute(pool).await?;
            }
        }
        sqlx::query("UPDATE usage_replay SET state=? WHERE execution=?")
            .bind(state)
            .bind(id)
            .execute(pool)
            .await?;
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn stdout(v: Value) -> LogMsg {
        LogMsg::Stdout(v.to_string())
    }
    #[test]
    fn acp_replay_counts_only_last_complete_snapshot() {
        let snapshot = |read| {
            stdout(json!({"Usage":{"input_tokens":15,"output_tokens":5,
            "cache_read_tokens":read,"cache_creation_tokens":1,"model":"agy"}}))
        };
        let rows = decode(&[
            snapshot(3),
            snapshot(10),
            snapshot(10),
            stdout(json!({"Usage":{"total_tokens":31}})),
        ]);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].usage.input, Some(15));
        assert_eq!(rows[0].usage.cache_read, Some(10));
        assert_eq!(rows[0].usage.cache_write, Some(1));
    }

    #[test]
    fn native_shapes() {
        let result = stdout(
            json!({"type":"result","subtype":"success","total_cost_usd":301,"usage":{},
            "model_usage_since_last_result":{"planner":{"inputTokens":2,"outputTokens":7,"canonicalModel":"resolved","costUSD":0.4},"other":{"inputTokens":3,"outputTokens":1,"costUSD":0.2}}}),
        );
        let rows = decode(&[result]);
        assert_eq!(rows.len(), 2);
        assert!(
            rows.iter()
                .any(|r| r.usage.model.as_deref() == Some("resolved") && r.usage.cost == Some(0.4))
        );
        let c = stdout(
            json!({"method":"thread/tokenUsage/updated","params":{"tokenUsage":{"total":{"totalTokens":201},"last":{"inputTokens":15,"cachedInputTokens":8,"outputTokens":6}}}}),
        );
        let rows = decode(&[c.clone(), c]);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].usage.input, Some(7));
        for v in [
            json!({"type":"token_usage","input_tokens":12,"output_tokens":1}),
            json!({"event":"result","result":{"usage":{"input_tokens":12,"output_tokens":3}}}),
            json!({"type":"result","stats":{"input_tokens":16,"cached":4,"output_tokens":5}}),
        ] {
            assert_eq!(decode(&[stdout(v)])[0].usage.input, Some(12));
        }
        assert!(decode(&[stdout(json!({"type":"tool","usage":{"input_tokens":123}}))]).is_empty());
    }
    #[test]
    fn prices_and_cache() {
        let mut r = Reading {
            usage: Meter {
                model: Some("unknown-x".into()),
                input: Some(30),
                cache_read: Some(70),
                output: Some(10),
                ..Default::default()
            },
            reasoning: 3,
            ..Default::default()
        };
        assert!(r.quote().is_none());
        r.prices = Some(
            json!({"input":3,"output":4,"cached":0,"reasoning":8,"long_context":{"threshold":99,"input":2}}),
        );
        assert_eq!(r.quote().unwrap().0, 112e-6);
    }
    #[test]
    fn inspector_formats() {
        for (v, expected) in [
            (
                json!({"response":{"usageMetadata":{"promptTokenCount":12,"cachedContentTokenCount":7,"candidatesTokenCount":4,"thoughtsTokenCount":2}}}),
                (5, 6, 7),
            ),
            (
                json!({"done":true,"prompt_eval_count":15,"prompt_eval_cached_count":10,"eval_count":2}),
                (5, 2, 10),
            ),
            (
                json!({"usage":{"input_tokens":5,"cache_read_input_tokens":8,"output_tokens":3}}),
                (5, 3, 8),
            ),
            (
                json!({"usage":{"prompt_tokens":13,"prompt_tokens_details":{"cached_tokens":8},"completion_tokens":3}}),
                (5, 3, 8),
            ),
        ] {
            let mut extractor = crate::services::llm_inspector::SseUsageExtractor::default();
            extractor.push_bytes(v.to_string().as_bytes());
            extractor.finish();
            assert!(extractor.snapshot.input_seen && extractor.snapshot.output_seen);
            let m = response(&extractor.snapshot);
            assert_eq!(
                (m.input.unwrap(), m.output.unwrap(), m.cache_read.unwrap()),
                expected
            );
        }
    }

    #[tokio::test]
    async fn cumulative_requires_continuity_and_handles_reset() {
        let (pool, session) = super::super::tests::fixture().await;
        for (index, (total, output, expected)) in [
            (5., 100, None),
            (5.25, 105, Some(0.25)),
            (8., 180, None),
            (1., 5, None),
            (1.5, 10, Some(0.5)),
        ]
        .into_iter()
        .enumerate()
        {
            let id = Uuid::new_v4();
            sqlx::query("INSERT INTO execution_processes(id,session_id,status,started_at) VALUES(?,?,'completed',datetime('now',?))")
                .bind(id).bind(session).bind(format!("+{index} seconds")).execute(&pool).await.unwrap();
            native(
                &pool,
                id,
                vec![Reading {
                    native: Some("native".into()),
                    route: "unknown",
                    cumulative: Some(total),
                    cumulative_output: Some(output),
                    usage: Meter {
                        input: Some(2),
                        output: Some(5),
                        ..Default::default()
                    },
                    ..Default::default()
                }],
            )
            .await
            .unwrap();
            let cost = sqlx::query_scalar::<_, Option<f64>>(
                "SELECT cost FROM remediation_usage WHERE execution=?",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(cost, expected);
        }
    }

    #[tokio::test]
    async fn idempotent_and_source_exclusive() {
        let (pool, id) = super::super::tests::fixture().await;
        sqlx::query(
            "INSERT INTO execution_processes(id,session_id,status) VALUES(?1,?1,'completed')",
        )
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
        let row = |n| Reading {
            route: "router",
            usage: Meter {
                input: Some(n),
                output: Some(1),
                cache_read: Some(0),
                cache_write: Some(0),
                model: Some(format!("m{n}")),
                cost: Some(0.25),
                ..Default::default()
            },
            ..Default::default()
        };
        for key in ["a", "a", "b"] {
            save(&pool, id, key, row(if key == "a" { 5 } else { 8 }))
                .await
                .unwrap()
        }
        let mut cli = row(13);
        cli.usage.output = Some(2);
        native(&pool, id, vec![cli]).await.unwrap();
        let actual = sqlx::query_as::<_, (i64, f64, String, String)>(
            "SELECT input,cost,model,source FROM remediation_usage WHERE execution=?",
        )
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(actual, (13, 0.5, "multiple".into(), "proxy".into()));
    }
    #[tokio::test]
    #[ignore = "requires a read-only fixture"]
    async fn replay_copy() {
        let path = std::env::var("METER_FIXTURE").unwrap();
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query("ATTACH DATABASE ? AS sample")
            .bind(format!("file:{path}?mode=ro"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("CREATE TEMP TABLE cutoff AS SELECT coalesce(unixepoch(?),max(unixepoch(started_at))) AS stamp FROM sample.execution_processes").bind(std::env::var("METER_END").ok()).execute(&pool).await.unwrap();
        sqlx::raw_sql("CREATE TABLE execution_processes(id BLOB PRIMARY KEY,session_id,started_at,run_reason,status);
            INSERT INTO execution_processes SELECT id,session_id,started_at,run_reason,status FROM sample.execution_processes WHERE run_reason='codingagent' AND NOT dropped AND unixepoch(started_at) BETWEEN (SELECT stamp FROM cutoff)-86399 AND (SELECT stamp FROM cutoff);
            CREATE TABLE remediation_usage(execution BLOB PRIMARY KEY, input,output,cache_read,cache_write,cost,model,source);
            INSERT INTO remediation_usage SELECT execution,input,output,cache_read,cache_write,cost,model,source FROM sample.remediation_usage WHERE execution IN (SELECT id FROM main.execution_processes);
            DETACH DATABASE sample;").execute(&pool).await.unwrap();
        sqlx::raw_sql(include_str!(
            "../../../../db/migrations/20261217000001_usage_ledger.sql"
        ))
        .execute(&pool)
        .await
        .unwrap();
        sqlx::raw_sql(include_str!(
            "../../../../db/migrations/20261228000005_auxiliary_usage.sql"
        ))
        .execute(&pool)
        .await
        .unwrap();
        replay(&pool).await.unwrap();
        replay(&pool).await.unwrap();
        let rows=sqlx::query_as::<_,(String,i64,i64,Option<f64>,Option<f64>)>("SELECT state,count(*),count(u.cost),sum(original_cost),sum(u.cost) FROM usage_replay r LEFT JOIN remediation_usage u USING(execution) GROUP BY state").fetch_all(&pool).await.unwrap();
        eprintln!("replay: {rows:?}");
        let stats=sqlx::query_as::<_,(i64,f64,f64)>("SELECT count(*),sum(original_cost),sum(u.cost) FROM usage_replay r JOIN remediation_usage u USING(execution) WHERE original_cost IS NOT NULL").fetch_one(&pool).await.unwrap();
        eprintln!("original CLI: {stats:?}");
        if let Ok(expected) = std::env::var("METER_EXPECTED") {
            assert!((stats.2 - expected.parse::<f64>().unwrap()).abs() < 1e-6)
        }
    }
}
