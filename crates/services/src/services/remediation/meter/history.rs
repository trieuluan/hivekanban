//! Reprice the selected source only. Log I/O happens outside SQLite write locks.
use super::*;
use sqlx::Row;

static RUN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
async fn log_readings(id: Uuid, session: Uuid, stored: Option<Meter>) -> Vec<Reading> {
    tokio::task::spawn_blocking(move || {
        let path = utils::execution_logs::process_log_file_path(session, id);
        if !path.metadata().is_ok_and(|m| m.len() <= 64 * 1024 * 1024) {
            return vec![];
        }
        let Ok(raw) = std::fs::read_to_string(path) else {
            return vec![];
        };
        let msgs = utils::execution_logs::parse_log_jsonl_lossy(id, &raw);
        let rows = decode(&msgs);
        // Older captures can lack the normalized terminal patch that supplied
        // the stored counters. Recover only a unique assistant model, never add
        // message usage on top of those counters.
        if rows.is_empty()
            && let Some(usage) = stored
        {
            let mut evidence = evidence::Evidence::default();
            for msg in msgs {
                if let LogMsg::Stdout(raw) = msg
                    && raw.contains("assistant")
                {
                    for line in raw.lines() {
                        if let Ok(v) = serde_json::from_str(line) {
                            evidence.observe(&v);
                        }
                    }
                }
            }
            let mut fallback = vec![Reading {
                usage,
                ..Default::default()
            }];
            evidence.resolve(&mut fallback);
            return fallback;
        }
        rows
    })
    .await
    .unwrap_or_default()
}

#[derive(sqlx::FromRow)]
struct Stored {
    request: String,
    model: Option<String>,
    provider: Option<String>,
    input: i64,
    output: i64,
    cache_read: i64,
    cache_write: i64,
    basis: String,
    estimate: Option<f64>,
    billing: String,
}
impl Stored {
    fn matches(&self, r: &Reading) -> bool {
        let u = &r.usage;
        u.input == Some(self.input)
            && u.output == Some(self.output)
            && u.cache_read.unwrap_or_default() == self.cache_read
            && u.cache_write.unwrap_or_default() == self.cache_write
    }
    fn reading(&self) -> Reading {
        Reading {
            usage: Meter {
                model: self.model.clone(),
                input: Some(self.input),
                output: Some(self.output),
                cache_read: Some(self.cache_read),
                cache_write: Some(self.cache_write),
                ..Default::default()
            },
            provider: self.provider.clone(),
            ..Default::default()
        }
    }
}

