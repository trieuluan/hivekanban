//! All inspections share the same resource policy and atomic claim.
use super::*;
use sha2::{Digest, Sha256};
use sqlx::SqliteConnection;
use std::{net::Ipv4Addr, time::Duration};

pub use api_types::remediation::InspectionTarget as Recipe;
mod catalog;
mod grants;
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
    #[sqlx(skip)]
    goal_id: Option<Uuid>,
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
pub(super) fn validate_tables(tables: &[String]) -> Result<()> {
    ensure!(
        (1..=8).contains(&tables.len())
            && tables.iter().all(|t| identifier(t)
                && t.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')),
        "Choose up to eight public tables"
    );
    Ok(())
}
fn is_id(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
trait Resource {
    fn canonical(self) -> Self;
    fn validate(&self) -> Result<()>;
}
impl Resource for Recipe {
    fn canonical(mut self) -> Self {
        if let Self::Image { ports, .. } = &mut self {
            ports.sort_unstable();
        } else if let Self::Catalog { tables, .. } = &mut self {
            tables.sort_unstable();
            tables.dedup();
        }
        self
    }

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
            Self::Catalog {
                container,
                database_container,
                tables,
            } => {
                ensure!(
                    is_id(container)
                        && is_id(database_container)
                        && container != database_container,
                    "Invalid runtime pair"
                );
                validate_tables(tables)?;
            }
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
        let network_digest = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&self.networks).expect("string map"))
        );
        json!({"image":self.image,"started":self.started,"mounts":self.mounts,"networks":self.networks.len(),"running":self.running,"network_digest":network_digest})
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

pub(super) async fn observe(recipe: &Recipe) -> Result<Value> {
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
            ..
        }
        | Recipe::Catalog {
            container,
            database_container,
            ..
        } => {
            let worker = metadata(&docker, container)
                .await
                .context("container_unavailable")?;
            let db = metadata(&docker, database_container)
                .await
                .context("database_unavailable")?;
            let ip = source_ip(&worker, &db).context("ambiguous_network")?;
            let mut facts = catalog::read(&docker, recipe, ip).await?;
            let after = metadata(&docker, container).await?;
            let dest = metadata(&docker, database_container).await?;
            ensure!(
                worker.facts() == after.facts()
                    && db.facts() == dest.facts()
                    && ip == source_ip(&after, &dest)?,
                "Runtime changed"
            );
            facts["worker"] = worker.facts();
            facts["db"] = db.facts();
            Ok(facts)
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
    pub task_goal: Option<Uuid>,
    pub tables: Option<Vec<String>>,
}

// Revalidate identity only. Never replay a SQL check or bind a port on a status read.
pub(super) async fn verify_identity(entry: &Value) -> Result<()> {
    if entry["recipe"].is_null() {
        return Ok(());
    }
    let recipe: Recipe = serde_json::from_value(entry["recipe"].clone())?;
    recipe.validate()?;
    let facts = &entry["data"]["facts"];
    let docker = offline::Docker(tempfile::tempdir()?);
    match recipe {
        Recipe::Image { .. } => {}
        Recipe::Container { container } => ensure!(
            metadata(&docker, &container).await?.facts() == *facts,
            "TARGET_CHANGED"
        ),
        Recipe::Catalog {
            container,
            database_container,
            ..
        }
        | Recipe::Postgres {
            container,
            database_container,
            ..
        } => {
            let worker = metadata(&docker, &container).await?;
            let db = metadata(&docker, &database_container).await?;
            source_ip(&worker, &db)?;
            ensure!(
                worker.facts() == facts["worker"] && db.facts() == facts["db"],
                "TARGET_CHANGED"
            );
        }
    }
    Ok(())
}

pub(super) fn reason(entry: &Value, profile: &Value) -> &'static str {
    let r = &entry["recipe"];
    let data = &entry["data"];
    if r.is_null() {
        return "HISTORICAL";
    }
    if entry["expires"].as_i64().unwrap_or_default() <= chrono::Utc::now().timestamp() {
        return "EVIDENCE_EXPIRED";
    }
    if profile
        .get("checkout_digest")
        .is_some_and(|v| v != &data["checkout"])
    {
        return "TARGET_CHANGED";
    }
    if let Some(id) = data["binding"]["metadata"]
        .as_str()
        .filter(|_| !profile.is_null())
    {
        let Some(pin) = discovery::metadata_target(profile, id) else {
            return "TARGET_CHANGED";
        };
        if r["container"] != id
            || pin["image"] != data["facts"]["image"]
            || pin["started"] != data["facts"]["started"]
        {
            return "TARGET_CHANGED";
        }
    }
    if r["type"] == "catalog" && profile["state"] != "identified" {
        return "TARGET_CHANGED";
    }
    if profile["state"] == "identified" {
        let worker = if r["type"] == "postgres" || r["type"] == "catalog" {
            &data["facts"]["worker"]
        } else {
            &data["facts"]
        };
        let binding = &data["binding"];
        let same_worker = r["container"].is_string() && r["container"] == profile["container"];
        let same_db = r["database_container"].is_string()
            && r["database_container"] == profile["database"]["database_container"];
        if (binding["image"] == true && r["image"] != profile["image"])
            || (binding["worker"] == true
                && (!same_worker || binding["topology"] != profile["topology"]))
            || (binding["database"] == true && !same_db)
            || (same_worker
                && (worker["started"] != profile["started"]
                    || worker["image"] != profile["image"]
                    || worker["mounts"] != profile["mounts"]
                    || worker["networks"] != profile["networks"]))
            || (same_db
                && (data["facts"]["db"]["started"] != profile["database"]["started"]
                    || data["facts"]["db"]["image"] != profile["database"]["image"]))
        {
            return "TARGET_CHANGED";
        }
    }
    "EVIDENCE_AVAILABLE"
}

