//! One direct Owner action binds a complete isolated job to a single Crew checkout.
//! No ambient parent capabilities, arbitrary commands, or reusable bearer grants.
use super::*;
use sha2::{Digest, Sha256};
use sqlx::SqliteConnection;
use std::{path::Path, process::Stdio, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
struct Target {
    postgres: String,
    runner: String,
    revision: String,
    image: String,
    migration: String,
    paths: Vec<String>,
}
mod runtime;
use runtime::execute;
pub use runtime::recover;
pub(super) use runtime::{Probe, forget, track};
#[derive(Serialize, sqlx::FromRow, Debug, PartialEq)]
pub(super) struct Binding {
    project: Uuid,
    issue: Uuid,
    parent: Option<Uuid>,
    crew: Uuid,
    workspace: Uuid,
    repo: Uuid,
    card: String,
    source: Option<String>,
    plan: String,
    stamp: String,
    root: String,
    name: String,
}
async fn binding(c: &mut SqliteConnection, crew: Uuid) -> Result<Binding> {
    sqlx::query_as("SELECT i.project_id project,i.id issue,i.parent_issue_id parent,s.id crew,w.id workspace,r.id repo,
      i.simple_id card,p.simple_id source,json_extract(i.extension_metadata,'$.plan_workflow.status') plan,
      json_array(i.updated_at,i.extension_metadata,i.title,i.description,hex(i.status_id),p.updated_at,p.extension_metadata,
        (SELECT group_concat(json_array(code,version,paused,decision)) FROM remediation_findings WHERE issue IN(i.id,p.id))) stamp,
      w.container_ref root,r.name FROM sessions s
      JOIN workspaces w ON w.id=s.workspace_id AND w.archived=0 AND coalesce(w.kind,'') NOT IN ('orchestrator','recurrent')
      JOIN issue_workspaces iw ON iw.workspace_id=w.id JOIN issues i ON i.id=iw.issue_id
      JOIN workspace_repos wr ON wr.workspace_id=w.id JOIN repos r ON r.id=wr.repo_id
      JOIN project_repos pr ON pr.repo_id=r.id AND pr.project_id=i.project_id
      JOIN project_statuses st ON st.id=i.status_id AND st.project_id=i.project_id AND NOT st.hidden AND NOT st.is_terminal
      LEFT JOIN issues p ON p.id=i.parent_issue_id AND p.project_id=i.project_id AND p.id<>i.id
      WHERE s.id=? AND (i.parent_issue_id IS NULL OR EXISTS(SELECT 1 FROM project_statuses ps
        WHERE ps.id=p.status_id AND ps.project_id=p.project_id AND NOT ps.hidden AND NOT ps.is_terminal))
      AND json_type(i.extension_metadata,'$.plan_workflow.enabled')='true'
      AND json_extract(i.extension_metadata,'$.plan_workflow.status') IN ('approved','awaiting_approval')
      AND (SELECT count(*) FROM workspace_repos WHERE workspace_id=w.id)=1
      AND (SELECT count(*) FROM issue_workspaces WHERE workspace_id=w.id)=1
      AND NOT EXISTS(WITH RECURSIVE ancestors(id) AS (
           SELECT i.parent_issue_id UNION SELECT a.parent_issue_id FROM ancestors x JOIN issues a ON a.id=x.id)
           SELECT 1 FROM ancestors x JOIN issues a ON a.id=x.id JOIN project_statuses ps ON ps.id=a.status_id
           WHERE a.id=i.id OR a.project_id<>i.project_id OR ps.hidden OR ps.is_terminal OR
           EXISTS(SELECT 1 FROM remediation_findings f WHERE f.issue=a.id AND f.paused))
      AND NOT EXISTS(SELECT 1 FROM remediation_findings f WHERE f.issue IN(i.id,p.id)
        AND (f.paused OR f.captain_pending OR (f.kind!='PASS' AND (f.issue=i.id OR f.strategy!='preflight_blocked' OR f.decision NOT LIKE 'resume:%'))))
      AND NOT EXISTS(SELECT 1 FROM remediation_activity WHERE issue IN(i.id,p.id))
      AND NOT EXISTS(SELECT 1 FROM captain_inspections WHERE issue IN(i.id,p.id) AND state='running' AND started>unixepoch()-60)
      AND NOT EXISTS(SELECT 1 FROM active_task_goals WHERE issue IN(i.id,p.id) AND goal!='schema')
      AND NOT EXISTS(SELECT 1 FROM execution_processes e JOIN sessions a ON a.id=e.session_id
        JOIN issue_workspaces l ON a.workspace_id=l.workspace_id WHERE l.issue_id IN(i.id,p.id) AND e.status='running')")
      .bind(crew).fetch_optional(c).await?.context("Need an idle linked plan with no outstanding hold")
}
fn digest(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
async fn package(dir: &Path, t: &Target) -> Result<Vec<u8>> {
    let mut git = tokio::process::Command::new("git");
    let mut child = git
        .current_dir(dir)
        .env_clear()
        .env("PATH", "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .args([
            "--no-replace-objects",
            "archive",
            "--format=tar",
            &t.revision,
            "--",
        ])
        .args(&t.paths)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut bytes = Vec::new();
    const LIMIT: u64 = 32 * 1024 * 1024;
    tokio::time::timeout(Duration::from_secs(20), async {
        child
            .stdout
            .take()
            .context("Missing archive")?
            .take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .await?;
        ensure!(
            !bytes.is_empty() && bytes.len() <= LIMIT as usize && child.wait().await?.success(),
            "Invalid or oversized Git package"
        );
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    Ok(bytes)
}

#[derive(sqlx::FromRow)]
struct Row {
    issue: Uuid,
    eligible: bool,
    plan: String,
    state: Option<String>,
    migration: Option<String>,
    receipt: Option<Uuid>,
    revision: Option<String>,
}
pub async fn project_facts(pool: &SqlitePool, project: Uuid) -> Result<Value> {
    let rows:Vec<Row>=sqlx::query_as("SELECT i.id issue, EXISTS(SELECT 1 FROM issues p WHERE p.id=i.parent_issue_id AND p.project_id=i.project_id AND json_extract(p.extension_metadata,'$.task_origin.mode')='verification') eligible,json_extract(i.extension_metadata,'$.plan_workflow.status') plan,
      CASE WHEN r.state='running' AND r.started<unixepoch()-420 THEN 'interrupted' ELSE r.state END state,r.revision,r.migration,r.id receipt
      FROM issues i JOIN project_statuses st ON st.id=i.status_id AND st.project_id=i.project_id
      LEFT JOIN current_plan_targets r ON r.issue=i.id
      WHERE i.project_id=? AND NOT st.hidden AND (NOT st.is_terminal OR r.state='verified') AND json_valid(i.extension_metadata)
      AND json_type(i.extension_metadata,'$.plan_workflow.enabled')='true'
      AND json_extract(i.extension_metadata,'$.plan_workflow.status') IN ('planning','awaiting_approval','approved')")
      .bind(project).fetch_all(pool).await?;
    let mut out = json!({});
    for row in rows {
        let phase = match row.state.as_deref() {
            Some("running") => "running",
            _ if row.plan != "approved" => "planning",
            Some(value) => value,
            _ if row.eligible => "awaiting_scope",
            _ => "plan_only",
        };
        out[row.issue.to_string()] = json!({"phase":phase,"eligible":row.eligible,"revision":row.revision,"migration":row.migration,"receipt":row.receipt,"target":"disposable_local","broker_verified":false,"grants_authority":false});
    }
    Ok(out)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Consent {
    pub scope: String,
    pub expires: i64,
}
struct Job {
    owner_turn: Option<Uuid>,
    binding: Binding,
    target: Target,
    archive: Vec<u8>,
    hash: String,
    scope: String,
}
async fn prepare(pool: &SqlitePool, s: &Session, expires: i64) -> Result<Job> {
    ensure!(Policy::read()?.remediation.enabled, "Remediation disabled");
    let b = binding(&mut *pool.acquire().await?, s.id).await?;
    ensure!(b.workspace == s.workspace_id, "Workspace changed");
    let (head, tree) = offline::snapshot(pool, s).await?;
    ensure!(
        head == anchor(pool, &b).await?,
        "Checkout differs from parent verification"
    );
    let t = runtime::resolve(&Path::new(&b.root).join(&b.name), &b.name, head, true).await?;
    let archive = package(&Path::new(&b.root).join(&b.name), &t).await?;
    let hash = digest(&archive);
    let scope = digest(serde_json::to_vec(&(&b, &t, &tree, &hash, expires))?);
    Ok(Job {
        owner_turn: None,
        binding: b,
        target: t,
        archive,
        hash,
        scope,
    })
}

pub(super) async fn check_review(pool: &SqlitePool, issue: Uuid) -> Result<()> {
    let latest: Option<(Uuid, String, String, bool)> = sqlx::query_as(
        "SELECT r.crew,r.revision,r.state,
          EXISTS(SELECT 1 FROM current_plan_targets t WHERE t.id=r.id)
          FROM plan_runs r WHERE r.issue=? ORDER BY r.rowid DESC LIMIT 1",
    )
    .bind(issue)
    .fetch_optional(pool)
    .await?;
    if let Some((crew, revision, state, linked)) = latest {
        ensure!(
            state == "verified" && linked,
            "Need verified local run before review"
        );
        let session = Session::find_by_id(pool, crew)
            .await?
            .context("Missing verified Crew")?;
        ensure!(
            offline::snapshot(pool, &session).await?.0 == revision,
            "Verified checkout changed"
        );
    }
    Ok(())
}

pub async fn preview(pool: &SqlitePool, s: &Session) -> Result<Value> {
    let expires = chrono::Utc::now().timestamp() + 180;
    let j = prepare(pool, s, expires).await?;
    Ok(
        json!({"scope":j.scope,"expires":expires,"card":j.binding.card,"parent":j.binding.source,
      "plan":j.binding.plan,"target":j.target,"archive":j.hash}),
    )
}

fn key(t: &Target) -> String {
    digest(serde_json::to_vec(t).expect("serializable target"))
}

async fn reserve(
    mut tx: &mut SqliteConnection,
    j: &Job,
    consent: &Consent,
) -> Result<(Uuid, Binding)> {
    let b = &j.binding;
    let now = chrono::Utc::now().timestamp();
    ensure!(
        j.scope == consent.scope
            && (now..=now + 180).contains(&consent.expires)
            && binding(&mut tx, b.crew).await? == *b,
        "Stale scope, review again"
    );
    let id = Uuid::new_v4();
    sqlx::query("UPDATE plan_runs SET state='interrupted' WHERE state='running' AND started<unixepoch()-420")
      .execute(&mut *tx).await?;
    let occupied: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM plan_runs WHERE state='running'
          AND (issue IN(?1,?2) OR parent IN(?1,?2)))",
    )
    .bind(b.issue)
    .bind(b.parent)
    .fetch_one(&mut *tx)
    .await?;
    ensure!(!occupied, "Related run in progress");
    let result=sqlx::query("INSERT OR IGNORE INTO plan_runs(id,project,issue,parent,crew,scope,revision,image,migration,digest,owner_turn,postgres_image,state)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'running')")
       .bind(id).bind(b.project).bind(b.issue).bind(b.parent).bind(b.crew).bind(key(&j.target))
       .bind(&j.target.revision).bind(&j.target.image).bind(&j.target.migration).bind(&j.hash).bind(j.owner_turn).bind(&j.target.postgres)
       .execute(&mut *tx).await?;
    ensure!(
        result.rows_affected() == 1,
        "Already consumed or a related run is active"
    );
    if b.plan == "awaiting_approval" {
        sqlx::query("UPDATE issues SET extension_metadata=json_set(extension_metadata,'$.plan_workflow.status','approved',
          '$.plan_workflow.approved_at',?),updated_at=datetime('now','subsec') WHERE id=?")
        .bind(chrono::Utc::now().to_rfc3339()).bind(b.issue).execute(&mut *tx).await?;
    }
    sqlx::query("UPDATE plan_runs SET approved_plan=(SELECT json_extract(extension_metadata,'$.plan_workflow') FROM issues WHERE id=?) WHERE id=?").bind(b.issue).bind(id).execute(&mut *tx).await?;
    let pinned = binding(&mut tx, b.crew).await?;
    Ok((id, pinned))
}

async fn anchor(pool: &SqlitePool, b: &Binding) -> Result<String> {
    sqlx::query_scalar("SELECT json_extract(p.extension_metadata,'$.task_origin.revision') FROM issues p
      WHERE p.id=? AND p.project_id=? AND json_extract(p.extension_metadata,'$.task_origin.mode')='verification'
      AND EXISTS(SELECT 1 FROM issue_workspaces l JOIN workspaces w ON w.id=l.workspace_id
         JOIN workspace_repos wr ON wr.workspace_id=w.id WHERE l.issue_id=p.id AND w.archived=0
         AND wr.repo_id=? AND w.id<>?)
      AND json_extract(p.extension_metadata,'$.task_origin.repo_id')=?").bind(b.parent).bind(b.project).bind(b.repo).bind(b.workspace).bind(b.repo.to_string()).fetch_optional(pool).await?.context("Need pinned parent verification in same repo")
}
async fn guard(pool: &SqlitePool, b: &Binding, j: &Job) -> Result<()> {
    ensure!(
        Policy::read()?.remediation.enabled
            && binding(&mut *pool.acquire().await?, b.crew).await? == *b
            && anchor(pool, b).await? == j.target.revision,
        "Execution scope changed"
    );
    if j.owner_turn.is_some() {
        ensure!(
            child_session(
                &mut *pool.acquire().await?,
                b.project,
                b.parent.context("Missing parent")?
            )
            .await?
                == b.crew,
            "Child changed"
        );
    }
    Ok(())
}
async fn claim(pool: &SqlitePool, j: &Job, consent: &Consent) -> Result<(Uuid, Binding)> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let claimed = reserve(&mut tx, j, consent).await?;
    tx.commit().await?;
    Ok(claimed)
}
pub(super) struct Prepared {
    j: Job,
    d: offline::Docker,
    s: Session,
    consent: Consent,
}
pub async fn approve(pool: SqlitePool, s: Session, consent: Consent) -> Result<Value> {
    let j = prepare(&pool, &s, consent.expires).await?;
    let d = offline::Docker(tempfile::tempdir()?);
    guard(&pool, &j.binding, &j).await?;
    let claimed = claim(&pool, &j, &consent).await?;
    Prepared { j, d, s, consent }.launch(pool, claimed).await
}

async fn child_session(c: &mut SqliteConnection, project: Uuid, parent: Uuid) -> Result<Uuid> {
    let rows:Vec<Uuid>=sqlx::query_scalar("SELECT s.id FROM issues i JOIN issue_workspaces l ON l.issue_id=i.id
       JOIN workspaces w ON w.id=l.workspace_id AND w.archived=0 JOIN sessions s ON s.workspace_id=w.id
       WHERE i.project_id=? AND i.parent_issue_id=? AND EXISTS(SELECT 1 FROM project_statuses st WHERE st.id=i.status_id AND st.project_id=i.project_id AND NOT st.is_terminal AND NOT st.hidden)
       AND json_extract(i.extension_metadata,'$.plan_workflow.status')='approved'
       LIMIT 2").bind(project).bind(parent).fetch_all(c).await?;
    ensure!(
        rows.len() == 1,
        "Need exactly one approved direct child session"
    );
    Ok(rows[0])
}

// A consumed target is evidence, never an endpoint or a new execution grant.
pub(super) async fn completed_target(
    c: &mut SqliteConnection,
    project: Uuid,
    parent: Uuid,
) -> Result<Option<Value>> {
    let rows: Vec<(Uuid, String, String, String)> = sqlx::query_as(
        "SELECT id,revision,migration,digest FROM current_plan_targets
         WHERE project=? AND parent=? AND state='verified' LIMIT 2",
    )
    .bind(project)
    .bind(parent)
    .fetch_all(c)
    .await?;
    ensure!(rows.len() < 2, "Ambiguous verified local targets");
    Ok(rows.first().map(|(id,revision,migration,digest)| json!({
        "id":id,"state":"verified","revision":revision,"migration":migration,"digest":digest,
        "target":"disposable_local","reused":true,"broker_verified":false,"grants_authority":false
    })))
}

pub(super) async fn child_job(
    pool: &SqlitePool,
    project: Uuid,
    parent: Uuid,
    turn: Uuid,
) -> Result<Prepared> {
    let crew = child_session(&mut *pool.acquire().await?, project, parent).await?;
    let s = Session::find_by_id(pool, crew)
        .await?
        .context("Missing Crew")?;
    let expires = chrono::Utc::now().timestamp() + 120;
    let mut j = prepare(pool, &s, expires).await?;
    j.owner_turn = Some(turn);
    let consent = Consent {
        scope: j.scope.clone(),
        expires,
    };
    let d = offline::Docker(tempfile::tempdir()?);
    Ok(Prepared { j, d, s, consent })
}
impl Prepared {
    pub(super) async fn reserve(
        &self,
        c: &mut SqliteConnection,
        parent: Uuid,
        project: Uuid,
    ) -> Result<(Uuid, Binding)> {
        let b = &self.j.binding;

        ensure!(
            b.parent == Some(parent)
                && b.project == project
                && b.plan == "approved"
                && child_session(c, project, parent).await? == self.s.id,
            "Child scope changed"
        );
        reserve(c, &self.j, &self.consent).await
    }
    pub(super) async fn launch(self, pool: SqlitePool, (id, b): (Uuid, Binding)) -> Result<Value> {
        let Self { j, d, s, .. } = self;
        changed_card(b.issue);
        // Disconnecting the browser must not interrupt cleanup or restart the job.
        tokio::spawn(async move {
            let result = async {
                ensure!(
                    offline::snapshot(&pool, &s).await?.0 == j.target.revision,
                    "Checkout changed"
                );
                runtime::track(&pool, id).await?;
                let result = execute(&d, &pool, &b, &j, id).await;
                if result.is_ok() {
                    runtime::forget(&pool, id).await?;
                }
                result?;
                ensure!(
                    offline::snapshot(&pool, &s).await?.0 == j.target.revision,
                    "Checkout changed"
                );
                guard(&pool, &b, &j).await
            }
            .await;
            let state = if result.is_ok() { "verified" } else { "failed" };
            let updated =
                sqlx::query("UPDATE plan_runs SET state=? WHERE id=? AND state='running'")
                    .bind(state)
                    .bind(id)
                    .execute(&pool)
                    .await?;
            changed_card(b.issue);
            if let Some(parent) = b.parent {
                changed_card(parent);
            }
            ensure!(updated.rows_affected() == 1, "Receipt expired");
            result?;
            Ok::<_, anyhow::Error>(
                json!({"id":id,"state":state,"revision":j.target.revision,"digest":j.hash,"migration":j.target.migration,"target":"disposable_local","reused":false,"broker_verified":false,"grants_authority":false}),
            )
        })
        .await?
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Target {
        Target {
            revision: "a".repeat(40),
            image: "test".into(),
            postgres: "pg".into(),
            runner: "fixture".into(),
            migration: "0001".into(),
            paths: vec![],
        }
    }
    #[test]
    fn closed_scope() {
        assert!(
            serde_json::from_value::<Consent>(json!({"scope":"a","expires":3,"override":true}))
                .is_err()
        );
    }
    async fn fixture() -> (SqlitePool, Job, Consent) {
        let (pool, id) = super::super::tests::fixture().await;
        for q in [
            "INSERT INTO repos(id,path,name,display_name) VALUES(?,'/tmp/src','repo','repo')",
            "INSERT INTO project_repos(id,project_id,repo_id) VALUES(?1,?1,?1)",
            "INSERT INTO workspace_repos(id,workspace_id,repo_id,target_branch) VALUES(?1,?1,?1,'main')",
            "UPDATE workspaces SET container_ref='/tmp' WHERE id=?",
            "INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title) VALUES(randomblob(16),?1,2,'REM-2',?1,'parent')",
            "UPDATE issues SET parent_issue_id=(SELECT id FROM issues WHERE issue_number=2),extension_metadata=json_object('plan_workflow',json_object('enabled',json('true'),'status','awaiting_approval')) WHERE id=?",
        ] {
            sqlx::query(q).bind(id).execute(&pool).await.unwrap();
        }
        let b = binding(&mut *pool.acquire().await.unwrap(), id)
            .await
            .unwrap();
        let j = Job {
            owner_turn: None,
            binding: b,
            target: sample(),
            scope: "expected".into(),
            archive: vec![],
            hash: "hash".into(),
        };
        (
            pool,
            j,
            Consent {
                scope: "expected".into(),
                expires: chrono::Utc::now().timestamp() + 60,
            },
        )
    }
    #[tokio::test]
    async fn receipt_survives_done_but_never_revives_stale_or_unclean_targets() {
        let (pool, j, consent) = fixture().await;
        let parent = j.binding.parent.unwrap();
        let project = j.binding.project;
        let (run, _) = claim(&pool, &j, &consent).await.unwrap();
        let mut c = pool.acquire().await.unwrap();
        sqlx::query("UPDATE issues SET extension_metadata=json_object('task_origin',json_object('mode','verification','revision',?,'repo_id',?)) WHERE id=?")
          .bind(&j.target.revision).bind(j.binding.repo.to_string()).bind(parent).execute(&mut *c).await.unwrap();
        sqlx::query("UPDATE plan_runs SET state='verified'")
            .execute(&mut *c)
            .await
            .unwrap();
        let receipt = completed_target(&mut c, project, parent)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(receipt["id"], json!(run));
        assert_eq!(receipt["broker_verified"], false);
        assert_eq!(receipt["grants_authority"], false);
        assert!(
            completed_target(&mut c, Uuid::new_v4(), parent)
                .await
                .unwrap()
                .is_none()
        );
        sqlx::query("INSERT INTO project_statuses(id,project_id,name,color,is_terminal) VALUES(?1,?2,'Done','#888888',1)").bind(run).bind(project).execute(&mut *c).await.unwrap();
        sqlx::query("UPDATE issues SET status_id=? WHERE id=?")
            .bind(run)
            .bind(j.binding.issue)
            .execute(&mut *c)
            .await
            .unwrap();
        assert_eq!(
            completed_target(&mut c, project, parent)
                .await
                .unwrap()
                .unwrap(),
            receipt
        );
        for change in [
            "UPDATE project_statuses SET name='Cancelled' WHERE is_terminal",
            "UPDATE project_statuses SET hidden=1",
            "UPDATE issues SET parent_issue_id=NULL",
            "UPDATE issues SET extension_metadata='{}' WHERE parent_issue_id IS NOT NULL",
            "UPDATE plan_runs SET revision='stale'",
            "UPDATE plan_runs SET postgres_image=NULL",
            "INSERT INTO isolated_cleanup(id) SELECT id FROM plan_runs",
            "DELETE FROM issue_workspaces",
            "DELETE FROM project_repos",
            "INSERT INTO plan_runs(id,project,issue,parent,crew,scope,revision,image,migration,digest,state) SELECT randomblob(16),project,issue,parent,crew,'later',revision,image,migration,digest,'failed' FROM plan_runs",
        ] {
            sqlx::query("SAVEPOINT test")
                .execute(&mut *c)
                .await
                .unwrap();
            sqlx::query(change).execute(&mut *c).await.unwrap();
            assert!(
                completed_target(&mut c, project, parent)
                    .await
                    .unwrap()
                    .is_none(),
                "{change}"
            );
            sqlx::query("ROLLBACK TO test")
                .execute(&mut *c)
                .await
                .unwrap();
            sqlx::query("RELEASE test").execute(&mut *c).await.unwrap();
        }
    }

    #[tokio::test]
    async fn single_claim_and_no_inheritance() {
        let (pool, mut j, c) = fixture().await;
        let (id, pinned) = claim(&pool, &j, &c).await.unwrap();
        assert_eq!(pinned.plan, "approved");
        assert!(claim(&pool, &j, &c).await.is_err());
        j.binding = pinned;
        sqlx::query("UPDATE plan_runs SET state='failed' WHERE id=?")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        assert!(claim(&pool, &j, &c).await.is_err());
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM task_delegations")
                .fetch_one(&pool)
                .await
                .unwrap(),
            0
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT count(*) FROM captain_reviews WHERE reason='child'"
            )
            .fetch_one(&pool)
            .await
            .unwrap(),
            1
        );
    }
    #[tokio::test]
    async fn stale_consent_and_changed_relationships_fail_closed() {
        let (pool, j, mut c) = fixture().await;
        c.expires = 0;
        assert!(claim(&pool, &j, &c).await.is_err());
        for q in [
            "UPDATE issues SET parent_issue_id=NULL",
            "UPDATE issues SET title='changed'",
            "UPDATE workspaces SET archived=1",
            "UPDATE project_statuses SET hidden=1",
            "DELETE FROM project_repos",
            "UPDATE issues SET extension_metadata='{}'",
        ] {
            let (pool, j, c) = fixture().await;
            sqlx::query(q).execute(&pool).await.unwrap();
            assert!(claim(&pool, &j, &c).await.is_err(), "{q}");
        }
    }
    #[tokio::test]
    async fn parent_requires_unique_approved_child() {
        let (pool, j, c) = fixture().await;
        let b = &j.binding;
        let parent = b.parent.unwrap();
        let mut conn = pool.acquire().await.unwrap();
        assert!(child_session(&mut conn, b.project, parent).await.is_err());
        drop(conn);
        claim(&pool, &j, &c).await.unwrap();
        let mut conn = pool.acquire().await.unwrap();
        assert_eq!(
            child_session(&mut conn, b.project, parent).await.unwrap(),
            b.crew
        );
        assert!(child_session(&mut conn, b.project, b.issue).await.is_err());
        assert!(
            child_session(&mut conn, Uuid::new_v4(), parent)
                .await
                .is_err()
        );
        sqlx::query("INSERT INTO sessions(id,workspace_id) VALUES(randomblob(16),?)")
            .bind(b.workspace)
            .execute(&mut *conn)
            .await
            .unwrap();
        assert!(child_session(&mut conn, b.project, parent).await.is_err());
    }
    #[tokio::test]
    #[ignore = "Requires owner's read-only board"]
    async fn live_checkout() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                sqlx::sqlite::SqliteConnectOptions::new()
                    .filename(std::env::var("HD_BOARD_READONLY").unwrap())
                    .read_only(true),
            )
            .await
            .unwrap();
        let (crew,parent):(Uuid,Uuid)=sqlx::query_as("SELECT s.id,p.id FROM issues c JOIN issues p ON p.id=c.parent_issue_id JOIN issue_workspaces l ON l.issue_id=c.id JOIN sessions s ON s.workspace_id=l.workspace_id WHERE c.simple_id='BOTT-133' AND p.simple_id='BOTT-132' ORDER BY s.created_at DESC LIMIT 1").fetch_one(&pool).await.unwrap();
        let s = Session::find_by_id(&pool, crew).await.unwrap().unwrap();
        let b = binding(&mut *pool.acquire().await.unwrap(), crew)
            .await
            .unwrap();
        assert_eq!(b.parent, Some(parent));
        assert_eq!(b.plan, "approved");
        let (head, _) = offline::snapshot(&pool, &s).await.unwrap();
        assert!(head.starts_with("b71c899"));
        if std::env::var_os("HD_ISOLATED_TEST").is_some() {
            // Never write receipts, migrations, grants or notifications to the owner's board.
            let tmp = tempfile::tempdir().unwrap();
            let copy = tmp.path().join("test.sqlite");
            sqlx::query("VACUUM INTO ?")
                .bind(copy.to_str().unwrap())
                .execute(&pool)
                .await
                .unwrap();
            let pool = sqlx::sqlite::SqlitePoolOptions::new()
                .max_connections(2)
                .connect_with(sqlx::sqlite::SqliteConnectOptions::new().filename(&copy))
                .await
                .unwrap();
            sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
            sqlx::query("DELETE FROM isolated_cleanup")
                .execute(&pool)
                .await
                .unwrap();
            let facts = project_facts(&pool, b.project).await.unwrap();
            if facts[b.issue.to_string()]["phase"] == "verified" {
                check_review(&pool, b.issue).await.unwrap();
                assert_eq!(facts[b.issue.to_string()]["broker_verified"], false);
                // Cold-start test on the disposable database copy only.
                sqlx::query("DELETE FROM plan_runs WHERE issue=?")
                    .bind(b.issue)
                    .execute(&pool)
                    .await
                    .unwrap();
            } else {
                assert_eq!(facts[b.issue.to_string()]["phase"], "awaiting_scope");
            }
            let job = child_job(&pool, b.project, parent, Uuid::new_v4())
                .await
                .unwrap();
            let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
            let reserved = job.reserve(&mut tx, parent, b.project).await.unwrap();
            tx.commit().await.unwrap();
            let receipt = job.launch(pool.clone(), reserved).await.unwrap();
            assert_eq!(receipt["state"], "verified");
            check_review(&pool, b.issue).await.unwrap();
            assert_eq!(
                sqlx::query_scalar::<_, i64>("SELECT count(*) FROM isolated_cleanup")
                    .fetch_one(&pool)
                    .await
                    .unwrap(),
                0
            );
            eprintln!("Verified disposable PostgreSQL and schema, receipt {receipt}");

            let mut prepared = child_job(&pool, b.project, parent, Uuid::new_v4())
                .await
                .unwrap();
            assert_eq!(prepared.j.target.migration, "0039");
            assert!(claim(&pool, &prepared.j, &prepared.consent).await.is_err());
            runtime::test_recovery(&pool, &prepared.d, &prepared.j).await;
            let probe = Probe::new(&pool, &s, head.clone()).await.unwrap();
            probe
                .run(&prepared.d, Uuid::new_v4(), || async { Ok(()) })
                .await
                .unwrap();
            let denied = probe
                .run(&prepared.d, Uuid::new_v4(), || async {
                    anyhow::bail!("paused")
                })
                .await
                .unwrap_err();
            assert_eq!(denied.to_string(), "paused");
            prepared.j.hash = "wrong".into();
            assert!(
                execute(&prepared.d, &pool, &b, &prepared.j, Uuid::new_v4())
                    .await
                    .is_err()
            );
            sqlx::query("UPDATE issues SET extension_metadata=json_set(extension_metadata,'$.task_origin.revision','different') WHERE id=?").bind(parent).execute(&pool).await.unwrap();
            assert!(check_review(&pool, b.issue).await.is_err());
            assert!(
                child_job(&pool, b.project, parent, Uuid::new_v4())
                    .await
                    .is_err()
            );
            pool.close().await;
        }
        let mut t = sample();
        t.paths = vec!["backend".into(), "migrations".into(), "alembic.ini".into()];
        t.revision = head;
        let archive = package(&Path::new(&b.root).join(&b.name), &t)
            .await
            .unwrap();
        assert_eq!(
            digest(&archive),
            digest(
                package(&Path::new(&b.root).join(&b.name), &t)
                    .await
                    .unwrap()
            )
        );
        assert!(delegation::current(&pool, b.issue).await.unwrap().is_none());
        eprintln!(
            "{} -> {} plan={} {} bytes package sha256={}",
            b.source.unwrap(),
            b.card,
            b.plan,
            archive.len(),
            digest(&archive)
        );
    }
}
