use super::{
    ApiError, SqlitePool, Uuid, Value, feedback_key, invalid, json, plugins, stale, validate_target,
};
use std::{
    process::Stdio,
    time::{Duration, Instant},
};
use tokio::{io::AsyncWriteExt, process::Command, sync::Semaphore, time::timeout};

pub(super) const IMAGE: &str =
    "python@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e";
const SUITE: &str = "python-expressions-v1";
const TASKS: [&str; 3] = [
    "Clamp x to the interval [0,10].",
    "Count the decimal digits of x, ignoring its sign.",
    "Compute the ceiling of x divided by two, including negative inputs.",
];
pub(super) static SLOT: Semaphore = Semaphore::const_new(1);

pub(super) fn model() -> Option<String> {
    std::env::var("HIVEDECK_BENCHMARK_MODEL")
        .ok()
        .filter(|v| !v.trim().is_empty() && v.len() <= 160)
}

pub(super) async fn history(pool: &SqlitePool) -> Result<Vec<Value>, ApiError> {
    let rows = sqlx::query_as::<_,(Uuid,String,String,String,String)>(
        "SELECT change_id,model,suite,results,created FROM hive_benchmarks ORDER BY created DESC LIMIT 100"
    ).fetch_all(pool).await?;
    Ok(rows
        .into_iter()
        .map(|(change, model, suite, result, time)| {
            let trials = serde_json::from_str::<Value>(&result).unwrap_or_default();
            json!({ "change":change,"model":model,"suite":suite,"trials":trials,"time":time })
        })
        .collect())
}

fn error(msg: &str) -> ApiError {
    ApiError::BadRequest(msg.to_owned())
}

// Fresh immutable container per answer. No bind mounts, credentials, shell
// expansion or network. The submitted bytes travel exclusively on stdin.
async fn grade(task: usize, answer: &str) -> Result<bool, ApiError> {
    let failed = || error("Isolated grader unavailable. Check Docker and the pinned Python image.");
    let mut child = Command::new("docker")
        .args([
            "run",
            "--rm",
            "--pull=never",
            "-i",
            "--network=none",
            "--read-only",
            "--user=65534:65534",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--memory=64m",
            "--cpus=0.5",
            "--pids-limit=8",
            "--ulimit",
            "cpu=3:3",
            IMAGE,
            "python",
            "-ISB",
            "-c",
            include_str!("grade.py"),
            &task.to_string(),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| failed())?;
    let mut input = child.stdin.take().ok_or_else(failed)?;
    input
        .write_all(answer.as_bytes())
        .await
        .map_err(|_| failed())?;
    drop(input);
    let status = timeout(Duration::from_secs(15), child.wait())
        .await
        .map_err(|_| failed())?
        .map_err(|_| failed())?;
    match status.code() {
        Some(0) => Ok(true),
        Some(42) => Ok(false),
        _ => Err(failed()),
    }
}

async fn sample(
    client: &reqwest::Client,
    port: u16,
    requested: &str,
    guidance: &str,
    task: &str,
    automatic: bool,
) -> Result<(String, String, u64), ApiError> {
    let direct = std::env::var("HIVEDECK_BENCHMARK_OLLAMA_PORT").ok();
    let port = match direct.as_deref() {
        Some(v) => v.parse::<u16>().map_err(|_| invalid())?,
        None => port,
    };
    let mut req = client.post(format!("http://127.0.0.1:{port}/v1/chat/completions"));
    if direct.is_none()
        && let Some(key) = feedback_key(port)
    {
        req = req.bearer_auth(key);
        if automatic {
            req = req.header("x-hiverouter-background", "benchmark");
        }
    }
    let start = Instant::now();
    let mut resp=req.json(&json!({"model":requested,"temperature":0,"max_tokens":128,"stream":false,
        "messages":[{"role":"system","content":format!("You are a Python developer.\n{guidance}")},
        {"role":"user","content":format!("{task} Return only one Python integer expression using x. Allowed functions are abs, min, max, len, str, int. No imports, assignments, explanation or markdown.")}]}))
        .send().await.map_err(|_|error("Benchmark provider unreachable or timed out."))?;
    if !resp.status().is_success() {
        return Err(error(&format!(
            "Benchmark provider returned HTTP {}",
            resp.status()
        )));
    }
    let header = resp
        .headers()
        .get("x-9router-model")
        .and_then(|h| h.to_str().ok())
        .map(str::to_owned);
    let mut bytes = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|_| error("Incomplete benchmark response."))?
    {
        if bytes.len() + chunk.len() > 65536 {
            return Err(error("Benchmark response too large."));
        }
        bytes.extend_from_slice(&chunk);
    }
    let body: Value = serde_json::from_slice(&bytes)
        .map_err(|_| error("Expected a non-streaming chat completion."))?;
    let actual = header
        .or_else(|| body["model"].as_str().map(str::to_owned))
        .filter(|v| !v.is_empty() && !v.starts_with("auto/") && v != "auto")
        .ok_or_else(|| error("Missing resolved model."))?;
    let answer = body["choices"][0]["message"]["content"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| error("Empty benchmark response."))?;
    Ok((
        actual,
        answer.to_owned(),
        start.elapsed().as_millis() as u64,
    ))
}

