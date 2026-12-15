//! Bounded local observations for reserved external work. No probes run from a status read.
use super::*;
use crate::services::verification::git;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    time::Duration,
};

#[derive(sqlx::FromRow)]
struct Work {
    issue: Uuid,
    project: Uuid,
    session: Uuid,
    code: String,
    decision_id: Uuid,
    decision: String,
    goal: String,
    project_name: String,
    version: i64,
}

#[derive(Deserialize, Debug, Clone)]
struct Container {
    id: String,
    service: String,
    root: PathBuf,
    image: String,
    started: String,
    networks: std::collections::BTreeMap<String, String>,
    mounts: usize,
}
fn slug(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 100
        && name.as_bytes()[0].is_ascii_alphanumeric()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
}
fn hex(s: &str, n: usize) -> bool {
    s.len() == n
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
fn tokens(s: &str) -> impl Iterator<Item = &str> {
    s.split(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_')
}
fn ports(decision: &str) -> Vec<u16> {
    // A hint for an approval, never a port reservation.
    let Some((_, tail)) = decision.split_once("127.0.0.1:") else {
        return vec![];
    };
    let mut ports = BTreeSet::new();
    for part in tail.split(':').take(5) {
        let digits: String = part.chars().take_while(char::is_ascii_digit).collect();
        let Ok(p) = digits.parse::<u16>() else { break };
        if p < 1024 {
            return vec![];
        }
        ports.insert(p);
        if part[digits.len()..].contains(['\n', '.', '/', ';']) {
            break;
        }
    }
    if ports.len() > 4 {
        return vec![];
    }
    ports.into_iter().collect()
}

async fn inventory(project: &str) -> Result<Vec<Container>> {
    ensure!(slug(project), "Invalid Compose project");
    let docker = offline::Docker(tempfile::tempdir()?);
    let label = format!("label=com.docker.compose.project={project}");
    let raw = docker
        .call(
            &[
                "ps",
                "--no-trunc",
                "--filter",
                &label,
                "--format",
                "{{.ID}}",
            ],
            3,
        )
        .await?;
    let ids: Vec<_> = raw.lines().collect();
    if ids.is_empty() {
        return Ok(vec![]);
    }
    ensure!(
        ids.len() <= 32 && ids.iter().all(|id| hex(id, 64)),
        "Unexpected container list"
    );
    let mut args = vec![
        "container",
        "inspect",
        "--format",
        r#"{"id":{{json .Id}},"service":{{json (index .Config.Labels "com.docker.compose.service")}},"root":{{json (index .Config.Labels "com.docker.compose.project.working_dir")}},"image":{{json .Image}},"started":{{json .State.StartedAt}},"mounts":{{len .Mounts}},"networks":{ {{range $k,$v := .NetworkSettings.Networks}}{{json $k}}:{{json $v.NetworkID}},{{end}}"":""},"running":{{json .State.Running}}}"#,
    ];
    args.extend(&ids);
    let raw = docker.call(&args, 4).await?;
    ensure!(raw.len() < 256 * 1024, "Inventory too large");
    let mut rows = Vec::new();
    for line in raw.lines() {
        let v: Value = serde_json::from_str(line)?;
        if v["running"] != true {
            continue;
        }
        let mut c: Container = serde_json::from_value(v)?;
        c.networks.remove("");
        ensure!(
            ids.contains(&c.id.as_str())
                && slug(&c.service)
                && c.root.is_absolute()
                && c.image.strip_prefix("sha256:").is_some_and(|s| hex(s, 64))
                && c.networks.values().all(|s| hex(s, 64)),
            "Invalid runtime identity"
        );
        rows.push(c);
    }
    rows.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(rows)
}

#[derive(Deserialize)]
struct Manifest {
    git_sha: String,
    image_ids: std::collections::BTreeMap<String, String>,
}
async fn release(root: &Path, repo: &Path) -> Option<Manifest> {
    // Only a fixed file in a direct child of the owner's ops directory.
    let ops = dirs::home_dir()?.join("ops").canonicalize().ok()?;
    if root.parent() != Some(ops.as_path()) || root.canonicalize().ok()? != root {
        return None;
    }
    let file = root.join("release-manifest.json");
    let meta = file.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > 65536 {
        return None;
    }
    let m: Manifest = serde_json::from_slice(&tokio::fs::read(file).await.ok()?).ok()?;
    if !hex(&m.git_sha, 40) && !hex(&m.git_sha, 64) {
        return None;
    }
    let actual = git(
        repo,
        &[
            "rev-parse",
            "--verify",
            &format!("{}^{{commit}}", m.git_sha),
        ],
    )
    .await
    .ok()?;
    (actual.trim() == m.git_sha).then_some(m)
}

fn resolve(
    work: &Work,
    rows: &[Container],
    release: Option<&Manifest>,
    hint: Option<&str>,
) -> Value {
    let d = work.decision.to_ascii_lowercase();
    let g = work
        .goal
        .lines()
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let ports = ports(&d);
    let workers: Vec<_> = rows
        .iter()
        .filter(|c| !c.service.starts_with("postgres"))
        .collect();
    // Text only ranks service hints. It cannot enable a probe or expand a grant.
    let named = |text: &str| {
        workers
            .iter()
            .copied()
            .filter(|c| tokens(text).any(|x| x == c.service))
            .collect::<Vec<_>>()
    };
    let mut selected = named(&d);
    if selected.is_empty() || !ports.is_empty() {
        let by_title = named(&g);
        if !by_title.is_empty() {
            selected = by_title;
        }
    }
    if selected.is_empty() && workers.len() == 1 {
        selected.push(workers[0]);
    }
    if selected.is_empty()
        && let Some(id) = hint
    {
        selected.extend(workers.iter().copied().filter(|c| c.id == id));
    }
    let [worker] = selected.as_slice() else {
        return json!({"state":"ambiguous_service","matches":selected.len(), "services":workers.iter().map(|c| &c.service).collect::<BTreeSet<_>>()});
    };
    let trusted_image = |c: &Container| {
        release.is_none_or(|m| {
            m.image_ids.iter().any(|(key, image)| {
                !key.starts_with("rollback")
                    && !key.starts_with("old_")
                    && !key.ends_with("snapshot")
                    && image == &c.image
            })
        })
    };
    if !trusted_image(worker) {
        return json!({"state":"image_mismatch"});
    }
    let topology = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&worker.networks).unwrap_or_default())
    );
    let mut facts = json!({"topology":topology,"state":"identified","service":worker.service,"container":worker.id,
        "started":worker.started,"image":worker.image,"mounts":worker.mounts,"networks":worker.networks.len(),
        "runtime_revision":release.map(|m|&m.git_sha),"suggestion":{"type":"container","container":worker.id}});
    if !ports.is_empty() {
        facts["suggestion"] = json!({"type":"image","image":worker.image,"ports":ports});
    }
    facts["database"] = database_candidate(worker, rows);
    // Siblings are eligible only inside this verified deployment. Never expose
    // paths, environment, IP addresses or unrelated Compose projects.
    facts["services"] = json!(workers.iter().filter(|c| c.id!=worker.id && c.root==worker.root && trusted_image(c))
        .map(|c|json!({"service":c.service,"container":c.id,"image":c.image,"started":c.started})).collect::<Vec<_>>());

    facts
}

fn database_candidate(worker: &Container, rows: &[Container]) -> Value {
    let candidates: Vec<_> = rows
        .iter()
        .filter(|c| {
            c.service.starts_with("postgres")
                && c.root == worker.root
                && c.networks
                    .values()
                    .any(|id| worker.networks.values().any(|v| v == id))
        })
        .collect();
    match candidates.as_slice() {
        [db] if db
            .networks
            .values()
            .filter(|id| worker.networks.values().any(|v| v == *id))
            .count()
            == 1 =>
        {
            json!({"state":"candidate_only","database_container":db.id,"service":db.service,"image":db.image,"started":db.started,"connection_verified":false})
        }
        _ => json!({"state":"ambiguous_or_unreachable","matches":candidates.len()}),
    }
}