// Old OpenCode/MiMo logs projected just one context snapshot. Replace it
// atomically only if it can be identified in this execution's SDK messages.
async fn restore_sdk(
    pool: &SqlitePool,
    id: Uuid,
    old: &Stored,
    rows: &[Reading],
) -> sqlx::Result<bool> {
    if old.request != "cli-0"
        || old.model.is_some()
        || old.estimate.is_some()
        || !rows
            .iter()
            .all(|r| r.provider.is_some() && r.usage.model.is_some())
        || !rows.iter().any(|r| {
            old.matches(r)
                || (r.usage.output == Some(old.output + r.reasoning)
                    && r.usage.input == Some(old.input)
                    && r.usage.cache_read.unwrap_or_default() == old.cache_read
                    && r.usage.cache_write.unwrap_or_default() == old.cache_write)
        })
    {
        return Ok(false);
    }
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let deleted=sqlx::query("DELETE FROM usage_events WHERE execution=? AND request='cli-0' AND source='cli' AND model IS NULL AND basis='unknown' AND estimate IS NULL AND billed IS NULL AND native_session IS NULL AND (SELECT count(*) FROM usage_events WHERE execution=?)=1 AND EXISTS(SELECT 1 FROM remediation_usage WHERE execution=? AND source='cli' AND cost IS NULL)")
        .bind(id).bind(id).bind(id).execute(&mut *tx).await?;
    if deleted.rows_affected() == 0 {
        return Ok(false);
    }
    for (i, r) in rows.iter().enumerate() {
        let quote = r.quote();
        let u = &r.usage;
        let (cost, basis) = if let Some(cost) = u.cost {
            (Some(cost), "reported")
        } else {
            (quote.map(|q| q.0), quote.map_or("unknown", |q| q.2))
        };
        sqlx::query("INSERT INTO usage_events(execution,request,source,route,provider,model,input,output,cache_read,cache_write,estimate,basis,savings,billing)
            VALUES(?,?,'cli','unknown',?,?,?,?,?,?,?,?,?,?)")
            .bind(id).bind(format!("cli-{i}")).bind(&r.provider).bind(&u.model).bind(u.input).bind(u.output).bind(u.cache_read).bind(u.cache_write).bind(cost).bind(basis).bind(quote.map(|q|q.1)).bind(r.billing()).execute(&mut *tx).await?;
    }
    project(&mut tx, id).await?;
    tx.commit().await?;
    Ok(true)
}

/// Automatic refresh fills gaps. Explicit recalculation can also update
/// reference prices, never reported amounts, session deltas or router quotes.
pub async fn recalculate(pool: &SqlitePool, refresh: bool) -> sqlx::Result<usize> {
    let _guard = RUN.lock().await;
    let jobs=sqlx::query("SELECT DISTINCT e.id,e.session_id,s.executor,r.source,json_extract(e.executor_action,'$.typ.executor_config.model_id') configured
        FROM remediation_usage r JOIN execution_processes e ON e.id=r.execution JOIN sessions s ON s.id=e.session_id
        JOIN usage_events u ON u.execution=r.execution AND u.source=r.source
        WHERE e.status!='running' AND e.dropped=0 AND (u.basis='unknown' OR (? AND u.basis IN ('synced','catalog','override')))
        AND u.input IS NOT NULL AND u.output IS NOT NULL")
        .bind(refresh).fetch_all(pool).await?;
    let mut changed = fill_legacy(pool).await?;
    for job in jobs {
        let id: Uuid = job.try_get("id")?;
        let source: String = job.try_get("source")?;
        let executor: Option<String> = job.try_get("executor")?;
        let configured: Option<String> = job.try_get("configured")?;
        let events=sqlx::query_as::<_,Stored>("SELECT request,model,provider,input,output,coalesce(cache_read,0) cache_read,coalesce(cache_write,0) cache_write,basis,estimate,billing FROM usage_events WHERE execution=? AND source=? AND input IS NOT NULL AND output IS NOT NULL ORDER BY cast(substr(request,5) AS integer)")
            .bind(id).bind(&source).fetch_all(pool).await?;
        let native = source == "cli";
        let mut recovered = Vec::new();
        if native
            && events.iter().any(|e| {
                e.basis == "unknown" && e.model.as_deref().is_none_or(|m| !evidence::concrete(m))
            })
        {
            let stored = if events.len() == 1 && executor.as_deref() == Some("CLAUDE_CODE") {
                Some(events[0].reading().usage)
            } else {
                None
            };
            recovered = log_readings(id, job.try_get("session_id")?, stored).await;
            if matches!(
                executor.as_deref(),
                Some("MIMO_CODE" | "OPENCODE" | "OPENCODE_HEADED")
            ) && let [old] = events.as_slice()
                && old.model.is_none()
                && !recovered.is_empty()
            {
                // A different snapshot cannot safely stand in for a full SDK turn.
                if restore_sdk(pool, id, old, &recovered).await? {
                    changed += 1;
                }
                continue;
            }
        }
        let mut updates = Vec::new();
        for (i, e) in events.iter().enumerate() {
            if e.basis != "unknown"
                && !(refresh && matches!(e.basis.as_str(), "override" | "catalog" | "synced"))
            {
                continue;
            }
            let mut r = e.reading();
            if native && e.model.as_deref().is_none_or(|m| !evidence::concrete(m)) {
                if recovered.len() == events.len()
                    && e.matches(&recovered[i])
                    && let Some(name) = recovered[i]
                        .usage
                        .model
                        .as_ref()
                        .filter(|m| evidence::concrete(m))
                {
                    r.usage.model = Some(name.clone());
                } else if e.model.is_none()
                    && let Some(name) = configured.as_ref().filter(|m| evidence::concrete(m))
                {
                    r.usage.model = Some(name.clone());
                }
            }
            let quote = r.quote();
            let (cost, savings, basis) = match quote {
                Some((c, s, b)) => (Some(c), Some(s), b),
                None if (refresh && e.basis == "override")
                    || (r.usage.model != e.model && e.estimate.is_none()) =>
                {
                    (None, None, "unknown")
                }
                _ => continue,
            };
            let billing = r.billing();
            if e.estimate == cost
                && e.basis == basis
                && (billing == "unknown" || e.billing == billing)
                && e.model == r.usage.model
            {
                continue;
            }
            updates.push((e, r.usage.model, cost, savings, basis, billing));
        }
        if updates.is_empty() {
            continue;
        }
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
        for (e, model, cost, savings, basis, billing) in updates {
            sqlx::query("UPDATE usage_events SET model=?,estimate=?,savings=?,basis=?,billing=coalesce(nullif(?,'unknown'),billing) WHERE execution=? AND source=? AND request=? AND basis=? AND estimate IS ?")
                .bind(model).bind(cost).bind(savings).bind(basis).bind(billing).bind(id).bind(&source).bind(&e.request).bind(&e.basis).bind(e.estimate).execute(&mut *tx).await?;
        }
        // Keep the original source and token budget for ordinary price repairs.
        sqlx::query("UPDATE remediation_usage SET (cost,model)=(SELECT CASE WHEN count(estimate)=count(*) THEN sum(estimate) END,CASE WHEN count(DISTINCT model) FILTER (WHERE auxiliary=0)>1 THEN 'multiple' ELSE max(model) FILTER (WHERE auxiliary=0) END FROM usage_events WHERE execution=? AND source=?) WHERE execution=? AND source=?")
            .bind(id).bind(&source).bind(id).bind(&source).execute(&mut *tx).await?;
        tx.commit().await?;
        changed += 1;
    }
    Ok(changed)
}

// Pre-ledger totals have no request boundaries. Only flat prices are safe,
// and an existing historical total has no provenance allowing replacement.
async fn fill_legacy(pool: &SqlitePool) -> sqlx::Result<usize> {
    let rows = sqlx::query_as::<_, (Uuid, String, i64, i64, Option<i64>, Option<i64>)>(
        "SELECT r.execution,r.model,r.input,r.output,r.cache_read,r.cache_write
         FROM remediation_usage r JOIN execution_processes e ON e.id=r.execution
         WHERE r.cost IS NULL AND r.model IS NOT NULL AND r.input IS NOT NULL
         AND r.output IS NOT NULL AND e.status!='running' AND NOT e.dropped
         AND NOT EXISTS(SELECT 1 FROM usage_events u WHERE u.execution=r.execution)",
    )
    .fetch_all(pool)
    .await?;
    let mut changed = 0;
    for (id, name, input, output, cache_read, cache_write) in rows {
        if !evidence::concrete(&name) {
            continue;
        }
        let Some((prices, _)) = pricing::lookup("", &name) else {
            continue;
        };
        if !prices["long_context"].is_null() {
            continue;
        }
        let r = Reading {
            prices: Some(prices),
            usage: Meter {
                model: Some(name),
                input: Some(input),
                output: Some(output),
                cache_read,
                cache_write,
                ..Default::default()
            },
            ..Default::default()
        };
        if let Some((amount, _, _)) = r.quote() {
            changed+=sqlx::query("UPDATE remediation_usage SET cost=? WHERE execution=? AND cost IS NULL AND NOT EXISTS(SELECT 1 FROM usage_events WHERE execution=?)")
                .bind(amount).bind(id).bind(id).execute(pool).await?.rows_affected() as usize;
        }
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn history_respects_selected_source_and_repeated_refresh() -> sqlx::Result<()> {
        let (pool, session) = super::super::super::tests::fixture().await;
        for kind in ["legacy", "reported", "missing", "running", "ambiguous"] {
            let id = Uuid::new_v4();
            let status = if kind == "running" {
                "running"
            } else {
                "completed"
            };
            sqlx::query("INSERT INTO execution_processes(id,session_id,status) VALUES(?,?,?)")
                .bind(id)
                .bind(session)
                .bind(status)
                .execute(&pool)
                .await?;
            let model = if kind == "ambiguous" {
                "planner"
            } else {
                "claude-opus-4-6"
            };
            let reported = if kind == "reported" {
                Some(1.234)
            } else {
                None
            };
            sqlx::query("INSERT INTO remediation_usage(execution,source,model,input,output,cost) VALUES(?,'cli',?,100,10,?)")
                .bind(id).bind(model).bind(reported).execute(&pool).await?;
            if kind != "legacy" {
                sqlx::query("INSERT INTO usage_events(execution,request,source,route,billing,model,input,output,basis,estimate) VALUES(?1,'cli-0','cli','unknown','unknown',?2,100,10,?3,?4),(?1,'proxy-1','proxy','proxy','api',?2,1,1,'router',99)")
                    .bind(id).bind(model).bind(if reported.is_some(){"reported"}else{"unknown"}).bind(reported).execute(&pool).await?;
            }
        }
        assert_eq!(recalculate(&pool, false).await?, 2);
        assert_eq!(recalculate(&pool, true).await?, 0);
        let rows = sqlx::query_as::<_, (i64, i64, f64)>(
            "SELECT count(*),count(cost),max(cost) FROM remediation_usage WHERE source='cli'",
        )
        .fetch_one(&pool)
        .await?;
        assert_eq!(rows, (5, 3, 1.234));
        Ok(())
    }
}
