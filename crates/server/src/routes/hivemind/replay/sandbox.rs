use super::{ApiError, Uuid, Value, error, json};
use std::{
    fs::File,
    process::Stdio,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};

pub const NODE: &str =
    "node@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400";

fn unavailable() -> ApiError {
    error("Docker failed. Check the local daemon, pinned image and snapshot size.")
}
pub(super) fn docker(socket: &str) -> Command {
    let mut cmd = Command::new("docker");
    cmd.env_remove("DOCKER_CONTEXT")
        .env("DOCKER_HOST", socket)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    cmd
}

pub(super) async fn socket() -> Result<String, ApiError> {
    let output = timeout(
        Duration::from_secs(5),
        Command::new("docker")
            .args([
                "context",
                "inspect",
                "--format",
                "{{.Endpoints.docker.Host}}",
            ])
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(|_| unavailable())?;
    let host = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if !output.status.success() || !host.starts_with("unix:///") {
        return Err(error("Replay requires a local Unix Docker socket."));
    }
    Ok(host)
}

struct Container {
    socket: String,
    name: String,
}
impl Drop for Container {
    fn drop(&mut self) {
        if self.name.is_empty() {
            return;
        }
        let _ = docker(&self.socket)
            .kill_on_drop(false)
            .args(["rm", "-f", &self.name])
            .spawn();
    }
}

#[derive(Clone, Default)]
pub struct Scripts {
    pub setup: String,
    pub dev: String,
    pub cleanup: String,
    pub archive: String,
}
impl Container {
    async fn start(image: &str, archive: File) -> Result<Self, ApiError> {
        let c = Self {
            socket: socket().await?,
            name: format!("hivemind-{}", Uuid::new_v4()),
        };
        let mut launch = docker(&c.socket);
        launch.args([
            "run",
            "--rm",
            "-d",
            "--name",
            &c.name,
            "--pull=never",
            "--network=none",
            "--read-only",
            "--log-driver=none",
            "--user=65534:65534",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--memory=768m",
            "--memory-swap=768m",
            "--cpus=1",
            "--pids-limit=96",
            "--tmpfs",
            "/work:rw,nosuid,nodev,size=320m,uid=65534,gid=65534",
            "--tmpfs",
            "/tmp:rw,noexec,nosuid,nodev,size=96m,mode=1777",
            "--workdir=/work",
            "--env=HOME=/tmp",
            "--entrypoint=/bin/sleep",
            image,
            "180",
        ]);
        let mut unpack = docker(&c.socket);
        unpack
            .args(["exec", "-i", &c.name, "/bin/tar", "-xf", "-"])
            .stdin(Stdio::from(archive));
        for cmd in [&mut launch, &mut unpack] {
            if !timeout(Duration::from_secs(25), cmd.status())
                .await
                .map_err(|_| unavailable())?
                .map_err(|_| unavailable())?
                .success()
            {
                return Err(unavailable());
            }
        }
        Ok(c)
    }

    async fn stage(
        &self,
        script: &str,
        dev: Option<u16>,
        capture: Option<&mut String>,
    ) -> Result<(bool, String), ApiError> {
        let mut cmd = docker(&self.socket);
        cmd.args([
            "exec",
            "-i",
            &self.name,
            "/bin/busybox",
            "timeout",
            "-k",
            "2",
            "25",
            "/bin/sh",
        ]);
        if let Some(port) = dev {
            cmd.args(["-c", include_str!("probe.sh"), "probe", &port.to_string()]);
        } else {
            cmd.arg("-s");
        }
        if capture.is_some() {
            cmd.stdout(Stdio::piped());
        }
        let mut child = cmd
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|_| unavailable())?;
        let output = child.stdout.take().map(|mut stream| {
            tokio::spawn(async move {
                let mut first = vec![];
                let mut buf = [0; 4096];
                while let Ok(n) = stream.read(&mut buf).await {
                    if n == 0 {
                        break;
                    }
                    let take = std::cmp::min(n, 2048 - first.len());
                    first.extend_from_slice(&buf[..take]);
                }
                String::from_utf8_lossy(&first).to_string()
            })
        });
        let mut writer = child.stdin.take().ok_or_else(unavailable)?;
        let status = timeout(Duration::from_secs(31), async {
            writer.write_all(script.as_bytes()).await?;
            drop(writer);
            child.wait().await
        })
        .await
        .map_err(|_| error("Sandbox timed out."))?
        .map_err(|_| unavailable())?;
        if let (Some(out), Some(dest)) = (output, capture)
            && !status.success()
        {
            *dest = out.await.unwrap_or_default();
        }
        let code = status.code().unwrap_or(-1);
        let reason = match code {
            0 => "Passed".into(),
            137 | 143 => "Time or memory limit".into(),
            81 if dev.is_some() => "Server exited before readiness".into(),
            82 if dev.is_some() => "Port did not become ready".into(),
            _ => format!("Exit {code}"),
        };
        Ok((status.success(), reason))
    }

    async fn remove(mut self) -> Result<(), ApiError> {
        let status = timeout(
            Duration::from_secs(10),
            docker(&self.socket).args(["rm", "-f", &self.name]).status(),
        )
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())?;
        if !status.success() {
            return Err(unavailable());
        }
        self.name.clear();
        Ok(())
    }
}

pub async fn evaluate(
    image: &str,
    file: File,
    scripts: &Scripts,
    check: &str,
    port: u16,
    arm: &str,
) -> Result<Vec<Value>, ApiError> {
    evaluate_capture(image, file, scripts, check, port, arm, None).await
}

pub(super) async fn evaluate_capture(
    image: &str,
    file: File,
    scripts: &Scripts,
    check: &str,
    port: u16,
    arm: &str,
    mut capture: Option<&mut String>,
) -> Result<Vec<Value>, ApiError> {
    let container = Container::start(image, file).await?;
    let mut rows = vec![];
    let mut ready = true;
    for (task, script) in [
        ("Setup", scripts.setup.as_str()),
        ("Dev server", scripts.dev.as_str()),
        ("Verification", check),
        ("Cleanup", scripts.cleanup.as_str()),
        ("Archive", scripts.archive.as_str()),
    ] {
        let start = Instant::now();
        let (passed, status) = if script.trim().is_empty() {
            (true, "Not configured".to_string())
        } else if !ready && matches!(task, "Verification" | "Dev server") {
            (false, "Blocked".to_string())
        } else {
            let diag = if task == "Verification" {
                capture.take()
            } else {
                None
            };
            let script = if diag.is_some() {
                format!("exec 2>&1\n{script}")
            } else {
                script.to_owned()
            };
            container
                .stage(&script, (task == "Dev server").then_some(port), diag)
                .await?
        };
        let status = if task == "Verification" && status == "Exit 83" {
            "Test file changed".into()
        } else {
            status
        };
        ready &= passed;
        rows.push(json!({"arm":arm,"task":task,"status":status,"passed":passed,"ms":start.elapsed().as_millis() as u64}));
    }
    container.remove().await?;
    Ok(rows)
}
