//! Dashboard-only observations. No dependency on the retired learning system.
use std::time::Duration;

use deployment::Deployment;
use sqlx::SqlitePool;
use uuid::Uuid;

use crate::{DeploymentImpl, routes::router_connection};

// Keep the first receipt. Any successful non-Auto, interrupted or mixed turn
// disqualifies the whole execution, including turns before the first receipt.
pub(super) async fn record(
    pool: &SqlitePool,
    execution: Uuid,
    port: u16,
    grant: Option<(Uuid, bool)>,
    receipt: Option<Uuid>,
    model: Option<&str>,
) -> Result<(), sqlx::Error> {
    let model = model.filter(|s| !s.is_empty() && s.len() <= 512);
    let valid = grant.is_some() && receipt.is_some() && model.is_some();
    sqlx::query("INSERT INTO router_measurements(execution,project,event,request,model,port,captain,invalid)
        VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(execution) DO UPDATE SET invalid=1,due=0
        WHERE NOT invalid AND (excluded.invalid OR project IS NOT excluded.project
         OR port!=excluded.port OR model IS NOT excluded.model OR captain!=excluded.captain)")
        .bind(execution).bind(grant.map(|g| g.0)).bind(Uuid::new_v4())
        .bind(receipt.filter(|_| valid).map(|id| id.to_string())).bind(model.filter(|_| valid))
        .bind(i64::from(port)).bind(grant.is_some_and(|g| g.1)).bind(!valid)
        .execute(pool).await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Pending {
    execution: Uuid,
    event: Uuid,
    request: String,
    captain: bool,
    revision: i64,
    target: String,
}

async fn pending(pool: &SqlitePool, port: u16) -> Result<Vec<Pending>, sqlx::Error> {
    let port = i64::from(port);
    // Mark changes before sending. If a response is lost we retry the same
    // revision, or send a higher revision withdrawing superseded evidence.
    sqlx::query(
        "UPDATE router_measurements AS m SET
        target=coalesce(v.evidence, substr(m.target,1,instr(m.target,':'))||'unknown'),
        revision=revision+1,attempts=0,due=0
        FROM router_measurement_evidence v WHERE v.execution=m.execution AND m.port=?
        AND m.created>unixepoch()-604800 AND
        m.target IS NOT coalesce(v.evidence, substr(m.target,1,instr(m.target,':'))||'unknown')",
    )
    .bind(port)
    .execute(pool)
    .await?;
    sqlx::query_as(
        "SELECT execution,event,request,captain,revision,target FROM router_measurements
        WHERE port=? AND created>unixepoch()-604800 AND delivered<revision AND due<=unixepoch()
        ORDER BY due,created LIMIT 16",
    )
    .bind(port)
    .fetch_all(pool)
    .await
}

async fn deliver(
    pool: &SqlitePool,
    client: &reqwest::Client,
    port: u16,
    key: &str,
    item: Pending,
) -> Result<(), sqlx::Error> {
    let Some((kind, verdict)) = item.target.split_once(':') else {
        return Ok(());
    };
    let phase = match kind {
        "owner" => "planning",
        "acceptance" => "review",
        _ => "implementation",
    };
    let payload = serde_json::json!({
        "requestId": item.request, "eventId": item.event, "revision": item.revision,
        "verdict": verdict, "role": if item.captain { "captain" } else { "crew" },
        "evidenceKind": kind, "phase": phase,
    });
    // A slow or offline router can leave other entries queued while grants
    // or evidence change. Never post a stale positive observation.
    let current: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM router_measurements m
         JOIN router_measurement_evidence v ON v.execution=m.execution
         WHERE m.execution=? AND m.revision=? AND m.delivered<m.revision
         AND m.port=? AND m.created>unixepoch()-604800
         AND (m.target=v.evidence OR (v.evidence IS NULL AND m.target LIKE '%:unknown')))",
    )
    .bind(item.execution)
    .bind(item.revision)
    .bind(i64::from(port))
    .fetch_one(pool)
    .await?;
    if !current {
        return Ok(());
    }
    let response = client
        .post(format!(
            "http://127.0.0.1:{port}/api/routing/feedback/observations"
        ))
        .bearer_auth(key)
        .json(&payload)
        .send()
        .await;
    let success = response.is_ok_and(|r| r.status() == reqwest::StatusCode::NO_CONTENT);
    sqlx::query("UPDATE router_measurements SET delivered=CASE WHEN ? THEN revision ELSE delivered END,
        due=unixepoch()+min(3600,30<<min(attempts,7)),attempts=attempts+1 WHERE execution=? AND revision=?")
        .bind(success).bind(item.execution).bind(item.revision).execute(pool).await?;
    Ok(())
}

pub(in crate::routes) fn start(app: DeploymentImpl) {
    tokio::spawn(async move {
        let Ok(client) = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(4))
            .build()
        else {
            return;
        };
        let pool = &app.db().pool;
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            let config = app.config().read().await.nine_router.clone();
            if let Err(err) = flush(pool, &client, &config).await {
                tracing::warn!(%err, "Router measurement queue unavailable");
            }
        }
    });
}

