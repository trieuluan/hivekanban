//! Record only counters from a native preview_qa plan, never browser payloads.
use super::*;
use serde_json::Value;

pub async fn begin(pool: &SqlitePool, workspace: Uuid) -> Result<Option<Uuid>> {
    let Some((_, project)) =
        db::models::issue_workspace::IssueWorkspace::find_issue_and_project_by_workspace(
            pool, workspace,
        )
        .await?
    else {
        return Ok(None);
    };
    let config = hooks::effective(settings(pool, project).await?).await?;
    if !config.enabled || !config.browser {
        return Ok(None);
    }
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT e.id FROM execution_processes e JOIN sessions s ON e.session_id=s.id
         WHERE s.workspace_id=? AND e.run_reason='codingagent'
           AND e.status='running' AND e.dropped=0 LIMIT 2",
    )
    .bind(workspace)
    .fetch_all(pool)
    .await?;
    let [id] = ids.as_slice() else {
        return Ok(None);
    };
    let run = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO crew_browser_checks(execution_id,run_id,verdict) VALUES(?,?,'BLOCKED')",
    )
    .bind(id)
    .bind(run)
    .execute(pool)
    .await?;
    Ok(Some(run))
}

fn summarize(report: &Value) -> (&'static str, u64, u64) {
    let Some(cases) = report["cases"].as_array().filter(|v| !v.is_empty()) else {
        return ("BLOCKED", 0, 0);
    };
    let (mut console, mut network) = (0u64, 0u64);
    let mut verdict = match report["status"].as_str() {
        Some("PASS") => "PASS",
        Some("FAIL") => "FAIL",
        _ => "BLOCKED",
    };
    for case in cases {
        let (Some(c), Some(n)) = (
            case["console_errors"].as_u64(),
            case["network_errors"].as_u64(),
        ) else {
            return ("BLOCKED", console, network);
        };
        console += c;
        network += n;
        if case["assisted"] == true || !matches!(case["status"].as_str(), Some("PASS" | "FAIL")) {
            verdict = "BLOCKED"
        } else if verdict == "PASS" && (case["status"] == "FAIL" || c + n > 0) {
            verdict = "FAIL"
        }
    }
    (verdict, console, network)
}
pub async fn finish(pool: &SqlitePool, run: Uuid, report: &Value) -> Result<()> {
    let (status, console, network) = summarize(report);
    sqlx::query(
        "UPDATE crew_browser_checks SET verdict=?,console_errors=?,network_errors=? WHERE run_id=?",
    )
    .bind(status)
    .bind(console as i64)
    .bind(network as i64)
    .bind(run)
    .execute(pool)
    .await?;
    Ok(())
}
pub(super) async fn step(pool: &SqlitePool, id: Uuid) -> Result<Step> {
    let rows: Vec<(String, i64, i64)> = sqlx::query_as(
        "SELECT verdict,console_errors,network_errors FROM crew_browser_checks
         WHERE execution_id=? ORDER BY rowid",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;
    ensure!(
        !rows.is_empty(),
        "Thiếu preview_qa trong lượt Crew này. Chạy kế hoạch QA trên CDP trước khi kết thúc."
    );
    let mut state = "passed";
    let mut log = String::new();
    for (status, console, network) in rows {
        if status == "BLOCKED" {
            state = "blocked"
        } else if status != "PASS" && state == "passed" {
            state = "failed"
        }
        log.push_str(&format!(
            "{status} · Console {console} · Network {network}\n"
        ));
    }
    log.truncate(log.floor_char_boundary(8192));
    Ok(Step {
        confirmed_failure: state == "failed",
        command: "CDP · preview_qa".into(),
        state: state.into(),
        log,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn needs_complete_clean_unassisted_cases() {
        let mut r = json!({"status":"PASS","cases":[{"status":"PASS","console_errors":0,"network_errors":0}]});
        assert_eq!(summarize(&r), ("PASS", 0, 0));
        r["cases"][0]["console_errors"] = json!(1);
        assert_eq!(summarize(&r), ("FAIL", 1, 0));
        r["cases"][0]["network_errors"] = json!(2);
        assert_eq!(summarize(&r), ("FAIL", 1, 2));
        r["cases"][0]["assisted"] = json!(true);
        assert_eq!(summarize(&r).0, "BLOCKED");
        assert_eq!(
            summarize(&json!({"status":"PASS","cases":[{}]})).0,
            "BLOCKED"
        );
    }
}
