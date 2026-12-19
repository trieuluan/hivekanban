//! A private lifetime channel for injected stdio servers. No PID from a
//! filesystem scan, the client, or persistent state is ever a signal target.
use nix::{
    sys::signal::{Signal, killpg},
    unistd::Pid,
};
use std::{
    collections::HashMap,
    io,
    path::PathBuf,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tokio::{
    io::AsyncReadExt,
    net::{UnixListener, UnixStream},
    signal::unix::{SignalKind, signal},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub const DETACHED: &str = "--detached-parent";
pub const FLAG: &str = "--hivedeck-stdio-mcp";
static RUNS: LazyLock<Mutex<HashMap<Uuid, CancellationToken>>> = LazyLock::new(Default::default);

pub fn finish(id: Uuid) {
    if let Some(token) = RUNS.lock().unwrap().remove(&id) {
        token.cancel();
    }
}

pub struct PendingRun(pub Option<Uuid>);
impl Drop for PendingRun {
    fn drop(&mut self) {
        if let Some(id) = self.0 {
            finish(id);
        }
    }
}

struct SocketPath(PathBuf);
impl Drop for SocketPath {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub fn listen(id: Uuid) -> io::Result<PathBuf> {
    // Keep the path below sockaddr_un's length limit, including on macOS.
    let path = PathBuf::from(format!("/tmp/hd-mcp-{}.sock", Uuid::new_v4()));
    let listener = UnixListener::bind(&path)?;
    let cleanup = SocketPath(path.clone());
    let stop = CancellationToken::new();
    if let Some(old) = RUNS.lock().unwrap().insert(id, stop.clone()) {
        old.cancel();
    }
    tokio::spawn(async move {
        let _cleanup = cleanup;
        let mut clients = tokio::task::JoinSet::new();
        loop {
            tokio::select! {
                biased;
                _ = stop.cancelled() => break,
                _ = clients.join_next(), if !clients.is_empty() => (),
                connection = listener.accept() => {
                    let Ok((mut stream,_)) = connection else { break };
                    clients.spawn(async move {
                        let _ = stream.read_u8().await;
                    });
                }
            }
        }
        // Dropping the streams also notifies supervisors on server failure.
    });
    Ok(path)
}

/// Called before server initialization. Inherit all three protocol streams.
#[tokio::main(flavor = "current_thread")]
pub async fn supervise() -> io::Result<i32> {
    let mut args = std::env::args_os().skip(2);
    let path = args
        .next()
        .ok_or_else(|| io::Error::other("Missing MCP lifetime socket"))?;
    let command = args
        .next()
        .ok_or_else(|| io::Error::other("Missing MCP command"))?;
    let parent = nix::unistd::getppid();
    if parent.as_raw() <= 1 {
        return Err(io::Error::other("MCP client already exited"));
    }
    let lease = if path == DETACHED {
        None
    } else {
        Some(UnixStream::connect(path).await?)
    };
    let disconnected = async move {
        if let Some(mut stream) = lease {
            let _ = stream.read_u8().await;
        } else {
            while nix::unistd::getppid() == parent {
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        }
    };
    let mut term = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let mut hangup = signal(SignalKind::hangup())?;
    let mut child = tokio::process::Command::new(command)
        .args(args)
        .process_group(0)
        .kill_on_drop(true)
        .spawn()?;
    let group = Pid::from_raw(
        child
            .id()
            .ok_or_else(|| io::Error::other("Missing MCP child"))? as i32,
    );
    tokio::select! {
        status=child.wait()=>return Ok(status?.code().unwrap_or(1)),
        _=disconnected=>(),
        _=term.recv()=>(),
        _=interrupt.recv()=>(),
        _=hangup.recv()=>(),
    }
    // This is our own unreaped process-group leader, so its PID cannot
    // have been recycled. Never signal after wait has reaped the child.
    let _ = killpg(group, Signal::SIGTERM);
    tokio::time::sleep(Duration::from_millis(500)).await;
    let _ = killpg(group, Signal::SIGKILL);
    child.wait().await?;
    Ok(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn ending_one_run_disconnects_all_its_servers_only() {
        let id = Uuid::new_v4();
        let path = listen(id).unwrap();
        let other = Uuid::new_v4();
        let mut unrelated = UnixStream::connect(listen(other).unwrap()).await.unwrap();
        let mut clients = Vec::new();
        for _ in 0..6 {
            clients.push(UnixStream::connect(&path).await.unwrap());
        }
        finish(id);
        finish(id);
        for mut client in clients {
            assert!(
                tokio::time::timeout(Duration::from_secs(2), client.read_u8())
                    .await
                    .unwrap()
                    .is_err()
            );
        }
        assert!(
            tokio::time::timeout(Duration::from_millis(100), unrelated.read_u8())
                .await
                .is_err()
        );
        drop(PendingRun(Some(other)));
        assert!(
            tokio::time::timeout(Duration::from_secs(2), unrelated.read_u8())
                .await
                .unwrap()
                .is_err()
        );
    }
}