// Only direct edges within this project. Never copy prompts, secrets, grants,
// free-form reports or PASS across cards.
async fn related(pool: &SqlitePool, w: &Work, tree: &str, profile: &Value) -> Result<Vec<Value>> {
    let rows:Vec<(String,bool,Option<String>,Option<String>)>=sqlx::query_as(
        "SELECT i.simple_id,ps.is_terminal,
        (SELECT j.observed FROM captain_inspections j JOIN remediation_findings f
         ON f.issue=j.issue AND f.code=j.code AND f.version=j.version
         WHERE j.issue=i.id AND j.state='observed' AND j.started>unixepoch()-600
         AND json_extract(j.observed,'$.checkout')=?3 ORDER BY j.started DESC LIMIT 1),
        (SELECT json_extract(h.offline_setup,'$.revision') FROM remediation_scope_history h
         WHERE h.issue=i.id AND h.offline_setup!='' AND json_extract(h.offline_setup,'$.state')='verified'
         ORDER BY h.version DESC LIMIT 1)
        FROM issues i JOIN project_statuses ps ON ps.id=i.status_id
        WHERE i.project_id=?1 AND i.id<>?2 AND (i.parent_issue_id=?2 OR i.id=(SELECT parent_issue_id FROM issues WHERE id=?2)
        OR EXISTS(SELECT 1 FROM issue_relationships r WHERE r.relationship_type='blocking'
        AND ((r.issue_id=i.id AND r.related_issue_id=?2) OR (r.issue_id=?2 AND r.related_issue_id=i.id))))
        ORDER BY i.simple_id LIMIT 12")
        .bind(w.project).bind(w.issue).bind(tree).fetch_all(pool).await?;
    Ok(rows
        .into_iter()
        .map(|(card, terminal, raw, revision)| {
            let mut v = json!({"card":card,"terminal":terminal});
            if let Some(rev) = revision.filter(|s| hex(s, 40) || hex(s, 64)) {
                v["historical_offline_revision"] = json!(rev)
            }
            if let Some(record) = raw.and_then(|s| serde_json::from_str::<Value>(&s).ok()) {
                let facts = &record["facts"];
                // Same immutable image is reusable. Availability, ownership and
                // readiness must always be checked again.
                if facts["image"].is_string() && facts["image"] == profile["image"] {
                    v["observed_image"] = facts["image"].clone();
                    if facts["started"].is_string() && facts["started"] == profile["started"] {
                        v["matching_start"] = facts["started"].clone();
                    }
                }
            }
            v
        })
        .collect())
}

// Share only short-lived Compose metadata. Each workspace resolves its own
// checkout, scope, manifest and evidence. Probes always use live inventory.
async fn project_inventory(project: Uuid, repo: &Path, name: &str) -> Result<Vec<Container>> {
    use moka::future::Cache;
    use std::sync::LazyLock;
    type Inventory = Cache<(Uuid, PathBuf, String), Vec<Container>>;
    static CACHE: LazyLock<Inventory> = LazyLock::new(|| {
        Cache::builder()
            .max_capacity(32)
            .time_to_live(Duration::from_secs(15))
            .build()
    });
    CACHE
        .try_get_with((project, repo.to_owned(), name.to_owned()), inventory(name))
        .await
        .map_err(|_| anyhow::anyhow!("Local inventory unavailable"))
}

async fn project_runtime(w: &Work, repo: &Path, checkout: &Path, hint: Option<&str>) -> Value {
    let mut names = BTreeSet::new();
    for name in [
        repo.file_name().and_then(|n| n.to_str()).unwrap_or(""),
        &w.project_name,
    ] {
        if slug(name) {
            names.insert(name.to_ascii_lowercase());
        }
    }
    let mut found = None;
    let mut unresolved = json!({"state":"no_matching_runtime"});
    for name in names {
        let Ok(rows) = project_inventory(w.project, repo, &name).await else {
            return json!({"state":"docker_unavailable"});
        };
        for root in rows.iter().map(|c| &c.root).collect::<BTreeSet<_>>() {
            let manifest = if root == repo || root == checkout {
                None
            } else {
                let Some(m) = release(root, repo).await else {
                    continue;
                };
                Some(m)
            };
            let group: Vec<_> = rows.iter().filter(|c| &c.root == root).cloned().collect();
            let mut item = resolve(w, &group, manifest.as_ref(), hint);
            if item["state"] != "identified" {
                unresolved = item;
                continue;
            }
            if found.is_some() {
                return json!({"state":"ambiguous_deployment"});
            }
            item["compose_project"] = json!(name);
            found = Some(item);
        }
    }
    found.unwrap_or(unresolved)
}

pub(super) async fn task_profile(pool: &SqlitePool, session: Uuid, id: Uuid) -> Result<Value> {
    let work = sqlx::query_as::<_, Work>(
        "SELECT d.issue,d.project,d.crew AS session,d.goal AS code,
        d.id AS decision_id,'' AS decision,'' AS goal,p.name AS project_name,0 AS version
        FROM runnable_task_goals d JOIN projects p ON p.id=d.project
        WHERE d.crew=? AND d.id=? AND d.goal='schema' AND d.result IS NULL",
    )
    .bind(session)
    .bind(id)
    .fetch_one(pool)
    .await?;
    scan(pool, &work).await
}

async fn scan(pool: &SqlitePool, w: &Work) -> Result<Value> {
    if sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM remediation_findings WHERE issue=? AND code=? AND version=? AND json_extract(NULLIF(resolution,''),'$.dependency')='sub_issues')").bind(w.issue).bind(&w.code).bind(w.version).fetch_one(pool).await?{
        return Ok(json!({"state":"waiting_for_children"}))
    }
    let session = Session::find_by_id(pool, w.session)
        .await?
        .context("Session missing")?;
    let hints = environment::hints(pool, session.workspace_id).await;
    // A missing second checkout cannot turn a multi-repository task into a unique match.
    let links =
        db::models::workspace_repo::WorkspaceRepo::find_by_workspace_id(pool, session.workspace_id)
            .await?;
    if links.len() != 1 {
        return Ok(
            json!({"state":"ambiguous_checkout","related":related(pool,w,"",&Value::Null).await?}),
        );
    }
    let linked: Vec<_> = hints
        .iter()
        .filter(|v| v["git"]["linked"] == true && v["repo_id"] == json!(links[0].repo_id))
        .collect();
    let [hint] = linked.as_slice() else {
        return Ok(
            json!({"state":"ambiguous_checkout","related":related(pool,w,"",&Value::Null).await?}),
        );
    };
    let repo = Path::new(hint["repository"].as_str().context("No repository")?);
    let checkout = Path::new(hint["checkout"].as_str().context("No checkout")?);
    let tree = recovery::tree(pool, &session).await?;
    let mut tools = Vec::new();
    for tool in ["docker", "node", "pnpm", "python3", "cargo", "git"] {
        if which::which(tool).is_ok() {
            tools.push(tool)
        }
    }
    // Carry only a unique, recent project service ID across decisions and
    // worktrees. Rebuild every fact from trusted roots and live inventory.
    let ids:Vec<String>=sqlx::query_scalar("SELECT DISTINCT json_extract(r.snapshot,'$.container')
        FROM captain_runtime r JOIN remediation_decisions d ON d.id=r.decision_id JOIN issues i ON i.id=d.issue
        WHERE i.project_id=? AND r.checked>unixepoch()-600 AND json_extract(r.snapshot,'$.state')='identified'
        AND json_type(r.snapshot,'$.container')='text' LIMIT 2").bind(w.project).fetch_all(pool).await?;
    let prior = match ids.as_slice() {
        [id] if hex(id, 64) => Some(id.as_str()),
        _ => None,
    };
    let mut profile = project_runtime(w, repo, checkout, prior).await;
    let head = &hint["git"]["checkout_head"];
    if profile["runtime_revision"].is_string() && head.is_string() {
        profile["same_revision"] = json!(profile["runtime_revision"] == *head);
    }
    if profile["database"]["state"] == "candidate_only" && profile["state"] == "identified" {
        profile["capabilities"] = json!([{"type":"catalog","container":profile["container"],"database_container":profile["database"]["database_container"],"requires":["tables"],"effect":"read_schema"}]);
    }
    profile["tools"] = json!(tools);
    profile["checkout_revision"] = hint["git"]["checkout_head"].clone();
    profile["checkout_digest"] = json!(tree);
    profile["related"] = json!(related(pool, w, &tree, &profile).await?);
    Ok(profile)
}

