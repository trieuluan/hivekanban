//! macOS recovery of abandoned, non-interactive command groups. Never expose
//! argv or environment to the client. See ADR-175.
use anyhow::{Context, Result, ensure};
use chrono::NaiveDateTime;
use nix::{
    sys::signal::{Signal, killpg},
    unistd::Pid,
};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{process::Command, time::timeout};

#[derive(Clone, PartialEq, Eq)]
pub struct Process {
    pub pid: i32,
    parent: i32,
    pub group: i32,
    uid: u32,
    terminal: bool,
    pub start: i64,
    pub name: String,
}

fn parse(line: &str) -> Option<Process> {
    let mut w = line.split_whitespace();
    let pid = w.next()?.parse().ok()?;
    let parent = w.next()?.parse().ok()?;
    let group = w.next()?.parse().ok()?;
    let uid = w.next()?.parse().ok()?;
    let terminal = w.next()? != "??";
    let date = w.by_ref().take(5).collect::<Vec<_>>().join(" ");
    let start = NaiveDateTime::parse_from_str(&date, "%a %b %d %T %Y")
        .ok()?
        .and_utc()
        .timestamp();
    let cmd = w.collect::<Vec<_>>().join(" ");
    let name = Path::new(&cmd).file_name()?.to_str()?.to_owned();
    Some(Process {
        pid,
        parent,
        group,
        uid,
        terminal,
        start,
        name,
    })
}

async fn report(bin: &str, args: &[&str]) -> Result<String> {
    let out = timeout(
        Duration::from_secs(4),
        Command::new(bin)
            .args(args)
            .env("LC_ALL", "C")
            .env("TZ", "UTC")
            .kill_on_drop(true)
            .output(),
    )
    .await??;
    ensure!(
        out.status.success() && out.stderr.is_empty(),
        "Incomplete process scan"
    );
    Ok(String::from_utf8(out.stdout)?)
}