pub(super) fn route(port: u16) -> Option<String> {
    let address = std::env::var("HIVEDECK_BENCHMARK_OLLAMA_PORT")
        .map(|v| format!("Ollama {v}"))
        .unwrap_or_else(|_| format!("HiveRouter {port}"));
    Some(format!("{} via {address}", model()?))
}

pub(in crate::routes) fn start(d: crate::DeploymentImpl) {
    use deployment::Deployment;
    if model().is_none() {
        return;
    }
    tokio::spawn(async move {
        let pool = &d.db().pool;
        // A restart must never bill a second run for a partially completed job.
        let _ = sqlx::query("UPDATE hive_benchmark_jobs SET state='failed' WHERE state='running'")
            .execute(pool)
            .await;
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let Ok(_slot) = SLOT.try_acquire() else {
                continue;
            };
            let port = d.config().read().await.nine_router.port;
            let pending: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM hive_benchmark_jobs WHERE state='queued' AND route=?)",
            )
            .bind(route(port))
            .fetch_one(pool)
            .await
            .unwrap_or(false);
            let selected = model();
            if !pending
                || !super::connection::ready(
                    pool,
                    port,
                    if std::env::var_os("HIVEDECK_BENCHMARK_OLLAMA_PORT").is_none() {
                        selected.as_deref()
                    } else {
                        None
                    },
                )
                .await
            {
                continue;
            }
            let Ok(Some(id))=sqlx::query_scalar::<_,Uuid>("UPDATE hive_benchmark_jobs SET state='running'
                WHERE change_id=(SELECT change_id FROM hive_benchmark_jobs WHERE state='queued' AND route=? ORDER BY rowid LIMIT 1)
                RETURNING change_id").bind(route(port)).fetch_optional(pool).await else {continue};
            if run(pool, id, port, true).await.is_err() {
                let _ =
                    sqlx::query("UPDATE hive_benchmark_jobs SET state='failed' WHERE change_id=?")
                        .bind(id)
                        .execute(pool)
                        .await;
            }
        }
    });
}

pub(super) async fn manual(pool: &SqlitePool, id: Uuid, port: u16) -> Result<(), ApiError> {
    let _slot = SLOT
        .try_acquire()
        .map_err(|_| error("Another benchmark is running."))?;
    sqlx::query("DELETE FROM hive_benchmark_jobs WHERE change_id=?")
        .bind(id)
        .execute(pool)
        .await?;
    run(pool, id, port, false).await
}

