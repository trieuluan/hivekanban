//! Resolve a finished execution once. Never replay a checkout or read agent messages.
use serde_json::Value;
use sqlx::SqlitePool;
use uuid::Uuid;

use super::{CHECKS, record};

fn result(report: &Value, inherited: bool) -> Option<(&'static str, &'static str)> {
    let revision = report.get("revision")?.as_array()?;
    if revision.is_empty()
        || revision.iter().any(|v| {
            let mut parts = v.as_str().unwrap_or_default().split_whitespace();
            if parts.next().and_then(|s| Uuid::parse_str(s).ok()).is_none() {
                return true;
            }
            let hashes = parts.collect::<Vec<_>>();
            !(2..=3).contains(&hashes.len())
                || hashes.iter().any(|s| {
                    !matches!(s.len(), 40 | 64) || !s.bytes().all(|b| b.is_ascii_hexdigit())
                })
        })
    {
        return None;
    }
    let steps = report.get("checks")?.as_array()?;
    if steps.is_empty() {
        return None;
    }
    let mut failed = false;
    let mut commands = Vec::new();
    for step in steps {
        let cmd = step.get("command")?.as_str()?;
        if cmd.is_empty() {
            return None;
        }
        match step["state"].as_str()? {
            "passed" => {}
            "failed" if step["confirmedFailure"] == true => failed = true,
            _ => return None,
        }
        if inherited {
            let repo = step["repo"].as_str()?;
            if !CHECKS.contains(&cmd)
                || step["source"] != "manifest"
                || !revision
                    .iter()
                    .any(|v| v.as_str().and_then(|s| s.split_whitespace().next()) == Some(repo))
            {
                return None;
            }
            commands.push(cmd);
        } else {
            commands.push(cmd.rsplit_once(" · ").map_or(cmd, |(_, name)| name));
        }
    }
    if inherited {
        // Legacy reports have no coverage marker. Require evidence for every repository.
        if report["partial"] == true
            || (report["partial"].is_null()
                && revision.iter().any(|v| {
                    !steps.iter().any(|s| {
                        s["repo"].as_str() == v.as_str().and_then(|r| r.split_whitespace().next())
                    })
                }))
        {
            return None;
        }
    } else if report["state"] != if failed { "failed" } else { "passed" } {
        return None;
    }
    let check = CHECKS
        .iter()
        .copied()
        .find(|c| commands.iter().all(|cmd| cmd == c))
        .unwrap_or("Crew verification");
    Some((check, if failed { "fail" } else { "pass" }))
}

pub async fn observe(pool: &SqlitePool, id: Uuid) -> Result<(), sqlx::Error> {
    let row:Option<(Option<String>,Option<String>)>=sqlx::query_as(
        "SELECT v.report,o.report FROM hive_runs h
         JOIN execution_processes e ON e.id=h.execution AND e.dropped=0 AND e.status=h.status
         JOIN sessions s ON s.id=e.session_id
         JOIN issue_workspaces w ON w.workspace_id=s.workspace_id AND w.issue_id=h.issue
         JOIN issues i ON i.id=h.issue AND i.project_id=h.project
         LEFT JOIN verification_reports v ON v.execution_id=h.execution AND v.workspace_id=s.workspace_id
         LEFT JOIN hive_observations o ON o.execution=h.execution AND o.project=h.project
         WHERE h.execution=? AND (h.status='completed' OR (h.status='failed' AND v.execution_id IS NOT NULL AND CASE WHEN json_valid(v.report) THEN json_extract(v.report,'$.state')='failed' ELSE 0 END)) AND h.revision=0 AND h.verdict='unknown'
         AND h.feedback_revision IS NULL AND e.run_reason='codingagent'
         AND (o.execution IS NULL OR (
            o.version=(SELECT coalesce(x.revision,p.version) FROM hive_policy p LEFT JOIN hive_overrides x ON x.project=h.project WHERE coalesce(x.observe,p.observe)=1)
            AND NOT EXISTS(SELECT 1 FROM project_repos r LEFT JOIN hive_trust t ON t.repo=r.repo_id WHERE r.project_id=h.project AND (t.granted IS NOT 1 OR t.changed>o.recorded))
            AND EXISTS(SELECT 1 FROM project_repos WHERE project_id=h.project)
            AND NOT EXISTS(SELECT 1 FROM verification_settings WHERE project_id=h.project)))")
        .bind(id).fetch_optional(pool).await?;
    let (raw, inherited) = match row {
        Some((Some(v), None)) => (v, false),
        Some((None, Some(o))) => (o, true),
        _ => return Ok(()),
    };
    if let Ok(report) = serde_json::from_str(&raw)
        && let Some((check, verdict)) = result(&report, inherited)
    {
        record(pool, id, 0, check, verdict, "test").await?;
    }
    Ok(())
}

pub async fn backfill(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    let mut cursor = 0i64;
    loop {
        let batch:Vec<(i64,Uuid)>=sqlx::query_as("SELECT h.rowid,h.execution FROM hive_runs h JOIN hive_learning l ON l.project=h.project AND l.enabled=1
            WHERE h.rowid>? AND h.revision=0 AND h.verdict='unknown' AND h.status IN ('completed','failed')
            AND (EXISTS(SELECT 1 FROM verification_reports v WHERE v.execution_id=h.execution)
              OR EXISTS(SELECT 1 FROM hive_observations o WHERE o.execution=h.execution))
            ORDER BY h.rowid LIMIT 64").bind(cursor).fetch_all(pool).await?;
        if batch.is_empty() {
            return Ok(());
        }
        for (row, id) in batch {
            cursor = row;
            observe(pool, id).await?;
        }
        tokio::task::yield_now().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn inherited_requires_complete_unambiguous_evidence() {
        let repo = Uuid::new_v4();
        let mut r = json!({"revision":[format!("{repo} {} {}","a".repeat(40),"b".repeat(40))],
            "checks":[{"repo":repo,"source":"manifest","state":"passed","command":"npm test"}]});
        assert_eq!(result(&r, true), Some(("npm test", "pass")));
        r["checks"][0]["state"] = json!("failed");
        assert_eq!(result(&r, true), None);
        r["checks"][0]["confirmedFailure"] = json!(true);
        assert_eq!(result(&r, true), Some(("npm test", "fail")));
        r["partial"] = json!(true);
        assert_eq!(result(&r, true), None);
        r["partial"] = json!(false);
        r["checks"][0]["repo"] = json!(Uuid::new_v4());
        assert_eq!(result(&r, true), None);
        r["checks"][0]["repo"] = json!(repo);
        r["checks"][0]["state"] = json!("blocked");
        assert_eq!(result(&r, true), None);
        r["checks"][0]["state"] = json!("passed");
        r["revision"] = json!([]);
        assert_eq!(result(&r, true), None);
    }
    #[test]
    fn configured_reports_must_be_consistent() {
        let mut r = json!({"state":"passed","revision":[format!("{} {} {}",Uuid::new_v4(),"a".repeat(40),"b".repeat(40))],
            "checks":[{"state":"passed","command":"repo · cargo check"}]});
        assert_eq!(result(&r, false), Some(("cargo check", "pass")));
        for state in ["running", "failed", "blocked", "skipped"] {
            r["state"] = json!(state);
            assert_eq!(result(&r, false), None);
        }
    }
}
