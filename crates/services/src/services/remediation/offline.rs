//! Owner-triggered, single-use offline check. No model, repository mounts or grant consumption.
use super::*;
use db::models::{workspace::Workspace, workspace_repo::WorkspaceRepo};
use std::{path::Path, process::Stdio, time::Duration};

#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub code: String,
    pub version: i64,
    #[serde(skip)]
    pub image: String,
}

pub(super) fn valid_image(image: &str) -> bool {
    image.strip_prefix("sha256:").is_some_and(|id| {
        id.len() == 64
            && id
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    })
}

pub(super) fn eligible(f: &Finding) -> bool {
    f.kind == "EXTERNAL_LIMIT"
        && f.preflight()
        && f.decision.starts_with("resume:")
        && f.phase.is_none()
        && !f.paused
        && !f.recovery
        && f.local_remaining.is_none()
        && f.grant_session.is_some()
        && !f.captain_pending
        && f.offline_setup.is_empty()
        && f.retry_at.is_none()
}

// A matching probe can shorten the validity window but cannot extend it.
pub(super) fn expiry(raw: &str, test: &str, checkout: &Value, now: i64) -> Result<i64> {
    let receipt: Value = if raw.is_empty() {
        Value::Null
    } else {
        serde_json::from_str(raw)?
    };
    let until = receipt["expires"].as_i64().unwrap_or_default();
    if test.trim() == "offline-v1" || (receipt["state"] == "verified" && until > now) {
        ensure!(
            test == "offline-v1"
                && receipt["state"] == "verified"
                && !checkout.is_null()
                && receipt["checkout"] == *checkout
                && until > now,
            "Use offline-v1 only with current verified observations on the same checkout. Require independent evidence after expiry."
        );
        return Ok(until.min(now + 600));
    }
    Ok(now + 600)
}

pub(super) async fn snapshot(pool: &SqlitePool, s: &Session) -> Result<(String, String)> {
    let ws = Workspace::find_by_id(pool, s.workspace_id)
        .await?
        .context("Missing workspace")?;
    let repos = WorkspaceRepo::find_repos_for_workspace(pool, s.workspace_id).await?;
    ensure!(
        !ws.archived && repos.len() == 1 && !repos[0].is_direct_folder(),
        "Need one active linked Git checkout"
    );
    let root =
        Path::new(ws.container_ref.as_deref().context("Missing checkout")?).canonicalize()?;
    let repo = &repos[0];
    let dir = root.join(&repo.name).canonicalize()?;
    ensure!(dir.parent() == Some(root.as_path()), "Unexpected checkout");
    let (_, head) = environment::linked_heads(&repo.path, &dir).await?;
    ensure!(
        crate::services::verification::git(
            &dir,
            &["status", "--porcelain", "--untracked-files=all"]
        )
        .await?
        .is_empty(),
        "Offline check needs a clean checkout"
    );
    Ok((head, recovery::tree(pool, s).await?))
}

// No client-provided command, tag, environment, path, daemon address or Docker context.
pub(super) struct Docker(pub(super) tempfile::TempDir);
impl Docker {
    pub(super) fn command(&self, args: &[&str]) -> tokio::process::Command {
        let mut command = tokio::process::Command::new("docker");
        command
            .env_clear()
            .env("PATH", "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin")
            .env("HOME", self.0.path())
            .arg("--config")
            .arg(self.0.path())
            .arg("--host=unix:///var/run/docker.sock")
            .args(args)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        command
    }
    pub(super) async fn call(&self, args: &[&str], seconds: u64) -> Result<String> {
        let out = tokio::time::timeout(Duration::from_secs(seconds), self.command(args).output())
            .await??;
        ensure!(out.status.success(), "Local Docker operation failed");
        Ok(String::from_utf8(out.stdout)?.trim().to_owned())
    }
}
async fn claim(pool: &SqlitePool, issue: Uuid, s: &Session, r: &Request) -> Result<i64> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let version = reserve(&mut tx, issue, s, r).await?;
    tx.commit().await?;
    changed_card(issue);
    Ok(version)
}

