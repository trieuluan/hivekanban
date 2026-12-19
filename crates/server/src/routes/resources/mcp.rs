//! Explicit recovery of pre-supervisor CodeMap stdio pairs (ADR-129).
use super::{Response, ok};
use crate::{DeploymentImpl, error::ApiError};
use axum::{Json, extract::State};
use serde::Deserialize;
#[cfg(not(target_os = "macos"))]
use serde_json::json;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Stop {
    tickets: Vec<Uuid>,
}

pub(super) async fn inventory(State(deployment): State<DeploymentImpl>) -> Response {
    #[cfg(target_os = "macos")]
    return mac::inventory(deployment).await;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = deployment;
        ok(json!({"supported":false,"groups":[]}))
    }
}

pub(super) async fn stop(
    State(deployment): State<DeploymentImpl>,
    Json(request): Json<Stop>,
) -> Response {
    if request.tickets.is_empty() || request.tickets.len() > 512 {
        return Err(ApiError::BadRequest("Invalid MCP selection".into()));
    }
    #[cfg(target_os = "macos")]
    return mac::stop(deployment, request.tickets).await;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = deployment;
        Err(ApiError::Conflict("MCP recovery unavailable".into()))
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::super::{ROWS, Row};
    use super::*;
    use chrono::NaiveDateTime;
    use deployment::Deployment;
    use nix::{
        sys::signal::{Signal, killpg},
        unistd::{Pid, geteuid},
    };
    use serde_json::{Value, json};
    use sqlx::SqlitePool;
    use std::{
        collections::{HashMap, HashSet},
        path::PathBuf,
        sync::LazyLock,
        time::{Duration, Instant},
    };
    use tokio::{process::Command, sync::Mutex, time::timeout};

    #[derive(Clone, Debug, PartialEq, Eq)]
    struct Identity {
        workspace: Uuid,
        project: Option<Uuid>,
        branch: String,
        root: PathBuf,
        npm: i32,
        node: i32,
        start: i64,
        child_start: i64,
        pipes: [String; 2],
        run: Uuid,
    }
    static TICKETS: LazyLock<Mutex<HashMap<Uuid, (Instant, Identity)>>> =
        LazyLock::new(Default::default);
    static STOP: Mutex<()> = Mutex::const_new(());
    const TTL: Duration = Duration::from_secs(300);

    struct Process {
        pid: i32,
        parent: i32,
        group: i32,
        uid: u32,
        start: i64,
        rss: u64,
        npm: bool,
        node: bool,
        supervisor: bool,
    }
    fn parse(line: &str) -> Option<Process> {
        let mut words = line.split_whitespace();
        let pid = words.next()?.parse().ok()?;
        let parent = words.next()?.parse().ok()?;
        let group = words.next()?.parse().ok()?;
        let uid = words.next()?.parse().ok()?;
        let date = words.by_ref().take(5).collect::<Vec<_>>().join(" ");
        let start = NaiveDateTime::parse_from_str(&date, "%a %b %d %T %Y")
            .ok()?
            .and_utc()
            .timestamp();
        let rss = words.next()?.parse().ok()?;
        let cmd = words.collect::<Vec<_>>();
        let npm = matches!(cmd.as_slice(),["npm","exec",pkg] if *pkg=="@codemap-ai/mcp"||pkg.starts_with("@codemap-ai/mcp@"));
        let node = matches!(cmd.as_slice(),["node", ..,path] if path.ends_with("/node_modules/.bin/codemap-mcp") && path.contains("/_npx/"));
        let supervisor = cmd.get(1) == Some(&utils::mcp_lifetime::FLAG);
        Some(Process {
            pid,
            parent,
            group,
            uid,
            start,
            rss,
            npm,
            node,
            supervisor,
        })
    }

    async fn report(bin: &str, args: &[&str]) -> Result<String, ApiError> {
        let out = timeout(
            Duration::from_secs(6),
            Command::new(bin)
                .args(args)
                .env("LC_ALL", "C")
                .env("TZ", "UTC")
                .kill_on_drop(true)
                .output(),
        )
        .await
        .map_err(|_| ApiError::Conflict("MCP scan timed out".into()))??;
        if !out.status.success() {
            return Err(ApiError::Conflict("Incomplete MCP scan".into()));
        }
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    }

    #[derive(Default)]
    struct Files {
        cwd: PathBuf,
        pipes: [String; 2],
    }
    fn files(input: &str) -> HashMap<i32, Files> {
        let mut out = HashMap::<i32, Files>::new();
        let mut pid = 0;
        let (mut fd, mut kind, mut device) = ("", "", "");
        for line in input.lines() {
            let Some((field, value)) = line.split_at_checked(1) else {
                continue;
            };
            match field {
                "p" => {
                    pid = value.parse().unwrap_or(0);
                    fd = "";
                }
                "f" => {
                    fd = value;
                    kind = "";
                    device = "";
                }
                "t" => kind = value,
                "d" => device = value,
                "n" if fd == "cwd" && kind == "DIR" => {
                    out.entry(pid).or_default().cwd = value.into()
                }
                // Darwin lsof prints ->peer for connected pipes and an explicit empty name after EOF.
                "n" if matches!(fd, "0" | "1")
                    && kind == "PIPE"
                    && value.is_empty()
                    && device.starts_with("0x") =>
                {
                    out.entry(pid).or_default().pipes[usize::from(fd == "1")] = device.into()
                }
                _ => {}
            }
        }
        out
    }
    fn detached(p: &Process, c: &Process, a: &Files, b: &Files, members: usize) -> bool {
        p.npm
            && c.node
            && p.pid > 1
            && c.pid > 1
            && p.parent == 1
            && p.group == p.pid
            && c.parent == p.pid
            && c.group == p.pid
            && members == 2
            && p.uid == geteuid().as_raw()
            && c.uid == p.uid
            && c.start >= p.start
            && a.cwd == b.cwd
            && a.pipes.iter().all(|x| !x.is_empty())
            && a.pipes[0] != a.pipes[1]
            && a.pipes == b.pipes
    }

    struct Entry {
        view: Value,
        identity: Option<Identity>,
    }
    async fn process_table() -> Result<Vec<Process>, ApiError> {
        let processes = report(
            "/bin/ps",
            &["-ww", "-axo", "pid=,ppid=,pgid=,uid=,lstart=,rss=,command="],
        )
        .await?;
        Ok(processes.lines().filter_map(parse).collect())
    }

    async fn scan(pool: &SqlitePool) -> Result<Vec<Entry>, ApiError> {
        let all = process_table().await?;
        let mut pairs = Vec::new();
        for p in all
            .iter()
            .filter(|p| (p.npm || p.supervisor) && p.uid == geteuid().as_raw())
        {
            for c in all.iter().filter(|c| c.parent == p.pid && c.uid == p.uid) {
                // Report live injected servers read-only. A CodeMap launcher with
                // its own node child is counted once, as the more specific pair.
                if p.supervisor {
                    if c.npm && all.iter().any(|n| n.parent == c.pid && n.node) {
                        continue;
                    }
                } else if !c.node {
                    continue;
                }
                pairs.push((p, c));
            }
        }
        if pairs.is_empty() {
            return Ok(vec![]);
        }
        let ids = pairs
            .iter()
            .flat_map(|(p, c)| [p.pid.to_string(), c.pid.to_string()])
            .collect::<Vec<_>>()
            .join(",");
        let handles = files(
            &report(
                "/usr/sbin/lsof",
                &["-nP", "-a", "-p", &ids, "-d", "cwd,0,1", "-Fpftdn"],
            )
            .await?,
        );
        let rows = sqlx::query_as::<_, Row>(ROWS)
            .bind(None::<Uuid>)
            .fetch_all(pool)
            .await?;
        let branches: HashMap<Uuid, String> = sqlx::query_as("SELECT id,branch FROM workspaces")
            .fetch_all(pool)
            .await?
            .into_iter()
            .collect();
        let mut result = vec![];
        for (p, c) in pairs {
            let (Some(a), Some(b)) = (handles.get(&p.pid), handles.get(&c.pid)) else {
                continue;
            };
            let Some(row) = rows.iter().find(|r| {
                r.root.as_deref().is_some_and(|root| {
                    let root = std::path::Path::new(root);
                    if p.supervisor {
                        a.cwd.starts_with(root)
                    } else {
                        a.cwd.parent() == Some(root)
                    }
                })
            }) else {
                continue;
            };
            let mut identity = None;
            if !p.supervisor
                && row.reason().is_none()
                && detached(p, c, a, b, all.iter().filter(|x| x.group == p.pid).count())
                && a.cwd.canonicalize().as_deref().ok() == Some(a.cwd.as_path())
                && a.cwd
                    .join(".git")
                    .symlink_metadata()
                    .is_ok_and(|m| m.is_file())
            {
                let runs = sqlx::query_scalar::<_, Uuid>(
                    "SELECT e.id FROM execution_processes e JOIN sessions s ON e.session_id=s.id
                     WHERE s.workspace_id=? AND e.status IN ('completed','failed','killed')
                       AND ? BETWEEN unixepoch(e.started_at) AND unixepoch(e.completed_at)
                       AND unixepoch(e.completed_at)<=unixepoch()-30
                       AND EXISTS (SELECT 1 FROM workspace_repos wr JOIN repos r ON r.id=wr.repo_id WHERE wr.workspace_id=s.workspace_id AND r.name=?) LIMIT 2",
                )
                .bind(row.id)
                .bind(p.start)
                .bind(a.cwd.file_name().and_then(|v|v.to_str()))
                .fetch_all(pool).await?;
                if let [run] = runs.as_slice() {
                    identity = Some(Identity {
                        workspace: row.id,
                        project: row.project,
                        branch: branches.get(&row.id).cloned().unwrap_or_default(),
                        root: a.cwd.clone(),
                        npm: p.pid,
                        node: c.pid,
                        start: p.start,
                        child_start: c.start,
                        pipes: a.pipes.clone(),
                        run: *run,
                    });
                }
            }
            let state = if identity.is_some() {
                "idle"
            } else if p.supervisor || row.running || p.parent != 1 {
                "active"
            } else {
                "unknown"
            };
            let view = json!({
                "workspace": row.id, "issue": row.issue, "project": row.project,
                "name": row.project_name, "branch": branches.get(&row.id),
                "launcher": p.pid, "child": c.pid, "started": p.start,
                "supervised": p.supervisor,
                "kib": p.rss + c.rss, "state": state, "protection": row.reason()
            });
            result.push(Entry { view, identity });
        }
        Ok(result)
    }

    pub(super) async fn inventory(d: DeploymentImpl) -> Response {
        let entries = scan(&d.db().pool).await?;
        let mut tickets = TICKETS.lock().await;
        tickets.retain(|_, (at, _)| at.elapsed() < TTL);
        // Bound retained confirmations even if another client repeatedly scans.
        if tickets.len() + entries.len() > 16384 {
            tickets.clear();
        }
        let mut groups = Vec::new();
        for Entry { mut view, identity } in entries {
            if let Some(pair) = identity {
                let ticket = Uuid::new_v4();
                tickets.insert(ticket, (Instant::now(), pair));
                view["ticket"] = json!(ticket);
            }
            groups.push(view);
        }
        ok(json!({"supported":true,"groups":groups}))
    }

    // Re-read the process table after lsof and the DB queries. A member joining the
    // group, reparenting, or either PID being recycled invalidates this selection.
    fn unchanged(pair: &Identity, table: &[Process]) -> bool {
        let mut members = table.iter().filter(|p| p.group == pair.npm);
        let (Some(a), Some(b), None) = (members.next(), members.next(), members.next()) else {
            return false;
        };
        let (parent, child) = if a.pid == pair.npm { (a, b) } else { (b, a) };
        parent.npm
            && child.node
            && parent.pid == pair.npm
            && child.pid == pair.node
            && parent.parent == 1
            && child.parent == pair.npm
            && parent.start == pair.start
            && child.start == pair.child_start
            && parent.uid == geteuid().as_raw()
            && child.uid == parent.uid
    }

    fn signal_group(id: i32) -> bool {
        id > 1 && killpg(Pid::from_raw(id), Signal::SIGTERM).is_ok()
    }

    pub(super) async fn stop(d: DeploymentImpl, ids: Vec<Uuid>) -> Response {
        let _guard = STOP.lock().await;
        let mut requested = Vec::new();
        {
            let mut tickets = TICKETS.lock().await;
            for id in &ids {
                if let Some((at, pair)) = tickets.remove(id)
                    && at.elapsed() < TTL
                {
                    requested.push(pair);
                }
            }
        }
        if requested.is_empty() {
            return ok(json!({"stopped":0,"skipped":ids.len()}));
        }
        let latest = scan(&d.db().pool).await?;
        let table = process_table().await?;
        let mut sent = HashSet::new();
        for pair in latest.into_iter().filter_map(|e| e.identity) {
            if requested.contains(&pair) && unchanged(&pair, &table) && signal_group(pair.npm) {
                sent.insert(pair.npm);
            }
        }
        let mut live = sent.clone();
        for _ in 0..15 {
            live.retain(|&pid| killpg(Pid::from_raw(pid), None) != Err(nix::errno::Errno::ESRCH));
            if live.is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let stopped = sent.len() - live.len();
        ok(json!({"stopped":stopped,"skipped":ids.len()-stopped}))
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn requires_matching_dead_pipes_and_private_orphan_group() {
            let uid = geteuid().as_raw();
            let p = parse(&format!(
                "32 1 32 {uid} Thu Dec 17 13:35:33 2026 4912 npm exec @codemap-ai/mcp@latest"
            ))
            .unwrap();
            let c=parse(&format!("33 32 32 {uid} Thu Dec 17 13:35:35 2026 3856 node --no-warnings /tmp/_npx/abc/node_modules/.bin/codemap-mcp")).unwrap();
            let report =
                "p32\nfcwd\ntDIR\nn/tmp/test\nf0\ntPIPE\nd0x123\nn\nf1\ntPIPE\nd0x456\nn\n";
            let a = &files(report)[&32];
            assert!(detached(&p, &c, a, a, 2));
            assert!(!detached(&p, &c, a, a, 3));
            for changed in [
                report.replace("0x456", "0x657"),
                report.replace("n\n", "n->0xf00\n"),
                report.replace("tPIPE", "tREG"),
                report.replace("/tmp/test", "/tmp/other"),
            ] {
                assert!(!detached(&p, &c, a, &files(&changed)[&32], 2));
            }
            let pair = Identity {
                workspace: Uuid::nil(),
                project: None,
                branch: String::new(),
                root: a.cwd.clone(),
                npm: p.pid,
                node: c.pid,
                start: p.start,
                child_start: c.start,
                pipes: a.pipes.clone(),
                run: Uuid::nil(),
            };
            let mut table = [p, c];
            assert!(unchanged(&pair, &table));
            table[1].start += 1;
            assert!(!unchanged(&pair, &table));
            let [mut p, c] = table;
            p.parent = 42;
            assert!(!detached(&p, &c, a, a, 2));
        }
        #[test]
        fn term_only_targets_the_isolated_fixture() {
            use std::os::unix::process::{CommandExt, ExitStatusExt};
            let mut child = std::process::Command::new("/bin/sleep")
                .arg("3")
                .process_group(0)
                .spawn()
                .unwrap();
            assert!(!signal_group(0));
            assert!(!signal_group(1));
            assert!(signal_group(child.id() as i32));
            assert_eq!(child.wait().unwrap().signal(), Some(15));
        }

        #[tokio::test]
        #[ignore = "Local read-only diagnostic, requires MCP_INSPECT_DB"]
        async fn inspect_snapshot() {
            let path = std::env::var("MCP_INSPECT_DB").unwrap();
            let pool = SqlitePool::connect_with(
                sqlx::sqlite::SqliteConnectOptions::new()
                    .filename(path)
                    .read_only(true),
            )
            .await
            .unwrap();
            let entries = scan(&pool).await.unwrap();
            println!(
                "MCP pairs {} eligible {}",
                entries.len(),
                entries.iter().filter(|x| x.identity.is_some()).count(),
            );
        }
    }
}
