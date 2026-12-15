use super::*;
use offline::Docker;
const RUNNER: &str = include_str!("../../../../../../scripts/isolated-test/hive-isolated-test");
const PG: &str = "postgres:17-alpine";

pub(super) async fn resolve(
    dir: &Path,
    name: &str,
    revision: String,
    integration: bool,
) -> Result<Target> {
    let image = discovery::dependency_image(dir, name, &revision).await?;
    let files = crate::services::verification::git(
        dir,
        &[
            "ls-tree",
            "--name-only",
            &format!("{revision}:migrations/versions"),
        ],
    )
    .await?;
    let migration = head(&files)?;
    let d = Docker(tempfile::tempdir()?);
    let info=d.call(&["image","inspect","--format",r#"{{.Id}} {{.Config.WorkingDir}} {{json (index .Config "Volumes")}} {{range .Config.Env}}{{index (split . "=") 0}} {{end}}"#,&image],6).await.context("Local backend dependencies unavailable")?;
    let mut fields = info.split_whitespace();
    ensure!(
        fields.next() == Some(image.as_str())
            && fields.next() == Some("/app")
            && fields.next() == Some("null")
            && fields.all(|v| matches!(
                v,
                "PATH" | "LANG" | "GPG_KEY" | "PYTHON_VERSION" | "PYTHON_SHA256"
            )),
        "Unexpected backend image configuration"
    );
    let postgres = if integration {
        let pg = d
            .call(
                &[
                    "image",
                    "inspect",
                    "--format",
                    r#"{{.Id}} {{json .Config.Volumes}} {{range .RepoDigests}}{{.}} {{end}}"#,
                    PG,
                ],
                6,
            )
            .await
            .context("Local PostgreSQL 17 Alpine unavailable")?;
        let mut fields = pg.split_whitespace();
        let postgres = fields.next().context("Missing postgres")?.to_owned();
        ensure!(
            offline::valid_image(&postgres)
                && fields.next() == Some(r#"{"/var/lib/postgresql/data":{}}"#)
                && fields.any(|v| v
                    .strip_prefix("postgres@")
                    .is_some_and(offline::valid_image)),
            "Unexpected PostgreSQL image"
        );
        postgres
    } else {
        String::new()
    };
    Ok(Target {
        revision,
        image,
        postgres,
        migration,
        paths: vec!["backend".into(), "migrations".into(), "alembic.ini".into()],
        runner: digest(RUNNER),
    })
}

fn head(files: &str) -> Result<String> {
    let mut n = 0;
    for file in files.lines() {
        n += 1;
        ensure!(
            n <= 9999 && file.starts_with(&format!("{n:04}_")) && file.ends_with(".py"),
            "Expected numbered Alembic migrations"
        );
    }
    ensure!(n > 0, "Missing migrations");
    Ok(format!("{n:04}"))
}

fn valid_id(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|v| v.is_ascii_hexdigit())
}

async fn create(d: &Docker, id: Uuid, t: &Target, db: Option<&str>, hash: &str) -> Result<String> {
    let label = format!("io.hivekanban.run={id}");
    let offline = t.postgres.is_empty();
    let (role, user, image) = if !offline && db.is_none() {
        ("pg", "70:70", &t.postgres)
    } else {
        ("check", "65534:65534", &t.image)
    };
    let name = format!("hive-{id}-{role}");
    let network = db.map_or_else(|| "none".into(), |cid| format!("container:{cid}"));
    let mut args = vec![
        "create",
        "--rm",
        "--name",
        &name,
        "--label",
        &label,
        "--pull=never",
        "--network",
        &network,
        "--read-only",
        "--user",
        user,
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--no-healthcheck",
        "--pids-limit=128",
        "--memory=1g",
        "--cpus=1",
        "--log-driver=none",
        "--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=256m,mode=1777",
    ];
    if !offline && db.is_none() {
        args.extend(["--tmpfs=/var/lib/postgresql/data:rw,nosuid,nodev,noexec,size=512m,uid=70,gid=70,mode=0700","--entrypoint=/bin/sh",image,"-ec","exec timeout -k 5 350 /bin/sh -ec 'initdb -D /var/lib/postgresql/data -U probe -A trust --no-locale -E UTF8; exec postgres -D /var/lib/postgresql/data -k /tmp -h 127.0.0.1'"]);
    } else {
        args.extend([
            "--interactive",
            "--workdir=/tmp",
            "--tmpfs=/app:rw,nosuid,nodev,noexec,size=1m",
            "--entrypoint=/usr/bin/timeout",
            image,
            "-k",
            "5",
            if offline { "60" } else { "300" },
            "/usr/local/bin/python3",
            "-I",
            "-c",
            RUNNER,
            hash,
            if offline { "offline" } else { &t.migration },
        ]);
    }
    let cid = d.call(&args, 15).await.context("Isolated create failed")?;
    ensure!(valid_id(&cid), "Invalid container ID");
    let check=d.call(&["inspect","--format",r#"{{.Image}} {{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}} {{.Config.User}} {{range .Mounts}}{{.Type}} {{end}}{{index .Config.Labels "io.hivekanban.run"}}"#,&cid],6).await?;
    ensure!(
        check == format!("{image} {network} true {user} {id}"),
        "Unverified isolation"
    );
    Ok(cid)
}

async fn cleanup(d: &Docker, id: Uuid) -> Result<()> {
    let filter = format!("label=io.hivekanban.run={id}");
    for _ in 0..3 {
        let rows = d
            .call(
                &[
                    "ps",
                    "-a",
                    "--no-trunc",
                    "--filter",
                    &filter,
                    "--format",
                    "{{.ID}} {{.Names}}",
                ],
                6,
            )
            .await?;
        if rows.is_empty() {
            return Ok(());
        }
        for role in ["check", "pg"] {
            for row in rows.lines() {
                if let Some((cid, name)) = row.split_once(' ')
                    && valid_id(cid)
                    && name == format!("hive-{id}-{role}")
                {
                    let _ = d.call(&["rm", "--force", cid], 8).await;
                }
            }
        }
    }
    anyhow::bail!("Cleanup unconfirmed")
}

pub(super) async fn execute(
    d: &Docker,
    pool: &SqlitePool,
    b: &Binding,
    j: &Job,
    id: Uuid,
) -> Result<()> {
    let t = &j.target;
    guard(pool, b, j).await?;
    let result = async {
        let pg = create(d, id, t, None, &j.hash).await?;
        guard(pool, b, j).await?;
        d.call(&["start", &pg], 12).await?;
        let cid = create(d, id, t, Some(&pg), &j.hash).await?;
        guard(pool, b, j).await?;
        let run = pipe(d, &cid, &j.archive, &j.hash, &t.migration);
        tokio::pin!(run);
        let deadline = tokio::time::sleep(Duration::from_secs(315));
        tokio::pin!(deadline);
        loop {
            tokio::select! {
                r=&mut run=>{r?;break;}
                _=&mut deadline=>anyhow::bail!("Isolation timeout"),
                _=tokio::time::sleep(Duration::from_secs(3))=>guard(pool,b,j).await?,
            }
        }
        guard(pool, b, j).await
    }
    .await;
    cleanup(d, id).await?;
    result
}
#[test]
fn reject_gaps_and_ambiguous_heads() {
    for s in [
        "",
        "0001_a.py\n0003_b.py",
        "0001_a.py\n0001_b.py",
        "head.py",
    ] {
        assert!(head(s).is_err())
    }
}

async fn pipe(d: &Docker, cid: &str, archive: &[u8], hash: &str, migration: &str) -> Result<()> {
    let mut child = d
        .command(&["start", "-ai", cid])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;

    let mut input = child.stdin.take().context("Missing input")?;
    input.write_all(archive).await?;
    drop(input);
    let mut out = Vec::new();
    child
        .stdout
        .take()
        .context("Missing evidence")?
        .take(256)
        .read_to_end(&mut out)
        .await?;
    ensure!(
        out == format!("verified {} {}\n", hash, migration).as_bytes()
            && child.wait().await?.success(),
        "Integration failed"
    );
    Ok::<_, anyhow::Error>(())
}

pub(in crate::services::remediation) struct Probe {
    target: Target,
    archive: Vec<u8>,
}
impl Probe {
    pub(in crate::services::remediation) async fn new(
        pool: &SqlitePool,
        s: &Session,
        head: String,
    ) -> Result<Self> {
        let (root,name):(String,String)=sqlx::query_as("SELECT w.container_ref,r.name FROM workspaces w JOIN workspace_repos wr ON wr.workspace_id=w.id JOIN repos r ON r.id=wr.repo_id WHERE w.id=? AND w.archived=0").bind(s.workspace_id).fetch_one(pool).await?;
        let dir = Path::new(&root).join(&name);
        let target = resolve(&dir, &name, head, false).await?;
        let archive = package(&dir, &target).await?;
        Ok(Self { target, archive })
    }
    pub(in crate::services::remediation) fn image(&self) -> String {
        self.target.image.clone()
    }
    pub(in crate::services::remediation) async fn run<
        F: std::future::Future<Output = Result<()>> + Send,
    >(
        &self,
        d: &Docker,
        id: Uuid,
        check: impl Fn() -> F,
    ) -> Result<()> {
        let hash = digest(&self.archive);
        let result = async {
            let cid = create(d, id, &self.target, None, &hash).await?;
            check().await?;
            let run = tokio::time::timeout(
                Duration::from_secs(65),
                pipe(d, &cid, &self.archive, &hash, "offline"),
            );
            tokio::pin!(run);
            loop {
                tokio::select! {
                    output=&mut run=>{output??; break;}
                    _=tokio::time::sleep(Duration::from_secs(3))=>check().await?,
                }
            }
            check().await
        }
        .await;
        cleanup(d, id).await?;
        result
    }
}
pub(in crate::services::remediation) async fn track(pool: &SqlitePool, id: Uuid) -> Result<()> {
    sqlx::query("INSERT INTO isolated_cleanup(id) VALUES(?)")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}
pub(in crate::services::remediation) async fn forget(pool: &SqlitePool, id: Uuid) -> Result<()> {
    sqlx::query("DELETE FROM isolated_cleanup WHERE id=?")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}
async fn sweep(pool: &SqlitePool) -> Result<()> {
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM isolated_cleanup WHERE due<=unixepoch() ORDER BY due LIMIT 8",
    )
    .fetch_all(pool)
    .await?;
    for id in ids {
        let d = Docker(tempfile::tempdir()?);
        if cleanup(&d, id).await.is_ok() {
            sqlx::query("UPDATE plan_runs SET state='interrupted' WHERE id=? AND state='running' AND started<=unixepoch()-420").bind(id).execute(pool).await?;
            forget(pool, id).await?;
        } else {
            sqlx::query("UPDATE isolated_cleanup SET due=unixepoch()+120 WHERE id=?")
                .bind(id)
                .execute(pool)
                .await?;
        }
    }
    Ok(())
}
pub async fn recover(pool: SqlitePool) {
    while !pool.is_closed() {
        if let Err(e) = sweep(&pool).await {
            tracing::warn!("Isolated cleanup pending: {e}");
        }
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}

#[cfg(test)]
pub(super) async fn test_recovery(pool: &SqlitePool, d: &Docker, j: &Job) {
    let id = Uuid::new_v4();
    track(pool, id).await.unwrap();
    let cid = create(d, id, &j.target, None, &j.hash).await.unwrap();
    sqlx::query("UPDATE isolated_cleanup SET due=0 WHERE id=?")
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    sweep(pool).await.unwrap();
    assert!(
        d.call(&["ps", "-aq", "--filter", &format!("id={cid}")], 6)
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM isolated_cleanup WHERE id=?")
            .bind(id)
            .fetch_one(pool)
            .await
            .unwrap(),
        0
    );
}
