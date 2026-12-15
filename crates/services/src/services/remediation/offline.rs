//! Owner-triggered, single-use offline check. No model, repository mounts or grant consumption.
use super::*;
use db::models::{workspace::Workspace, workspace_repo::WorkspaceRepo};
use std::{path::Path, process::Stdio, time::Duration};

#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub code: String,
    pub version: i64,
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

    async fn start(&self, id: &str, revision: &str) -> Result<()> {
        use tokio::io::AsyncReadExt;
        let mut child = self
            .command(&["start", "--attach", id])
            .stdout(Stdio::piped())
            .spawn()?;
        let mut bytes = Vec::new();
        child
            .stdout
            .take()
            .context("Missing probe output")?
            .take(1025)
            .read_to_end(&mut bytes)
            .await?;
        ensure!(
            bytes.len() <= 1024 && child.wait().await?.success(),
            "Offline check failed"
        );
        validate_output(&bytes, revision)
    }
    async fn verify(&self, image: &str, revision: &str) -> Result<()> {
        let format = concat!(
            r#"{{.Id}} {{index .Config.Labels "org.opencontainers.image.revision"}} "#,
            r#"{{if index .Config "Volumes"}}1{{else}}0{{end}} "#,
            r#"{{index .Config.Labels "io.hivedeck.offline"}}"#
        );
        let metadata = self
            .call(&["image", "inspect", "--format", format, image], 8)
            .await
            .context("Trusted local probe image or Docker unavailable")?;
        ensure!(
            metadata == format!("{image} {revision} 0 v1"),
            "Expected a v1 offline image for this revision without declared volumes"
        );
        Ok(())
    }
    async fn run(&self, image: &str, revision: &str) -> Result<()> {
        let name = format!("hivedeck-check-{}", Uuid::new_v4().simple());
        let args = create_args(&name, image, revision);
        let id = self
            .call(&args, 12)
            .await
            .context("Could not create isolated container")?;
        ensure!(
            id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit()),
            "Invalid container identity"
        );
        let result=async {
            let format=concat!(
                "{{.Image}} {{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}} {{.Config.User}} ",
                r#"{{if index .HostConfig "Binds"}}1{{else}}0{{end}} "#,
                r#"{{if index .HostConfig "Mounts"}}1{{else}}0{{end}}"#
            );
            let inspected=self.call(&["inspect","--format",format,&id],6).await?;
            ensure!(inspected==format!("{image} none true 65534:65534 0 0"),"Isolation not confirmed");
            tokio::time::timeout(Duration::from_secs(60),self.start(&id,revision)).await.context("Offline check timed out")??;
            let state=self.call(&["inspect","--format","{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}",&id],6).await?;
            ensure!(state=="exited 0 false","Offline check did not exit cleanly");
            Ok(())
        }.await;
        self.call(&["rm", "--force", "--volumes", &id], 10)
            .await
            .context("Container cleanup unconfirmed")?;
        result
    }
}
// Bound the response and persist only known facts, never arbitrary container output.
fn validate_output(bytes: &[u8], revision: &str) -> Result<()> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Observations {
        revision: String,
        runtime: bool,
        temporary_storage: bool,
        target_restricted: bool,
        cleanup: bool,
    }
    let observed: Observations =
        serde_json::from_slice(bytes).context("Missing or malformed offline observations")?;
    ensure!(
        observed.revision == revision
            && observed.runtime
            && observed.temporary_storage
            && observed.target_restricted
            && observed.cleanup,
        "Incomplete offline observations or wrong revision"
    );
    Ok(())
}

fn create_args<'a>(name: &'a str, image: &'a str, revision: &'a str) -> Vec<&'a str> {
    vec![
        "create",
        "--name",
        name,
        "--pull=never",
        "--network=none",
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--user=65534:65534",
        "--pids-limit=64",
        "--memory=512m",
        "--cpus=1",
        "--no-healthcheck",
        "--log-driver=none",
        "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777",
        "--entrypoint=/hivedeck-offline-check",
        image,
        revision,
    ]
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
    before: (String, String),
    pub session: Session,
    pub request: Request,
    pub issue: Uuid,
}