// Only repeat the metadata read already performed by discovery. A port bind or a
// DB connection is a different effect even if discovery identified its target.
fn local_metadata(recipe: &Recipe, profile: &Value) -> bool {
    matches!(recipe, Recipe::Container{container} if discovery::metadata_target(profile,container).is_some())
}

// Recover pending requests from earlier versions. Never turn a saved rule,
// a failed inspection, a stale plan or a different session into a new claim.
pub(super) async fn resume_delegated(pool: &SqlitePool, project: Option<Uuid>) -> Result<()> {
    type Pending = (Uuid, String, i64, String, String, Uuid);
    let candidates: Vec<Pending> = sqlx::query_as(
        "SELECT v.session,v.code,v.version,json_extract(f.inspection_plan,'$.recipe'),r.snapshot,v.decision_id
         FROM captain_inspectable v JOIN remediation_findings f USING(issue,code)
         JOIN captain_runtime r ON r.decision_id=v.decision_id AND r.session=v.session
         WHERE (? IS NULL OR v.project=?) AND r.snapshot IS NOT NULL AND r.version<v.version
           AND json_extract(f.inspection_plan,'$.version')=v.version
           AND (json_extract(f.inspection_plan,'$.recipe.type')='container'
                OR (json_extract(f.inspection_plan,'$.recipe.type')='catalog'
                    AND EXISTS(SELECT 1 FROM active_task_goals d WHERE d.issue=v.issue AND d.goal='schema')))")
        .bind(project).bind(project).fetch_all(pool).await?;
    for (session, code, version, raw, snapshot, decision) in candidates {
        let (Ok(recipe), Ok(profile)) = (
            serde_json::from_str::<Recipe>(&raw),
            serde_json::from_str::<Value>(&snapshot),
        ) else {
            continue;
        };
        if recipe.validate().is_err() {
            continue;
        }
        let Some(s) = Session::find_by_id(pool, session).await? else {
            continue;
        };
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
        let Ok(t) = target(&mut tx, session, &code, version).await else {
            continue;
        };
        // Compare the canonical recipe under the claim lock. JSON object key
        // order in a saved proposal can differ from the serialized receipt.
        let key = serde_json::to_string(&recipe.clone().canonical())?;
        let eligible:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM remediation_findings f
            WHERE f.issue=? AND f.code=? AND json_extract(f.inspection_plan,'$.version')=?
              AND json_extract(f.inspection_plan,'$.recipe')=?
              AND NOT EXISTS(SELECT 1 FROM captain_inspections j WHERE j.decision_id=? AND j.session=? AND j.recipe=?)
              AND (? OR EXISTS(SELECT 1 FROM active_task_goals d WHERE d.issue=f.issue AND d.goal='schema')))")
            .bind(t.issue).bind(&code).bind(version).bind(&raw).bind(decision).bind(session).bind(key)
            .bind(matches!(recipe,Recipe::Container{..})).fetch_one(&mut *tx).await?;
        if !eligible
            || t.decision_id != decision
            || !Policy::current().remediation.enabled
            || !matches!(
                grants::evaluate(&mut tx, &t, &recipe, &profile).await,
                Ok(authority::Authority::Automatic)
            )
        {
            continue;
        }
        let claimed = reserve(tx, t, recipe).await?;
        execute(pool, &s, claimed, Some(profile)).await?;
        break;
    }
    Ok(())
}

