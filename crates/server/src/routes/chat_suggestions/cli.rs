use super::Provider;
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
};

static SLOT: Semaphore = Semaphore::const_new(1);
static LAST: Mutex<Option<Instant>> = Mutex::new(None);

fn resolve_binary(name: &str) -> PathBuf {
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return candidate;
            }
        }
    }

    let mut fallback_dirs: Vec<PathBuf> = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        fallback_dirs.push(home.join(".local/bin"));
        fallback_dirs.push(home.join(".npm-global/bin"));
        fallback_dirs.push(home.join(".cargo/bin"));
        let nvm_dir = home.join(".nvm/versions/node");
        if let Ok(entries) = std::fs::read_dir(nvm_dir) {
            let mut node_bins: Vec<PathBuf> = entries
                .filter_map(|e| e.ok().map(|entry| entry.path().join("bin")))
                .filter(|p| p.is_dir())
                .collect();
            node_bins.sort();
            node_bins.reverse();
            fallback_dirs.extend(node_bins);
        }
    }

    for dir in fallback_dirs {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return candidate;
        }
    }

    PathBuf::from(name)
}

fn selected(bin: &str) -> Command {
    let (exe, args) = executors::versions::package(bin)
        .expect("registered provider")
        .launch();
    let mut cmd = Command::new(if Path::new(&exe).is_absolute() {
        PathBuf::from(exe)
    } else {
        resolve_binary(&exe)
    });
    cmd.args(args);
    cmd
}
fn command(provider: Provider, model: &str, dir: &Path) -> Option<Command> {
    let mut cmd = match provider {
        Provider::Claude => {
            let mut c = selected("claude");
            c.args([
                "--print",
                "--safe-mode",
                "--disable-slash-commands",
                "--tools",
                "",
                "--strict-mcp-config",
                "--no-session-persistence",
                "--output-format",
                "text",
            ]);
            c
        }
        Provider::Codex => {
            let mut c = selected("codex");
            c.args([
                "exec",
                "--ephemeral",
                "--ignore-user-config",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                "--color",
                "never",
                "-c",
                "web_search=\"disabled\"",
            ]);
            for feature in [
                "shell_tool",
                "unified_exec",
                "hooks",
                "plugins",
                "apps",
                "multi_agent",
            ] {
                c.args(["--disable", feature]);
            }
            c
        }
        Provider::Gemini => {
            let mut c = selected("gemini");
            // Isolate hooks, extensions and config. Use API-key auth without copying credentials.
            let settings = dir.join(".gemini");
            std::fs::create_dir(&settings).ok()?;
            let isolated = serde_json::json!({
                "tools": {"core": ["__none__"]},
                "hooksConfig": {"enabled": false},
                "general": {"maxSessionTurns": 1},
                "security": {"auth": {"selectedType": "gemini-api-key"}}
            });
            std::fs::write(settings.join("settings.json"), isolated.to_string()).ok()?;
            c.env("GEMINI_CLI_HOME", dir)
                .env("HOME", dir)
                .env("GEMINI_API_KEY", std::env::var("GEMINI_API_KEY").ok()?)
                .args([
                    "--output-format",
                    "text",
                    "--prompt",
                    "Complete the text from stdin only.",
                ]);
            c
        }
        _ => return None,
    };
    if !model.is_empty() {
        cmd.args(["--model", model]);
    }
    if provider == Provider::Codex {
        cmd.arg("-");
    }
    cmd.current_dir(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    Some(cmd)
}

pub(super) async fn complete(provider: Provider, model: &str, prompt: &str) -> Option<String> {
    let _permit = SLOT.try_acquire().ok()?;
    {
        let mut last = LAST.lock().ok()?;
        if last.is_some_and(|at| at.elapsed() < Duration::from_secs(4)) {
            return None;
        }
        *last = Some(Instant::now());
    }
    let dir = tempfile::tempdir().ok()?;
    let mut child = command(provider, model, dir.path())?.spawn().ok()?;
    child
        .stdin
        .take()?
        .write_all(prompt.as_bytes())
        .await
        .ok()?;
    let mut text = String::new();
    child
        .stdout
        .take()?
        .take(4097)
        .read_to_string(&mut text)
        .await
        .ok()?;
    if text.len() > 4096 || !child.wait().await.ok()?.success() {
        return None;
    }
    Some(text.trim_end_matches(['\r', '\n']).to_owned())
}

pub(super) async fn test_complete(
    provider: Provider,
    model: &str,
    prompt: &str,
) -> Result<String, String> {
    if provider == Provider::Gemini
        && std::env::var("GEMINI_API_KEY")
            .map(|v| v.trim().is_empty())
            .unwrap_or(true)
    {
        return Err("Missing GEMINI_API_KEY environment variable for Gemini CLI.".into());
    }
    let _permit = SLOT
        .try_acquire()
        .map_err(|_| "CLI suggestion slot is currently busy. Try again in a moment.".to_string())?;
    {
        let mut last = LAST
            .lock()
            .map_err(|_| "CLI cooldown state unavailable.".to_string())?;
        if last.is_some_and(|at| at.elapsed() < Duration::from_secs(4)) {
            return Err(
                "CLI cooldown active (4s minimum interval between CLI calls). Please wait 4 seconds and retry."
                    .into(),
            );
        }
        *last = Some(Instant::now());
    }
    let dir = tempfile::tempdir().map_err(|e| format!("Temp dir error: {e}"))?;
    let mut cmd = command(provider, model, dir.path())
        .ok_or_else(|| "Unsupported CLI provider or missing CLI prerequisites.".to_string())?;
    cmd.stderr(Stdio::piped());
    let bin_name = match provider {
        Provider::Claude => "claude",
        Provider::Codex => "codex",
        Provider::Gemini => "gemini",
        _ => "cli",
    };
    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            format!(
                "CLI binary '{bin_name}' was not found in PATH or standard user bin directories."
            )
        } else {
            format!("Failed to start '{bin_name}': {e}")
        }
    })?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(prompt.as_bytes())
            .await
            .map_err(|e| format!("Failed writing stdin to '{bin_name}': {e}"))?;
    }
    let mut text = String::new();
    if let Some(stdout) = child.stdout.take() {
        stdout
            .take(4097)
            .read_to_string(&mut text)
            .await
            .map_err(|e| format!("Failed reading stdout from '{bin_name}': {e}"))?;
    }
    let mut err_text = String::new();
    if let Some(stderr) = child.stderr.take() {
        let _ = stderr.take(1024).read_to_string(&mut err_text).await;
    }
    let status = child
        .wait()
        .await
        .map_err(|e| format!("Failed awaiting '{bin_name}': {e}"))?;
    if !status.success() {
        let snippet = err_text.trim();
        return Err(if snippet.is_empty() {
            format!("'{bin_name}' exited with status {status}.")
        } else {
            format!("'{bin_name}' failed ({status}): {snippet}")
        });
    }
    if text.len() > 4096 {
        return Err(format!("'{bin_name}' response exceeded 4096 bytes."));
    }
    Ok(text.trim_end_matches(['\r', '\n']).to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cli_drafts_use_stdin_and_no_workspace() {
        let dir = tempfile::tempdir().unwrap();
        for provider in [Provider::Claude, Provider::Codex] {
            let cmd = command(provider, "test-model", dir.path()).unwrap();
            let cmd = cmd.as_std();
            assert_eq!(cmd.get_current_dir(), Some(dir.path()));
            let args = cmd
                .get_args()
                .map(|v| v.to_str().unwrap())
                .collect::<Vec<_>>();
            assert!(args.contains(&"test-model"));
            if provider == Provider::Claude {
                assert!(args.windows(2).any(|a| a == ["--tools", ""]));
                assert!(args.contains(&"--no-session-persistence"));
            } else {
                assert!(args.contains(&"--ephemeral"));
                assert!(args.contains(&"read-only"));
                assert!(args.contains(&"shell_tool"));
            }
        }
    }
}
