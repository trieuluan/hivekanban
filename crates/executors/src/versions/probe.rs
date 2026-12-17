use super::{Package, valid};
use serde_json::{Value, json};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    time::timeout,
};

pub(super) fn isolated(exe: &Path, home: &Path) -> Command {
    let mut cmd = Command::new(exe);
    cmd.env_clear();
    for k in [
        "PATH",
        "SystemRoot",
        "PATHEXT",
        "WINDIR",
        "LANG",
        "TMPDIR",
        "TMP",
        "TEMP",
        "USER",
        "SHELL",
        "COMSPEC",
    ] {
        if let Some(v) = std::env::var_os(k) {
            cmd.env(k, v);
        }
    }
    cmd.current_dir(home)
        .env("HOME", home)
        .env("USERPROFILE", home)
        .env("CODEX_HOME", home)
        .env("XDG_CONFIG_HOME", home)
        .env("XDG_CACHE_HOME", home)
        .env("CI", "true")
        .env("DISABLE_AUTOUPDATER", "1")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    cmd
}
async fn output(exe: &Path, home: &Path, args: &[&str]) -> Result<String, String> {
    let out = timeout(
        Duration::from_secs(12),
        isolated(exe, home).args(args).output(),
    )
    .await
    .map_err(|_| "CLI probe timed out")?
    .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(format!("{} probe failed ({})", args.join(" "), out.status));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}
fn parse_version(out: &str) -> Option<String> {
    out.split_whitespace()
        .map(|s| s.trim_start_matches('v').trim_end_matches('.'))
        .find(|s| valid(s))
        .map(str::to_owned)
}
pub async fn version(exe: &Path) -> Result<String, String> {
    let home = tempfile::tempdir().map_err(|e| e.to_string())?;
    let out = output(exe, home.path(), &["--version"]).await?;
    parse_version(&out).ok_or_else(|| "Unrecognized CLI version".into())
}
async fn handshake(exe: &Path, home: &Path, bin: &str) -> Result<(), String> {
    let codex = bin == "codex";
    let mut cmd = isolated(exe, home);
    let (arg, params) = if codex {
        (
            "app-server",
            json!({"clientInfo":{"name":"hivedeck_probe","version":"1.0.0"},"capabilities":{"experimentalApi":true}}),
        )
    } else {
        (
            if bin == "gemini" {
                "--experimental-acp"
            } else {
                "--acp"
            },
            json!({"protocolVersion":1,"clientCapabilities":{}}),
        )
    };
    if codex {
        let catalog = home.join("catalog.json");
        std::fs::write(&catalog, include_str!("../executors/codex/models.json"))
            .map_err(|e| e.to_string())?;
        cmd.arg("-c").arg(format!(
            "model_catalog_json={}",
            toml::Value::String(catalog.display().to_string())
        ));
    }
    let mut child = cmd
        .arg(arg)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut stream = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut stdin = child.stdin.take().unwrap();
    let msg = json!({"jsonrpc":"2.0","method":"initialize","id":1,"params":params});
    stdin
        .write_all(format!("{msg}\n").as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    let mut expected = 1;
    while let Some(line) = stream.next_line().await.map_err(|e| e.to_string())? {
        let Ok(reply) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if reply["id"] != expected {
            continue;
        }
        let r = &reply["result"];
        if codex && expected == 1 {
            serde_json::from_value::<codex_app_server_protocol::InitializeResponse>(r.clone())
                .map_err(|_| "Incompatible Codex initialize response")?;
            let initialized = json!({"method":"initialized"});
            let start = json!({"method":"thread/start","id":2,"params":{"ephemeral":true,"cwd":home,"approvalPolicy":"never","sandbox":"read-only"}});
            stdin
                .write_all(format!("{initialized}\n{start}\n").as_bytes())
                .await
                .map_err(|e| e.to_string())?;
            expected = 2;
            continue;
        } else if codex {
            serde_json::from_value::<codex_app_server_protocol::ThreadStartResponse>(r.clone())
                .map_err(|_| "Incompatible Codex thread/start response")?;
        } else if r["protocolVersion"] != 1 {
            return Err("Incompatible ACP protocol".into());
        }
        let _ = child.kill().await;
        return Ok(());
    }
    Err("CLI exited before initialize".into())
}
pub async fn check(p: Package, exe: &Path, expected: &str) -> Result<(), String> {
    let home = tempfile::tempdir().map_err(|e| e.to_string())?;
    let help = output(exe, home.path(), &["--help"]).await?;
    let flags: &[&str] = match p.bin {
        "claude" => &[
            "--output-format",
            "--input-format",
            "--resume",
            "--mcp-config",
            "--prompt-suggestions",
            "--safe-mode",
        ],
        "amp" => &["--execute", "--stream-json", "--mcp-config"],
        "codex" => &["app-server", "exec"],
        "ccr" => {
            if !help.split_whitespace().any(|word| word == "code") {
                return Err("Missing ccr code subcommand".into());
            }
            &[]
        }
        "qwen" => &["--acp", "--model"],
        "gemini" => &["--experimental-acp", "--model"],
        "copilot" => &["--acp", "--model"],
        _ => return Err("Unknown package".into()),
    };
    let actual = version(exe).await?;
    if actual != expected {
        return Err(format!("Expected {expected}, got {actual}"));
    }
    for f in flags {
        if !help.contains(f) {
            return Err(format!("Missing {f}"));
        }
    }
    if p.bin == "codex" {
        let exec = output(exe, home.path(), &["exec", "--help"]).await?;
        for flag in ["--ephemeral", "--ignore-user-config", "--sandbox"] {
            if !exec.contains(flag) {
                return Err(format!("Missing {flag}"));
            }
        }
    }
    if matches!(p.bin, "codex" | "qwen" | "copilot" | "gemini") {
        timeout(Duration::from_secs(15), handshake(exe, home.path(), p.bin))
            .await
            .map_err(|_| "Protocol handshake timed out")??;
    }
    Ok(())
}

#[test]
fn version_banners() {
    assert_eq!(
        parse_version("GitHub Copilot CLI 1.0.128.\nRun update").as_deref(),
        Some("1.0.128")
    );
    assert_eq!(
        parse_version("codex-cli 0.178.0-alpha.5").as_deref(),
        Some("0.178.0-alpha.5")
    );
    assert!(parse_version("Login required").is_none());
}