pub struct Table {
    rows: Vec<Process>,
    uid: u32,
}
impl Table {
    pub async fn read() -> Result<Self> {
        let raw = report(
            "/bin/ps",
            &["-axww", "-o", "pid=,ppid=,pgid=,uid=,tty=,lstart=,comm="],
        )
        .await?;
        let rows: Vec<_> = raw
            .lines()
            .map(parse)
            .collect::<Option<_>>()
            .context("Incomplete process table")?;
        let uid = rows
            .iter()
            .find(|p| p.pid == std::process::id() as i32)
            .context("Missing own process")?
            .uid;
        Ok(Self { rows, uid })
    }
    pub fn get(&self, pid: i32) -> Option<&Process> {
        self.rows.iter().find(|p| p.pid == pid)
    }
    pub fn candidates(&self) -> impl Iterator<Item = &Process> {
        self.rows.iter().filter(|p| {
            p.pid > 1
                && p.pid == p.group
                && p.parent == 1
                && p.uid == self.uid
                && !p.terminal
                && matches!(
                    p.name.as_str(),
                    "zsh"
                        | "bash"
                        | "sh"
                        | "node"
                        | "python"
                        | "python3"
                        | "cargo"
                        | "bun"
                        | "deno"
                )
        })
    }
    fn private(&self, leader: &Process) -> bool {
        if !self.candidates().any(|p| p == leader) {
            return false;
        }
        let members: Vec<_> = self.rows.iter().filter(|p| p.group == leader.pid).collect();
        members.len() <= 2
            && members.iter().all(|p| {
                *p == leader
                    || (p.parent == leader.pid
                        && !p.terminal
                        && p.uid == leader.uid
                        && p.start >= leader.start
                        && p.name == "sleep")
            })
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct Group {
    pub leader: Process,
    pub cwd: PathBuf,
    pipes: [String; 2],
    command: String,
}

impl Group {
    pub async fn inspect(table: &Table, p: &Process, root: &Path) -> Option<Self> {
        if !table.private(p) {
            return None;
        }
        let id = p.pid.to_string();
        let files = report(
            "/usr/sbin/lsof",
            &["-nP", "-a", "-p", &id, "-d", "cwd,0,1,2", "-Fpftdn"],
        )
        .await
        .ok()?;
        let mut fd = "";
        let mut kind = "";
        let mut cwd = None;
        let mut input = false;
        let mut pipes = [String::new(), String::new()];
        for line in files.lines() {
            let (key, v) = line.split_at_checked(1)?;
            match key {
                "p" if v != id => return None,
                "f" => {
                    fd = v;
                    kind = "";
                }
                "t" => kind = v,
                "n" if fd == "cwd" && kind == "DIR" => cwd = Some(PathBuf::from(v)),
                "n" if fd == "0" && kind == "CHR" && v == "/dev/null" => input = true,
                "d" if kind == "PIPE" && (fd == "1" || fd == "2") => {
                    pipes[usize::from(fd == "2")] = v.into()
                }
                _ => {}
            }
        }
        let cwd = cwd?;
        if !input
            || pipes.iter().any(String::is_empty)
            || pipes[0] == pipes[1]
            || cwd.parent() != Some(root)
            || cwd.canonicalize().ok()? != cwd
            || !cwd.join(".git").symlink_metadata().ok()?.is_file()
        {
            return None;
        }
        let raw = report("/bin/ps", &["-ww", "-p", &id, "-o", "command="])
            .await
            .ok()?;
        let command = raw.trim_end().to_owned();
        if command.is_empty() || command.len() > 8192 || command.contains('\n') {
            return None;
        }
        Some(Self {
            leader: p.clone(),
            cwd,
            pipes,
            command,
        })
    }

    pub fn recorded(&self, event: &serde_json::Value) -> bool {
        let item = &event["params"]["item"];
        event["method"] == "item/started"
            && item["type"] == "commandExecution"
            && item["cwd"].as_str() == self.cwd.to_str()
            && item["startedAtMs"]
                .as_i64()
                .is_some_and(|ms| (ms / 1000).abs_diff(self.leader.start) <= 1)
            && item["command"]
                .as_str()
                .is_some_and(|s| matches_command(&self.command, s))
    }

    pub fn scratch_wait(&self) -> bool {
        let Some((_, script)) = self.command.split_once(" -c ") else {
            return false;
        };
        matches!(self.leader.name.as_str(), "zsh" | "bash" | "sh") && polling(script).is_some()
    }

    /// Only summarize recognized syntax. Arguments can contain credentials.
    pub fn summary(&self) -> String {
        let name = &self.leader.name;
        if let Some((_, script)) = self.command.split_once(" -c ")
            && let Some((verb, seconds)) = polling(script)
        {
            return format!(
                "{name} -c '{verb} grep … $HIVEKANBAN_TEMP_DIR/logs/…; do sleep {seconds}; done …'"
            );
        }
        format!("{name} …")
    }

    pub async fn terminate(&self) -> Result<bool> {
        let before = Table::read().await?;
        let root = self.cwd.parent().context("Missing worktree")?;
        ensure!(
            Self::inspect(&before, &self.leader, root).await.as_ref() == Some(self),
            "Command changed"
        );
        let table = Table::read().await?;
        ensure!(table.private(&self.leader), "Group changed");
        let group = Pid::from_raw(self.leader.pid);
        killpg(group, Signal::SIGTERM)?;
        for _ in 0..20 {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if killpg(group, None) == Err(nix::errno::Errno::ESRCH) {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

fn matches_command(actual: &str, recorded: &str) -> bool {
    let Some(words) = shlex::split(recorded) else {
        return false;
    };
    let [shell, flag, script] = words.as_slice() else {
        return false;
    };
    if !matches!(shell.as_str(), "/bin/zsh" | "/bin/bash" | "/bin/sh")
        || !matches!(flag.as_str(), "-lc" | "-c")
    {
        return false;
    }
    actual == format!("{shell} -c {script}")
        || actual == format!("{shell} {flag} {script}")
        || (script.split_ascii_whitespace().count() > 1
            && !script.contains([';', '|', '&', '$', '>', '<', '\n'])
            && actual == script)
}

// Only a plain wait for a disposable log is eligible for background cleanup.
// Do not classify arbitrary shell code that merely mentions a scratch path.
fn polling(script: &str) -> Option<(&str, &str)> {
    static POLL: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(
        r#"^(while !|until) grep (?:-[a-zA-Z]+ )?["'][^"'$`;\\\n]+["'] "?\$HIVEKANBAN_TEMP_DIR/logs/[a-zA-Z0-9_.-]+"?; do sleep ([0-9]{1,5}); done(?:; grep (?:-[a-zA-Z]+ )?["'][^"'$`;\\\n]+["'] "?\$HIVEKANBAN_TEMP_DIR/logs/[a-zA-Z0-9_.-]+"?(?: \| (?:head|tail))?)?$"#
    ).expect("scratch log pattern")
    });
    let captures = POLL.captures(script)?;
    Some((captures.get(1)?.as_str(), captures.get(2)?.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn polling_only_accepts_disposable_log_waits() {
        let raw = r#"while ! grep -qiE "listening|running" $HIVEKANBAN_TEMP_DIR/logs/dev.log; do sleep 5; done; grep -iE "port" $HIVEKANBAN_TEMP_DIR/logs/dev.log | head"#;
        assert_eq!(polling(raw), Some(("while !", "5")));
        assert!(polling(&raw.replace("$HIVEKANBAN_TEMP_DIR", "/tmp")).is_none());
        assert!(polling(&format!("{raw}; node server.js")).is_none());
        assert!(polling(&raw.replace("listening", "$(date)")).is_none());
        assert!(matches_command(
            &format!("/bin/zsh -c {raw}"),
            &format!("/bin/zsh -lc '{raw}'")
        ));
        assert!(!matches_command("/bin/zsh -c different", raw));
    }

    #[test]
    fn evidence_requires_the_same_directory_command_and_start_time() {
        let leader = parse("54455 1 54455 501 ?? Thu Dec 31 19:59:41 2026 /bin/zsh").unwrap();
        let script = r#"until grep "private-pattern" $HIVEKANBAN_TEMP_DIR/logs/secret.log; do sleep 5; done"#;
        let group = Group {
            leader,
            cwd: "/worktree/repo".into(),
            pipes: ["a".into(), "b".into()],
            command: format!("/bin/zsh -c {script}"),
        };
        let event = serde_json::json!({
            "method": "item/started",
            "params": {"item": {
                "type": "commandExecution",
                "cwd": group.cwd,
                "startedAtMs": group.leader.start * 1000,
                "command": format!("/bin/zsh -lc '{script}'")
            }}
        });
        assert!(group.recorded(&event));
        assert!(group.scratch_wait());
        assert!(!group.summary().contains("private-pattern"));
        assert!(!group.summary().contains("secret.log"));
        for (key, value) in [
            ("cwd", serde_json::json!("/other/repo")),
            (
                "startedAtMs",
                serde_json::json!((group.leader.start + 2) * 1000),
            ),
            ("command", serde_json::json!("/bin/zsh -c sleep")),
        ] {
            let mut wrong = event.clone();
            wrong["params"]["item"][key] = value;
            assert!(!group.recorded(&wrong));
        }
    }

    #[test]
    fn a_user_terminal_or_unexpected_member_blocks_the_entire_group() {
        let p = parse("54455 1 54455 501 ?? Thu Dec 31 19:59:41 2026 /bin/zsh").unwrap();
        let sleep = parse("123 54455 54455 501 ?? Thu Dec 31 20:00:00 2026 sleep").unwrap();
        let mut table = Table {
            uid: 501,
            rows: vec![p.clone(), sleep],
        };
        assert!(table.private(&p));
        table.rows[1].pid = 456;
        assert!(table.private(&p));
        table.rows[1].name = "node".into();
        assert!(!table.private(&p));
        table.rows.pop();
        table.rows[0].terminal = true;
        assert!(!table.private(&table.rows[0]));
        table.rows[0].terminal = false;
        table.rows[0].start += 1;
        assert!(!table.private(&p));
        table.uid = 502;
        assert!(!table.private(&table.rows[0]));
    }
}
