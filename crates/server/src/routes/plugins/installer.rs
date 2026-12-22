// Only the host supplies executable paths and arguments. A manifest is data.
use super::*;
use axum::body::Body;
use std::{convert::Infallible, process::Stdio, time::Duration};
use tokio::{
    process::Command,
    sync::{Mutex, mpsc},
};

static INSTALL: Mutex<()> = Mutex::const_new(());

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    dependencies: Vec<plugins::PluginDependency>,
    #[serde(default)]
    confirm: Option<Vec<String>>,
}

#[derive(Serialize)]
pub(super) struct Plan {
    commands: Vec<String>,
    manual: Vec<String>,
    platform: &'static str,
}

fn recipe(os: &str, name: &str) -> Option<&'static str> {
    let name = if name == "ffprobe" { "ffmpeg" } else { name };
    Some(match (os, name) {
        ("macos", "ffmpeg") => "brew install ffmpeg",
        ("macos", "node") => "brew install node",
        ("macos", "python3") => "brew install python",
        ("macos", "git") => "brew install git",
        ("macos", "chrome") => "brew install --cask google-chrome",
        ("macos", "blender") => "brew install --cask blender",
        ("macos", "uvx") => "brew install uv",
        ("linux", "ffmpeg") => "pkexec /usr/bin/apt-get install --no-remove -y ffmpeg",
        ("linux", "node") => "pkexec /usr/bin/apt-get install --no-remove -y nodejs",
        ("linux", "python3") => "pkexec /usr/bin/apt-get install --no-remove -y python3",
        ("linux", "git") => "pkexec /usr/bin/apt-get install --no-remove -y git",
        ("linux", "blender") => "pkexec /usr/bin/apt-get install --no-remove -y blender",
        ("windows", "node") => "winget install --source winget --exact --id OpenJS.NodeJS.LTS",
        ("windows", "ffmpeg") => "winget install --source winget --exact --id Gyan.FFmpeg",
        ("windows", "chrome") => "winget install --source winget --exact --id Google.Chrome",
        ("windows", "git") => "winget install --source winget --exact --id Git.Git",
        ("windows", "blender") => {
            "winget install --source winget --exact --id BlenderFoundation.Blender"
        }
        ("windows", "uvx") => "winget install --source winget --exact --id astral-sh.uv",
        _ => return None,
    })
}

fn executable(command: &str) -> Option<PathBuf> {
    let paths: Vec<PathBuf> = match command.split_whitespace().next()? {
        "brew" => vec![
            "/opt/homebrew/bin/brew".into(),
            "/usr/local/bin/brew".into(),
        ],
        "pkexec" if Path::new("/usr/bin/apt-get").is_file() => vec!["/usr/bin/pkexec".into()],
        "winget" => vec![
            PathBuf::from(std::env::var_os("LOCALAPPDATA")?)
                .join("Microsoft/WindowsApps/winget.exe"),
        ],
        _ => return None,
    };
    paths.into_iter().find(|p| p.is_absolute() && p.is_file())
}

fn build(
    rows: Vec<plugins::DependencyStatus>,
    platform: &'static str,
    available: impl Fn(&str) -> bool,
) -> Result<Plan, ApiError> {
    let mut plan = Plan {
        commands: vec![],
        manual: vec![],
        platform,
    };
    for row in rows {
        let d = row.dependency;
        if d.kind != plugins::DependencyKind::System {
            return Err(ApiError::BadRequest(
                "Only system tools can be installed here".into(),
            ));
        }
        if row.status == "ready" {
            continue;
        }
        // Do not replace an existing incompatible version behind the user's back.
        if row.status == "missing"
            && let Some(cmd) = recipe(platform, &d.name).filter(|c| available(c))
        {
            if !plan.commands.iter().any(|s| s == cmd) {
                plan.commands.push(cmd.into());
            }
        } else {
            plan.manual.push(d.name)
        }
    }
    Ok(plan)
}

async fn inspect(dir: PathBuf, deps: Vec<plugins::PluginDependency>) -> Result<Plan, ApiError> {
    tokio::task::spawn_blocking(move || {
        let rows = plugins::inspect_dependencies(&dir, "", &deps, &[]).map_err(map_err)?;
        build(rows, std::env::consts::OS, |cmd| executable(cmd).is_some())
    })
    .await
    .map_err(|e| ApiError::Io(std::io::Error::other(e)))?
}

pub(super) async fn plan(
    Extension(dir): Extension<PathBuf>,
    Json(req): Json<Request>,
) -> Result<Json<ApiResponse<Plan>>, ApiError> {
    Ok(Json(ApiResponse::success(
        inspect(dir, req.dependencies).await?,
    )))
}

// Disconnects cancel pending steps and the current process group. Packages
// already committed by the system package manager are never uninstalled.
async fn execute(
    mut cmd: Command,
    tx: &mpsc::Sender<String>,
    limit: Duration,
) -> Result<(), String> {
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| e.to_string())?;
    let reason = tokio::select! {
        result=child.wait()=>return match result {
            Ok(status) if status.success()=>Ok(()),
            Ok(status)=>Err(status.to_string()),
            Err(e)=>Err(e.to_string()),
        },
        _=tx.closed()=>"cancelled",
        _=tokio::time::sleep(limit)=>"timeout",
    };
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        use nix::{
            sys::signal::{Signal, killpg},
            unistd::Pid,
        };
        let _ = killpg(Pid::from_raw(pid as i32), Signal::SIGTERM);
    }
    let _ = child.kill().await;
    Err(reason.into())
}