// A user can approve much later. Never retarget a previously proposed check.
fn matches_runtime(profile: &Value, rows: &[Container], bind_db: bool) -> bool {
    let Some(worker) = rows.iter().find(|c| profile["container"] == c.id) else {
        return false;
    };
    let topology = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&worker.networks).unwrap_or_default())
    );
    worker.started == profile["started"]
        && worker.image == profile["image"]
        && topology == profile["topology"]
        && (!bind_db || database_candidate(worker, rows) == profile["database"])
}

pub(super) fn metadata_target<'a>(p: &'a Value, id: &str) -> Option<&'a Value> {
    if p["state"] != "identified"
        || !hex(id, 64)
        || !p["checkout_digest"].as_str().is_some_and(|s| hex(s, 64))
    {
        return None;
    }
    if p["container"] == id {
        return Some(p);
    }
    let db = &p["database"];
    if db["state"] == "candidate_only" && db["database_container"] == id {
        return Some(db);
    }
    p["services"]
        .as_array()?
        .iter()
        .find(|v| v["container"] == id)
}

// A prior snapshot supplies identity only. Check the live Compose group on both
// sides of the read, including the original worker and unique DB network.
async fn metadata_binding(p: &Value, id: &str, tree: &Value) -> Result<Value> {
    ensure!(p["checkout_digest"] == *tree, "runtime_changed");
    let pin = metadata_target(p, id).context("runtime_changed")?;
    let rows = inventory(p["compose_project"].as_str().context("runtime_changed")?).await?;
    let db = pin["database_container"] == id;
    ensure!(matches_runtime(p, &rows, db), "runtime_changed");
    let worker = rows
        .iter()
        .find(|c| p["container"] == c.id)
        .context("runtime_changed")?;
    ensure!(
        rows.iter().any(|c| c.id == id
            && c.root == worker.root
            && c.image == pin["image"]
            && c.started == pin["started"]
            && c.service == pin["service"]),
        "runtime_changed"
    );
    Ok(json!({"metadata":id,"worker":p["container"]==id,"topology":p["topology"]}))
}

pub(super) async fn recheck(
    p: &Value,
    recipe: &inspection::Recipe,
    tree: &Value,
    automatic: bool,
) -> Result<Value> {
    use inspection::Recipe;
    match recipe {
        Recipe::Catalog {
            container,
            database_container,
            ..
        } => {
            ensure!(
                p["container"] == *container
                    && p["database"]["database_container"] == *database_container,
                "runtime_changed"
            );
            metadata_binding(p, database_container, tree).await?;
            return Ok(
                json!({"worker":true,"database":true,"same_revision":p["same_revision"],"topology":p["topology"]}),
            );
        }
        Recipe::Container { container } if automatic => {
            return metadata_binding(p, container, tree).await;
        }
        _ => ensure!(!automatic, "Invalid automatic resource"),
    }
    if p["state"] != "identified" {
        return Ok(Value::Null);
    }
    // An unrelated DB restart must not invalidate a container-only check.
    let worker = matches!(recipe, inspection::Recipe::Container{container}
        | inspection::Recipe::Postgres{container,..} if p["container"]==*container);
    let image = matches!(recipe, inspection::Recipe::Image{image,..} if p["image"]==*image);
    let database = matches!(recipe, inspection::Recipe::Postgres{database_container,..}
        if p["database"]["database_container"]==*database_container);
    if worker || image || database {
        ensure!(p["checkout_digest"] == *tree, "runtime_changed");
        let rows = inventory(p["compose_project"].as_str().context("runtime_changed")?).await?;
        ensure!(matches_runtime(p, &rows, database), "runtime_changed");
        return Ok(
            json!({"worker":worker,"image":image,"database":database,"topology":p["topology"]}),
        );
    }
    Ok(Value::Null)
}