async fn flush(
    pool: &SqlitePool,
    client: &reqwest::Client,
    config: &services::services::nine_router::NineRouterSettings,
) -> Result<(), sqlx::Error> {
    let active: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM router_measurements)")
        .fetch_one(pool)
        .await?;
    if !active {
        return Ok(());
    }
    sqlx::query("DELETE FROM router_measurements WHERE created<=unixepoch()-604800")
        .execute(pool)
        .await?;
    let batch = pending(pool, config.port).await?;
    if !batch.is_empty()
        && let Some(key) = router_connection::client_key(config).await
    {
        for item in batch {
            deliver(pool, client, config.port, &key, item).await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn fixture() -> (SqlitePool, Uuid, Uuid) {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        let (crew, captain) = seed(&pool).await;
        (pool, crew, captain)
    }

    async fn seed(pool: &SqlitePool) -> (Uuid, Uuid) {
        let crew = Uuid::new_v4();
        let captain = Uuid::new_v4();
        for sql in [
            "INSERT INTO projects(id,name,key) VALUES(?1,'Demo','DEM')",
            "INSERT INTO router_clients(project) VALUES(?1)",
            "INSERT INTO project_statuses(id,project_id,name,color) VALUES(?1,?1,'Working','#888888')",
            "INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title) VALUES(?1,?1,1,'DEM-1',?1,'Test')",
            "INSERT INTO workspaces(id,branch,kind,captain_project_id) VALUES(?2,'watch','orchestrator',?1)",
            "INSERT INTO workspaces(id,branch) VALUES(?1,'crew')",
            "INSERT INTO issue_workspaces(id,issue_id,workspace_id) VALUES(?1,?1,?1)",
            "INSERT INTO sessions(id,workspace_id) VALUES(?1,?1),(?2,?2)",
            "INSERT INTO execution_processes(id,session_id,status,run_reason) VALUES(?1,?1,'running','codingagent'),(?2,?2,'running','codingagent')",
        ] {
            sqlx::query(sql)
                .bind(crew)
                .bind(captain)
                .execute(pool)
                .await
                .unwrap();
        }
        (crew, captain)
    }
    async fn evidence(pool: &SqlitePool, crew: Uuid, captain: Uuid) {
        for q in [
            "UPDATE execution_processes SET status='completed'",
            r#"INSERT INTO verification_reports VALUES(?1,?1,'{"enabled":true}','{"state":"passed","checks":[{"state":"passed"}]}')"#,
            "UPDATE issues SET completed_at=datetime('now')",
            "INSERT INTO captain_acceptances SELECT ?2,?1,?2,?2,?1,'ok',unixepoch(completed_at) FROM issues",
        ] {
            sqlx::query(q)
                .bind(crew)
                .bind(captain)
                .execute(pool)
                .await
                .unwrap();
        }
    }

    #[tokio::test]
    async fn one_per_execution_and_withdrawal() {
        let (pool, crew, captain) = fixture().await;
        for id in [crew, captain, crew] {
            record(
                &pool,
                id,
                1,
                Some((crew, id == captain)),
                Some(Uuid::new_v4()),
                Some("p/m"),
            )
            .await
            .unwrap();
        }
        assert!(pending(&pool, 1).await.unwrap().is_empty());
        evidence(&pool, crew, captain).await;
        assert!(pending(&pool, 2).await.unwrap().is_empty());
        let batch = pending(&pool, 1).await.unwrap();
        assert_eq!(batch.len(), 2);
        assert!(
            batch
                .iter()
                .all(|item| item.revision == 1 && item.target.ends_with(":pass"))
        );
        sqlx::query("UPDATE router_measurements SET delivered=revision")
            .execute(&pool)
            .await
            .unwrap();
        assert!(pending(&pool, 1).await.unwrap().is_empty());
        sqlx::query("UPDATE issues SET completed_at=NULL")
            .execute(&pool)
            .await
            .unwrap();
        let batch = pending(&pool, 1).await.unwrap();
        assert_eq!(batch.len(), 1);
        assert_eq!(batch[0].target, "acceptance:unknown");
        assert_eq!(batch[0].revision, 2);
        sqlx::query("DELETE FROM router_clients")
            .execute(&pool)
            .await
            .unwrap();
        assert!(pending(&pool, 1).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn reject_mixed_and_missing_receipts_and_unconfirmed_failure() {
        let (pool, crew, captain) = fixture().await;
        evidence(&pool, crew, captain).await;
        for model in ["p/m", "p/other"] {
            record(
                &pool,
                captain,
                1,
                Some((crew, true)),
                Some(Uuid::new_v4()),
                Some(model),
            )
            .await
            .unwrap();
        }
        record(
            &pool,
            crew,
            1,
            Some((crew, false)),
            Some(Uuid::new_v4()),
            Some("p/m"),
        )
        .await
        .unwrap();
        sqlx::query("UPDATE execution_processes SET status='failed' WHERE id=?")
            .bind(crew)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(r#"UPDATE verification_reports SET report='{"state":"failed","checks":[{"state":"failed"}]}'"#).execute(&pool).await.unwrap();
        assert!(pending(&pool, 1).await.unwrap().is_empty());
        sqlx::query("UPDATE verification_reports SET report=json_set(report,'$.checks[0].confirmedFailure',1)").execute(&pool).await.unwrap();
        let batch = pending(&pool, 1).await.unwrap();
        assert_eq!(batch.len(), 1);
        assert_eq!(batch[0].target, "test:fail");
        record(&pool, crew, 1, None, None, None).await.unwrap();
        assert_eq!(pending(&pool, 1).await.unwrap()[0].target, "test:unknown");
    }

    #[tokio::test]
    #[ignore = "requires a private HiveRouter fixture with two fresh Auto receipts"]
    async fn isolated_router_observations() {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let path = std::env::var("QA_ROUTER_RECEIPTS").unwrap();
        let rows: Vec<serde_json::Value> =
            serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        let port: u16 = std::env::var("QA_ROUTER_PORT").unwrap().parse().unwrap();
        assert_ne!(port, 20128);
        let (pool, crew, captain) = fixture().await;
        for row in &rows[..2] {
            let cap = row["role"] == "captain";
            record(
                &pool,
                if cap { captain } else { crew },
                port,
                Some((crew, cap)),
                Some(row["requestId"].as_str().unwrap().parse().unwrap()),
                row["model"].as_str(),
            )
            .await
            .unwrap();
        }
        evidence(&pool, crew, captain).await;
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(8))
            .build()
            .unwrap();
        let key = rows[0]["key"].as_str().unwrap();
        let mut batch = pending(&pool, port).await.unwrap();
        assert_eq!(batch.len(), 2);
        let (a, b) = tokio::join!(
            deliver(&pool, &client, port, key, batch.pop().unwrap()),
            deliver(&pool, &client, port, key, batch.pop().unwrap())
        );
        a.unwrap();
        b.unwrap();
        let count: i64 =
            sqlx::query_scalar("SELECT count(*) FROM router_measurements WHERE delivered=1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(count, 2);
    }

    #[tokio::test]
    async fn exact_plan_approval_only() {
        let (pool, crew, _) = fixture().await;
        record(
            &pool,
            crew,
            1,
            Some((crew, false)),
            Some(Uuid::new_v4()),
            Some("p/m"),
        )
        .await
        .unwrap();
        sqlx::query("UPDATE execution_processes SET status='completed'")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            r#"INSERT INTO plan_versions(issue,version,snapshot,markdown,decision)
          VALUES(?,1,?,'plan','{"action":"approve"}')"#,
        )
        .bind(crew)
        .bind(serde_json::json!({"workspace":crew,"execution":Uuid::new_v4()}).to_string())
        .execute(&pool)
        .await
        .unwrap();
        assert!(pending(&pool, 1).await.unwrap().is_empty());
        sqlx::query("UPDATE plan_versions SET snapshot=json_set(snapshot,'$.execution',?)")
            .bind(crew.to_string())
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(pending(&pool, 1).await.unwrap()[0].target, "owner:pass");
    }

    #[tokio::test]
    #[ignore = "requires an isolated HiveRouter and local streaming provider"]
    async fn isolated_proxy_roundtrip() {
        use super::super::{forward_request, proxy_client};
        use axum::http::{HeaderMap, Method};
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let port: u16 = std::env::var("QA_ROUTER_PORT").unwrap().parse().unwrap();
        assert_ne!(port, 20128);
        let dir = std::path::PathBuf::from(std::env::var("HIVEKANBAN_ASSET_DIR").unwrap());
        assert!(!dir.exists() && dir.starts_with(std::env::temp_dir().canonicalize().unwrap()));
        std::fs::create_dir(&dir).unwrap();
        assert!(router_connection::manual().is_some());
        let app = DeploymentImpl::new(tokio_util::sync::CancellationToken::new())
            .await
            .unwrap();
        app.config().write().await.nine_router.port = port;
        let pool = &app.db().pool;
        let (crew, cap) = seed(pool).await;
        let invoke = async |id: Uuid| {
            app.llm_inspector().register_route(
                id,
                "openai",
                id,
                format!("http://127.0.0.1:{port}/v1"),
                "9router",
            );
            let mut headers = HeaderMap::new();
            headers.insert("content-type", "application/json".parse().unwrap());
            let payload = serde_json::json!({"model":"auto/fast","stream":true,"max_tokens":64,
              "messages":[{"role":"user","content":if id==crew {"Implement fixture"} else {"Review fixture"}}]});
            let response = forward_request(
                app.clone(),
                id,
                "openai".into(),
                "v1/chat/completions".into(),
                None,
                Method::POST,
                headers,
                payload.to_string().into(),
            )
            .await;
            assert!(response.status().is_success(), "{}", response.status());
            assert!(!response.headers().contains_key("x-hiverouter-request-id"));
            let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
                .await
                .unwrap();
            assert!(!bytes.is_empty());
        };
        tokio::join!(invoke(crew), invoke(cap));
        evidence(pool, crew, cap).await;
        let config = app.config().read().await.nine_router.clone();
        flush(pool, proxy_client(), &config).await.unwrap();
        let sent: i64 =
            sqlx::query_scalar("SELECT count(*) FROM router_measurements WHERE delivered=1")
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(sent, 2);
        sqlx::query("UPDATE issues SET completed_at=NULL")
            .execute(pool)
            .await
            .unwrap();
        flush(pool, proxy_client(), &config).await.unwrap();
        let withdrawn:i64=sqlx::query_scalar("SELECT count(*) FROM router_measurements WHERE delivered=2 AND target='acceptance:unknown'").fetch_one(pool).await.unwrap();
        assert_eq!(withdrawn, 1);
    }
}
