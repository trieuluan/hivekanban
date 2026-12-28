use sqlx::SqlitePool;
use uuid::Uuid;

pub async fn active_skills(
    pool: &SqlitePool,
    project: Uuid,
) -> Result<Vec<(String, String, String, String)>, sqlx::Error> {
    sqlx::query_as("SELECT kind,target,base,content FROM hive_changes WHERE project=? AND state='active' AND kind IN ('skill','overlay') ORDER BY created").bind(project).fetch_all(pool).await
}

pub async fn expose(
    pool: &SqlitePool,
    execution: Uuid,
    project: Uuid,
    target: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT OR IGNORE INTO hive_auto_exposure(execution,change_id,activation)
                                SELECT ?,c.id,d.activation FROM hive_changes c JOIN hive_auto_decisions d ON d.change_id=c.id
                                JOIN hive_auto a ON a.project=c.project WHERE c.project=? AND c.target=? AND c.state='active'
                                AND d.activation=(SELECT MAX(seq) FROM hive_history WHERE change_id=c.id)")
                                .bind(execution).bind(project).bind(target).execute(pool).await?;
    Ok(())
}

pub const CHECKS: [&str; 8] = [
    "cargo check",
    "pnpm check",
    "python3 -m pytest -q",
    "Crew verification",
    "cargo test",
    "pnpm run check",
    "npm test",
    "pytest",
];

/// Read only structured results produced by the verification runner. Skip
/// interrupted, blocked or ambiguous reports. Never learn from tool output.
pub async fn observe(pool: &SqlitePool, id: Uuid) -> Result<(), sqlx::Error> {
    let report:Option<String>=sqlx::query_scalar("SELECT v.report FROM verification_reports v JOIN hive_runs h ON h.execution=v.execution_id WHERE h.execution=? AND h.revision=0")
 .bind(id).fetch_optional(pool).await?;
    let Some(report) = report else { return Ok(()) };
    let Ok(r) = serde_json::from_str::<serde_json::Value>(&report) else {
        return Ok(());
    };
    let verdict = match r["state"].as_str() {
        Some("passed") => "pass",
        Some("failed") => "fail",
        _ => return Ok(()),
    };
    let Some(steps) = r["checks"].as_array().filter(|items| !items.is_empty()) else {
        return Ok(());
    };
    let check = CHECKS[..3]
        .iter()
        .copied()
        .find(|cmd| {
            steps.iter().all(|step| {
                step["command"]
                    .as_str()
                    .and_then(|v| v.rsplit_once(" · "))
                    .is_some_and(|(_, name)| name == *cmd)
            })
        })
        .unwrap_or("Crew verification");
    record(pool, id, 0, check, verdict, "test").await?;
    Ok(())
}

/// Only propose an overlay when exactly one enabled Crew skill matches.
/// Ambiguous matches are left for manual selection in HiveMind.
fn proposal_target(
    dir: &std::path::Path,
    project: Uuid,
    check: &str,
) -> Option<(&'static str, String, String)> {
    use executors::plugins;
    let catalog = plugins::read_plugins(dir).ok()?;
    let board = project.to_string();
    let family = if check.contains("pytest") {
        "pytest"
    } else {
        check.split_whitespace().next()?
    };
    let mut found = None;
    for plugin in catalog.iter().filter(|p| p.enabled) {
        for skill in &plugin.skills {
            if !skill.enabled
                || !skill.roles.iter().any(|r| r == "crew")
                || !(skill.boards.is_empty() || skill.boards.contains(&board))
                || !skill
                    .name
                    .split(['-', '_', '.'])
                    .any(|word| word.eq_ignore_ascii_case(family))
            {
                continue;
            }
            if found.is_some() {
                return None;
            }
            found = Some((
                "overlay",
                format!("{}/{}", plugin.name, skill.name),
                plugins::overlay_base(dir, plugin, skill).ok()?,
            ));
        }
    }
    found.or_else(|| {
        Some((
            "skill",
            format!("learned-{}-review", check.to_lowercase().replace(' ', "-")),
            String::new(),
        ))
    })
}