async fn run(pool: &SqlitePool, id: Uuid, port: u16, automatic: bool) -> Result<(), ApiError> {
    let requested = model().ok_or_else(|| error("Configure HIVEDECK_BENCHMARK_MODEL first."))?;
    let (project, kind, target, base, content) = sqlx::query_as::<
        _,
        (Uuid, String, String, String, String),
    >(
        "SELECT project,kind,target,base,content FROM hive_changes WHERE id=? AND state='pending'",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(stale)?;
    validate_target(pool, project, &kind, &target, &base).await?;
    let (a, b) = match kind.as_str() {
        "prompt" | "skill" => (base.clone(), content.clone()),
        "overlay" => {
            let (plugin, skill) = target.split_once('/').ok_or_else(invalid)?;
            let original =
                plugins::read_plugin_skill_content(&utils::assets::asset_dir(), plugin, skill)
                    .map_err(|_| stale())?
                    .content;
            let amended = format!("{original}\n\n{content}");
            (original, amended)
        }
        _ => return Err(invalid()),
    };
    if a.len().max(b.len()) > 16384 {
        return Err(error("Benchmark guidance exceeds 16 KiB."));
    }
    if !grade(0, "min(10,max(0,x))").await? {
        return Err(error("Grader self-test failed."));
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|_| invalid())?;
    let mut resolved = None;
    let mut rows = vec![];
    for (i, task) in TASKS.iter().enumerate() {
        for arm in [i % 2, 1 - i % 2] {
            let pending:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM hive_changes WHERE id=?1 AND state='pending'
        AND (?2=0 OR EXISTS(SELECT 1 FROM hive_benchmark_jobs WHERE change_id=?1 AND state='running')))").bind(id).bind(automatic).fetch_one(pool).await?;
            if !pending {
                return Err(stale());
            }
            if automatic
                && !super::connection::ready(
                    pool,
                    port,
                    std::env::var_os("HIVEDECK_BENCHMARK_OLLAMA_PORT")
                        .is_none()
                        .then_some(requested.as_str()),
                )
                .await
            {
                return Err(stale());
            }
            let (model, answer, ms) = sample(
                &client,
                port,
                &requested,
                if arm == 0 { &a } else { &b },
                task,
                automatic,
            )
            .await?;
            if resolved.get_or_insert(model.clone()) != &model {
                return Err(error(
                    "Model changed between trials. Pin one model and retry.",
                ));
            }
            let passed = answer.len() <= 512 && grade(i, &answer).await?;
            rows.push(json!({"task":task,"arm":if arm==0{"A"}else{"B"},"passed":passed,"ms":ms}));
        }
    }
    validate_target(pool, project, &kind, &target, &base).await?;
    let stored=sqlx::query("INSERT INTO hive_benchmarks(id,change_id,model,suite,results)
        SELECT ?,id,?,?,? FROM hive_changes WHERE id=? AND state='pending' AND content=? AND base=?")
        .bind(Uuid::new_v4()).bind(resolved).bind(SUITE).bind(json!(rows).to_string()).bind(id).bind(content).bind(base).execute(pool).await?;
    if stored.rows_affected() != 1 {
        return Err(stale());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::DeploymentImpl;
    use deployment::Deployment;
    use tokio_util::sync::CancellationToken;

    #[tokio::test]
    #[ignore = "requires the pinned Docker image"]
    async fn hivemind_isolated_grader() {
        for (i, expr) in ["min(max(0,x),10)", "len(str(abs(x)))", "-(-x//2)"]
            .iter()
            .enumerate()
        {
            assert!(grade(i, expr).await.unwrap());
            assert!(!grade(i, "x").await.unwrap());
        }
        for expr in [
            "import os",
            "x.__class__",
            "open('/etc/passwd')",
            "x**1000000",
        ] {
            assert!(!grade(0, expr).await.unwrap());
        }
    }

    #[tokio::test]
    #[ignore = "requires isolated HiveRouter, a dedicated test key, a fresh asset dir and real inference"]
    async fn hivemind_live_feedback() {
        use super::super::{feedback_key, start_feedback};
        let dir = std::path::PathBuf::from(std::env::var("HIVEKANBAN_ASSET_DIR").unwrap());
        assert!(
            dir.is_absolute()
                && dir.starts_with(std::env::temp_dir().canonicalize().unwrap())
                && !dir.exists()
        );

        let port = std::env::var("HIVEDECK_TEST_ROUTER_PORT")
            .unwrap()
            .parse::<u16>()
            .unwrap();
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        std::fs::create_dir(&dir).unwrap();
        let d = DeploymentImpl::new(CancellationToken::new()).await.unwrap();
        d.config().write().await.nine_router.port = port;
        d.config().write().await.nine_router.allow_management = true;
        let settings = d.config().read().await.nine_router.clone();
        super::super::connection::connect(&settings, true, true)
            .await
            .unwrap();
        assert!(feedback_key(port).is_some());
        let pool = &d.db().pool;
        let id = Uuid::new_v4();
        for q in [
            "INSERT INTO projects(id,name,key) VALUES(?,'Test','TST')",
            "INSERT INTO project_statuses(id,project_id,name,color) VALUES(?1,?1,'In Review','#888888')",
            "INSERT INTO hive_learning(project,enabled,sharing) VALUES(?,1,1)",
            "INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title) VALUES(?1,?1,1,'TST-1',?1,'Sample')",
            "INSERT INTO workspaces(id,branch) VALUES(?,'demo')",
            "INSERT INTO issue_workspaces(id,issue_id,workspace_id) VALUES(?1,?1,?1)",
            "INSERT INTO sessions(id,workspace_id,created_at,updated_at) VALUES(?1,?1,datetime('now'),datetime('now'))",
            "INSERT INTO execution_processes(id,session_id,run_reason,executor_action,status,started_at,created_at,updated_at) VALUES(?1,?1,'codingagent','{}','running',datetime('now'),datetime('now'),datetime('now'))",
        ] {
            sqlx::query(q).bind(id).execute(pool).await.unwrap();
        }
        let other = Uuid::new_v4();
        sqlx::query("INSERT INTO projects(id,name,key) VALUES(?,'Second','TWO')")
            .bind(other)
            .execute(pool)
            .await
            .unwrap();
        for action in [
            json!({"action":"sharing","project":id,"projects":[other],"enabled":true}),
            json!({"action":"full_auto","project":id,"projects":[other],"config":{"model":"auto/balanced","route":"hiverouter","consent":true}}),
        ] {
            let _ = super::super::change(
                axum::extract::State(d.clone()),
                axum::Json(serde_json::from_value(action).unwrap()),
            )
            .await
            .unwrap();
        }
        assert_eq!(sqlx::query_scalar::<_,i64>("SELECT COUNT(DISTINCT grant_id) FROM hive_auto JOIN hive_learning USING(project) WHERE sharing=1 AND enabled=1 AND model='auto/balanced'").fetch_one(pool).await.unwrap(),2);
        let mut provider = super::super::replay::provider::Provider::new(
            port,
            "hiverouter",
            "auto/balanced",
            true,
        )
        .await
        .unwrap();
        for _ in 0..2 {
            assert_eq!(
                provider
                    .ask("Answer concisely.", "Return only the number 5", "probe")
                    .await
                    .unwrap(),
                "5"
            );
        }
        assert!(provider.resolved.is_some());
        d.llm_inspector().register_route(
            id,
            "fixture",
            id,
            format!("http://127.0.0.1:{port}"),
            "9router",
        );
        let app = crate::routes::llm_proxy::router(&d);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        for _ in 0..2 {
            let data:Value=reqwest::Client::new().post(format!("http://{addr}/{id}/fixture/v1/chat/completions"))
                .header("x-session-id",id.to_string())
                .json(&json!({"model":"auto/balanced","stream":false,"max_tokens":40,"messages":[{"role":"user","content":"Return only the number 5"}]}))
                .send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
            assert_eq!(
                data["choices"][0]["message"]["content"]
                    .as_str()
                    .unwrap()
                    .trim(),
                "5"
            );
        }
        let report = json!({"state":"passed","checks":[{"command":"fixture · cargo check","state":"passed"}]});
        sqlx::query("INSERT INTO verification_reports VALUES(?1,?1,'{}',?2)")
            .bind(id)
            .bind(report.to_string())
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("UPDATE execution_processes SET status='completed' WHERE id=?")
            .bind(id)
            .execute(pool)
            .await
            .unwrap();
        db::models::hivemind::observe(pool, id).await.unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM hive_receipts WHERE attributable=1")
                .fetch_one(pool)
                .await
                .unwrap(),
            2
        );
        let count = || async {
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM hive_outbox")
                .fetch_one(pool)
                .await
                .unwrap()
        };
        assert_eq!(count().await, 1);
        start_feedback(d.clone());
        tokio::time::sleep(Duration::from_secs(21)).await;
        assert_eq!(count().await, 0);
        assert!(
            sqlx::query_scalar::<_, bool>(
                "SELECT feedback_revision=revision FROM hive_runs WHERE execution=?"
            )
            .bind(id)
            .fetch_one(pool)
            .await
            .unwrap()
        );
        // Same key and model, independent Captain execution and review receipt.
        let turn = Uuid::new_v4();
        for q in [
            "INSERT INTO workspaces(id,branch,kind,captain_project_id) VALUES(?1,'review','orchestrator',?2)",
            "INSERT INTO sessions(id,workspace_id,created_at,updated_at) VALUES(?1,?1,datetime('now'),datetime('now'))",
            "INSERT INTO execution_processes(id,session_id,run_reason,executor_action,status,started_at,created_at,updated_at) VALUES(?1,?1,'codingagent','{}','running',datetime('now'),datetime('now'),datetime('now'))",
        ] {
            let mut query = sqlx::query(q).bind(turn);
            if q.contains("?2") {
                query = query.bind(id);
            }
            query.execute(pool).await.unwrap();
        }
        d.llm_inspector().register_route(
            turn,
            "fixture",
            turn,
            format!("http://127.0.0.1:{port}"),
            "9router",
        );
        let answer:Value=reqwest::Client::new().post(format!("http://{addr}/{turn}/fixture/v1/chat/completions"))
            .header("x-hiverouter-role","crew")
            .json(&json!({"model":"auto/best","stream":false,"max_tokens":80,"messages":[{"role":"user","content":"Return only the number 5"}]}))
            .send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
        assert_eq!(
            answer["choices"][0]["message"]["content"]
                .as_str()
                .unwrap()
                .trim(),
            "5"
        );
        sqlx::query("UPDATE execution_processes SET status='completed' WHERE id=?")
            .bind(turn)
            .execute(pool)
            .await
            .unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, String>(
                "SELECT verdict FROM hive_pending_feedback WHERE execution=?"
            )
            .bind(turn)
            .fetch_one(pool)
            .await
            .unwrap(),
            "unknown"
        );
        sqlx::query("INSERT INTO captain_acceptances(receipt,issue,captain,turn,execution,summary) VALUES(?1,?2,?1,?1,?2,'fixture')").bind(turn).bind(id).execute(pool).await.unwrap();
        sqlx::query("UPDATE issues SET completed_at=datetime((SELECT accepted_at FROM captain_acceptances WHERE turn=?),'unixepoch')").bind(turn).execute(pool).await.unwrap();
        tokio::time::sleep(Duration::from_secs(21)).await;
        assert!(
            sqlx::query_scalar::<_, bool>(
                "SELECT feedback_revision=revision FROM hive_captain_feedback WHERE execution=?"
            )
            .bind(turn)
            .fetch_one(pool)
            .await
            .unwrap()
        );
        println!("Verified Crew {id} and Captain {turn}");
    }
}