pub async fn propose(
    pool: &SqlitePool,
    s: &Session,
    code: String,
    version: i64,
    recipe: Recipe,
) -> Result<Value> {
    ensure!(Policy::read()?.remediation.enabled, "Remediation disabled");
    let recipe = recipe.canonical();
    recipe.validate()?;
    // A checkout lookup needs a separate connection. Never hold a write lock across Git.
    let key = serde_json::to_string(&recipe)?;
    if matches!(recipe, Recipe::Container { .. } | Recipe::Catalog { .. }) {
        // Probes advance the finding version. Resolve the current deployment
        // without waiting for the next background tick or opening an inbox item.
        discovery::refresh_one(pool, None, Some((s.id, &code, version))).await?;
    }
    let candidate: Option<(Uuid,String)>=sqlx::query_as("SELECT j.id,j.observed FROM captain_inspectable v JOIN captain_inspections j ON j.decision_id=v.decision_id AND j.session=v.session
        WHERE v.session=? AND v.code=? AND v.version=? AND j.recipe=? AND j.state='observed' AND j.started>unixepoch()-600
        AND EXISTS(SELECT 1 FROM captain_inspections active WHERE active.decision_id=v.decision_id AND active.session=v.session
          AND active.version=v.version AND active.state='observed' AND active.started>unixepoch()-600)
        ORDER BY j.version DESC LIMIT 1")
        .bind(s.id).bind(&code).bind(version).bind(&key).fetch_optional(pool).await?;
    let cached = if let Some((id, raw)) = candidate {
        let data: Value = serde_json::from_str(&raw)?;
        (data.get("checkout") == Some(&scope::checkout(pool, s).await?)).then_some(id)
    } else {
        None
    };
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    // Identical concurrent proposals share the immutable plan. Never write with a stale version.
    let existing:Option<(Option<String>,Option<String>)>=sqlx::query_as("SELECT json_extract(f.inspection_plan,'$.recipe'),j.recipe
        FROM captain_inspectable v JOIN remediation_findings f ON v.issue=f.issue AND v.code=f.code
        LEFT JOIN captain_inspections j ON j.decision_id=v.decision_id AND j.session=v.session AND j.version=v.version AND j.state='running' AND j.started>unixepoch()-60
        WHERE v.session=? AND v.code=? AND v.version IN (?,?+1) AND v.decision_id IS NOT NULL
        AND (json_extract(f.inspection_plan,'$.version')=v.version OR j.id IS NOT NULL)")
        .bind(s.id).bind(&code).bind(version).bind(version).fetch_optional(&mut *tx).await?;
    if let Some((plan, running)) = existing {
        let same = running
            .as_ref()
            .or(plan.as_ref())
            .is_some_and(|raw| serde_json::from_str::<Value>(raw).ok() == Some(json!(recipe)));
        ensure!(
            same,
            "{}: another target is pending. Read context_status.",
            if running.is_some() {
                "INSPECTION_RUNNING"
            } else {
                "APPROVAL_REQUIRED"
            }
        );
        tx.commit().await?;
        return status(pool, s.workspace_id).await;
    }
    let t = target(&mut tx, s.id, &code, version).await?;
    if let Some(id) = cached {
        let snapshot:Option<(String,i64,Option<String>)>=sqlx::query_as("SELECT j.observed,j.started+600,r.snapshot FROM captain_inspections j
           LEFT JOIN captain_runtime r ON r.decision_id=j.decision_id AND r.version=? AND r.session=j.session AND r.checked>unixepoch()-180
           WHERE j.id=? AND j.decision_id=? AND j.session=? AND j.state='observed'")
           .bind(version).bind(id).bind(t.decision_id).bind(s.id).fetch_optional(&mut *tx).await?;
        if let Some((raw, expires, profile)) = snapshot {
            let entry = json!({"id":id.simple().to_string(),"recipe":recipe,"data":serde_json::from_str::<Value>(&raw)?,"expires":expires});
            let profile = profile
                .map(|v| serde_json::from_str::<Value>(&v))
                .transpose()?
                .unwrap_or_default();
            if reason(&entry, &profile) == "EVIDENCE_AVAILABLE" {
                tx.commit().await?;
                let mut result = status(pool, s.workspace_id).await?;
                result["proposal_result"] =
                    json!({"reason":"EVIDENCE_AVAILABLE","observation":entry});
                return Ok(result);
            }
        }
    }
    if matches!(recipe, Recipe::Container { .. } | Recipe::Catalog { .. }) {
        let runtime:Option<(bool,Option<String>)>=sqlx::query_as(
            "SELECT r.lease IS NOT NULL AND r.next_check>unixepoch(),
               CASE WHEN r.session=d.session AND r.version=d.version AND r.checked>unixepoch()-180 THEN r.snapshot END
             FROM captain_discoverable d JOIN captain_runtime r ON r.decision_id=d.decision_id
             WHERE d.decision_id=? AND d.session=? AND d.version=?")
            .bind(t.decision_id).bind(s.id).bind(version).fetch_optional(&mut *tx).await?;
        let (discovering, profile) = runtime.unwrap_or_default();
        ensure!(
            !discovering,
            "DISCOVERY_RUNNING: wait for the current scan and read context_status. No approval needed."
        );
        let profile = profile
            .map(|raw| serde_json::from_str::<Value>(&raw))
            .transpose()?
            .unwrap_or_default();
        let automatic = grants::evaluate(&mut tx, &t, &recipe, &profile).await?
            == authority::Authority::Automatic;
        if automatic || matches!(recipe, Recipe::Catalog { .. }) {
            let failed: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM captain_inspections
                WHERE decision_id=? AND session=? AND recipe=? AND state!='observed')",
            )
            .bind(t.decision_id)
            .bind(s.id)
            .bind(&key)
            .fetch_one(&mut *tx)
            .await?;
            ensure!(
                !failed,
                "Previous resource check failed or was interrupted. Do not replay the same target."
            );
            if automatic {
                let claimed = reserve(tx, t, recipe).await?;
                return execute(pool, s, claimed, Some(profile)).await;
            }
        }
    }
    let plan = json!({"version":version+1,"recipe":recipe});
    let n=sqlx::query("UPDATE remediation_findings SET inspection_plan=?, version=version+1,
        strategy='preflight_blocked',notice_count=2,notified_at=NULL
        WHERE issue=? AND code=? AND version=? AND coalesce(json_extract(inspection_plan,'$.version'),-1)!=version
        AND NOT EXISTS(SELECT 1 FROM captain_auto_inspection WHERE issue=? AND code=? AND recipe IS NOT NULL)")
        .bind(plan.to_string()).bind(t.issue).bind(&code).bind(version).bind(t.issue).bind(&code).execute(&mut *tx).await?;
    ensure!(
        n.rows_affected() == 1,
        "AUTO_INSPECTION_AVAILABLE: use the saved policy without proposal."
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
    let t = target(&mut tx, s.id, &code, version).await?;
    let recipe = match choice {
        Some((recipe, scope)) => {
            recipe.validate()?;
            if let Some((key, id)) = t.key(scope) {
                grants::remember(&mut tx, &t, key, id, &recipe).await?;
            }
            recipe
        }
        None => {
            let raw:String=sqlx::query_scalar("SELECT recipe FROM captain_auto_inspection WHERE session=? AND code=? AND version=? AND recipe IS NOT NULL")
        .bind(t.session).bind(&code).bind(version).fetch_optional(&mut *tx).await?.context("No matching unused inspection policy. Propose a verified target once if required.")?;
            serde_json::from_str(&raw)?
        }
    };
    reserve(tx, t, recipe).await
}

async fn reserve(
    mut tx: sqlx::Transaction<'_, sqlx::Sqlite>,
    mut t: Target,
    recipe: Recipe,
) -> Result<(Target, Uuid, Recipe)> {
    let version = t.version;
    recipe.validate()?;
    let id = Uuid::new_v4();
    t.version += 1;
    if let Recipe::Catalog {
        container,
        database_container,
        ..
    } = &recipe
    {
        t.goal_id = sqlx::query_scalar(
            "SELECT id FROM active_task_goals WHERE issue=? AND project=? AND goal='schema'
          AND json_extract(binding,'$[0]')=? AND json_extract(binding,'$[1]')=?",
        )
        .bind(t.issue)
        .bind(t.project)
        .bind(container)
        .bind(database_container)
        .fetch_optional(&mut *tx)
        .await?;
    }
    sqlx::query("INSERT INTO captain_inspections(id,issue,code,version,session,decision_id,state,recipe,task_goal) VALUES(?,?,?,?,?,?,'running',?,?)")
 .bind(id).bind(t.issue).bind(&t.code).bind(t.version).bind(t.session).bind(t.decision_id).bind(serde_json::to_string(&recipe.clone().canonical())?).bind(t.goal_id).execute(&mut *tx).await?;
    // The scheduler excludes live probes. An expired lease permits one synthesis,
    // never a second probe. Only a successful receipt reopens preflight.
    let n=sqlx::query("UPDATE remediation_findings SET inspection_plan=NULL,version=version+1,strategy='preflight_blocked',notice_count=0,notified_at=NULL WHERE issue=? AND code=? AND version=?")
 .bind(t.issue).bind(&t.code).bind(version).execute(&mut *tx).await?;
    ensure!(n.rows_affected() == 1, "Stale reservation");
    tx.commit().await?;
    changed_card(t.issue);
    Ok((t, id, recipe))
}

async fn still_authorized(conn: &mut SqliteConnection, t: &Target) -> Result<bool> {
    Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM captain_inspectable v
        WHERE issue=?1 AND code=?2 AND session=?3 AND version=?4 AND decision_id=?5
        AND (?6 IS NULL OR EXISTS(SELECT 1 FROM active_task_goals d WHERE d.id=?6 AND d.issue=v.issue AND d.project=v.project)))")
        .bind(t.issue).bind(&t.code).bind(t.session).bind(t.version).bind(t.decision_id).bind(t.goal_id).fetch_one(conn).await?)
}

async fn finish(
    pool: &SqlitePool,
    t: &Target,
    id: Uuid,
    observations: Result<Value>,
) -> Result<()> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let current = still_authorized(&mut tx, t).await?;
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
                | "identity_unavailable"
                | "catalog_too_large"
                | "migration_ambiguous"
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
      resolution=CASE WHEN ? THEN '' ELSE resolution END,notice_count=0,notified_at=NULL WHERE issue=? AND code=? AND version=?")
    .bind(state=="observed").bind(state=="observed").bind(t.issue).bind(&t.code).bind(t.version).execute(&mut *tx).await?;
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
    execute(pool, s, claim(pool, s, code, version, choice).await?, None).await
}

async fn execute(
    pool: &SqlitePool,
    s: &Session,
    (t, id, recipe): (Target, Uuid, Recipe),
    metadata_profile: Option<Value>,
) -> Result<Value> {
    let pool = pool.clone();
    let s = s.clone();
    tokio::spawn(async move {
        let result = tokio::time::timeout(Duration::from_secs(35), async {
            let tree = scope::checkout(&pool, &s).await?;
            let automatic=metadata_profile.is_some();
            let profile=match metadata_profile {
                Some(profile)=>profile,
                None=>{
                    // Owner proposal and inspection claim each advanced one version.
                    let raw:Option<String>=sqlx::query_scalar(
                        "SELECT snapshot FROM captain_runtime WHERE decision_id=? AND session=? AND version=? AND snapshot IS NOT NULL")
                        .bind(t.decision_id).bind(t.session).bind(t.version-2).fetch_optional(&pool).await?;
                    raw.map(|raw|serde_json::from_str(&raw)).transpose()?.unwrap_or_default()
                }
            };
            let binding=discovery::recheck(&profile,&recipe,&tree,automatic).await?;
            let current=still_authorized(&mut *pool.acquire().await?,&t).await?;
            ensure!(current && Policy::current().remediation.enabled,"Reservation changed");
            let facts=observe(&recipe).await?;
            ensure!(binding==discovery::recheck(&profile,&recipe,&tree,automatic).await?,"runtime_changed");
            ensure!(
                tree == scope::checkout(&pool, &s).await?,
                "Checkout changed"
            );
            Ok::<_, anyhow::Error>(json!({"facts":facts,"checkout":tree,"binding":binding}))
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
    let list:Vec<String>=sqlx::query_scalar("SELECT json_object('id',lower(hex(g.id)),'project',p.name,
        'code',g.code,'scope',g.scope,'target',lower(hex(g.target)),'decision',g.decision,
        'recipe',json(g.resource),'expires',g.expires) FROM captain_resource_grants g JOIN projects p ON p.id=g.project
        WHERE g.expires IS NULL OR g.expires>unixepoch() ORDER BY p.name,g.code,g.scope").fetch_all(pool).await?;
    Ok(Value::Array(
        list.into_iter()
            .map(|s| serde_json::from_str(&s))
            .collect::<serde_json::Result<Vec<_>>>()?,
    ))
}
pub async fn revoke(pool: &SqlitePool, id: Uuid) -> Result<Value> {
    let n = sqlx::query("DELETE FROM captain_resource_grants WHERE id=?")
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
            sqlx::query("DELETE FROM captain_resource_grants WHERE project=? AND code=? AND decision=? AND target IN (?,?,?,?)")
                .bind(t.project).bind(&code).bind(t.decision).bind(t.project).bind(t.issue).bind(t.session).bind(t.decision_id).execute(&mut *tx).await?;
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

    #[tokio::test]
    async fn resource_grants_only_cover_verified_subsets() {
        use authority::Authority::*;
        let (pool, s) = reserved().await;
        let mut tx = pool.begin().await.unwrap();
        let mut t = target(&mut tx, s.id, CODE, 2).await.unwrap();
        let a = "a".repeat(64);
        let b = "b".repeat(64);
        let profile = json!({"state":"identified","checkout_digest":"c".repeat(64),"container":a,"database":{"state":"candidate_only","database_container":b}});
        let request = |tables: &[&str]| Recipe::Catalog {
            container: a.clone(),
            database_container: b.clone(),
            tables: tables.iter().map(|v| v.to_string()).collect(),
        };
        let r = request(&["daily_loss_baselines"]);
        assert!(request(&["x';delete"]).validate().is_err());
        assert!(request(&[]).validate().is_err());
        assert!(
            grants::evaluate(&mut tx, &t, &r, &Value::Null)
                .await
                .is_err()
        );
        assert_eq!(
            grants::evaluate(&mut tx, &t, &r, &profile).await.unwrap(),
            Owner
        );
        grants::remember(
            &mut tx,
            &t,
            "issue",
            t.issue,
            &request(&["daily_loss_baselines", "other"]),
        )
        .await
        .unwrap();
        t.session = Uuid::new_v4();
        assert_eq!(
            grants::evaluate(&mut tx, &t, &r, &profile).await.unwrap(),
            Automatic
        );
        assert_eq!(
            grants::evaluate(&mut tx, &t, &request(&["unapproved"]), &profile)
                .await
                .unwrap(),
            Owner
        );
        let original = t.issue;
        t.issue = Uuid::new_v4();
        assert_eq!(
            grants::evaluate(&mut tx, &t, &r, &profile).await.unwrap(),
            Owner
        );
        t.issue = original;
        sqlx::query("UPDATE captain_resource_grants SET expires=0")
            .execute(&mut *tx)
            .await
            .unwrap();
        assert_eq!(
            grants::evaluate(&mut tx, &t, &r, &profile).await.unwrap(),
            Owner
        );
        grants::remember(&mut tx, &t, "issue", t.issue, &r)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        let list = rules(&pool).await.unwrap();
        let id = Uuid::parse_str(list[0]["id"].as_str().unwrap()).unwrap();
        revoke(&pool, id).await.unwrap();
        assert_eq!(rules(&pool).await.unwrap(), json!([]));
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
        assert_eq!(item["notice_count"], 0);
        assert_eq!(item["can_inspect"], true);
        assert!(claim(&p, &s, CODE.into(), 3, None).await.is_err());
        propose(&p, &s, CODE.into(), 3, recipe()).await.unwrap();
    }
    #[tokio::test]
    async fn automatic_metadata_rechecks_checkout_and_never_spends_a_grant() {
        let (pool, s) = reserved().await;
        let id = "a".repeat(64);
        let recipe = Recipe::Container {
            container: id.clone(),
        };
        let profile = json!({"state":"identified","container":id,"suggestion":recipe,"checkout_digest":"b".repeat(64)});
        sqlx::query(
            "INSERT INTO captain_runtime(decision_id,session,version,checked,snapshot,next_check)
            SELECT decision_id,session,version,unixepoch(),?,unixepoch()+90 FROM captain_discoverable",
        )
        .bind(profile.to_string())
        .execute(&pool)
        .await
        .unwrap();
        // No repository is attached. The mismatch must stop before Docker is contacted.
        let state = propose(&pool, &s, CODE.into(), 2, recipe.clone())
            .await
            .unwrap();
        let item = &state["items"][0];
        assert!(item["inspection_plan"].is_null());
        assert_eq!(item["inspection"]["state"], "failed");
        assert_eq!(item["notice_count"], 0);
        assert_eq!(item["grant_once"], true);
        assert_eq!(item["attempts"], 0);
        assert!(propose(&pool, &s, CODE.into(), 2, recipe).await.is_err());
    }

    #[tokio::test]
    async fn overlapping_discovery_never_creates_an_owner_prompt() {
        let (p, s) = reserved().await;
        sqlx::query("INSERT INTO captain_runtime(decision_id,session,version,next_check,lease)
            SELECT decision_id,session,version-1,unixepoch()+45,randomblob(16) FROM captain_discoverable")
            .execute(&p).await.unwrap();
        let error = propose(
            &p,
            &s,
            CODE.into(),
            2,
            Recipe::Container {
                container: "d".repeat(64),
            },
        )
        .await
        .unwrap_err();
        assert!(error.to_string().contains("DISCOVERY_RUNNING"));
        let state = status(&p, s.id).await.unwrap();
        assert_eq!(state["items"][0]["version"], 2);
        assert!(state["items"][0]["inspection_plan"].is_null());
    }

    #[test]
    fn database_metadata_receipt_is_not_connection_evidence() {
        let db = "d".repeat(64);
        let mut entry = json!({"recipe":{"type":"container","container":db},"expires":chrono::Utc::now().timestamp()+60,
            "data":{"binding":{"metadata":db},"facts":{"image":"a","started":"now"}}});
        let mut runtime = json!({"state":"identified","checkout_digest":"a".repeat(64),"container":"b".repeat(64),
            "database":{"state":"candidate_only","database_container":db,"image":"a","started":"now"}});
        entry["data"]["checkout"] = runtime["checkout_digest"].clone();
        assert_eq!(reason(&entry, &runtime), "EVIDENCE_AVAILABLE");
        runtime["database"]["started"] = json!("later");
        assert_eq!(reason(&entry, &runtime), "TARGET_CHANGED");
        runtime["database"]["state"] = json!("ambiguous_or_unreachable");
        assert_eq!(reason(&entry, &runtime), "TARGET_CHANGED");
    }

    #[tokio::test]
    async fn pending_metadata_is_scoped_and_cannot_repeat_after_a_failure() {
        let (p, s) = reserved().await;
        let db = "b".repeat(64);
        let r = Recipe::Container {
            container: db.clone(),
        };
        let profile = json!({"state":"identified","container":"a".repeat(64),"checkout_digest":"b".repeat(64),
            "database":{"state":"candidate_only","database_container":db}});
        sqlx::query(
            "INSERT INTO captain_runtime(decision_id,session,version,checked,snapshot)
            SELECT decision_id,session,version,0,? FROM captain_discoverable",
        )
        .bind(profile.to_string())
        .execute(&p)
        .await
        .unwrap();
        let plan = json!({"version":3,"recipe":r});
        sqlx::query("UPDATE remediation_findings SET version=3,inspection_plan=?,strategy='preflight_blocked',notice_count=2")
            .bind(plan.to_string()).execute(&p).await.unwrap();
        resume_delegated(&p, Some(Uuid::new_v4())).await.unwrap();
        assert_eq!(
            status(&p, s.id).await.unwrap()["items"][0]["inspection_plan"],
            json!(r)
        );
        // Mismatched checkout stops before contacting Docker.
        resume_delegated(&p, None).await.unwrap();
        let result = status(&p, s.id).await.unwrap();
        let item = &result["items"][0];
        assert!(item["inspection_plan"].is_null());
        assert_eq!(item["inspection"]["state"], "failed");
        assert_eq!(item["grant_once"], true);
        resume_delegated(&p, None).await.unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM captain_inspections")
                .fetch_one(&p)
                .await
                .unwrap(),
            1
        );
    }
    #[tokio::test]
    async fn pending_port_check_is_never_an_automatic_metadata_read() {
        let (p, s) = reserved().await;
        propose(&p, &s, CODE.into(), 2, recipe()).await.unwrap();
        resume_delegated(&p, None).await.unwrap();
        let item = &status(&p, s.id).await.unwrap()["items"][0];
        assert_eq!(item["inspection_plan"], json!(recipe()));
        assert_eq!(item["coordination"], "awaiting_owner");
    }

    #[test]
    fn only_identified_container_metadata_is_automatic() {
        let id = "a".repeat(64);
        let recipe = Recipe::Container {
            container: id.clone(),
        };
        let mut profile = json!({"state":"identified","container":id,"suggestion":recipe,"checkout_digest":"b".repeat(64)});
        assert!(local_metadata(&recipe, &profile));
        let db = Recipe::Container {
            container: "d".repeat(64),
        };
        let sibling = Recipe::Container {
            container: "e".repeat(64),
        };
        profile["database"] = json!({"state":"candidate_only","database_container":"d".repeat(64)});
        profile["services"] = json!([{"container":"e".repeat(64)}]);
        profile["suggestion"] = json!({"type":"image","ports":[18080]});
        assert!(local_metadata(&recipe, &profile));
        assert!(local_metadata(&db, &profile));
        assert!(local_metadata(&sibling, &profile));
        profile["database"]["state"] = json!("ambiguous_or_unreachable");
        assert!(!local_metadata(&db, &profile));
        for other in [
            Recipe::Container {
                container: "c".repeat(64),
            },
            Recipe::Image {
                image: "sha256:abc".into(),
                ports: vec![18080],
            },
            Recipe::Postgres {
                container: id,
                database_container: "b".repeat(64),
                database: "db".into(),
                role: "role".into(),
            },
        ] {
            profile["suggestion"] = json!(other);
            assert!(!local_metadata(&other, &profile));
        }
        profile["suggestion"] = json!(recipe);
        profile["state"] = json!("ambiguous_checkout");
        assert!(!local_metadata(&recipe, &profile));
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
    async fn container_then_postgres_shares_plan_across_concurrent_requests() {
        let (p, s) = reserved().await;
        let worker = "a".repeat(64);
        let (t, id, _) = claim(
            &p,
            &s,
            CODE.into(),
            2,
            Some((
                Recipe::Container {
                    container: worker.clone(),
                },
                DurationScope::Once,
            )),
        )
        .await
        .unwrap();
        finish(
            &p,
            &t,
            id,
            Ok(json!({"checkout":null,"facts":{"started":"today","image":"a"}})),
        )
        .await
        .unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM captain_discoverable")
                .fetch_one(&p)
                .await
                .unwrap(),
            1
        );
        let db = Recipe::Postgres {
            container: worker,
            database_container: "b".repeat(64),
            database: "trading".into(),
            role: "trading".into(),
        };
        let (a, b) = tokio::join!(
            propose(&p, &s, CODE.into(), 4, db.clone()),
            propose(&p, &s, CODE.into(), 4, db.clone())
        );
        for result in [a, b] {
            let row = &result.unwrap()["items"][0];
            assert_eq!(row["version"], 5);
            assert_eq!(row["inspection_plan"], json!(db));
            assert_eq!(row["can_propose_inspection"], false);
            assert_eq!(row["can_inspect"], true);
            assert_eq!(row["inspection_history"][0]["recipe"]["type"], "container");
            assert_eq!(row["inspection_reason"], "APPROVAL_REQUIRED");
            assert_eq!(row["grant_once"], true);
        }
        assert!(propose(&p, &s, CODE.into(), 5, recipe()).await.is_err());
        let (t, id, _) = claim(
            &p,
            &s,
            CODE.into(),
            5,
            Some((db.clone(), DurationScope::Once)),
        )
        .await
        .unwrap();
        finish(
            &p,
            &t,
            id,
            Ok(json!({"checkout":null,"facts":{"matching_connections":1}})),
        )
        .await
        .unwrap();
        let row = &status(&p, s.id).await.unwrap()["items"][0];
        assert_eq!(row["inspection_history"].as_array().unwrap().len(), 2);
        assert_eq!(row["inspection_history"][0]["recipe"]["type"], "postgres");
        let mut other = db;
        if let Recipe::Postgres { role, .. } = &mut other {
            *role = "another".into();
        }
        assert_eq!(
            propose(&p, &s, CODE.into(), 7, other).await.unwrap()["items"][0]["version"],
            8
        );
    }
    #[tokio::test]
    async fn port_order_reuses_receipt_until_expiry() {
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
        finish(
            &p,
            &t,
            id,
            Ok(json!({"checkout":null,"facts":{"released":true}})),
        )
        .await
        .unwrap();
        let mut reversed = recipe();
        if let Recipe::Image { ports, .. } = &mut reversed {
            ports.reverse();
        }
        let v = propose(&p, &s, CODE.into(), 4, reversed).await.unwrap();
        assert_eq!(v["proposal_result"]["reason"], "EVIDENCE_AVAILABLE");
        assert_eq!(v["items"][0]["version"], 4);
        sqlx::query("UPDATE captain_inspections SET started=unixepoch()-600")
            .execute(&p)
            .await
            .unwrap();
        assert_eq!(
            status(&p, s.id).await.unwrap()["items"][0]["inspection_reason"],
            "EVIDENCE_EXPIRED"
        );
        assert_eq!(
            propose(&p, &s, CODE.into(), 4, recipe()).await.unwrap()["items"][0]["version"],
            5
        );
    }
    #[tokio::test]
    async fn prior_version_without_active_receipt_cannot_block_a_new_plan() {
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
        finish(
            &p,
            &t,
            id,
            Ok(json!({"checkout":null,"facts":{"released":true}})),
        )
        .await
        .unwrap();
        sqlx::query(
            "UPDATE remediation_findings SET version=version+1,strategy='preflight_blocked'",
        )
        .execute(&p)
        .await
        .unwrap();
        let state = status(&p, s.id).await.unwrap();
        let item = &state["items"][0];
        assert!(item["inspection"].is_null());
        assert_eq!(item["inspection_history"][0]["version"], 4);
        assert_eq!(item["can_propose_inspection"], true);
        assert_eq!(
            propose(&p, &s, CODE.into(), 5, recipe()).await.unwrap()["items"][0]["version"],
            6
        );
    }
    #[test]
    fn network_change_with_same_count_invalidates_identity_without_exposing_addresses() {
        let mut m = Metadata {
            id: "worker".into(),
            image: "image".into(),
            running: true,
            started: "today".into(),
            mounts: 0,
            networks: std::collections::BTreeMap::from([("local".into(), "172.16.0.2".into())]),
        };
        let original = m.facts();
        assert!(!original.to_string().contains("172.16."));
        m.networks.insert("local".into(), "172.16.0.3".into());
        assert_ne!(original, m.facts());
    }

    #[test]
    fn changed_runtime_and_legacy_are_not_current() {
        let mut entry = json!({"recipe":{"type":"container","container":"a"},"expires":i64::MAX,"data":{"checkout":"abc","facts":{"started":"yesterday","image":"a"}}});
        assert_eq!(
            reason(
                &entry,
                &json!({"state":"identified","container":"a","started":"today","image":"a"})
            ),
            "TARGET_CHANGED"
        );
        assert_eq!(
            reason(&entry, &json!({"checkout_digest":"def"})),
            "TARGET_CHANGED"
        );
        let unrelated = json!({"state":"identified","container":"other"});
        assert_eq!(reason(&entry, &unrelated), "EVIDENCE_AVAILABLE");
        entry["data"]["binding"] = json!({"worker":true});
        assert_eq!(reason(&entry, &unrelated), "TARGET_CHANGED");
        entry["recipe"] = Value::Null;
        assert_eq!(reason(&entry, &Value::Null), "HISTORICAL");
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
        assert_eq!(
            propose(&p, &s, CODE.into(), 3, recipe()).await.unwrap()["items"][0]["version"],
            3
        );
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
        assert_eq!(
            propose(&p, &s, CODE.into(), 3, recipe()).await.unwrap()["items"][0]["version"],
            3
        );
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
