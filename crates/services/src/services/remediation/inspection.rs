//! Captain proposes typed targets. Only an Owner decision or a saved rule can run a check.
use super::*;
use sqlx::SqliteConnection;
use std::{net::Ipv4Addr, time::Duration};

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Recipe {
    Image {
        image: String,
        ports: Vec<u16>,
    },
    Container {
        container: String,
    },
    Postgres {
        container: String,
        database_container: String,
        database: String,
        role: String,
    },
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum OwnerAction {
    Inspect {
        code: String,
        version: i64,
        remember: DurationScope,
    },
    Revoke {
        code: String,
        version: i64,
    },
}
#[derive(Deserialize, Debug, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub enum DurationScope {
    Once,
    Session,
    Issue,
    Project,
}

#[derive(sqlx::FromRow, Debug)]
struct Target {
    issue: Uuid,
    code: String,
    version: i64,
    session: Uuid,
    project: Uuid,
    decision: String,
    decision_id: Uuid,
}
impl Target {
    fn key(&self, scope: DurationScope) -> Option<(&'static str, Uuid)> {
        Some(match scope {
            DurationScope::Once => return None,
            DurationScope::Issue => ("issue", self.issue),
            DurationScope::Session => ("session", self.session),
            DurationScope::Project => ("project", self.project),
        })
    }
}
fn identifier(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 63
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
}
fn is_id(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
impl Recipe {
    fn validate(&self) -> Result<()> {
        match self {
            Self::Image { image, ports } => {
                ensure!(
                    image.strip_prefix("sha256:").is_some_and(is_id),
                    "Choose a local sha256 image ID"
                );
                ensure!(
                    (1..=4).contains(&ports.len())
                        && ports.iter().all(|p| *p >= 1024)
                        && ports.iter().collect::<std::collections::HashSet<_>>().len()
                            == ports.len(),
                    "Choose one to four distinct unprivileged loopback ports"
                );
            }
            Self::Container { container } => ensure!(is_id(container), "Use the full container ID"),
            Self::Postgres {
                container,
                database_container,
                database,
                role,
            } => {
                ensure!(
                    is_id(container)
                        && is_id(database_container)
                        && container != database_container,
                    "Choose two distinct full container IDs"
                );
                ensure!(
                    identifier(database) && identifier(role),
                    "Use simple database and role names"
                );
            }
        }
        Ok(())
    }
}

#[derive(Deserialize)]
struct Metadata {
    id: String,
    image: String,
    running: bool,
    started: String,
    mounts: usize,
    networks: std::collections::BTreeMap<String, String>,
}
impl Metadata {
    fn facts(&self) -> Value {
        json!({"image":self.image,"started":self.started,"mounts":self.mounts,"networks":self.networks.len(),"running":self.running})
    }
}
async fn metadata(d: &offline::Docker, id: &str) -> Result<Metadata> {
    let raw=d.call(&["container","inspect","--format",r#"{"id":{{json .Id}},"image":{{json .Image}},"running":{{json .State.Running}},"started":{{json .State.StartedAt}},"mounts":{{len .Mounts}},"networks":{ {{range $k,$v := .NetworkSettings.Networks}}{{json $k}}:{{json $v.IPAddress}},{{end}}"":""}}"#,id],4).await?;
    let mut m: Metadata = serde_json::from_str(&raw)?;
    m.networks.remove("");
    ensure!(m.id == id && m.running, "Container unavailable");
    Ok(m)
}

fn source_ip(worker: &Metadata, db: &Metadata) -> Result<Ipv4Addr> {
    let shared: Vec<_> = worker
        .networks
        .iter()
        .filter(|(name, _)| db.networks.contains_key(*name))
        .collect();
    ensure!(shared.len() == 1, "Ambiguous database network");
    let ip = shared[0].1.parse::<Ipv4Addr>()?;
    let dest = db.networks[shared[0].0].parse::<Ipv4Addr>()?;
    ensure!(
        ip.is_private() && dest.is_private() && ip != dest,
        "Expected private container addresses"
    );
    Ok(ip)
}

async fn observe(recipe: &Recipe) -> Result<Value> {
    recipe.validate()?;
    let docker = offline::Docker(tempfile::tempdir()?);
    match recipe {
        Recipe::Image { image, ports } => {
            let local = docker
                .call(&["image", "inspect", "--format", "{{.Id}}", image], 4)
                .await
                .context("image_unavailable")?;
            ensure!(&local == image, "Missing image");
            // Bind only. No accept loop, outbound traffic, persistent listener or relay.
            let listeners = ports
                .iter()
                .map(|p| std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, *p)))
                .collect::<std::io::Result<Vec<_>>>()
                .context("loopback_busy")?;
            drop(listeners);
            Ok(
                json!({"image":image,"loopback_available":ports,"released":true,"container_started":false}),
            )
        }
        Recipe::Container { container } => Ok(metadata(&docker, container)
            .await
            .context("container_unavailable")?
            .facts()),
        Recipe::Postgres {
            container,
            database_container,
            database,
            role,
        } => {
            let worker = metadata(&docker, container)
                .await
                .context("container_unavailable")?;
            let db = metadata(&docker, database_container)
                .await
                .context("database_unavailable")?;
            let ip = source_ip(&worker, &db).context("ambiguous_network")?;
            // Local Unix socket only, clean environment, fixed system view, no client SQL.
            let sql = format!(
                "BEGIN READ ONLY; SET LOCAL statement_timeout='2s'; SET LOCAL lock_timeout='300ms'; SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE client_addr='{ip}'::inet AND datname=pg_catalog.current_database() AND pg_catalog.current_setting('transaction_read_only')='on'; ROLLBACK;"
            );
            let count = docker
                .call(
                    &[
                        "exec",
                        "--user",
                        "postgres",
                        database_container,
                        "/usr/bin/env",
                        "-i",
                        "HOME=/nonexistent",
                        "PGCONNECT_TIMEOUT=2",
                        "PGPASSFILE=/dev/null",
                        "/usr/local/bin/psql",
                        "-X",
                        "-w",
                        "-qAt",
                        "-v",
                        "ON_ERROR_STOP=1",
                        "-h",
                        "/var/run/postgresql",
                        "-p",
                        "5432",
                        "-U",
                        role,
                        "-d",
                        database,
                        "-c",
                        &sql,
                    ],
                    6,
                )
                .await
                .context("read_only_unavailable")?
                .parse::<u32>()?;
            ensure!(count > 0, "connection_not_observed");
            let after = metadata(&docker, container).await?;
            let dest = metadata(&docker, database_container).await?;
            ensure!(
                worker.started == after.started
                    && db.started == dest.started
                    && ip == source_ip(&after, &dest)?,
                "Runtime changed"
            );
            Ok(
                json!({"worker":worker.facts(),"db":db.facts(),"matching_connections":count,"read_only":true,"rolled_back":true}),
            )
        }
    }
}

async fn target(
    conn: &mut SqliteConnection,
    session: Uuid,
    code: &str,
    version: i64,
) -> Result<Target> {
    let linked: i64=sqlx::query_scalar("SELECT count(*) FROM issue_workspaces iw JOIN sessions s ON s.workspace_id=iw.workspace_id WHERE s.id=?").bind(session).fetch_one(&mut *conn).await?;
    ensure!(linked == 1, "Need an unambiguous linked session");
    let t=sqlx::query_as::<_,Target>("SELECT * FROM captain_inspectable v WHERE session=? AND code=? AND version=? AND decision_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM captain_inspections j WHERE j.issue=v.issue AND j.code=v.code AND j.version=v.version AND j.state='running' AND j.started>unixepoch()-60)")
 .bind(session).bind(code).bind(version).fetch_optional(conn).await?.context("No idle, current external reservation on this session. Refresh before continuing.")?;
    Ok(t)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub code: String,
    pub version: i64,
    pub proposal: Option<Recipe>,
    #[serde(default)]
    pub discover: bool,
}

pub async fn propose(
    pool: &SqlitePool,
    s: &Session,
    code: String,
    version: i64,
    recipe: Recipe,
) -> Result<Value> {
    ensure!(Policy::read()?.remediation.enabled, "Remediation disabled");
    recipe.validate()?;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let t = target(&mut tx, s.id, &code, version).await?;
    let plan = json!({"version":version+1,"recipe":recipe});
    let n=sqlx::query("UPDATE remediation_findings SET inspection_plan=?, version=version+1,
        strategy='preflight_blocked',notice_count=2,notified_at=NULL
        WHERE issue=? AND code=? AND version=? AND coalesce(json_extract(inspection_plan,'$.version'),-1)!=version
        AND NOT EXISTS(SELECT 1 FROM captain_auto_inspection WHERE issue=? AND code=? AND recipe IS NOT NULL)
        AND NOT EXISTS(SELECT 1 FROM captain_inspections WHERE decision_id=? AND state='observed' AND started>unixepoch()-600)")
        .bind(plan.to_string()).bind(t.issue).bind(&code).bind(version).bind(t.issue).bind(&code).bind(t.decision_id).execute(&mut *tx).await?;
    ensure!(
        n.rows_affected() == 1,
        "Existing proposal, policy or observation. Re-read status."
    );
    tx.commit().await?;
    changed_card(t.issue);
    status(pool, s.workspace_id).await
}

// claim rechecks session and version under BEGIN IMMEDIATE. Proposals are immutable per version.
async fn approved_recipe(
    pool: &SqlitePool,
    s: &Session,
    code: &str,
    version: i64,
) -> Result<Recipe> {
    let raw:String=sqlx::query_scalar("SELECT json_extract(inspection_plan,'$.recipe') FROM remediation_findings
        WHERE grant_session=? AND code=? AND version=? AND json_extract(inspection_plan,'$.version')=version")
        .bind(s.id).bind(code).bind(version).fetch_one(pool).await?;
    Ok(serde_json::from_str(&raw)?)
}

async fn claim(
    pool: &SqlitePool,
    s: &Session,
    code: String,
    version: i64,
    choice: Option<(Recipe, DurationScope)>,
) -> Result<(Target, Uuid, Recipe)> {
    ensure!(Policy::read()?.remediation.enabled, "Remediation disabled");
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let mut t = target(&mut tx, s.id, &code, version).await?;
    let recipe = match choice {
        Some((recipe, scope)) => {
            recipe.validate()?;
            if let Some((key, id)) = t.key(scope) {
                sqlx::query("INSERT INTO captain_inspection_rules(project,code,decision,scope,target,recipe,after_row) VALUES(?,?,?,?,?,?,(SELECT max(rowid) FROM remediation_decisions))
              ON CONFLICT(project,code,decision,scope,target) DO UPDATE SET rule_id=excluded.rule_id,recipe=excluded.recipe,after_row=excluded.after_row")
            .bind(t.project).bind(&code).bind(&t.decision).bind(key).bind(id).bind(serde_json::to_string(&recipe)?).execute(&mut *tx).await?;
            }
            recipe
        }
        None => {
            let raw:String=sqlx::query_scalar("SELECT recipe FROM captain_auto_inspection WHERE session=? AND code=? AND version=? AND recipe IS NOT NULL")
        .bind(t.session).bind(&code).bind(version).fetch_optional(&mut *tx).await?.context("No matching unused inspection policy. Propose a verified target once if required.")?;
            serde_json::from_str(&raw)?
        }
    };
    recipe.validate()?;
    let id = Uuid::new_v4();
    t.version += 1;
    sqlx::query("INSERT INTO captain_inspections(id,issue,code,version,session,decision_id,state) VALUES(?,?,?,?,?,?,'running')")
 .bind(id).bind(t.issue).bind(&t.code).bind(t.version).bind(t.session).bind(t.decision_id).execute(&mut *tx).await?;
    let n=sqlx::query("UPDATE remediation_findings SET inspection_plan=NULL,version=version+1,strategy='preflight_blocked',notice_count=2,notified_at=NULL WHERE issue=? AND code=? AND version=?")
 .bind(t.issue).bind(&t.code).bind(version).execute(&mut *tx).await?;
    ensure!(n.rows_affected() == 1, "Stale reservation");
    tx.commit().await?;
    changed_card(t.issue);
    Ok((t, id, recipe))
}

async fn finish(
    pool: &SqlitePool,
    t: &Target,
    id: Uuid,
    observations: Result<Value>,
) -> Result<()> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let current:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM captain_inspectable WHERE issue=? AND code=? AND session=? AND version=? AND decision_id=?)")
 .bind(t.issue).bind(&t.code).bind(t.session).bind(t.version).bind(t.decision_id).fetch_one(&mut *tx).await?;
    let state = if !current {
        "stale"
    } else if observations.is_ok() {
        "observed"
    } else {
        "failed"
    };
    let facts = if current {
        observations.unwrap_or_else(|e| {
            let reason = e.to_string();
            let code = match reason.as_str() {
                "image_unavailable"
                | "runtime_changed"
                | "loopback_busy"
                | "container_unavailable"
                | "database_unavailable"
                | "ambiguous_network"
                | "read_only_unavailable"
                | "connection_not_observed" => reason.as_str(),
                _ => "inspection_failed",
            };
            json!({"error":code})
        })
    } else {
        Value::Null
    };
    let n=sqlx::query("UPDATE captain_inspections SET state=?,observed=?,version=version+? WHERE id=? AND state='running' AND version=? AND decision_id=? AND started>unixepoch()-60")
 .bind(state).bind(facts.to_string()).bind(i64::from(current)).bind(id).bind(t.version).bind(t.decision_id).execute(&mut *tx).await?;
    ensure!(
        n.rows_affected() == 1,
        "Inspection expired or already finalized"
    );
    if current {
        sqlx::query("UPDATE remediation_findings SET version=version+1,strategy=CASE WHEN ? THEN 'preflight' ELSE 'preflight_blocked' END,
      resolution=CASE WHEN ? THEN '' ELSE resolution END,notice_count=CASE WHEN ? THEN 0 ELSE 2 END,notified_at=NULL WHERE issue=? AND code=? AND version=?")
    .bind(state=="observed").bind(state=="observed").bind(state=="observed").bind(t.issue).bind(&t.code).bind(t.version).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    changed_card(t.issue);
    ensure!(current, "Reservation changed. Discarded observations");
    Ok(())
}

pub async fn run(
    pool: &SqlitePool,
    s: &Session,
    code: String,
    version: i64,
    choice: Option<(Recipe, DurationScope)>,
) -> Result<Value> {
    let (t, id, recipe) = claim(pool, s, code, version, choice).await?;
    let pool = pool.clone();
    let s = s.clone();
    tokio::spawn(async move {
        let result = tokio::time::timeout(Duration::from_secs(35), async {
            let tree = scope::checkout(&pool, &s).await?;
            discovery::recheck(&pool, t.decision_id, t.session, t.version, &recipe, &tree).await?;
            let facts = observe(&recipe).await?;
            discovery::recheck(&pool, t.decision_id, t.session, t.version, &recipe, &tree).await?;
            ensure!(
                tree == scope::checkout(&pool, &s).await?,
                "Checkout changed"
            );
            Ok::<_, anyhow::Error>(json!({"facts":facts,"checkout":tree}))
        })
        .await
        .map_err(anyhow::Error::from)
        .and_then(|v| v);
        finish(&pool, &t, id, result).await?;
        status(&pool, s.workspace_id).await
    })
    .await?
}

pub async fn rules(pool: &SqlitePool) -> Result<Value> {
    let list:Vec<String>=sqlx::query_scalar("SELECT json_object('id',lower(hex(r.rule_id)),'project',p.name,'code',r.code,'scope',r.scope,'target',lower(hex(r.target)),'decision',r.decision,'recipe',json(r.recipe))
        FROM captain_inspection_rules r JOIN projects p ON p.id=r.project ORDER BY p.name,r.code,r.scope").fetch_all(pool).await?;
    Ok(Value::Array(
        list.into_iter()
            .map(|s| serde_json::from_str(&s))
            .collect::<serde_json::Result<Vec<_>>>()?,
    ))
}
pub async fn revoke(pool: &SqlitePool, id: Uuid) -> Result<Value> {
    let n = sqlx::query("DELETE FROM captain_inspection_rules WHERE rule_id=?")
        .bind(id)
        .execute(pool)
        .await?;
    ensure!(n.rows_affected() == 1, "Inspection rule changed. Refresh.");
    Ok(json!({"revoked":true}))
}
pub async fn owner(pool: &SqlitePool, s: &Session, r: OwnerAction) -> Result<Value> {
    match r {
        OwnerAction::Inspect {
            code,
            version,
            remember,
        } => {
            let recipe = approved_recipe(pool, s, &code, version).await?;
            return run(pool, s, code, version, Some((recipe, remember))).await;
        }
        OwnerAction::Revoke { code, version } => {
            let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
            let t = target(&mut tx, s.id, &code, version).await?;
            sqlx::query("DELETE FROM captain_inspection_rules WHERE project=? AND code=? AND decision=? AND target IN (?,?,?)")
        .bind(t.project).bind(&code).bind(t.decision).bind(t.project).bind(t.issue).bind(t.session).execute(&mut *tx).await?;
            tx.commit().await?;
            changed_card(t.issue);
        }
    }
    status(pool, s.workspace_id).await
}

#[cfg(test)]
mod tests {
    use super::super::tests::{action, finding, fixture};
    use super::*;
    const CODE: &str = "missing-quote";
    async fn reserved() -> (SqlitePool, Session) {
        let (pool, id) = fixture().await;
        let s = Session::find_by_id(&pool, id).await.unwrap().unwrap();
        report_for_session(&pool, &s, finding("EXTERNAL_LIMIT"))
            .await
            .unwrap();
        approve(&pool, id, 1).await;
        (pool, s)
    }
    async fn approve(pool: &SqlitePool, id: Uuid, version: i64) {
        decide(pool,id,serde_json::from_value(json!({"action":"resume","code":CODE,"note":"only local observation","remember":false,"version":version})).unwrap()).await.unwrap();
    }
    fn recipe() -> Recipe {
        Recipe::Image {
            image: format!("sha256:{}", "b".repeat(64)),
            ports: vec![18080, 18081],
        }
    }
    #[tokio::test]
    #[ignore = "Requires isolated ephemeral PostgreSQL fixtures"]
    async fn local_postgres_smoke() {
        let recipe = Recipe::Postgres {
            container: std::env::var("HD_TEMP_SOURCE").unwrap(),
            database_container: std::env::var("HD_TEMP_PG").unwrap(),
            role: "postgres".into(),
            database: "postgres".into(),
        };
        let v = observe(&recipe).await.unwrap();
        assert_eq!(v["matching_connections"], 1);
        assert_eq!(v["rolled_back"], true);
        assert!(!v.to_string().contains("172."));
    }
    #[tokio::test]
    #[ignore = "Requires a disposable, locally pinned Docker image"]
    async fn local_inspection_smoke() {
        let image = std::env::var("HD_TEST_IMAGE").unwrap();
        let pick = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = pick.local_addr().unwrap().port();
        let recipe = Recipe::Image {
            image: image.clone(),
            ports: vec![port],
        };
        assert!(observe(&recipe).await.is_err());
        drop(pick);
        assert_eq!(observe(&recipe).await.unwrap()["released"], true);
        let _released = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).unwrap();
        let docker = offline::Docker(tempfile::tempdir().unwrap());
        let id = docker
            .call(
                &[
                    "run",
                    "-d",
                    "--pull=never",
                    "--rm",
                    "--network=none",
                    "--no-healthcheck",
                    "--read-only",
                    "--cap-drop=ALL",
                    "--user=65534:65534",
                    "--security-opt=no-new-privileges",
                    "--entrypoint=/bin/sleep",
                    &image,
                    "30",
                ],
                6,
            )
            .await
            .unwrap();
        let facts = observe(&Recipe::Container {
            container: id.clone(),
        })
        .await;
        docker.call(&["rm", "-f", &id], 5).await.unwrap();
        assert_eq!(facts.unwrap()["image"], image);
    }
    #[tokio::test]
    async fn interrupted_worker_is_never_automatically_replayed() {
        let (p, s) = reserved().await;
        let (t, id, _) = claim(
            &p,
            &s,
            CODE.into(),
            2,
            Some((recipe(), DurationScope::Session)),
        )
        .await
        .unwrap();
        sqlx::query("UPDATE captain_inspections SET started=unixepoch()-80")
            .execute(&p)
            .await
            .unwrap();
        assert!(finish(&p, &t, id, Ok(json!({}))).await.is_err());
        let item = &status(&p, s.id).await.unwrap()["items"][0];
        assert_eq!(item["inspection"]["state"], "interrupted");
        assert_eq!(item["can_inspect"], true);
        assert!(claim(&p, &s, CODE.into(), 3, None).await.is_err());
        propose(&p, &s, CODE.into(), 3, recipe()).await.unwrap();
    }
    #[test]
    fn recipe_is_not_a_command_channel() {
        assert!(
            serde_json::from_value::<Recipe>(
                json!({"type":"container","container":"abc","cmd":"whoami"})
            )
            .is_err()
        );
        assert!(
            Recipe::Container {
                container: "--help".into()
            }
            .validate()
            .is_err()
        );
        for role in ["-d", "host=bad", "db;delete", "postgres://target", "user\n"] {
            assert!(
                Recipe::Postgres {
                    container: "a".repeat(64),
                    database_container: "b".repeat(64),
                    database: "trading".into(),
                    role: role.into()
                }
                .validate()
                .is_err()
            );
        }
        for ports in [vec![], vec![80], vec![18080, 18080], vec![18080; 5]] {
            assert!(
                Recipe::Image {
                    image: format!("sha256:{}", "b".repeat(64)),
                    ports
                }
                .validate()
                .is_err()
            );
        }
    }
    #[tokio::test]
    async fn inspection_is_exclusive_and_does_not_spend_the_grant() {
        let (p, s) = reserved().await;
        assert!(claim(&p, &s, CODE.into(), 2, None).await.is_err());
        let (t, id, _) = claim(
            &p,
            &s,
            CODE.into(),
            2,
            Some((recipe(), DurationScope::Once)),
        )
        .await
        .unwrap();
        assert!(
            claim(
                &p,
                &s,
                CODE.into(),
                3,
                Some((recipe(), DurationScope::Once))
            )
            .await
            .is_err()
        );
        assert!(propose(&p, &s, CODE.into(), 3, recipe()).await.is_err());
        assert_eq!(
            status(&p, s.id).await.unwrap()["items"][0]["coordination"],
            "inspecting"
        );
        finish(
            &p,
            &t,
            id,
            Ok(json!({"facts":{"released":true},"checkout":null})),
        )
        .await
        .unwrap();
        let state = status(&p, s.id).await.unwrap();
        let item = &state["items"][0];
        assert_eq!(item["inspection"]["state"], "observed");
        assert_eq!(item["grant_once"], true);
        assert_eq!(item["version"], 4);
        assert!(
            prepare(&p, &s, Uuid::new_v4(), &action("CODEX"), false)
                .await
                .is_err()
        );
        assert!(finish(&p, &t, id, Ok(Value::Null)).await.is_err());
        assert!(claim(&p, &s, CODE.into(), 4, None).await.is_err());
        let mut ready = finding("EXTERNAL_LIMIT");
        ready.milestone = Some("environment_ready".into());
        ready.review_version = Some(4);
        ready.evidence = "Verified the isolated local fixture and bound ports".into();
        ready.proof = Some(Proof {
            approach: "controlled inspection".into(),
            test: "runtime-inspection".into(),
            result: "pass".into(),
            error_code: None,
            checks: Some(SetupChecks {
                runtime: "Local image digest compared successfully".into(),
                target: "Loopback ports reserved without conflict".into(),
                isolation: "No shared network or storage used".into(),
                cleanup: "Test socket descriptors closed".into(),
            }),
        });
        let state = report_for_session(&p, &s, ready).await.unwrap();
        assert_eq!(state["items"][0]["coordination"], "dispatch");
        prepare(&p, &s, Uuid::new_v4(), &action("CODEX"), false)
            .await
            .unwrap();
        assert!(
            prepare(&p, &s, Uuid::new_v4(), &action("CODEX"), false)
                .await
                .is_err()
        );
    }
    #[tokio::test]
    async fn captain_proposes_only_and_owner_cannot_inject_results_or_targets() {
        let (p, s) = reserved().await;
        for payload in [
            json!({"action":"import","code":CODE,"version":2,"evidence":"manual"}),
            json!({"action":"inspect","code":CODE,"version":2,"recipe":recipe(),"remember":"once"}),
        ] {
            assert!(serde_json::from_value::<OwnerAction>(payload).is_err());
        }
        let approve = |version| OwnerAction::Inspect {
            code: CODE.into(),
            version,
            remember: DurationScope::Once,
        };
        assert!(owner(&p, &s, approve(2)).await.is_err());
        let v = propose(&p, &s, CODE.into(), 2, recipe()).await.unwrap();
        let f = &v["items"][0];
        assert_eq!(f["inspection_plan"], json!(recipe()));
        assert_eq!(f["coordination"], "awaiting_owner");
        assert_eq!(f["grant_once"], true);
        assert!(owner(&p, &s, approve(2)).await.is_err());
        assert!(propose(&p, &s, CODE.into(), 3, recipe()).await.is_err());
        assert!(claim(&p, &s, CODE.into(), 3, None).await.is_err());
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM captain_inspections")
                .fetch_one(&p)
                .await
                .unwrap(),
            0
        );
        assert!(approved_recipe(&p, &s, CODE, 3).await.is_ok());
    }
    #[tokio::test]
    async fn pause_during_probe_invalidates_late_result() {
        let (p, s) = reserved().await;
        let (t, id, _) = claim(
            &p,
            &s,
            CODE.into(),
            2,
            Some((recipe(), DurationScope::Once)),
        )
        .await
        .unwrap();
        decide(
            &p,
            s.id,
            serde_json::from_value(
                json!({"action":"pause","code":CODE,"note":"wait","remember":false,"version":3}),
            )
            .unwrap(),
        )
        .await
        .unwrap();
        assert!(finish(&p, &t, id, Ok(json!({}))).await.is_err());
        assert!(status(&p, s.id).await.unwrap()["items"][0]["inspection"].is_null());
        assert_eq!(
            status(&p, s.id).await.unwrap()["items"][0]["coordination"],
            "owner_paused"
        );
    }
    #[tokio::test]
    async fn automatic_rule_applies_once_to_a_future_identical_decision() {
        let (p, s) = reserved().await;
        let (t, id, _) = claim(
            &p,
            &s,
            CODE.into(),
            2,
            Some((recipe(), DurationScope::Project)),
        )
        .await
        .unwrap();
        finish(&p, &t, id, Err(anyhow::anyhow!("not available")))
            .await
            .unwrap();
        assert!(claim(&p, &s, CODE.into(), 4, None).await.is_err());
        let saved = rules(&p).await.unwrap();
        assert_eq!(saved[0]["scope"], "project");
        approve(&p, s.id, 4).await;
        assert_eq!(
            status(&p, s.id).await.unwrap()["items"][0]["auto_inspect"],
            true
        );
        let (t, id, _) = claim(&p, &s, CODE.into(), 5, None).await.unwrap();
        finish(&p, &t, id, Ok(json!({}))).await.unwrap();
        assert!(claim(&p, &s, CODE.into(), 7, None).await.is_err());
        owner(
            &p,
            &s,
            OwnerAction::Revoke {
                code: CODE.into(),
                version: 7,
            },
        )
        .await
        .unwrap();
        approve(&p, s.id, 7).await;
        assert!(claim(&p, &s, CODE.into(), 8, None).await.is_err());
    }
}
