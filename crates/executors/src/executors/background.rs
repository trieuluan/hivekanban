//! Shared policy for temporary servers left behind at the end of a turn.
use std::time::Duration;

pub const DAEMON_GRACE: Duration = Duration::from_secs(30);

/// Only shorten the session when every reported task is accounted for.
pub fn daemon_only(count: usize, tasks: impl Iterator<Item = bool>) -> bool {
    let mut seen = 0;
    for daemon in tasks {
        if !daemon {
            return false;
        }
        seen += 1;
    }
    count > 0 && count == seen
}

/// Return a safe display name, never shell arguments, environment values or paths.
pub fn daemon_label(command: &str) -> Option<&'static str> {
    let command = command.trim();
    let command = if let Some((dir, rest)) = command.split_once("&&") {
        if !dir.trim().starts_with("cd ") || dir.contains([';', '|', '&', '\n']) {
            return None;
        }
        rest
    } else {
        command
    };
    // Allow stderr redirection but avoid guessing about compound jobs.
    if command
        .replace("2>&1", "")
        .contains([';', '|', '&', '\n', '`'])
        || command.contains("$(")
    {
        return None;
    }
    let words = shlex::split(command)?;
    let mut args = words.iter().map(String::as_str).peekable();
    while args.peek().is_some_and(|s| {
        s.split_once('=').is_some_and(|(key, _)| {
            !key.is_empty() && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        })
    }) {
        args.next();
    }
    let mut program = args.next()?.rsplit('/').next()?;
    if program == "npx" {
        program = args.next()?;
    }
    if matches!(program, "npm" | "pnpm" | "yarn" | "bun") {
        loop {
            match args.peek().copied()? {
                "--prefix" | "-C" | "--dir" | "--cwd" | "--workspace" | "-w" => {
                    args.next();
                    args.next()?;
                }
                flag if ["--prefix=", "--dir=", "--cwd=", "--workspace="]
                    .iter()
                    .any(|p| flag.starts_with(p)) =>
                {
                    args.next();
                }
                _ => break,
            }
        }
        if args.peek() == Some(&"run") {
            args.next();
        }
        return match args.next()? {
            "dev" => Some(match program {
                "npm" => "npm run dev",
                "pnpm" => "pnpm dev",
                "yarn" => "yarn dev",
                _ => "bun dev",
            }),
            "start" => Some("start"),
            "serve" => Some("serve"),
            _ => None,
        };
    }
    let first = args.next();
    match (program, first) {
        ("vite", None | Some("dev" | "serve" | "preview")) => Some("Vite"),
        ("vite", Some(flag)) if flag.starts_with('-') && !args.any(|s| s == "build") => {
            Some("Vite")
        }
        ("next" | "nuxt" | "astro", Some("dev"))
        | ("ng" | "webpack" | "trunk", Some("serve"))
        | ("webpack-dev-server" | "serve", _) => Some("dev server"),
        ("uvicorn" | "gunicorn", _) | ("flask", Some("run")) | ("manage.py", Some("runserver")) => {
            Some("web server")
        }
        ("python" | "python3", Some("-m")) if args.next() == Some("http.server") => {
            Some("http.server")
        }
        ("python" | "python3", Some("manage.py")) if args.next() == Some("runserver") => {
            Some("runserver")
        }
        ("cargo", Some("watch")) => Some("cargo watch"),
        ("nodemon", _) => Some("nodemon"),
        ("tail", Some("-f" | "-F")) => Some("tail -f"),
        ("sleep", Some("infinity")) => Some("sleep infinity"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_qa_servers_without_matching_builds_or_command_arguments() {
        for command in [
            "pnpm run dev -- --port 5180",
            "pnpm -C 'app dir' dev",
            "npm --prefix=frontend run dev",
            "pnpm --dir app run dev",
            "yarn --cwd app dev",
            "bun --cwd app run dev",
            "cd app && npm run dev",
            "npx vite",
            "vite --host localhost",
            "python3 -m http.server 8000",
            "uvicorn main:app --reload",
            "cargo watch -x run",
            "tail -f logs/app.log",
        ] {
            assert!(daemon_label(command).is_some(), "{command}");
        }
        for command in [
            "npm --prefix frontend run build",
            "cargo build --release",
            "pnpm run build",
            "vitest run",
            "pytest -q",
            "pnpm run dev:test",
            "npm run start-check",
            "cargo test --lib",
            "vite build",
            "npx vitest",
            "echo 'npm run dev'",
            "npm run dev & npm test",
            "npm run dev && npm test",
            "pip install uvicorn",
            "npm --prefix",
            "npm run dev; echo done",
            "pnpm -C 'bad",
        ] {
            assert_eq!(daemon_label(command), None, "{command}");
        }
    }

    #[test]
    fn requires_complete_daemon_evidence() {
        assert!(daemon_only(1, [true].into_iter()));
        assert!(!daemon_only(2, [true].into_iter()));
        assert!(!daemon_only(2, [true, false].into_iter()));
        assert!(!daemon_only(0, std::iter::empty()));
    }
}
