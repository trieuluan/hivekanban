use command_group::AsyncGroupChild;
#[cfg(unix)]
use tokio::time::Duration;

pub async fn kill_process_group(child: &mut AsyncGroupChild) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        // Use command_group's UnixChildExt::signal() which calls killpg()
        // with the pgid captured at spawn time. This works even after the
        // group leader has exited, unlike getpgid() which would fail.
        use command_group::{Signal, UnixChildExt};

        use nix::{errno::Errno, sys::signal::killpg, unistd::Pid};

        let group = child
            .id()
            .and_then(|id| i32::try_from(id).ok())
            .filter(|id| *id > 1)
            .map(Pid::from_raw);
        for sig in [Signal::SIGINT, Signal::SIGTERM, Signal::SIGKILL] {
            tracing::info!("Sending {:?} to process group", sig);
            if let Err(e) = child.signal(sig) {
                // break if the group does not exist anymore
                if e.raw_os_error() == Some(nix::libc::ESRCH) {
                    break;
                }
                tracing::warn!("Failed to send signal {:?} to process group: {}", sig, e);
            }
            if sig != Signal::SIGKILL {
                // Reap the leader before probing. A zombie can keep the group
                // visible on macOS. Continue escalation for surviving children.
                for _ in 0..20 {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    if let Some(group) = group
                        && matches!(child.try_wait(), Ok(Some(_)))
                        && killpg(group, None) == Err(Errno::ESRCH)
                    {
                        return Ok(());
                    }
                }
            }
        }
    }

    let _ = child.kill().await;
    let _ = child.wait().await;
    Ok(())
}

/// Whether a process with this PID currently exists.
pub fn is_pid_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        use nix::{sys::signal::kill, unistd::Pid};
        match kill(Pid::from_raw(pid as i32), None) {
            Ok(()) => true,
            // EPERM: exists but owned by someone else.
            Err(nix::errno::Errno::EPERM) => true,
            Err(_) => false,
        }
    }
    #[cfg(windows)]
    {
        std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).contains(&pid.to_string()))
            .unwrap_or(false)
    }
}

/// Terminate the process group led by `pid` (a process spawned with
/// `group_spawn*`), escalating SIGTERM → SIGKILL. Works without the original
/// child handle, e.g. after a restart, given a PID recorded in a pid file.
pub async fn terminate_process_group_by_pid(pid: u32) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use nix::{
            sys::signal::{Signal, killpg},
            unistd::Pid,
        };
        let pgid = Pid::from_raw(pid as i32);
        for sig in [Signal::SIGTERM, Signal::SIGKILL] {
            match killpg(pgid, sig) {
                Ok(()) => {}
                Err(nix::errno::Errno::ESRCH) => return Ok(()),
                Err(e) => return Err(std::io::Error::other(e)),
            }
            if sig == Signal::SIGTERM {
                for _ in 0..30 {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    if !is_pid_alive(pid) {
                        return Ok(());
                    }
                }
            }
        }
        Ok(())
    }
    #[cfg(windows)]
    {
        let status = tokio::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .status()
            .await?;
        if status.success() || !is_pid_alive(pid) {
            Ok(())
        } else {
            Err(std::io::Error::other(format!(
                "taskkill failed for PID {pid}"
            )))
        }
    }
}

#[cfg(all(test, unix))]
#[tokio::test]
async fn stop_reaps_managed_group_without_touching_another_group() {
    use command_group::AsyncCommandGroup;
    let mut external = tokio::process::Command::new("sleep")
        .arg("20")
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut managed = tokio::process::Command::new("sleep")
        .arg("20")
        .kill_on_drop(true)
        .group_spawn()
        .unwrap();
    kill_process_group(&mut managed).await.unwrap();
    assert!(managed.try_wait().unwrap().is_some());
    assert!(external.try_wait().unwrap().is_none());
    external.kill().await.unwrap();
}
