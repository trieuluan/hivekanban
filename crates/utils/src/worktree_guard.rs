//! Local, read-only worktree liveness checks. Never request container environment,
//! process arguments or file contents. A failed probe must not permit removal.
use std::{
    io,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{process::Command, time::timeout};

fn retained(reason: &str) -> io::Error {
    io::Error::other(format!("Worktree retained — {reason}"))
}

async fn output(cmd: &mut Command) -> io::Result<std::process::Output> {
    timeout(Duration::from_secs(5), cmd.kill_on_drop(true).output())
        .await
        .map_err(|_| retained("local usage check timed out"))?
        .map_err(|_| retained("local usage check unavailable"))
}

async fn docker(cmd: &mut Command) -> io::Result<String> {
    let out = output(cmd).await?;
    if !out.status.success() {
        return Err(retained("Docker metadata unavailable"));
    }
    String::from_utf8(out.stdout).map_err(|_| retained("unreadable Docker metadata"))
}

fn local_endpoint(host: &str) -> bool {
    host.starts_with("unix:///") || host.starts_with("npipe:////./pipe/")
}

async fn local_docker() -> io::Result<Option<(PathBuf, String)>> {
    let Ok(bin) = which::which("docker") else {
        if Path::new("/var/run/docker.sock").exists()
            || std::env::var_os("DOCKER_HOST").is_some()
            || dirs::home_dir().is_some_and(|p| {
                [".orbstack/run/docker.sock", ".docker/run/docker.sock"]
                    .iter()
                    .any(|n| p.join(n).exists())
            })
        {
            return Err(retained("Docker socket detected but CLI unavailable"));
        }
        return Ok(None);
    };
    let host = if std::env::var_os("DOCKER_CONTEXT").is_none()
        && let Ok(host) = std::env::var("DOCKER_HOST")
        && !host.is_empty()
    {
        host
    } else {
        docker(Command::new(&bin).args([
            "context",
            "inspect",
            "--format",
            "{{.Endpoints.docker.Host}}",
        ]))
        .await?
        .trim()
        .to_owned()
    };
    if !local_endpoint(&host) {
        return Err(retained("no verified local Docker endpoint"));
    }
    Ok(Some((bin, host)))
}

fn client(bin: &Path, host: &str) -> Command {
    let mut cmd = Command::new(bin);
    cmd.env_remove("DOCKER_CONTEXT")
        .env_remove("DOCKER_HOST")
        .args(["--host", host]);
    cmd
}

fn overlaps(root: &Path, source: &Path) -> bool {
    let canonical = source.canonicalize().unwrap_or_else(|_| source.to_owned());
    canonical.starts_with(root) || root.starts_with(&canonical)
}

#[derive(Default)]
pub struct Mounts(Vec<(String, PathBuf)>);

impl Mounts {
    pub fn containers(&self, root: &Path) -> Vec<&str> {
        self.0
            .iter()
            .filter(|(_, p)| overlaps(root, p))
            .map(|(id, _)| id.as_str())
            .collect()
    }
    pub fn check(&self, root: &Path) -> io::Result<()> {
        if !self.containers(root).is_empty() {
            return Err(retained("referenced by a local Docker bind mount"));
        }
        Ok(())
    }
}
async fn mounts(root: &Path) -> io::Result<()> {
    inspect_mounts().await?.check(root)
}
pub async fn inspect_mounts() -> io::Result<Mounts> {
    let mut mounts = Mounts::default();
    let Some((bin, host)) = local_docker().await? else {
        return Ok(mounts);
    };
    let ids = docker(client(&bin, &host).args(["ps", "-aq", "--no-trunc"])).await?;
    let ids: Vec<_> = ids.split_whitespace().collect();
    if ids
        .iter()
        .any(|id| id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err(retained("unknown Docker container ID"));
    }
    for batch in ids.chunks(64) {
        let lines=docker(client(&bin,&host).args(["inspect","--type","container","--format",r#"{{$id := .Id}}{{range .Mounts}}{{if eq .Type "bind"}}{{println $id (json .Source)}}{{end}}{{end}}"#]).args(batch)).await?;
        for line in lines.lines().filter(|l| !l.is_empty()) {
            let (id, line) = line
                .split_once(' ')
                .filter(|(id, _)| batch.contains(id))
                .ok_or_else(|| retained("invalid container metadata"))?;
            let path: PathBuf =
                serde_json::from_str(line).map_err(|_| retained("invalid bind mount"))?;
            if !path.is_absolute() {
                return Err(retained("unknown mount source"));
            }
            mounts.0.push((id[..12].to_owned(), path));
        }
    }
    Ok(mounts)
}

#[cfg(unix)]
async fn processes(root: &Path) -> io::Result<()> {
    if !process_ids(root).await?.is_empty() {
        return Err(retained(
            "a process has an open file or working directory here",
        ));
    }
    Ok(())
}

// Cleanup conflicts cross the workspace manager as strings.
pub const PROCESS_SCAN_TIMEOUT: &str = "recursive process scan timed out after two attempts";

pub const PROCESS_SCAN_BUSY: &str = "another process scan is still running";

#[cfg(unix)]
const SCAN_LIMIT: Duration = Duration::from_secs(15);

// Concurrent lsof +D probes can report one another as holders. Coordinate
// across runtimes and backends, but never reuse a previous deletion check.
#[cfg(unix)]
async fn lock_scan(root: &Path, wait: Duration) -> io::Result<std::fs::File> {
    use std::{
        fs::{File, TryLockError},
        os::unix::fs::MetadataExt,
    };

    let meta = root.metadata()?;
    let dir = dirs::cache_dir()
        .ok_or_else(|| retained("scan lock directory unavailable"))?
        .join("hivekanban/scan-locks");
    std::fs::create_dir_all(&dir)?;
    // Keep the empty file outside the scanned tree. Unlinking it on release
    // would let a new caller bypass waiters with the old inode open.
    let file = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(format!("{}-{}.lock", meta.dev(), meta.ino())))?;
    timeout(wait, async {
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(file),
                Err(TryLockError::WouldBlock) => {
                    tokio::time::sleep(Duration::from_millis(75)).await
                }
                Err(TryLockError::Error(error)) => return Err(error),
            }
        }
    })
    .await
    .map_err(|_| retained(PROCESS_SCAN_BUSY))?
}

#[cfg(unix)]
async fn scan_output(cmd: &mut Command, limit: Duration) -> io::Result<std::process::Output> {
    // Large dependency trees can make a cold lsof +D slow. Drop the timed-out
    // child before retrying. Never retry a completed scan or a spawn error.
    cmd.kill_on_drop(true);
    let result = match timeout(limit, cmd.output()).await {
        Ok(result) => result,
        Err(_) => timeout(limit, cmd.output())
            .await
            .map_err(|_| retained(PROCESS_SCAN_TIMEOUT))?,
    };
    result.map_err(|_| retained("local usage check unavailable"))
}

#[cfg(unix)]
pub async fn process_ids(root: &Path) -> io::Result<Vec<u32>> {
    let lsof = which::which("lsof")
        .or_else(|_| which::which("/usr/sbin/lsof"))
        .map_err(|_| retained("lsof unavailable"))?;
    let _lease = lock_scan(root, SCAN_LIMIT * 2 + Duration::from_secs(1)).await?;
    let result = scan_output(
        Command::new(lsof).args(["-nP", "-t", "+D"]).arg(root),
        SCAN_LIMIT,
    )
    .await?;
    // macOS lsof +D can return 1 with valid PIDs when only some paths match.
    // A positive match always blocks cleanup. Only a clean empty exit 1 means idle.
    if !result.stderr.is_empty()
        || !matches!(result.status.code(), Some(0 | 1))
        || (result.stdout.is_empty() && result.status.success())
    {
        return Err(retained("process scan incomplete"));
    }
    String::from_utf8_lossy(&result.stdout)
        .lines()
        .map(|v| v.parse().map_err(|_| retained("invalid PID")))
        .collect()
}
#[cfg(not(unix))]
pub async fn process_ids(_: &Path) -> io::Result<Vec<u32>> {
    Err(retained("process scan unavailable"))
}

/// Preview only. Never use a PID returned by lsof as a signal target.
pub async fn check_except_managed_groups(
    path: &Path,
    snapshot: &Mounts,
    groups: &[u32],
) -> io::Result<()> {
    if let Some(pid) = unmanaged_holders(path, snapshot, groups).await?.first() {
        return Err(retained(&format!(
            "external or unverified process PID {pid}"
        )));
    }
    Ok(())
}

pub async fn unmanaged_holders(
    path: &Path,
    snapshot: &Mounts,
    groups: &[u32],
) -> io::Result<Vec<u32>> {
    if !path.try_exists()? {
        return Ok(Vec::new());
    }
    if path.symlink_metadata()?.is_symlink() {
        return Err(retained("unexpected symlink"));
    }
    let root = path.canonicalize()?;
    snapshot.check(&root)?;
    let pids = process_ids(&root).await?;
    #[cfg(not(unix))]
    let mut holders = pids;
    #[cfg(unix)]
    let mut holders = Vec::with_capacity(pids.len());
    #[cfg(unix)]
    for pid in pids {
        use nix::unistd::{Pid, getpgid};
        let group = getpgid(Some(Pid::from_raw(pid as i32)))
            .map_err(|_| retained("process scan incomplete"))?
            .as_raw() as u32;
        if !groups.contains(&group) {
            holders.push(pid);
        }
    }
    #[cfg(not(unix))]
    let _ = groups;
    holders.sort_unstable();
    holders.dedup();
    Ok(holders)
}

pub async fn check_with_mounts(path: &Path, snapshot: &Mounts) -> io::Result<()> {
    check_except_managed_groups(path, snapshot, &[]).await
}

pub async fn check(path: &Path) -> io::Result<()> {
    if !path.try_exists()? {
        return Ok(());
    }
    if path.symlink_metadata()?.is_symlink() {
        return Err(retained("unexpected symlink"));
    }
    let root = path.canonicalize()?;
    #[cfg(unix)]
    tokio::try_join!(processes(&root), mounts(&root))?;
    #[cfg(not(unix))]
    mounts(&root).await?;
    Ok(())
}

// Synchronous cleanup also runs inside Tokio blocking workers.
pub fn check_sync(path: &Path) -> io::Result<()> {
    if !path.try_exists()? {
        return Ok(());
    }
    std::thread::scope(|scope| {
        scope
            .spawn(|| {
                tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()?
                    .block_on(check(path))
            })
            .join()
            .map_err(|_| retained("usage check failed"))?
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    #[tokio::test]
    async fn scan_lock_serializes_aliases_but_not_other_roots() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let other = root.with_extension("other");
        let alias = root.with_extension("alias");
        std::fs::create_dir(&root).unwrap();
        std::fs::create_dir(&other).unwrap();
        std::os::unix::fs::symlink(&root, &alias).unwrap();
        let wait = Duration::from_millis(150);
        let lease = lock_scan(&root, wait).await.unwrap();
        let err = lock_scan(&alias, wait).await.unwrap_err();
        assert!(err.to_string().contains(PROCESS_SCAN_BUSY));
        drop(lock_scan(&other, wait).await.unwrap());
        drop(lease);
        drop(lock_scan(&alias, wait).await.unwrap());
        std::fs::remove_file(alias).unwrap();
        std::fs::remove_dir(other).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn recursive_scan_retries_only_one_timeout() {
        let marker = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        for (first, second, expected) in [
            ("exit 2", "exit 1", Some(2)),
            ("exec sleep 10", "exit 1", Some(1)),
            ("exec sleep 10", "exec sleep 10", None),
        ] {
            let mut cmd = Command::new("sh");
            cmd.env("MARKER", &marker).arg("-c").arg(format!(
                r#"if [ -f "$MARKER" ]; then echo retry >> "$MARKER"; {second}; else echo first > "$MARKER"; {first}; fi"#
            ));
            let result = scan_output(&mut cmd, Duration::from_millis(500)).await;
            let attempts = std::fs::read_to_string(&marker).unwrap();
            std::fs::remove_file(&marker).unwrap();
            assert_eq!(
                attempts.lines().count(),
                if expected == Some(2) { 1 } else { 2 }
            );
            match expected {
                Some(code) => assert_eq!(result.unwrap().status.code(), Some(code)),
                None => assert!(
                    result
                        .unwrap_err()
                        .to_string()
                        .contains(PROCESS_SCAN_TIMEOUT)
                ),
            }
        }
    }

    #[test]
    fn worktree_guard_matches_components_in_both_directions() {
        let root = Path::new("/worktrees/a");
        for s in ["/worktrees/a", "/worktrees/a/backend", "/worktrees"] {
            assert!(overlaps(root, Path::new(s)))
        }
        assert!(!overlaps(root, Path::new("/worktrees/ab")));
        assert!(local_endpoint("unix:///var/run/docker.sock"));
        assert!(!local_endpoint("ssh://example"));
        assert!(!local_endpoint("tcp://localhost"));
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn managed_group_exemption_is_preview_only_and_does_not_cover_mounts() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let path = root.join("open");
        let file = std::fs::File::create(&path).unwrap();
        let groups = [nix::unistd::getpgrp().as_raw() as u32];
        let empty = Mounts::default();
        check_except_managed_groups(&root, &empty, &groups)
            .await
            .unwrap();
        assert!(check_with_mounts(&root, &empty).await.is_err());
        let mounted = Mounts(vec![("fixture".into(), root.clone())]);
        assert!(
            check_except_managed_groups(&root, &mounted, &groups)
                .await
                .is_err()
        );
        drop(file);
        check_with_mounts(&root, &empty).await.unwrap();
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn worktree_guard_retains_open_files() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root).unwrap();
        let path = root.join("file");
        let file = std::fs::File::create(&path).unwrap();
        let error = processes(&root).await.unwrap_err();
        drop(file);
        let idle = processes(&root).await;
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(root).unwrap();
        assert!(error.to_string().contains("open file"));
        idle.unwrap();
    }
}

/// Validate an exact running local container. Never return paths or environment.
pub async fn verify_restore_target(
    id: &str,
    image: &str,
    started: &str,
    revision: &str,
) -> io::Result<()> {
    let digest = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
    if !digest(id) || !image.strip_prefix("sha256:").is_some_and(digest) || started.is_empty() {
        return Err(retained(
            "exact container and image digests and start time required",
        ));
    }
    let (bin, host) = local_docker()
        .await?
        .ok_or_else(|| retained("local Docker unavailable"))?;
    let data=docker(client(&bin,&host).args(["inspect","--type","container","--format",r#"{{.Id}} {{.Image}} {{.State.StartedAt}} {{.State.Running}}{{println}}{{range .Mounts}}{{if eq .Type "bind"}}{{println (json .Source)}}{{end}}{{end}}"#,id])).await?;
    verify_sources(&data, &format!("{id} {image} {started} true"))?;
    let actual = docker(client(&bin, &host).args([
        "image",
        "inspect",
        "--format",
        r#"{{.Id}} {{with .Config.Labels}}{{index . "org.opencontainers.image.revision"}}{{end}}"#,
        image,
    ]))
    .await?;
    verify_image(actual.trim(), image, revision)
}

fn verify_image(actual: &str, image: &str, revision: &str) -> io::Result<()> {
    let Some((id, sha)) = actual.split_once(' ') else {
        return Err(retained("restore image lacks revision evidence"));
    };
    if id != image
        || !matches!(sha.len(), 40 | 64)
        || !sha.bytes().all(|b| b.is_ascii_hexdigit())
        || revision.len() < 7
        || !sha.starts_with(revision)
    {
        return Err(retained("restore image revision mismatch"));
    }
    Ok(())
}

fn verify_sources(data: &str, identity: &str) -> io::Result<()> {
    let mut lines = data.lines();
    if lines.next() != Some(identity) {
        return Err(retained("runtime changed"));
    }
    for source in lines.filter(|s| !s.is_empty()) {
        let path: PathBuf =
            serde_json::from_str(source).map_err(|_| retained("invalid mount source"))?;
        if !path.is_absolute() || !path.exists() {
            return Err(retained("restore mount unavailable"));
        }
    }
    Ok(())
}

#[test]
fn worktree_guard_requires_current_runtime_and_existing_sources() {
    let image = format!("image {}", "a".repeat(40));
    assert!(verify_image(&image, "image", "aaaaaaa").is_ok());
    assert!(verify_image(&image, "image", "bbbbbbb").is_err());
    assert!(verify_image("image", "image", "aaaaaaa").is_err());
    assert!(verify_sources("old", "new").is_err());
    assert!(verify_sources("same\n\"/missing-worktree-restore-source\"", "same").is_err());
    assert!(verify_sources("same", "same").is_ok());
}

/// Read only port numbers from listeners belonging to processes found in the checkout.
pub async fn listening_ports(pids: &[u32]) -> Vec<u16> {
    if pids.is_empty() {
        return vec![];
    }
    let ids = pids
        .iter()
        .take(128)
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let Ok(result) = output(Command::new("lsof").args([
        "-nP",
        "-a",
        "-p",
        &ids,
        "-iTCP",
        "-sTCP:LISTEN",
        "-Fn",
    ]))
    .await
    else {
        return vec![];
    };
    let mut ports: Vec<u16> = String::from_utf8_lossy(&result.stdout)
        .lines()
        .filter_map(|s| s.strip_prefix('n')?.rsplit_once(':')?.1.parse().ok())
        .collect();
    ports.sort_unstable();
    ports.dedup();
    ports
}
