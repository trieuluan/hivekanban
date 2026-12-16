use super::Provider;
use std::{
    path::Path,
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

fn command(provider: Provider, model: &str, dir: &Path) -> Option<Command> {
    let mut cmd = match provider {
        Provider::Claude => {
            let mut c = Command::new("claude");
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
            let mut c = Command::new("codex");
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
            let mut c = Command::new("gemini");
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
