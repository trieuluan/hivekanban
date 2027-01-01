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
                "server" | "watch" => 0,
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
    let mut quote = None;
    let mut escape = false;
    for part in line.split(|ch| {
        if escape {
            escape = false;
        } else if ch == '\\' && quote != Some('\'') {
            escape = true;
        } else if quote == Some(ch) {
            quote = None;
        } else if quote.is_none() {
            if matches!(ch, '\'' | '"') {
                quote = Some(ch);
            } else {
                return matches!(ch, ';' | '\n' | '&' | '|');
            }
        }
        false
    }) {
        let part = part.trim_start_matches(|c: char| c.is_whitespace() || c == '(');
        let Some(words) = shlex::split(part) else {
            continue;
        };
        let mut tokens = words.iter().map(String::as_str).skip_while(|w| {
            matches!(*w, "env" | "exec" | "nohup" | "command")
                || w.split_once('=').is_some_and(|(k, _)| {
                    !k.is_empty() && k.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
                })
        });
        let Some(name) = tokens.next().and_then(|n| n.rsplit('/').next()) else {
            continue;
        };
        let mut args = tokens.peekable();
        let js = matches!(name, "pnpm" | "npm" | "npx" | "yarn" | "bun");
        if js {
            while let Some(&flag) = args.peek() {
                if flag == "--" || !flag.starts_with('-') {
                    break;
                }
                args.next();
                if matches!(
                    flag,
                    "--filter"
                        | "-F"
                        | "--dir"
                        | "-C"
                        | "--cwd"
                        | "--prefix"
                        | "--workspace"
                        | "-w"
                ) {
                    args.next();
                }
            }
        }
        let first = args.peek().copied().unwrap_or_default();
        let sub = args
            .clone()
            .find(|w| {
                !w.starts_with('-')
                    && !(name == "cargo" && w.starts_with('+'))
                    && !matches!(*w, "run" | "exec")
            })
            .unwrap_or_default();
        let watch = args.clone().any(|w| {
            matches!(
                w,
                "--watch" | "--watchAll" | "--watch=true" | "--watchAll=true"
            )
        });
        // Activity is descriptive only. Never use these heuristics to stop a process.
        if matches!(name, "node" | "nodejs")
            && (first.ends_with("/qa-server.mjs") || first == "$HIVEKANBAN_QA_SERVER")
        {
            return ("readiness", None);
        }
        if (name == "vite" || (js && sub == "vite")) && args.clone().any(|w| w == "build") {
            return ("build", Some("JS"));
        }
        if (js
            && matches!(
                sub,
                "dev"
                    | "dev:nowatch"
                    | "dev:watch"
                    | "dev:qa"
                    | "dev:isolated"
                    | "local-web:dev"
                    | "backend:dev:nowatch"
                    | "backend:dev:watch"
                    | "backend:dev:watch:qa"
                    | "serve"
                    | "start"
                    | "preview"
                    | "http-server"
                    | "vite"
                    | "next"
                    | "nuxt"
                    | "astro"
            )
            && !args
                .clone()
                .any(|a| matches!(a, "build" | "test" | "check" | "lint")))
            || matches!(
                (name, sub),
                ("vite", _)
                    | ("next" | "nuxt" | "astro", "dev" | "start" | "preview")
                    | ("python" | "python3", "http.server")
                    | ("uvicorn" | "gunicorn" | "http-server" | "serve", _)
            )
            || (name == "flask" && args.clone().any(|w| w == "run"))
            || (matches!(name, "python" | "python3")
                && sub == "manage.py"
                && args.clone().any(|x| x == "runserver"))
        {
            return ("server", None);
        }
        if (watch && (js || matches!(name, "node" | "vitest" | "jest" | "tsc" | "dotnet" | "bun")))
            || (js && matches!(sub, "watch" | "test:watch" | "nodemon"))
            || matches!(
                (name, sub),
                ("cargo" | "dotnet", "watch") | ("watch" | "nodemon", _) | ("sleep", "infinity")
            )
            || (matches!(name, "tail" | "docker" | "kubectl")
                && args.clone().any(|a| matches!(a, "-f" | "-F" | "--follow")))
        {
            return ("watch", None);
        }
        if name == "node" && first == "--test" {
            return ("test", Some("JS"));
        }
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
    fn server_with_redirect_never_masks_active_work() {
        let mut tools = ActiveTools::default();
        let mut server = entry(
            "export PORT=3141; exec pnpm run dev:nowatch > dev.log 2>&1",
            "created",
        );
        server["entry_type"]["action_type"]["category"] = json!("edit");
        tools.update(4, &server);
        assert_eq!(tools.current().unwrap().kind, "server");
        tools.update(1, &entry("python3 shots.py", "created"));
        assert_eq!(tools.current().unwrap().kind, "command");
        tools.remove(1);
        assert_eq!(tools.current().unwrap().kind, "server");
        assert_eq!(
            command(&json!({"command":"echo x > code.rs","category":"edit"})).0,
            "edit"
        );
    }

    #[test]
    fn classifies_tools_without_guessing_from_repo_names() {
        for (cmd, want) in [
            (
                "export HIVEKANBAN_ISOLATED=1 FRONTEND_PORT=3141; exec pnpm run dev:nowatch > $HIVEKANBAN_TEMP_DIR/logs/dev.log 2>&1",
                "server",
            ),
            ("cd repo && env PORT=8111 nohup npm run dev", "server"),
            ("python3 -m http.server 8000", "server"),
            ("pnpm -s --filter @vibe/ui run test", "test"),
            ("npx vite build", "build"),
            ("vite --host localhost", "server"),
            ("cargo watch -x test", "watch"),
            ("pnpm run dev:qa", "server"),
            ("sleep infinity", "watch"),
            ("sleep 2", "command"),
            ("tail -n 10 -f dev.log", "watch"),
            ("tail -n 10 dev.log", "command"),
            ("npm run test -- --watch", "watch"),
            ("node --test suite.mjs", "test"),
            (
                "node \"$HIVEKANBAN_QA_SERVER\" http://localhost:8001 -- python3 -m http.server 8001",
                "readiness",
            ),
            ("echo 'text; pnpm run dev'", "command"),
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