async fn reserve(
    pool: &SqlitePool,
    project: Option<Uuid>,
    lease: Uuid,
    only: Option<(Uuid, &str, i64)>,
) -> Result<Option<Work>> {
    let (session, code, version) = only
        .map(|(s, c, v)| (Some(s), Some(c), Some(v)))
        .unwrap_or_default();
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let row=sqlx::query_as::<_,Work>("SELECT v.* FROM captain_discoverable v
        LEFT JOIN captain_runtime r ON r.decision_id=v.decision_id
        WHERE (?1 IS NULL OR v.project=?1) AND (?2 IS NULL OR (v.session=?2 AND v.code=?3 AND v.version=?4)) AND (coalesce(r.next_check,0)<=unixepoch() OR (r.lease IS NULL AND (r.version<>v.version OR r.session<>v.session)))
        ORDER BY coalesce(r.checked,0),v.issue LIMIT 1")
        .bind(project).bind(session).bind(code).bind(version).fetch_optional(&mut *tx).await?;
    if let Some(w) = &row {
        sqlx::query(
            "INSERT INTO captain_runtime(decision_id,session,version,next_check,lease)
            VALUES(?,?,?,unixepoch()+45,?) ON CONFLICT(decision_id) DO UPDATE SET
            lease=excluded.lease,next_check=excluded.next_check",
        )
        .bind(w.decision_id)
        .bind(w.session)
        .bind(w.version)
        .bind(lease)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(row)
}

pub(super) fn ready(dependency: api_types::remediation::Dependency, p: &Value) -> bool {
    use api_types::remediation::Dependency::*;
    match dependency {
        SubIssues => p["prerequisites_ready"] == true,
        _ if p["state"] != "identified" => false,
        Runtime => true,
        DatabasePair => p["database"]["state"] == "candidate_only",
        CheckoutDeployed => p["same_revision"] == true,
    }
}

async fn publish(pool: &SqlitePool, w: &Work, lease: Uuid, profile: Value) -> Result<bool> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let plan:Option<String>=sqlx::query_scalar("SELECT NULLIF(resolution,'') FROM remediation_findings WHERE issue=? AND code=? AND version=?")
        .bind(w.issue).bind(&w.code).bind(w.version).fetch_optional(&mut *tx).await?.flatten();
    let plan: Value = plan
        .and_then(|v| serde_json::from_str(&v).ok())
        .unwrap_or_default();
    let dependency = plan["dependency"].as_str().map(str::to_owned);
    let children = dependency.as_deref() == Some("sub_issues");
    let mut profile = profile;
    let mut changed_children = false;
    if children {
        let current = super::coordination::children(&mut tx, w.issue).await?;
        changed_children = super::coordination::changed(&plan["required"], &current);
        let done = !changed_children && !current.is_empty() && current.iter().all(|r| r.terminal);
        profile["prerequisites_ready"] = json!(done);
    }
    let raw = profile.to_string();
    let event = dependency
        .as_ref()
        .map(|key| {
            format!(
                "{}:{key}:{}",
                w.version,
                if changed_children { "review" } else { "ready" }
            )
        })
        .unwrap_or_else(|| raw.clone());
    let fingerprint = format!("{:x}", Sha256::digest(event.as_bytes()));
    let n = sqlx::query(
        "UPDATE captain_runtime SET session=?1,version=?2,checked=unixepoch(),
        next_check=unixepoch()+90,lease=NULL,snapshot=?3
        WHERE decision_id=?4 AND lease=?5 AND EXISTS(SELECT 1 FROM captain_discoverable v
        WHERE v.session=?1 AND v.version=?2 AND v.decision_id=?4 AND v.issue=?6 AND v.code=?7)",
    )
    .bind(w.session)
    .bind(w.version)
    .bind(raw)
    .bind(w.decision_id)
    .bind(lease)
    .bind(w.issue)
    .bind(&w.code)
    .execute(&mut *tx)
    .await?;
    if n.rows_affected() == 0 {
        return Ok(false);
    }
    let useful = children
        || profile["state"] == "identified"
        || profile["related"].as_array().is_some_and(|a| {
            a.iter()
                .any(|v| v["terminal"] == true || v["observed_image"].is_string())
        });
    // An unrelated metadata change cannot satisfy an already diagnosed
    // revision mismatch. A typed dependency always takes precedence.
    let mismatch = dependency.is_none()
        && matches!(plan["cause"].as_str(), Some("setup" | "isolation"))
        && profile["same_revision"] == false
        && sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM captain_inspections WHERE issue=? AND code=? AND session=? AND decision_id=? AND version<=? AND state='observed'
            AND json_extract(CASE WHEN json_valid(recipe) THEN recipe END,'$.type')='catalog' AND json_extract(recipe,'$.container')=? AND json_extract(recipe,'$.database_container')=?
            AND json_extract(CASE WHEN json_valid(observed) THEN observed END,'$.facts.rolled_back')=1)")
            .bind(w.issue).bind(&w.code).bind(w.session).bind(w.decision_id).bind(w.version)
            .bind(profile["container"].as_str()).bind(profile["database"]["database_container"].as_str())
            .fetch_one(&mut *tx).await?;
    let mut wake = false;
    if useful
        && !mismatch
        && (changed_children
            || dependency.as_ref().is_none_or(|key| {
                serde_json::from_value(json!(key)).is_ok_and(|d| ready(d, &profile))
            }))
    {
        let added = sqlx::query(
            "INSERT OR IGNORE INTO captain_runtime_events(decision_id,fingerprint)
            SELECT decision_id,? FROM captain_runtime WHERE decision_id=? AND (wakes<3 OR ?)",
        )
        .bind(fingerprint)
        .bind(w.decision_id)
        .bind(dependency.is_some())
        .execute(&mut *tx)
        .await?;
        if added.rows_affected() == 1 {
            // No grant, strategy, budget or execution changes. Only reopen the
            // notification path for new evidence after a parked preflight.
            wake=sqlx::query("UPDATE remediation_findings SET notice_count=0,notified_at=NULL,notice_execution=NULL,
                strategy=CASE WHEN NOT ? AND json_extract(NULLIF(resolution,''),'$.dependency') IS NOT NULL THEN 'preflight' ELSE strategy END,
                resolution=CASE WHEN NOT ? AND json_extract(NULLIF(resolution,''),'$.dependency') IS NOT NULL THEN '' ELSE resolution END
                WHERE issue=? AND code=? AND version=? AND grant_once=1 AND paused=0
                AND (strategy='preflight_blocked' OR (strategy='preflight' AND notice_count>=2))")
                .bind(changed_children).bind(changed_children).bind(w.issue).bind(&w.code).bind(w.version).execute(&mut *tx).await?.rows_affected()==1;
            if wake {
                sqlx::query("UPDATE captain_runtime SET wakes=wakes+1 WHERE decision_id=?")
                    .bind(w.decision_id)
                    .execute(&mut *tx)
                    .await?;
            }
        }
    }
    tx.commit().await?;
    if wake {
        changed_card(w.issue)
    }
    Ok(wake)
}

pub async fn refresh(pool: &SqlitePool, project: Option<Uuid>) -> Result<()> {
    if Policy::current().remediation.enabled {
        inspection::resume_delegated(pool, project).await?;
    }
    refresh_one(pool, project, None).await
}
pub async fn discover(pool: &SqlitePool, s: &Session, code: &str, version: i64) -> Result<Value> {
    refresh_one(pool, None, Some((s.id, code, version))).await?;
    status(pool, s.workspace_id).await
}
pub(super) async fn refresh_one(
    pool: &SqlitePool,
    project: Option<Uuid>,
    only: Option<(Uuid, &str, i64)>,
) -> Result<()> {
    if !Policy::current().remediation.enabled {
        return Ok(());
    }
    let lease = Uuid::new_v4();
    let Some(w) = reserve(pool, project, lease, only).await? else {
        return Ok(());
    };
    let profile = match tokio::time::timeout(Duration::from_secs(20), scan(pool, &w)).await {
        Ok(Ok(v)) => v,
        _ => json!({"state":"discovery_unavailable"}),
    };
    if Policy::current().remediation.enabled {
        publish(pool, &w, lease, profile).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::tests::{finding, fixture};
    use super::*;

    async fn approve_schema(p: &SqlitePool, id: Uuid, version: i64) -> i64 {
        let brief = json!({"locale":"vi","title":"Kiểm tra cấu trúc","options":[{"id":"inspect","action":"resume","effect":"local_read","scope":"Chỉ đọc cấu trúc","schema_tables":["daily_loss_baselines"],"label":"Đọc cấu trúc"},{"id":"hold","action":"pause","label":"Dừng"}]});
        sqlx::query("UPDATE remediation_findings SET brief=?")
            .bind(brief.to_string())
            .execute(p)
            .await
            .unwrap();
        let choice = |tables: Value| {
            serde_json::from_value(json!({"code":"missing-quote","version":version,"remember":false,"action":"resume","note":"Chỉ đọc cấu trúc","selection":{"locale":"vi","option_id":"inspect","schema_tables":tables}})).unwrap()
        };
        assert!(decide(p, id, choice(json!(["other"]))).await.is_err());
        assert!(decide(p, id, choice(json!([]))).await.is_err());
        decide(p, id, choice(json!(["daily_loss_baselines"])))
            .await
            .unwrap();
        version + 1
    }
    #[tokio::test]
    async fn structured_schema_consent_is_bound_to_one_decision() {
        let (p, id) = blocked().await;
        approve_schema(&p, id, 2).await;
        let item = &status(&p, id).await.unwrap()["items"][0];
        assert_eq!(
            item["authorized_schema_tables"],
            json!(["daily_loss_baselines"])
        );
        assert_eq!(item["execution"]["mode"], "investigate");
        assert_eq!(item["execution"]["dispatch"], false);
        let rules = inspection::rules(&p).await.unwrap();
        assert_eq!(rules[0]["scope"], "decision");
        assert_eq!(
            rules[0]["recipe"]["tables"],
            json!(["daily_loss_baselines"])
        );
        assert_eq!(
            status(&p, id).await.unwrap()["items"][0]["auto_inspect"],
            false
        );
        decide(&p,id,serde_json::from_value(json!({"action":"resume","code":"missing-quote","version":3,"note":"Chỉ đọc cấu trúc","remember":false})).unwrap()).await.unwrap();
        assert!(status(&p, id).await.unwrap()["items"][0]["authorized_schema_tables"].is_null());
    }
    async fn blocked() -> (SqlitePool, Uuid) {
        let (p, id) = fixture().await;
        let s = Session::find_by_id(&p, id).await.unwrap().unwrap();
        report_for_session(&p, &s, finding("EXTERNAL_LIMIT"))
            .await
            .unwrap();
        decide(&p,id,serde_json::from_value(json!({"action":"resume","code":"missing-quote","version":1,"note":"inspect local Docker runner PostgreSQL metadata","remember":false})).unwrap()).await.unwrap();
        sqlx::query("UPDATE remediation_findings SET notice_count=2,strategy='preflight_blocked',resolution=json_object('cause','setup','next_step','Verify the selected deployment','wake_when','Runtime identity available')").execute(&p).await.unwrap();
        (p, id)
    }
    async fn take(p: &SqlitePool) -> (Work, Uuid) {
        sqlx::query("UPDATE captain_runtime SET next_check=0")
            .execute(p)
            .await
            .unwrap();
        let l = Uuid::new_v4();
        (reserve(p, None, l, None).await.unwrap().unwrap(), l)
    }
    #[tokio::test]
    async fn child_plan_and_parent_pause_are_checked_on_every_turn() {
        let (p, id) = blocked().await;
        let child = Uuid::new_v4();
        for q in [
            "INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title,parent_issue_id) VALUES(?2,?1,2,'REM-2',?1,'Plan',?1)",
            "INSERT INTO workspaces(id,branch) VALUES(?2,'child')",
            "INSERT INTO issue_workspaces(id,issue_id,workspace_id) VALUES(?2,?2,?2)",
            "INSERT INTO sessions(id,workspace_id) VALUES(?2,?2)",
        ] {
            sqlx::query(q)
                .bind(id)
                .bind(child)
                .execute(&p)
                .await
                .unwrap();
        }
        let b = boundary(&p, child).await.unwrap();
        assert!(b.scoped && b.planning && !b.held);
        assert!(live_blocked(&p, child).await.unwrap());
        let child_session = Session::find_by_id(&p, child).await.unwrap().unwrap();
        let action_for_child = super::super::tests::action("CODEX");
        let start = || prepare(&p, &child_session, Uuid::new_v4(), &action_for_child, false);
        assert!(start().await.unwrap().is_some());
        sqlx::query("UPDATE issues SET extension_metadata=json_object('plan_workflow',json_object('status','awaiting_approval')) WHERE id=?")
            .bind(child).execute(&p).await.unwrap();
        assert!(start().await.is_err());
        sqlx::query("UPDATE issues SET extension_metadata=json_object('plan_workflow',json_object('status','approved')) WHERE id=?")
            .bind(child).execute(&p).await.unwrap();
        // A status alone can't unlock local edits. A real Plan-First approval
        // enables bounded workspace work without granting parent authority.
        assert!(boundary(&p, child).await.unwrap().planning);
        sqlx::query("UPDATE issues SET extension_metadata=json_set(extension_metadata,'$.plan_workflow.enabled',json('true')) WHERE id=?")
            .bind(child).execute(&p).await.unwrap();
        let b = boundary(&p, child).await.unwrap();
        assert!(b.scoped && !b.planning && !b.held);
        assert!(start().await.is_ok());
        sqlx::query("UPDATE remediation_findings SET paused=1 WHERE issue=?")
            .bind(id)
            .execute(&p)
            .await
            .unwrap();
        assert!(start().await.is_err());
        assert!(status(&p, child).await.unwrap()["task_goal"].is_null());
    }
    #[tokio::test]
    async fn direct_children_wake_the_reserved_review_only_once() {
        let (p, id) = blocked().await;
        let s = Session::find_by_id(&p, id).await.unwrap().unwrap();
        let park = || {
            let mut r = finding("EXTERNAL_LIMIT");
            r.review_version = Some(2);
            r.milestone = Some("await_evidence".into());
            r.proof = None;
            r.resolution=Some(serde_json::from_value(json!({"cause":"dependency","next_step":"Review required work","wake_when":"All children finished","dependency":"sub_issues"})).unwrap());
            r
        };
        assert!(report_for_session(&p, &s, park()).await.is_err());
        let child = Uuid::new_v4();
        sqlx::query("INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title,parent_issue_id) VALUES(?1,?2,2,'REM-2',?2,'work',?2)").bind(child).bind(id).execute(&p).await.unwrap();
        let done = Uuid::new_v4();
        sqlx::query("INSERT INTO project_statuses(id,project_id,name,color,is_terminal) VALUES(?,?,'Cancelled','#999999',1)").bind(done).bind(id).execute(&p).await.unwrap();
        let state = report_for_session(&p, &s, park()).await.unwrap();
        assert_eq!(state["dependencies"]["children"][0]["terminal"], false);
        assert!(report_for_session(&p, &s, park()).await.is_err());
        let (w, l) = take(&p).await;
        assert!(
            !publish(&p, &w, l, json!({"state":"identified"}))
                .await
                .unwrap()
        );
        sqlx::query("UPDATE issues SET status_id=? WHERE id=?")
            .bind(done)
            .bind(child)
            .execute(&p)
            .await
            .unwrap();
        let (w, l) = take(&p).await;
        assert!(publish(&p, &w, l, json!({})).await.unwrap());
        assert_eq!(
            status(&p, id).await.unwrap()["dependencies"]["children"][0]["terminal"],
            true
        );
        sqlx::query("UPDATE project_statuses SET name='Done' WHERE id=?")
            .bind(done)
            .execute(&p)
            .await
            .unwrap();
        sqlx::query("UPDATE issues SET parent_issue_id=NULL WHERE id=?")
            .bind(child)
            .execute(&p)
            .await
            .unwrap();
        let (w, l) = take(&p).await;
        assert!(!publish(&p, &w, l, json!({})).await.unwrap());
        sqlx::query("UPDATE issues SET parent_issue_id=? WHERE id=?")
            .bind(id)
            .bind(child)
            .execute(&p)
            .await
            .unwrap();
        let (w, l) = take(&p).await;
        assert!(publish(&p, &w, l, json!({})).await.unwrap());
        assert!(!publish(&p, &w, l, json!({})).await.unwrap());
        let v = status(&p, id).await.unwrap();
        assert_eq!(v["items"][0]["strategy"], "preflight");
        assert_eq!(v["items"][0]["execution"]["dispatch"], false);
        assert!(v["task_goal"].is_null());
    }

    #[tokio::test]
    async fn setup_never_inherits_schema_or_another_session() {
        let (p, id) = blocked().await;
        let reserve_setup = || async {
            delegation::owner::reservation(&mut *p.acquire().await.unwrap(), id, id).await
        };
        assert_eq!(reserve_setup().await.unwrap().0, id);
        let (w, l) = take(&p).await;
        sqlx::query("INSERT INTO captain_inspections(id,issue,code,version,session,decision_id,state,recipe,observed)
        VALUES(randomblob(16),?1,?2,1,?1,?3,'observed',?4,?5)")
        .bind(id).bind(&w.code).bind(w.decision_id).bind(json!({"type":"catalog","container":"old","database_container":"db"}).to_string())
        .bind(json!({"facts":{"rolled_back":true}}).to_string()).execute(&p).await.unwrap();
        assert!(!publish(&p,&w,l,json!({"state":"identified","same_revision":false,"container":"old","database":{"database_container":"db"}})).await.unwrap());
        assert_eq!(
            status(&p, id).await.unwrap()["dependencies"]["children"],
            json!([])
        );
        assert!(
            delegation::owner::reservation(&mut *p.acquire().await.unwrap(), id, Uuid::new_v4())
                .await
                .is_err()
        );
        for q in [
            "UPDATE remediation_findings SET inspection_plan=json_object('version',version,'recipe',json('{}'))",
            "UPDATE remediation_findings SET inspection_plan=NULL,paused=1",
            "UPDATE remediation_findings SET paused=0,grant_once=0",
        ] {
            sqlx::query(q).execute(&p).await.unwrap();
            assert!(reserve_setup().await.is_err());
        }
    }

    #[tokio::test]
    async fn new_evidence_wakes_once_without_grant_or_version_changes() {
        let (p, id) = blocked().await;
        for (v, expected) in [
            (1, true),
            (1, false),
            (2, true),
            (1, false),
            (3, true),
            (4, false),
        ] {
            let (w, l) = take(&p).await;
            assert!(
                reserve(&p, None, Uuid::new_v4(), None)
                    .await
                    .unwrap()
                    .is_none()
            );
            assert_eq!(
                publish(&p, &w, l, json!({"state":"identified","image":v}))
                    .await
                    .unwrap(),
                expected
            );
            let state = status(&p, id).await.unwrap();
            let item = &state["items"][0];
            assert_eq!(item["version"], 2);
            assert_eq!(item["grant_once"], true);
            assert_eq!(item["runtime_profile"]["image"], v);
            assert_eq!(item["notice_count"], if expected { 0 } else { 2 });
            assert_eq!(
                item["coordination"],
                if expected {
                    "preflight"
                } else {
                    "awaiting_evidence"
                }
            );
            sqlx::query("UPDATE remediation_findings SET notice_count=2")
                .execute(&p)
                .await
                .unwrap();
        }
    }
    #[tokio::test]
    async fn typed_wait_ignores_unrelated_evidence_and_wakes_once() {
        let (p, id) = blocked().await;
        sqlx::query("UPDATE remediation_findings SET resolution=?")
            .bind(json!({"dependency":"checkout_deployed"}).to_string())
            .execute(&p)
            .await
            .unwrap();
        for (same, expected) in [(false, false), (true, true), (true, false)] {
            let (w, l) = take(&p).await;
            assert_eq!(
                publish(
                    &p,
                    &w,
                    l,
                    json!({"state":"identified","same_revision":same})
                )
                .await
                .unwrap(),
                expected
            );
            let item = status(&p, id).await.unwrap()["items"][0].clone();
            assert_eq!(item["grant_once"], true);
            assert_eq!(item["execution"]["dispatch"], false);
            if expected {
                assert_eq!(item["execution"]["mode"], "investigate");
            }
        }
    }
    #[tokio::test]
    async fn pause_and_replaced_lease_discard_late_discovery() {
        let (p, id) = blocked().await;
        let (w, l) = take(&p).await;
        let (_, other) = take(&p).await;
        let profile = json!({"state":"identified"});
        assert!(!publish(&p, &w, l, profile.clone()).await.unwrap());
        decide(&p,id,serde_json::from_value(json!({"action":"pause","code":"missing-quote","version":2,"note":"stop","remember":false})).unwrap()).await.unwrap();
        assert!(!publish(&p, &w, other, profile).await.unwrap());
        assert!(status(&p, id).await.unwrap()["items"][0]["runtime_profile"].is_null());
    }
    #[tokio::test]
    async fn new_version_discovers_without_waiting_for_previous_ttl() {
        let (p, _) = blocked().await;
        let (w, l) = take(&p).await;
        publish(&p, &w, l, json!({"state":"no_matching_runtime"}))
            .await
            .unwrap();
        assert!(
            reserve(&p, None, Uuid::new_v4(), None)
                .await
                .unwrap()
                .is_none()
        );
        sqlx::query("UPDATE remediation_findings SET version=version+1")
            .execute(&p)
            .await
            .unwrap();
        let fresh = reserve(&p, None, Uuid::new_v4(), None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(fresh.version, w.version + 1);
        assert!(
            reserve(&p, None, Uuid::new_v4(), None)
                .await
                .unwrap()
                .is_none()
        );
    }

    #[tokio::test]
    async fn database_needs_unique_deployment_and_network() {
        let (p, _) = blocked().await;
        let (mut w, _) = take(&p).await;
        w.decision = "resume: Đọc metadata image, runner và cô lập. Kiểm tra DB local.".into();
        let c = |name: &str, net: &str| Container {
            service: name.into(),
            root: "/repo".into(),
            id: format!("{:x}", Sha256::digest(name.as_bytes())),
            started: "test".into(),
            mounts: 0,
            image: "test".into(),
            networks: [("bridge".into(), net.into())].into(),
        };
        let mut rows = vec![
            c("runner", "internal"),
            c("postgres-old", "default"),
            c("postgres-new", "internal"),
        ];
        let mut legacy = c("postgres", "internal");
        legacy.root = "/other-worktree".into();
        rows.extend([legacy, c("api", "internal")]);
        let v = resolve(&w, &rows, None, None);
        assert_eq!(v["service"], "runner");
        w.decision = "resume: Đọc thông tin môi trường local".into();
        w.goal = "Kiểm tra runner".into();
        assert_eq!(resolve(&w, &rows, None, None), v);
        w.goal = "Kiểm tra môi trường".into();
        assert_eq!(resolve(&w, &rows, None, None)["state"], "ambiguous_service");
        assert_eq!(resolve(&w, &[], None, None)["state"], "ambiguous_service");
        assert_eq!(resolve(&w, &rows, None, Some(&rows[0].id)), v);
        assert_eq!(
            resolve(&w, &rows, None, Some("gone"))["state"],
            "ambiguous_service"
        );
        w.decision = "resume: runner".into();
        assert_eq!(v["database"]["service"], "postgres-new");
        assert_eq!(v["database"]["connection_verified"], false);
        let mut changed = rows.clone();
        changed[0].started = "restarted".into();
        assert!(!matches_runtime(&v, &changed, true));
        changed[0].started = "test".into();
        changed[0].networks.clear();
        assert!(!matches_runtime(&v, &changed, true));
        assert!(matches_runtime(&v, &rows, true));
        let mut moved = rows.clone();
        moved[2].networks.clear();
        assert!(!matches_runtime(&v, &moved, true));
        assert!(matches_runtime(&v, &moved, false));
        rows.push(c("postgres-other", "internal"));
        assert!(!matches_runtime(&v, &rows, true));
        assert_eq!(resolve(&w, &rows, None, None)["database"]["matches"], 2);
        rows.push(c("runner", "internal"));
        assert_eq!(resolve(&w, &rows, None, None)["state"], "ambiguous_service");
        assert_eq!(
            ports("test 127.0.0.1:18080 and :18081 if available."),
            [18080, 18081]
        );
        assert!(ports("remote:443").is_empty());
    }
    #[tokio::test]
    async fn related_evidence_respects_project_edge_and_checkout() {
        let (p, id) = blocked().await;
        let (w, _) = take(&p).await;
        let child = Uuid::new_v4();
        sqlx::query("INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title,parent_issue_id) VALUES(?1,?2,2,'REM-2',?2,'related',?2)").bind(child).bind(id).execute(&p).await.unwrap();
        sqlx::query("INSERT INTO remediation_findings(issue,code,kind,evidence,baseline,version) VALUES(?,'child','PASS','private','old',1)").bind(child).execute(&p).await.unwrap();
        sqlx::query("INSERT INTO captain_inspections(id,issue,code,version,session,decision_id,state,observed) VALUES(?,?,'child',1,?,?,'observed',?)")
      .bind(Uuid::new_v4()).bind(child).bind(id).bind(w.decision_id).bind(json!({"checkout":"tree","facts":{"image":"im","other":"private"}}).to_string()).execute(&p).await.unwrap();
        let profile = json!({"image":"im"});
        let a = related(&p, &w, "tree", &profile).await.unwrap();
        assert_eq!(a[0]["observed_image"], "im");
        assert!(!a[0].to_string().contains("private"));
        assert!(
            related(&p, &w, "different", &profile).await.unwrap()[0]["observed_image"].is_null()
        );
        sqlx::query("UPDATE issues SET parent_issue_id=NULL")
            .execute(&p)
            .await
            .unwrap();
        assert!(related(&p, &w, "tree", &profile).await.unwrap().is_empty());
    }
    #[tokio::test]
    #[ignore = "Read-only metadata on an explicitly selected local Compose fixture"]
    async fn local_compose_rehearsal() {
        let path = std::env::var("HD_DISCOVERY_FIXTURE").unwrap();
        let src = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                sqlx::sqlite::SqliteConnectOptions::new()
                    .filename(path)
                    .read_only(true),
            )
            .await
            .unwrap();
        for card in std::env::var("HD_DISCOVERY_CARDS").unwrap().split(',') {
            let (root,repo,path,project,decision,goal,version):(String,String,String,String,String,String,i64)=sqlx::query_as(
            "SELECT w.container_ref,r.name,r.path,p.name,f.decision,f.goal,f.version FROM issues i JOIN projects p ON p.id=i.project_id
            JOIN remediation_findings f ON f.issue=i.id JOIN sessions s ON s.id=f.grant_session JOIN workspaces w ON w.id=s.workspace_id
            JOIN workspace_repos wr ON wr.workspace_id=w.id JOIN repos r ON r.id=wr.repo_id
            WHERE i.simple_id=? AND f.strategy='preflight_blocked' AND f.notice_count=2 AND f.grant_once=1 AND f.paused=0")
            .bind(card).fetch_one(&src).await.unwrap();
            if card == "BOTT-132" {
                // Resolve the actual project graph and policy in read-only mode.
                let (issue,project_id,ws):(Uuid,Uuid,Uuid)=sqlx::query_as("SELECT i.id,i.project_id,s.workspace_id FROM issues i JOIN remediation_findings f ON f.issue=i.id JOIN sessions s ON s.id=f.grant_session WHERE i.simple_id=? AND f.version=?").bind(card).bind(version).fetch_one(&src).await.unwrap();
                let actual = status(&src, ws).await.unwrap();
                assert!(actual.get("plan").is_none());
                assert_eq!(actual["dependencies"]["grants_authority"], false);
                assert_eq!(actual["items"][0]["execution"]["dispatch"], false);
                assert_eq!(actual["simple_id"], card);
                assert_ne!(issue, project_id);
            }
            let (p, id) = blocked().await;
            sqlx::query("UPDATE workspaces SET container_ref=?")
                .bind(root)
                .execute(&p)
                .await
                .unwrap();
            sqlx::query("UPDATE projects SET name=?")
                .bind(project)
                .execute(&p)
                .await
                .unwrap();
            sqlx::query("INSERT INTO repos(id,path,name,display_name) VALUES(?1,?2,?3,?3)")
                .bind(id)
                .bind(path)
                .bind(repo)
                .execute(&p)
                .await
                .unwrap();
            sqlx::query("INSERT INTO workspace_repos(id,workspace_id,repo_id,target_branch) VALUES(?1,?1,?1,'main')").bind(id).execute(&p).await.unwrap();
            sqlx::query("UPDATE remediation_decisions SET decision=?")
                .bind(&decision)
                .execute(&p)
                .await
                .unwrap();
            sqlx::query("UPDATE remediation_findings SET decision=?,goal=?,version=?")
                .bind(decision)
                .bind(goal)
                .bind(version)
                .execute(&p)
                .await
                .unwrap();
            refresh(&p, None).await.unwrap();
            let result = status(&p, id).await.unwrap();
            let item = &result["items"][0];
            let v = &item["runtime_profile"];
            eprintln!(
                "{} state={} service={} database={} suggested={} same_revision={} ports={} related={} retained={} notices={}",
                card,
                v["state"],
                v["service"],
                v["database"]["service"],
                v["suggestion"]["type"],
                v["same_revision"],
                v["suggestion"]["ports"],
                v["related"],
                item["grant_once"],
                item["notice_count"]
            );
            assert_eq!(v["state"], "identified");
            assert_eq!(item["coordination"], "preflight");
            if v["database"]["state"] == "candidate_only" {
                assert_eq!(v["database"]["connection_verified"], false);
            }
            if v["runtime_revision"].is_string() {
                assert_eq!(
                    v["same_revision"],
                    v["runtime_revision"] == v["checkout_revision"]
                );
            }
            assert_eq!(item["notice_count"], 0);
            assert_eq!(item["version"], version);
            assert_eq!(item["grant_once"], true);
            let (w, l) = take(&p).await;
            assert!(
                !publish(&p, &w, l, scan(&p, &w).await.unwrap())
                    .await
                    .unwrap()
            );
            if std::env::var_os("HD_PENDING_GOAL").is_some() {
                assert_eq!(card, "BOTT-132");
                let raw:String=sqlx::query_scalar("SELECT coalesce(nullif(f.inspection_plan,''), (SELECT json_object('version',f.version,'recipe',json(j.recipe))
                    FROM captain_inspections j WHERE j.issue=f.issue AND j.session=f.grant_session
                    AND j.state='observed' AND json_extract(j.recipe,'$.type')='catalog' ORDER BY j.version DESC LIMIT 1))
                    FROM issues i JOIN remediation_findings f ON i.id=f.issue WHERE i.simple_id=? AND f.version=? AND f.paused=0 AND f.grant_once=1")
                    .bind(&card).bind(version).fetch_one(&src).await.unwrap();
                let plan: Value = serde_json::from_str(&raw).unwrap();
                assert_eq!(plan["recipe"]["type"], "catalog");
                assert_eq!(
                    plan["recipe"]["tables"],
                    json!(["daily_loss_baselines", "equity_snapshots"])
                );
                assert_eq!(plan["recipe"]["container"], v["container"]);
                assert_eq!(
                    plan["recipe"]["database_container"],
                    v["database"]["database_container"]
                );
                sqlx::query("UPDATE captain_runtime SET version=version-1")
                    .execute(&p)
                    .await
                    .unwrap();
                sqlx::query("UPDATE remediation_findings SET inspection_plan=?,strategy='preflight_blocked',notice_count=2").bind(raw).execute(&p).await.unwrap();
                inspection::resume_delegated(&p, None).await.unwrap();
                assert_eq!(
                    status(&p, id).await.unwrap()["items"][0]["inspection_plan"]["type"],
                    "catalog"
                );
                let owner = delegation::tests::captain(&p, id).await;
                sqlx::query("UPDATE issues SET simple_id=?")
                    .bind(card)
                    .execute(&p)
                    .await
                    .unwrap();
                let router:crate::services::nine_router::NineRouterSettings=serde_json::from_value(json!({"port":std::env::var("HD_TEST_ROUTER_PORT").unwrap().parse::<u16>().unwrap(),"route_agents":true,"roles":{"fast":"fast"}})).unwrap();
                for denied in [
                    "Thẻ 132 có thể xem schema PostgreSQL local được không? Mình chỉ hỏi thôi.",
                    "Đừng kiểm tra schema local cho 132.",
                    "Ví dụ người khác nhắn 'xem cấu trúc PostgreSQL local cho 132' thì sao?",
                    "132 xem schema local rồi migrate DB luôn.",
                ] {
                    let proposed = delegation::owner::tests::submit(&p, owner, denied, card).await;
                    let error = delegation::owner::resolve(&p, owner, proposed, &router)
                        .await
                        .unwrap_err();
                    assert!(!error.to_string().contains("unavailable"));
                    assert!(delegation::current(&p, id).await.unwrap().is_none());
                }
                eprintln!("BOTT-132 denied four invalid schema proposals");
                let message = "Bạn đối chiếu giúp mình cấu trúc PostgreSQL ở máy local cho thẻ 132 nhé, chỉ xem metadata thôi.";
                let mut input = delegation::owner::tests::submit(&p, owner, message, card).await;
                // Exercise proposal generation with a separate tool-free model call.
                let system = format!(
                    "{} Available task BOTT-132. Simulate delegate_task for this marked turn by returning only a JSON object with card (canonical key) and goal (enum schema, offline_setup, staging_test, demo_test or revoke).",
                    delegation::OWNER_GUIDANCE
                );
                let proposal = crate::services::context_handoff::structured_completion(
                    &router,
                    &system,
                    &format!(
                        "{message}\n\n<!-- owner-turn session_id={owner} turn_id={} -->",
                        input.turn_id
                    ),
                    delegation::owner::reading_schema(false),
                )
                .await
                .unwrap();
                let raw = proposal.trim();
                let args: Value = serde_json::from_str(
                    raw.strip_prefix("```json")
                        .and_then(|s| s.strip_suffix("```"))
                        .unwrap_or(raw),
                )
                .unwrap();
                input.card = args["card"].as_str().unwrap().into();
                input.goal = args["goal"].as_str().unwrap().into();
                assert_eq!(
                    input.goal, "schema",
                    "The simulated Captain must provide a valid wire scope"
                );
                delegation::owner::resolve(&p, owner, input, &router)
                    .await
                    .unwrap();
                inspection::resume_delegated(&p, Some(id)).await.unwrap();
                inspection::resume_delegated(&p, Some(id)).await.unwrap();
                let after = status(&p, id).await.unwrap();
                let item = &after["items"][0];
                let facts = &item["inspection"]["data"]["facts"];
                eprintln!(
                    "task goal={} state={} revision={} rollback={} error={}",
                    after["task_goal"]["goal"],
                    item["inspection"]["state"],
                    facts["catalog"]["revision"],
                    facts["rolled_back"],
                    item["inspection"]["data"]["error"]
                );
                assert!(item["inspection_plan"].is_null());
                assert_eq!(item["grant_once"], true);
                assert_eq!(facts["read_only"], true);
                assert_eq!(facts["rolled_back"], true);
                assert_eq!(facts["catalog"]["revision"], "0038");
                assert!(facts["catalog"]["tables"]["daily_loss_baselines"]["columns"].is_array());
                assert_eq!(
                    sqlx::query_scalar::<_, i64>("SELECT count(*) FROM captain_inspections")
                        .fetch_one(&p)
                        .await
                        .unwrap(),
                    1
                );
                continue;
            }
            if let Some(db) = v["database"]["database_container"].as_str() {
                let session = Session::find_by_id(&p, id).await.unwrap().unwrap();
                let recipe = |id: &str| inspection::Recipe::Container {
                    container: id.to_owned(),
                };
                let first = inspection::propose(
                    &p,
                    &session,
                    w.code.clone(),
                    version,
                    recipe(v["container"].as_str().unwrap()),
                )
                .await
                .unwrap();
                let worker = &first["items"][0];
                assert_eq!(worker["inspection"]["state"], "observed");
                assert!(worker["inspection_plan"].is_null());
                let next = worker["version"].as_i64().unwrap();
                if std::env::var_os("HD_PENDING_METADATA").is_some() {
                    let plan = json!({"version":next+1,"recipe":recipe(db)});
                    sqlx::query("UPDATE remediation_findings SET version=version+1,inspection_plan=?,strategy='preflight_blocked',notice_count=2")
                        .bind(plan.to_string()).execute(&p).await.unwrap();
                    sqlx::query("UPDATE captain_runtime SET checked=0")
                        .execute(&p)
                        .await
                        .unwrap();
                    refresh(&p, None).await.unwrap();
                } else {
                    inspection::propose(&p, &session, w.code.clone(), next, recipe(db))
                        .await
                        .unwrap();
                }
                let current = status(&p, id).await.unwrap();
                let receipt = &current["items"][0];
                assert_eq!(receipt["inspection"]["state"], "observed");
                assert_eq!(
                    receipt["inspection_history"][0]["recipe"],
                    json!(recipe(db))
                );
                assert!(receipt["inspection_plan"].is_null());
                assert_eq!(receipt["grant_once"], true);
                let repeated = inspection::propose(
                    &p,
                    &session,
                    w.code.clone(),
                    receipt["version"].as_i64().unwrap(),
                    recipe(db),
                )
                .await
                .unwrap();
                assert_eq!(repeated["proposal_result"]["reason"], "EVIDENCE_AVAILABLE");
                assert_eq!(repeated["items"][0]["version"], receipt["version"]);
                if let Ok(table) = std::env::var("HD_CATALOG_TABLE") {
                    assert_eq!(card, "BOTT-132");
                    assert_eq!(table, "daily_loss_baselines");
                    assert_eq!(v["database"]["service"], "postgres-v0038");
                    assert_eq!(v["same_revision"], false);
                    let r = inspection::Recipe::Catalog {
                        container: v["container"].as_str().unwrap().into(),
                        database_container: db.into(),
                        tables: vec![table],
                    };
                    let scoped = std::env::var_os("HD_TEST_DECISION").is_some();
                    let mut current = receipt["version"].as_i64().unwrap();
                    if scoped {
                        current = approve_schema(&p, id, current).await;
                    }
                    let plan =
                        inspection::propose(&p, &session, w.code.clone(), current, r.clone())
                            .await
                            .unwrap();
                    let item = &plan["items"][0];
                    let result = if scoped {
                        assert!(item["inspection_plan"].is_null());
                        assert_eq!(item["version"], current + 2);
                        eprintln!("structured decision reused without a second approval");
                        plan
                    } else {
                        assert_eq!(item["inspection_plan"]["type"], "catalog");
                        inspection::owner(
                            &p,
                            &session,
                            inspection::OwnerAction::Inspect {
                                code: w.code.clone(),
                                version: item["version"].as_i64().unwrap(),
                                remember: inspection::DurationScope::Issue,
                            },
                        )
                        .await
                        .unwrap()
                    };
                    let item = &result["items"][0];
                    let facts = &item["inspection"]["data"]["facts"];
                    eprintln!(
                        "catalog result {} error={} migration={} tables={} rollback={}",
                        item["inspection"]["state"],
                        item["inspection"]["data"]["error"],
                        facts["catalog"]["revision"],
                        facts["catalog"]["tables"]
                            .as_object()
                            .map_or(0, |o| o.len()),
                        facts["rolled_back"]
                    );
                    assert_eq!(facts["rolled_back"], true);
                    assert_eq!(facts["catalog"]["revision"], "0038");
                    assert!(
                        facts["catalog"]["tables"]["daily_loss_baselines"]["columns"].is_array()
                    );
                    assert_eq!(item["grant_once"], true);
                    assert!(item["inspection_plan"].is_null());
                    let cached = inspection::propose(
                        &p,
                        &session,
                        w.code.clone(),
                        item["version"].as_i64().unwrap(),
                        r,
                    )
                    .await
                    .unwrap();
                    assert_eq!(cached["proposal_result"]["reason"], "EVIDENCE_AVAILABLE");
                }
            }
        }
    }
}

// Resolve only the dependency layer of the project's existing local release.
// Never read Compose environment files or accept an image reference from an agent.
pub(super) async fn dependency_image(repo: &Path, name: &str, revision: &str) -> Result<String> {
    ensure!(slug(name), "Invalid repository name");
    let root = dirs::home_dir()
        .context("Missing home")?
        .join("ops")
        .join(format!("{name}-local"));
    let m = release(&root, repo)
        .await
        .context("Missing verified local release")?;
    let image = m
        .image_ids
        .get("backend")
        .filter(|s| offline::valid_image(s))
        .context("Missing backend image digest")?;
    for path in ["backend/requirements.txt", "backend/Dockerfile"] {
        let blob = |rev: &str| format!("{rev}:{path}");
        ensure!(
            git(repo, &["rev-parse", "--verify", &blob(revision)]).await?
                == git(repo, &["rev-parse", "--verify", &blob(&m.git_sha)]).await?,
            "Local dependencies differ from checkout"
        );
    }
    Ok(image.clone())
}
