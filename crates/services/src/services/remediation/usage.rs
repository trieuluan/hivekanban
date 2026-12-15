//! One row per execution. Native totals take precedence over proxy fragments.
use super::*;
use utils::log_msg::LogMsg;

#[derive(Debug, Default, Serialize, sqlx::FromRow)]
pub struct Meter {
    pub input: Option<i64>,
    pub output: Option<i64>,
    pub cache_read: Option<i64>,
    pub cache_write: Option<i64>,
    pub cost: Option<f64>,
    pub measured: i64,
    pub executions: i64,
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
            });
        }
    }
    None
}

pub async fn record_cli(pool: &SqlitePool, id: Uuid, m: Meter) -> Result<()> {
    sqlx::query("INSERT INTO remediation_usage(execution,input,output,cost,cache_read,cache_write,source)
 VALUES(?,?,?,?,?,?,'cli') ON CONFLICT(execution) DO UPDATE SET input=excluded.input,output=excluded.output,
 cost=coalesce(excluded.cost,cost),cache_read=coalesce(excluded.cache_read,cache_read),cache_write=coalesce(excluded.cache_write,cache_write),source='cli'")
 .bind(id).bind(m.input).bind(m.output).bind(m.cost).bind(m.cache_read).bind(m.cache_write).execute(pool).await?;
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
    sqlx::query("INSERT INTO remediation_usage(execution,input,output,cost,cache_read,cache_write,source)
 VALUES(?,?,?,?,?,?,'proxy') ON CONFLICT(execution) DO UPDATE SET input=coalesce(input,0)+excluded.input,
 output=coalesce(output,0)+excluded.output,cost=cost+excluded.cost,cache_read=coalesce(cache_read,0)+excluded.cache_read,
 cache_write=coalesce(cache_write,0)+excluded.cache_write WHERE source='proxy'")
 .bind(id).bind(i64::from(if u.cache_in_input {u.input_tokens.saturating_sub(u.cache_read_tokens)}else{u.input_tokens})).bind(i64::from(u.output_tokens)).bind(u.cost_usd)
 .bind(i64::from(u.cache_read_tokens)).bind(i64::from(u.cache_creation_tokens)).execute(pool).await?;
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
            input_tokens: 100,
            cache_in_input: true,
            cache_read_tokens: 40,
            ..Default::default()
        };
        proxy(&pool, id, &u).await.unwrap();
        assert_eq!(recent(&pool, id, "card").await.unwrap(), 60);
        let msg=LogMsg::Stdout(json!({"type":"result","subtype":"success","usage":{"input_tokens":13,"output_tokens":5,"cache_read_input_tokens":321},"total_cost_usd":0.5}).to_string());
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
}