pub(super) async fn prepare(
    pool: &SqlitePool,
    s: Session,
    r: Request,
    revision: Option<&str>,
) -> Result<Prepared> {
    ensure!(
        Policy::read()?.remediation.enabled && valid_image(&r.image),
        "Supply the full trusted local sha256 image ID"
    );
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
    ensure!(
        revision.is_none_or(|pin| pin == before.0),
        "Checkout differs from registered offline target"
    );
    let docker = Docker(tempfile::tempdir()?);
    docker.verify(&r.image, &before.0).await?;
    Ok(Prepared {
        docker,
        before,
        session: s,
        request: r,
        issue,
    })
}
pub async fn run(pool: SqlitePool, s: Session, r: Request) -> Result<Value> {
    let prepared = prepare(&pool, s, r, None).await?;
    let v = claim(&pool, prepared.issue, &prepared.session, &prepared.request).await?;
    launch(pool, prepared, v).await
}

pub(super) async fn launch(pool: SqlitePool, prepared: Prepared, v: i64) -> Result<Value> {
    // UI disconnect must not cancel cleanup. Never restart a claimed attempt.
    tokio::spawn(async move {
        let Prepared{docker,before,session:s,request:r,issue}=prepared;
        let result = async {
            ensure!(Policy::read()?.remediation.enabled && snapshot(&pool,&s).await?==before &&
                sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM remediation_findings f JOIN issues i ON i.id=f.issue JOIN project_statuses ps ON ps.id=i.status_id WHERE f.issue=? AND f.code=? AND f.version=? AND f.grant_session=? AND f.paused=0 AND f.grant_once=1 AND f.strategy='preflight_blocked' AND ps.hidden=0 AND ps.is_terminal=0 AND json_extract(NULLIF(f.offline_setup,''),'$.state')='claimed')").bind(issue).bind(&r.code).bind(v).bind(s.id).fetch_one(&pool).await?,
                "Offline authorization changed");
            docker.run(&r.image, &before.0).await?;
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
    fn require_complete_offline_result() {
        let mut result = json!({"revision":"head","runtime":true,"temporary_storage":true,"target_restricted":true,"cleanup":true});
        assert!(validate_output(result.to_string().as_bytes(), "head").is_ok());
        assert!(validate_output(result.to_string().as_bytes(), "other").is_err());
        for key in [
            "runtime",
            "temporary_storage",
            "target_restricted",
            "cleanup",
        ] {
            result[key] = json!(false);
            assert!(validate_output(result.to_string().as_bytes(), "head").is_err());
            result[key] = json!(true);
        }
        result["untrusted"] = json!("do not persist");
        assert!(validate_output(result.to_string().as_bytes(), "head").is_err());
    }

    #[tokio::test]
    #[ignore = "Requires a trusted disposable local Docker fixture"]
    async fn local_docker_fixture() {
        let id = std::env::var("HIVEDECK_FIXTURE_IMAGE").unwrap();
        assert!(valid_image(&id));
        let docker = Docker(tempfile::tempdir().unwrap());
        let revision = "a".repeat(40);
        docker.verify(&id, &revision).await.unwrap();
        docker.run(&id, &revision).await.unwrap();
    }

    #[test]
    fn pinned_offline_only() {
        assert!(!valid_image("latest"));
        assert!(!valid_image(&format!("sha256:{}", "-".repeat(64))));
        let id = format!("sha256:{}", "a".repeat(64));
        assert!(valid_image(&id));
        let args = create_args("test", &id, "revision");
        for flag in [
            "--network=none",
            "--pull=never",
            "--read-only",
            "--cap-drop=ALL",
            "--user=65534:65534",
            "--security-opt=no-new-privileges",
            "--no-healthcheck",
        ] {
            assert!(args.contains(&flag));
        }
        assert!(!args.iter().any(|arg| arg.starts_with("--env")
            || arg.starts_with("--volume")
            || arg.starts_with("--mount")));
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
