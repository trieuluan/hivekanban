//! Transient, redacted board activity. A normalized entry keeps its start
//! across streamed replacements. No arguments, output or paths cross the API.
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Serialize)]
pub struct ToolActivity {
    pub kind: &'static str,
    pub tool: Option<&'static str>,
    pub since: DateTime<Utc>,
}

#[derive(Default)]
pub(crate) struct ActiveTools(BTreeMap<usize, ToolActivity>);

impl ActiveTools {
    pub fn remove(&mut self, index: usize) {
        self.0.remove(&index);
    }
    pub fn update(&mut self, index: usize, entry: &Value) {
        let kind = &entry["entry_type"];
        if kind["type"] == "turn_complete" {
            self.0.clear();
            return;
        }
        if kind["type"] != "tool_use" {
            self.remove(index);
            return;
        }
        let action = &kind["action_type"];
        let (label, tool) = match kind["status"]["status"].as_str() {
            Some("pending_approval") => ("approval", None),
            Some("created") => match action["action"].as_str() {
                Some("command_run") => command(action),
                Some("file_read" | "search") => ("read", None),
                Some("file_edit") => ("edit", None),
                Some("web_fetch") => ("web", None),
                Some("ask_user_question") => ("input", None),
                _ => ("tool", None),
            },
            _ => {
                self.remove(index);
                return;
            }
        };
        if self
            .0
            .get(&index)
            .is_some_and(|a| a.kind == label && a.tool == tool)
        {
            return;
        }
        self.0.insert(
            index,
            ToolActivity {
                kind: label,
                tool,
                since: Utc::now(),
            },
        );
    }

    pub fn current(&self) -> Option<ToolActivity> {
        self.0
            .values()
            .max_by_key(|a| match a.kind {
                "approval" | "input" => 3,
                "build" | "test" | "check" | "install" | "format" => 2,
                _ => 1,
            })
            .copied()
    }
}

// Classify the invocation, never infer the project language from its path.
// Only fixed labels are returned, including for mixed-language workspaces.
fn command(action: &Value) -> (&'static str, Option<&'static str>) {
    let raw = action["command"].as_str().unwrap_or_default();
    let tail = &raw[raw.ceil_char_boundary(raw.len().saturating_sub(4096))..];
    let output = action["result"]["output"].as_str().unwrap_or_default();
    let output = &output[output.ceil_char_boundary(output.len().saturating_sub(2048))..];
    // A shell may prepare files using a heredoc before launching a test.
    // Do not classify text inside the heredoc as an invocation.
    let line = if tail.contains("<<") || tail.len() != raw.len() {
        tail.lines().last().unwrap_or_default()
    } else {
        tail
    };
    for part in line.split([';', '\n', '&', '|']) {
        let part = part.trim_start_matches(|c: char| c.is_whitespace() || c == '(');
        let mut tokens = part
            .split_ascii_whitespace()
            .skip_while(|w| *w == "env" || w.contains('='));
        let name = tokens
            .next()
            .unwrap_or_default()
            .rsplit('/')
            .next()
            .unwrap_or_default();
        let mut args = tokens.filter(|w| {
            !w.starts_with('-')
                && !(name == "cargo" && w.starts_with('+'))
                && !matches!(*w, "run" | "exec")
        });
        let sub = args.next().unwrap_or_default();
        let (kind, tool) = match (name, sub) {
            ("cargo", "test" | "nextest")
                if output
                    .lines()
                    .rev()
                    .find(|l| {
                        l.contains("Compiling ")
                            || l.contains("Running ")
                            || l.contains("Finished ")
                    })
                    .is_some_and(|l| l.contains("Compiling ")) =>
            {
                ("build", "Rust")
            }
            ("cargo", "test" | "nextest") => ("test", "Rust"),
            ("cargo", "build" | "rustc" | "bench") | ("rustc", _) => ("build", "Rust"),
            ("cargo", "check" | "clippy") => ("check", "Rust"),
            ("cargo", "fmt") => ("format", "Rust"),
            ("go", "test") => ("test", "Go"),
            ("go", "build") => ("build", "Go"),
            ("go", "vet") => ("check", "Go"),
            ("python" | "python3" | "uv", "pytest" | "unittest") | ("pytest", _) => {
                ("test", "Python")
            }
            ("pip" | "pip3" | "uv", "install" | "sync" | "pip") => ("install", "Python"),
            ("mvn" | "gradle" | "gradlew", "test") => ("test", "JVM"),
            ("gradle" | "gradlew" | "mvn", "build" | "package" | "assemble") => ("build", "JVM"),
            ("flutter" | "dart", "test") => ("test", "Dart"),
            ("flutter" | "dart", "build") => ("build", "Dart"),
            ("make", _) => ("build", "Make"),
            ("cmake", _) => ("build", "CMake"),
            ("ninja", _) => ("build", "Ninja"),
            ("gcc" | "clang" | "cc" | "g++" | "clang++", _) => ("build", "C/C++"),
            ("vitest" | "jest" | "playwright" | "cypress", _) => ("test", "JS"),
            ("pnpm" | "npm" | "npx" | "yarn" | "bun", task) => {
                match task.split(':').next().unwrap_or_default() {
                    "test" | "vitest" | "jest" | "playwright" | "e2e" | "qa" | "cypress" => {
                        ("test", "JS")
                    }
                    "build" | "compile" => ("build", "JS"),
                    "install" | "ci" | "i" => ("install", "JS"),
                    "check" | "lint" | "tsc" | "typecheck" => ("check", "JS"),
                    "format" => ("format", "JS"),
                    _ => continue,
                }
            }
            _ => continue,
        };
        return (kind, Some(tool));
    }
    let kind = match action["category"].as_str() {
        Some("read" | "search") => "read",
        Some("edit") => "edit",
        Some("fetch") => "web",
        _ => "command",
    };
    (kind, None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn entry(cmd: &str, status: &str) -> Value {
        json!({"entry_type":{"type":"tool_use","status":{"status":status},"action_type":{"action":"command_run","command":cmd}}})
    }

    #[test]
    fn concurrent_tools_keep_their_clocks_and_clear_on_exit() {
        let mut tools = ActiveTools::default();
        let test = entry("cd repo && cargo test -p private", "created");
        tools.update(1, &test);
        let start = tools.current().unwrap().since;
        tools.update(2, &entry("cat file", "created"));
        tools.update(1, &test);
        let active = tools.current().unwrap();
        assert_eq!(active.since, start);
        assert_eq!(active.kind, "test");
        assert!(!serde_json::to_string(&active).unwrap().contains("private"));
        tools.update(2, &entry("cat file", "pending_approval"));
        assert_eq!(tools.current().unwrap().kind, "approval");
        tools.remove(2);
        tools.update(1, &entry("cargo test", "failed"));
        assert!(tools.current().is_none());
    }

    #[test]
    fn classifies_tools_without_guessing_from_repo_names() {
        for (cmd, want) in [
            ("go test ./...", "test"),
            ("python3 -m unittest", "test"),
            ("pnpm run build", "build"),
            ("npx playwright test", "test"),
            ("cargo check", "check"),
            ("cargo +stable test", "test"),
            ("JAVA_HOME=/tmp ./gradlew test", "test"),
            ("echo cargo test", "command"),
            ("cat <<EOF\ncargo test\nEOF", "command"),
            ("make", "build"),
        ] {
            assert_eq!(command(&json!({"command":cmd})).0, want, "{cmd}");
        }
        assert_eq!(
            command(&json!({"command":"cargo test","result":{"output":"   Compiling app"}})).0,
            "build"
        );
    }
}