pub(super) async fn install(
    Extension(dir): Extension<PathBuf>,
    Json(req): Json<Request>,
) -> Result<Body, ApiError> {
    let guard = INSTALL
        .try_lock()
        .map_err(|_| ApiError::Conflict("Another system installation is running".into()))?;
    let plan = inspect(dir.clone(), req.dependencies.clone()).await?;
    if plan.commands.is_empty() || req.confirm.as_ref() != Some(&plan.commands) {
        return Err(ApiError::BadRequest(
            "Review the current install commands first".into(),
        ));
    }
    Ok(run_plan(dir, req.dependencies, plan, guard, executable))
}

fn run_plan(
    dir: PathBuf,
    dependencies: Vec<plugins::PluginDependency>,
    plan: Plan,
    guard: tokio::sync::MutexGuard<'static, ()>,
    resolve: fn(&str) -> Option<PathBuf>,
) -> Body {
    let (tx, rx) = mpsc::channel::<String>(32);
    tokio::spawn(async move {
        let _guard = guard;
        for command in plan.commands {
            if tx.send(format!("$ {command}\n")).await.is_err() {
                return;
            }
            let Some(path) = resolve(&command) else {
                return;
            };
            let mut cmd = Command::new(path);
            cmd.args(command.split_whitespace().skip(1))
                .current_dir(std::env::temp_dir())
                .env("HOMEBREW_NO_AUTO_UPDATE", "1")
                .env("HOMEBREW_NO_INSTALL_CLEANUP", "1");
            if let Err(err) = execute(cmd, &tx, Duration::from_secs(900)).await {
                let _ = tx.send(format!("ERROR {err}\n")).await;
                return;
            }
            let _ = tx.send("OK\n".into()).await;
        }
        // Refresh the executor cache even if the preview has closed.
        if let Ok(after) = inspect(dir, dependencies).await {
            if after.commands.is_empty() && after.manual.is_empty() {
                let _ = tx.send("DONE\n".into()).await;
            } else {
                let _ = tx.send("RECHECK\n".into()).await;
            }
        }
    });
    Body::from_stream(futures::stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|line| (Ok::<_, Infallible>(line), rx))
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn row(name: &str, status: &str) -> plugins::DependencyStatus {
        plugins::DependencyStatus {
            dependency: serde_json::from_value(serde_json::json!({"name":name,"kind":"system"}))
                .unwrap(),
            status: status.into(),
            installed_version: None,
            roles: vec![],
            boards: vec![],
            clis: vec![],
            on_demand: false,
        }
    }
    #[test]
    fn deduplicates_packages_and_never_executes_manifest_input() {
        for os in ["macos", "linux", "windows"] {
            let p = build(
                vec![
                    row("ffmpeg", "missing"),
                    row("ffprobe", "missing"),
                    row("git", "ready"),
                    row("node", "version"),
                    row("git;echo", "missing"),
                ],
                os,
                |_| true,
            )
            .unwrap();
            assert_eq!(p.commands, [recipe(os, "ffmpeg").unwrap()]);
            assert_eq!(p.manual, ["node", "git;echo"]);
        }
        assert_eq!(
            build(vec![row("node", "missing")], "macos", |_| false)
                .unwrap()
                .manual,
            ["node"]
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn process_success_failure_timeout_and_disconnect() {
        let (tx, rx) = mpsc::channel(1);
        let limit = Duration::from_secs(5);
        assert!(
            execute(Command::new("/usr/bin/true"), &tx, limit)
                .await
                .is_ok()
        );
        assert!(
            execute(Command::new("/usr/bin/false"), &tx, limit)
                .await
                .is_err()
        );
        let sleep = || {
            let mut cmd = Command::new("/bin/sleep");
            cmd.arg("10");
            cmd
        };
        assert_eq!(
            execute(sleep(), &tx, Duration::from_millis(50))
                .await
                .unwrap_err(),
            "timeout"
        );
        drop(rx);
        assert_eq!(execute(sleep(), &tx, limit).await.unwrap_err(), "cancelled");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn confirmed_plan_streams_events_and_stops_after_failure() {
        static TEST_LOCK: Mutex<()> = Mutex::const_new(());
        let dir = tempfile::tempdir().unwrap();
        for (program, expected) in [("ok", "OK\nDONE"), ("fail", "ERROR")] {
            let plan = Plan {
                commands: vec![program.into()],
                manual: vec![],
                platform: "test",
            };
            let body = run_plan(
                dir.path().to_owned(),
                vec![],
                plan,
                TEST_LOCK.lock().await,
                |name| {
                    Some(
                        if name == "ok" {
                            "/usr/bin/true"
                        } else {
                            "/usr/bin/false"
                        }
                        .into(),
                    )
                },
            );
            let bytes = axum::body::to_bytes(body, 1024).await.unwrap();
            let log = std::str::from_utf8(&bytes).unwrap();
            assert!(log.starts_with(&format!("$ {program}\n")));
            assert!(log.contains(expected));
            assert_eq!(log.contains("DONE"), program == "ok");
        }
    }
}