pub(super) async fn reserve(
    pool: &mut sqlx::SqliteConnection,
    issue: Uuid,
    s: &Session,
    r: &Request,
) -> Result<i64> {
    let result=sqlx::query("UPDATE remediation_findings SET version=version+1,offline_setup=?,strategy='preflight_blocked',notice_count=2,notified_at=NULL
        WHERE issue=? AND code=? AND version=? AND grant_session=? AND grant_once=1 AND paused=0 AND offline_setup=''
        AND NOT EXISTS(SELECT 1 FROM captain_inspections j WHERE j.issue=remediation_findings.issue AND j.code=remediation_findings.code AND j.version=remediation_findings.version AND j.state='running' AND j.started>unixepoch()-60)
        AND kind='EXTERNAL_LIMIT' AND decision LIKE 'resume:%' AND strategy IN ('preflight','preflight_blocked') AND retry_at IS NULL
        AND local_remaining IS NULL AND recovery=0 AND NOT EXISTS(SELECT 1 FROM remediation_activity WHERE issue=?)
        AND NOT EXISTS(SELECT 1 FROM remediation_findings WHERE issue=? AND captain_pending=1)
        AND EXISTS(SELECT 1 FROM issues i JOIN project_statuses ps ON i.status_id=ps.id WHERE i.id=? AND ps.hidden=0 AND ps.is_terminal=0)")
        .bind(json!({"state":"claimed","image":r.image,"started":chrono::Utc::now().timestamp()}).to_string())
        .bind(issue).bind(&r.code).bind(r.version).bind(s.id).bind(issue).bind(issue).bind(issue).execute(pool).await?;
    ensure!(
        result.rows_affected() == 1,
        "Offline setup already claimed or approval changed"
    );
    Ok(r.version + 1)
}

async fn finish(
    pool: &SqlitePool,
    issue: Uuid,
    s: &Session,
    r: &Request,
    v: i64,
    result: Result<(String, String)>,
) -> Result<Value> {
    let ok = result.is_ok();
    let receipt = match result {
        Ok((revision, checkout)) => {
            json!({"state":"verified","test":"offline-v1","reported":{"runtime":true,"temporary_storage":true,"target_restricted":true,"cleanup":true},"network":"none","container_removed":true,"image":r.image,"revision":revision,"checkout":checkout,"expires":chrono::Utc::now().timestamp()+600})
        }
        Err(err) => json!({"state":"failed","image":r.image,"reason":err.to_string()}),
    };
    let n=sqlx::query("UPDATE remediation_findings SET offline_setup=?,version=version+1,
        strategy=CASE WHEN ? THEN 'preflight' ELSE 'preflight_blocked' END,
        resolution=CASE WHEN ? THEN '' ELSE resolution END,notice_count=CASE WHEN ? THEN 0 ELSE 2 END,notified_at=NULL
        WHERE issue=? AND code=? AND version=? AND grant_session=? AND grant_once=1 AND paused=0 AND strategy='preflight_blocked' AND json_extract(offline_setup,'$.state')='claimed'")
        .bind(receipt.to_string()).bind(ok).bind(ok).bind(ok).bind(issue).bind(&r.code).bind(v).bind(s.id).execute(pool).await?;
    ensure!(
        n.rows_affected() == 1,
        "Decision changed. Discard offline result"
    );
    changed_card(issue);
    status(pool, s.workspace_id).await
}

pub(super) struct Prepared {
    docker: Docker,
    probe: plan_run::Probe,
    before: (String, String),
    pub session: Session,
    pub request: Request,
    pub issue: Uuid,
}

pub(super) async fn prepare(pool: &SqlitePool, s: Session, mut r: Request) -> Result<Prepared> {
    ensure!(Policy::read()?.remediation.enabled, "Remediation disabled");
    let (issue, _) = card(pool, s.workspace_id).await?;
    let items = open(pool, issue).await?;
    ensure!(
        items.first().is_some_and(|f| eligible(f)
            && f.code == r.code
            && f.version == r.version
            && f.grant_session == Some(s.id)),
        "Need the current reserved preflight and original session"
    );
    let before = snapshot(pool, &s)
        .await
        .context("Need a clean linked Git checkout")?;
    let probe = plan_run::Probe::new(pool, &s, before.0.clone()).await?;
    r.image = probe.image();
    Ok(Prepared {
        docker: Docker(tempfile::tempdir()?),
        probe,
        before,
        session: s,
        request: r,
        issue,
    })
}
pub async fn run(pool: SqlitePool, s: Session, r: Request) -> Result<Value> {
    let prepared = prepare(&pool, s, r).await?;
    let v = claim(&pool, prepared.issue, &prepared.session, &prepared.request).await?;
    launch(pool, prepared, v).await
}

pub(super) async fn launch(pool: SqlitePool, prepared: Prepared, v: i64) -> Result<Value> {
    // UI disconnect must not cancel cleanup. Never restart a claimed attempt.
    tokio::spawn(async move {
        let Prepared{docker,probe,before,session:s,request:r,issue}=prepared;
        let result = async {
            ensure!(snapshot(&pool,&s).await?==before,"Checkout changed");
            let check=|| async {
            ensure!(Policy::read()?.remediation.enabled &&
                sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM remediation_findings f JOIN issues i ON i.id=f.issue JOIN project_statuses ps ON ps.id=i.status_id WHERE f.issue=? AND f.code=? AND f.version=? AND f.grant_session=? AND f.paused=0 AND f.grant_once=1 AND f.strategy='preflight_blocked' AND ps.hidden=0 AND ps.is_terminal=0 AND json_extract(NULLIF(f.offline_setup,''),'$.state')='claimed')").bind(issue).bind(&r.code).bind(v).bind(s.id).fetch_one(&pool).await?,
                "Offline authorization changed");
            Ok(())
            };
            check().await?;
            let id=Uuid::new_v4();
            plan_run::track(&pool,id).await?;
            probe.run(&docker,id,check).await?;
            plan_run::forget(&pool,id).await?;
            ensure!(
                snapshot(&pool, &s).await.context("Checkout unavailable")? == before,
                "Checkout changed during offline setup"
            );
            Ok(before)
        }
        .await;
        finish(&pool, issue, &s, &r, v, result).await
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::super::tests::{finding, fixture, ready};
    use super::*;

    async fn reserved() -> (SqlitePool, Session, Request) {
        let (pool, id) = fixture().await;
        let s = Session::find_by_id(&pool, id).await.unwrap().unwrap();
        report_for_session(&pool, &s, finding("EXTERNAL_LIMIT"))
            .await
            .unwrap();
        decide(&pool,id,serde_json::from_value(json!({"action":"resume","code":"missing-quote","note":"one check","remember":false,"version":1})).unwrap()).await.unwrap();
        let r = Request {
            code: "missing-quote".into(),
            version: 2,
            image: format!("sha256:{}", "a".repeat(64)),
        };
        (pool, s, r)
    }

    #[test]
    fn receipt_cannot_slide_or_cross_checkouts() {
        let raw = json!({"state":"verified","checkout":"one","expires":500}).to_string();
        assert_eq!(expiry(&raw, "offline-v1", &json!("one"), 490).unwrap(), 500);
        assert!(expiry(&raw, "offline-v1", &json!("one"), 500).is_err());
        assert!(expiry(&raw, "offline-v1", &json!("two"), 490).is_err());
        assert!(expiry(&raw, "different", &json!("one"), 490).is_err());
        assert!(expiry("", "offline-v1", &json!("one"), 490).is_err());
    }

    #[test]
    fn images_cannot_be_supplied_by_clients() {
        assert!(
            serde_json::from_value::<Request>(json!({"code":"test","version":1,"image":"latest"}))
                .is_err()
        );
        assert!(!valid_image("latest"));
        assert!(!valid_image(&format!("sha256:{}", "-".repeat(64))));
    }

    #[tokio::test]
    async fn one_claim_failure_stops_and_preserves_grant() {
        let (pool, s, mut r) = reserved().await;
        let (a, b) = tokio::join!(claim(&pool, s.id, &s, &r), claim(&pool, s.id, &s, &r));
        assert_ne!(a.is_ok(), b.is_ok());
        let v = a.or(b).unwrap();
        assert!(ready(&pool, &s).await.is_err());
        let state = finish(
            &pool,
            s.id,
            &s,
            &r,
            v,
            Err(anyhow::anyhow!("Offline probe failed")),
        )
        .await
        .unwrap();
        let f = &state["items"][0];
        assert_eq!(f["strategy"], "preflight_blocked");
        assert_eq!(f["grant_once"], true);
        assert_eq!(f["can_check_offline"], false);
        assert_eq!(f["offline_setup"]["state"], "failed");
        assert_eq!(state["runs"], 0);
        r.version = v + 1;
        assert!(claim(&pool, s.id, &s, &r).await.is_err());
        ready(&pool, &s).await.unwrap();
    }

    #[tokio::test]
    async fn success_only_wakes_captain_and_never_grants_execution() {
        let (pool, s, mut r) = reserved().await;
        sqlx::query("UPDATE remediation_findings SET strategy='preflight_blocked',notice_count=2,resolution='{}'").execute(&pool).await.unwrap();
        let v = claim(&pool, s.id, &s, &r).await.unwrap();
        let state = finish(
            &pool,
            s.id,
            &s,
            &r,
            v,
            Ok(("revision".into(), "digest".into())),
        )
        .await
        .unwrap();
        let f = &state["items"][0];
        assert_eq!(f["strategy"], "preflight");
        assert_eq!(f["notice_count"], 0);
        assert_eq!(f["grant_once"], true);
        assert_eq!(f["tier"], "captain");
        assert!(f["setup_checks"].is_null());
        assert_eq!(state["runs"], 0);
        r.version = v + 1;
        assert!(claim(&pool, s.id, &s, &r).await.is_err());
    }

    #[tokio::test]
    async fn pause_and_foreign_session_invalidate_offline_result() {
        let (pool, s, r) = reserved().await;
        let mut other = s.clone();
        other.id = Uuid::new_v4();
        assert!(claim(&pool, s.id, &other, &r).await.is_err());
        let v = claim(&pool, s.id, &s, &r).await.unwrap();
        decide(
            &pool,
            s.id,
            serde_json::from_value(
                json!({"action":"pause","code":r.code,"note":"wait","remember":false,"version":v}),
            )
            .unwrap(),
        )
        .await
        .unwrap();
        assert!(
            finish(&pool, s.id, &s, &r, v, Ok(("x".into(), "y".into())))
                .await
                .is_err()
        );
        assert_eq!(
            status(&pool, s.workspace_id).await.unwrap()["items"][0]["grant_once"],
            false
        );
    }
}