pub fn guidance(check: &str) -> String {
    format!(
        "When diagnosing {check} failures, compare the first failed check with the current change. Distinguish setup problems from regressions. Report the exact check and whether the fix was verified."
    )
}

pub async fn record(
    pool: &SqlitePool,
    id: Uuid,
    revision: i64,
    check: &str,
    verdict: &str,
    evidence: &str,
) -> Result<bool, sqlx::Error> {
    if !CHECKS.contains(&check) || !matches!(verdict, "pass" | "fail" | "unknown") {
        return Ok(false);
    }
    let proposal = if verdict == "fail" {
        let project: Option<Uuid> = sqlx::query_scalar(
            "SELECT h.project FROM hive_runs h JOIN hive_learning l ON h.project=l.project
             WHERE h.execution=? AND h.revision=? AND l.enabled=1",
        )
        .bind(id)
        .bind(revision)
        .fetch_optional(pool)
        .await?;
        let Some(project) = project else {
            return Ok(false);
        };
        let label = check.to_owned();
        tokio::task::spawn_blocking(move || {
            proposal_target(&utils::assets::asset_dir(), project, &label)
        })
        .await
        .ok()
        .flatten()
    } else {
        None
    };
    let mut tx = pool.begin().await?;
    let Some(project):Option<Uuid>=sqlx::query_scalar(
 "UPDATE hive_runs SET verdict=?, check_kind=?, evidence=?, revision=revision+1
 WHERE execution=? AND revision=? AND project IN (SELECT project FROM hive_learning WHERE enabled=1) RETURNING project")
 .bind(verdict).bind(check).bind(evidence).bind(id).bind(revision).fetch_optional(&mut *tx).await? else{return Ok(false)};
    let slug = check.to_lowercase().replace(' ', "-");
    let memory = Uuid::new_v4();
    let inserted=sqlx::query(
 "INSERT OR IGNORE INTO project_memories(id,project_id,slug,category,content,rationale,source)
 SELECT ?,project,?,'fact',?,'HiveMind · independent card results','distilled' FROM hive_verified
 WHERE project=? AND check_kind=? AND NOT EXISTS(SELECT 1 FROM hive_notes WHERE project=? AND check_kind=?)")
 .bind(memory).bind(format!("hivemind-{slug}"))
 .bind(format!("At least two independent cards in this project passed {check}. This is historical evidence only."))
 .bind(project).bind(check).bind(project).bind(check).execute(&mut *tx).await?;
    if inserted.rows_affected() == 1 {
        sqlx::query("INSERT INTO hive_notes VALUES(?,?,?)")
            .bind(project)
            .bind(check)
            .bind(memory)
            .execute(&mut *tx)
            .await?;
    }
    if let Some((kind, target, base)) = proposal {
        sqlx::query("INSERT INTO hive_changes(id,project,kind,target,base,content,basis)
 SELECT ?,?,?,?,?,?,? WHERE (SELECT count(DISTINCT issue) FROM hive_runs WHERE project=? AND check_kind=? AND verdict='fail')>=2
 AND NOT EXISTS(SELECT 1 FROM hive_changes WHERE project=? AND (basis=? OR (kind=? AND target=?)))")
 .bind(Uuid::new_v4()).bind(project).bind(kind).bind(&target).bind(base)
 .bind(guidance(check))
 .bind(check).bind(project).bind(check).bind(project).bind(check).bind(kind).bind(target).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use sqlx::sqlite::SqlitePoolOptions;
    #[tokio::test]
    async fn evidence_requires_independent_cards_and_revokes_on_correction() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql("CREATE TABLE projects(id BLOB PRIMARY KEY);
 CREATE TABLE issues(id BLOB PRIMARY KEY,project_id BLOB);
 CREATE TABLE sessions(id BLOB PRIMARY KEY,workspace_id BLOB,executor TEXT);
 CREATE TABLE issue_workspaces(workspace_id BLOB,issue_id BLOB);
 CREATE TABLE execution_processes(id BLOB PRIMARY KEY,session_id BLOB,status TEXT,run_reason TEXT,dropped INTEGER);
 CREATE TABLE project_memories(id BLOB PRIMARY KEY,source TEXT);
 INSERT INTO projects VALUES(1); INSERT INTO issues VALUES(1,1),(2,1);
 INSERT INTO sessions VALUES(1,1,'native'),(2,2,'native'); INSERT INTO issue_workspaces VALUES(1,1),(2,2);").execute(&pool).await.unwrap();
        sqlx::raw_sql(include_str!("../../migrations/20261226000001_hivemind.sql"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql("INSERT INTO execution_processes VALUES(1,1,'running','codingagent',0),(2,1,'running','codingagent',0),(3,1,'running','codingagent',0),(4,2,'running','codingagent',0);
 UPDATE execution_processes SET status='completed' WHERE id=1;
 INSERT INTO hive_learning(project,enabled) VALUES(1,1);
 UPDATE execution_processes SET status='completed';
 UPDATE hive_runs SET verdict='pass',check_kind='pytest' WHERE issue=1;").execute(&pool).await.unwrap();
        for (query, n) in [
            ("SELECT COUNT(*) FROM hive_runs", 3_i64),
            ("SELECT COUNT(*) FROM hive_verified", 0),
            ("SELECT COUNT(*) FROM hive_runs WHERE verdict='unknown'", 1),
        ] {
            assert_eq!(
                sqlx::query_scalar::<_, i64>(query)
                    .fetch_one(&pool)
                    .await
                    .unwrap(),
                n
            );
        }
        sqlx::raw_sql(
            "UPDATE hive_runs SET verdict='pass',check_kind='pytest' WHERE issue=2;
 INSERT INTO project_memories VALUES(1,'distilled'); INSERT INTO hive_notes VALUES(1,'pytest',1);",
        )
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM hive_verified")
                .fetch_one(&pool)
                .await
                .unwrap(),
            1
        );
        sqlx::query("UPDATE hive_runs SET verdict='fail' WHERE issue=2")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM project_memories")
                .fetch_one(&pool)
                .await
                .unwrap(),
            0
        );
    }
}

#[cfg(test)]
mod native {
    use super::*;
    #[test]
    fn overlay_before_creation() {
        use std::fs;
        let id = Uuid::new_v4();
        let dir = std::env::temp_dir().join(id.to_string());
        let plugin = executors::plugins::plugin_asset_dir(&dir, "tools");
        fs::create_dir_all(&plugin).unwrap();
        fs::write(plugin.join("SKILL.md"), "original").unwrap();
        let skill = serde_json::json!({"name":"cargo-tests","roles":["crew"],"path":"SKILL.md","boards":[id]});
        for count in 0..=2 {
            let catalog = serde_json::json!([{"name":"tools","source":"fixture","asset_hash":"v1","version":"1","skills":vec![skill.clone();count]}]);
            fs::write(dir.join("plugins.json"), catalog.to_string()).unwrap();
            let result = proposal_target(&dir, id, "cargo check");
            match count {
                0 => assert_eq!(result.unwrap().0, "skill"),
                1 => {
                    let (kind, target, base) = result.unwrap();
                    assert_eq!(kind, "overlay");
                    assert_eq!(target, "tools/cargo-tests");
                    assert!(!base.is_empty());
                }
                _ => assert!(result.is_none()),
            }
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn captain_quality_requires_exact_acceptance_and_active_sharing() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        crate::run_migrations(&pool).await.unwrap();
        let id = Uuid::new_v4();
        for q in [
            "INSERT INTO projects(id,name,key) VALUES(?,'Test','TST')",
            "INSERT INTO project_statuses(id,project_id,name,color) VALUES(?1,?1,'In Review','#888888')",
            "INSERT INTO hive_learning(project,enabled,sharing) VALUES(?,1,1)",
            "INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title) VALUES(?1,?1,1,'TST-1',?1,'Sample')",
            "INSERT INTO workspaces(id,branch,kind,captain_project_id) VALUES(?1,'demo','orchestrator',?1)",
            "INSERT INTO sessions(id,workspace_id,created_at,updated_at) VALUES(?1,?1,datetime('now'),datetime('now'))",
            "INSERT INTO execution_processes(id,session_id,run_reason,executor_action,status,started_at,created_at,updated_at) VALUES(?1,?1,'codingagent','{}','running',datetime('now'),datetime('now'),datetime('now'))",
            "INSERT INTO hive_receipts(execution,request,model,port) VALUES(?1,'first','demo',1234),(?1,'second','demo',1234)",
            "UPDATE execution_processes SET status='completed' WHERE id=?",
        ] {
            sqlx::query(q).bind(id).execute(&pool).await.unwrap();
        }
        let verdict = || {
            sqlx::query_scalar::<_,String>("SELECT verdict FROM hive_pending_feedback WHERE role='captain' AND request='first'").fetch_optional(&pool)
        };
        assert_eq!(verdict().await.unwrap().as_deref(), Some("unknown"));
        sqlx::query(
            "INSERT INTO captain_acceptances VALUES(?1,?1,?1,?1,randomblob(16),'ok',unixepoch())",
        )
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("UPDATE issues SET completed_at=datetime((SELECT accepted_at FROM captain_acceptances),'unixepoch')").execute(&pool).await.unwrap();
        assert_eq!(verdict().await.unwrap().as_deref(), Some("pass"));
        sqlx::query("UPDATE hive_captain_feedback SET feedback_revision=revision")
            .execute(&pool)
            .await
            .unwrap();
        assert!(verdict().await.unwrap().is_none());
        sqlx::query("UPDATE issues SET completed_at=NULL")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(verdict().await.unwrap().as_deref(), Some("unknown"));
        sqlx::query("INSERT INTO hive_receipts(execution,request,model,port) VALUES(?,'third','different',1234)").bind(id).execute(&pool).await.unwrap();
        assert!(verdict().await.unwrap().is_none());
        sqlx::query("UPDATE hive_learning SET sharing=0")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM hive_receipts")
                .fetch_one(&pool)
                .await
                .unwrap(),
            0
        );
    }

    #[tokio::test]
    async fn standalone_verification_persists_and_feedback_is_optional() {
        let temp = std::env::temp_dir().join(format!("hive-{}.sqlite", Uuid::new_v4()));
        let url = format!("sqlite://{}?mode=rwc", temp.display());
        let pool = SqlitePool::connect(&url).await.unwrap();
        crate::run_migrations(&pool).await.unwrap();
        let project = Uuid::new_v4();
        for q in [
            "INSERT INTO projects(id,name,key) VALUES(?,'Verification','VER')",
            "INSERT INTO project_statuses(id,project_id,name,color) VALUES(?1,?1,'In Review','#888888')",
            "INSERT INTO hive_learning(project,enabled) VALUES(?,1)",
        ] {
            sqlx::query(q).bind(project).execute(&pool).await.unwrap();
        }
        let mut last = project;
        for n in 1..=2 {
            let id = Uuid::new_v4();
            last = id;
            sqlx::query("INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title) VALUES(?1,?2,?3,?4,?2,'Test')").bind(id).bind(project).bind(n).bind(format!("VER-{n}")).execute(&pool).await.unwrap();
            for q in [
                "INSERT INTO workspaces(id,branch) VALUES(?,'demo')",
                "INSERT INTO issue_workspaces(id,issue_id,workspace_id) VALUES(?1,?1,?1)",
                "INSERT INTO sessions(id,workspace_id,created_at,updated_at) VALUES(?1,?1,datetime('now'),datetime('now'))",
                "INSERT INTO execution_processes(id,session_id,run_reason,executor_action,status,started_at,created_at,updated_at) VALUES(?1,?1,'codingagent','{}','running',datetime('now'),datetime('now'),datetime('now'))",
                r#"INSERT INTO verification_reports VALUES(?1,?1,'{}','{"state":"passed","checks":[{"command":"repo · cargo check","state":"passed"}]}')"#,
                "UPDATE execution_processes SET status='completed' WHERE id=?",
            ] {
                sqlx::query(q).bind(id).execute(&pool).await.unwrap();
            }
            observe(&pool, id).await.unwrap();
            observe(&pool, id).await.unwrap();
        }
        pool.close().await;
        let pool = SqlitePool::connect(&url).await.unwrap();
        let stack =
            super::super::project_memory::ProjectMemory::resolve_stack(&pool, Some(project), &[])
                .await
                .unwrap();
        assert!(stack.rendered_block.contains("cargo check"));
        assert!(
            !record(&pool, last, 0, "cargo check", "fail", "owner")
                .await
                .unwrap()
        );
        sqlx::query("UPDATE hive_learning SET sharing=1")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO hive_receipts(execution,request,model,port) VALUES(?1,'a','demo',1234),(?1,'b','demo',1234)",
        )
        .bind(last)
        .execute(&pool)
        .await
        .unwrap();
        assert!(
            record(&pool, last, 1, "cargo check", "fail", "owner")
                .await
                .unwrap()
        );
        for (q, n) in [
            ("SELECT COUNT(*) FROM hive_outbox", 1_i64),
            ("SELECT COUNT(*) FROM project_memories", 0),
        ] {
            assert_eq!(
                sqlx::query_scalar::<_, i64>(q)
                    .fetch_one(&pool)
                    .await
                    .unwrap(),
                n
            )
        }
        let target = || {
            sqlx::query_scalar::<_, String>("SELECT request FROM hive_outbox").fetch_optional(&pool)
        };
        assert_eq!(target().await.unwrap().as_deref(), Some("a"));
        let backfill = include_str!("../../migrations/20261228000002_verified_backfill.sql");
        sqlx::query("DELETE FROM hive_outbox")
            .execute(&pool)
            .await
            .unwrap();
        for _ in 0..2 {
            sqlx::raw_sql(backfill).execute(&pool).await.unwrap();
            assert_eq!(target().await.unwrap().as_deref(), Some("a"));
        }
        sqlx::raw_sql("DELETE FROM hive_outbox; UPDATE hive_runs SET feedback_revision=revision")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(backfill).execute(&pool).await.unwrap();
        assert!(target().await.unwrap().is_none());
        for (model, port, attributable) in
            [("other", 1234, 1), ("demo", 1235, 1), ("demo", 1234, 0)]
        {
            sqlx::query("INSERT INTO hive_receipts(execution,request,model,port,attributable) VALUES(?,'mixed',?,?,?)")
                .bind(last).bind(model).bind(port).bind(attributable).execute(&pool).await.unwrap();
            assert!(target().await.unwrap().is_none());
            sqlx::query("DELETE FROM hive_receipts WHERE request='mixed'")
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query(
                "UPDATE hive_runs SET verdict='unknown',revision=revision+1 WHERE execution=?",
            )
            .bind(last)
            .execute(&pool)
            .await
            .unwrap();
            assert_eq!(target().await.unwrap().as_deref(), Some("a"));
        }
        sqlx::query("UPDATE hive_learning SET sharing=0")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM hive_outbox")
                .fetch_one(&pool)
                .await
                .unwrap(),
            0
        );
        pool.close().await;
        std::fs::remove_file(temp).unwrap();
    }
}

#[cfg(test)]
mod benchmark_tests {
    use super::*;

    #[tokio::test]
    async fn hivemind_queue_is_prospective_and_bound_to_consent() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        crate::run_migrations(&pool).await.unwrap();
        let project = Uuid::new_v4();
        sqlx::query("INSERT INTO projects(id,name,key) VALUES(?,'Suite','ABT')")
            .bind(project)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO hive_learning(project,enabled) VALUES(?,1)")
            .bind(project)
            .execute(&pool)
            .await
            .unwrap();
        let jobs = || async {
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM hive_benchmark_jobs")
                .fetch_one(&pool)
                .await
                .unwrap()
        };
        for (index, kind) in ["prompt", "dev", "overlay", "skill"]
            .into_iter()
            .enumerate()
        {
            if index == 1 {
                sqlx::query("UPDATE hive_learning SET benchmark_route='test'")
                    .execute(&pool)
                    .await
                    .unwrap();
            }
            let id = Uuid::new_v4();
            sqlx::query("INSERT INTO hive_changes(id,project,kind,target,base,content) VALUES(?,?,?,'sample','','text')").bind(id).bind(project).bind(kind).execute(&pool).await.unwrap();
            assert_eq!(jobs().await, i64::from(index >= 2));
            if index == 2 {
                sqlx::query("UPDATE hive_changes SET state='rejected' WHERE id=?")
                    .bind(id)
                    .execute(&pool)
                    .await
                    .unwrap();
                assert_eq!(jobs().await, 0);
            }
        }
        sqlx::query("UPDATE hive_learning SET enabled=0")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(jobs().await, 0);
        let route: Option<String> = sqlx::query_scalar("SELECT benchmark_route FROM hive_learning")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!(route.is_none());
    }
}

#[cfg(test)]
mod full_auto_tests {
    #[tokio::test]
    async fn only_exposed_distinct_failures_roll_back_the_active_version() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        crate::run_migrations(&pool).await.unwrap();
        sqlx::raw_sql("PRAGMA foreign_keys=OFF;
          INSERT INTO projects(id,name,key) VALUES(1,'Sandbox','TES');
          INSERT INTO hive_learning(project,enabled) VALUES(1,1);
          INSERT INTO hive_auto(project,grant_id,route,model,port) VALUES(1,1,'ollama','fixture',1234);
          INSERT INTO hive_changes(id,project,kind,target,base,content,basis) VALUES(1,1,'skill','learned-review','','text','npm test');
          UPDATE hive_changes SET state='active';
          INSERT INTO hive_auto_decisions SELECT 1,MAX(seq),'Improved',1,5 FROM hive_history;
          INSERT INTO hive_auto_exposure SELECT 1,1,activation FROM hive_auto_decisions;
          INSERT INTO hive_auto_exposure SELECT 2,1,activation FROM hive_auto_decisions;
          INSERT INTO hive_auto_exposure SELECT 4,1,activation FROM hive_auto_decisions;").execute(&pool).await.unwrap();
        for (run, issue) in [(1, 1), (2, 1), (3, 2), (4, 3)] {
            sqlx::query("INSERT INTO hive_runs(execution,issue,project,executor,status,recorded) VALUES(?,?,1,'crew','completed',?)").bind(run).bind(issue).bind(run.to_string()).execute(&pool).await.unwrap();
            sqlx::query(
                "UPDATE hive_runs SET verdict='fail',check_kind='npm test' WHERE execution=?",
            )
            .bind(run)
            .execute(&pool)
            .await
            .unwrap();
            let state: String = sqlx::query_scalar("SELECT state FROM hive_changes")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(state, if run == 4 { "reverted" } else { "active" });
        }
        let reason: String = sqlx::query_scalar("SELECT reason FROM hive_auto_decisions")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!(reason.starts_with("Auto rollback"));
        sqlx::query("UPDATE hive_learning SET enabled=0")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM hive_auto")
                .fetch_one(&pool)
                .await
                .unwrap(),
            0
        );
    }
}
