// Resolve static local references from the selected test and source closure.
// Never copy implementation files from the result commit.
use super::{ApiError, error, snapshot};
use regex::Regex;
use std::{
    collections::BTreeMap,
    io::{Seek, Write},
    path::{Component, Path},
    sync::LazyLock,
};
type Files = BTreeMap<String, String>;

fn relative(parent: &str, name: &str) -> Option<String> {
    let mut root = Path::new(parent).parent()?.to_path_buf();
    for part in Path::new(name).components() {
        match part {
            Component::Normal(p) => root.push(p),
            Component::ParentDir if root.pop() => (),
            Component::CurDir => (),
            _ => return None,
        }
    }
    let file = root.to_str()?;
    if !snapshot::permitted(file)
        || file
            .split('/')
            .any(|p| p.starts_with('.') || p == "node_modules")
        || file.contains(".test.")
        || file.contains(".spec.")
        || file.chars().any(char::is_control)
    {
        return None;
    }
    Some(file.to_owned())
}

fn imports(source: &str) -> impl Iterator<Item = &str> {
    static LOCAL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?:\brequire(?:\.resolve)?\s*\(\s*|\bimport\s*\(?\s*|\bfrom\s+)["'](\.{1,2}/[^'"\r\n]+)["']|(?:join|resolve)\s*\(\s*__dirname\s*,\s*["']([^'"\r\n]+)["']"#).unwrap()
    });
    LOCAL
        .captures_iter(source)
        .filter_map(|c| c.get(1).or_else(|| c.get(2)).map(|m| m.as_str()))
}

pub(super) fn collect(
    path: &str,
    before: &str,
    after: &str,
    test: &str,
    selected: &[String],
) -> Result<Files, ApiError> {
    let mut files = Files::new();
    let mut stack = selected.to_vec();
    stack.push(test.into());
    let mut total = 0;
    while let Some(file) = stack.pop() {
        if files.contains_key(&file) {
            continue;
        }
        let content = snapshot::full(path, if file == test { after } else { before }, &file)?;
        total += content.len();
        if total > 2_000_000 || files.len() >= 40 || (file == test && content.len() > 500000) {
            return Err(error("CLI workspace exceeds the dependency limit."));
        }
        for name in imports(&content).take(256) {
            let Some(base) = relative(&file, name) else {
                continue;
            };
            let paths = if Path::new(&base).extension().is_none() {
                vec![format!("{base}.js"), format!("{base}/index.js")]
            } else {
                vec![base]
            };
            for dep in paths {
                if !matches!(
                    Path::new(&dep).extension().and_then(|s| s.to_str()),
                    Some("js" | "cjs" | "mjs" | "ts" | "tsx" | "jsx" | "html" | "css")
                ) {
                    continue;
                }
                if files.contains_key(&dep) || stack.contains(&dep) {
                    break;
                }
                if snapshot::full(path, before, &dep).is_ok() {
                    stack.push(dep);
                    break;
                }
            }
        }
        files.insert(file, content);
    }
    Ok(files)
}

pub(super) fn archive(files: &Files) -> Result<std::fs::File, ApiError> {
    let fail = |_| error("Cannot build CLI dependency snapshot.");
    let mut out = tar::Builder::new(tempfile::tempfile().map_err(fail)?);
    for (path, text) in files {
        snapshot::append(&mut out, path, text.as_bytes(), false).map_err(fail)?;
    }
    let mut file = out.into_inner().map_err(fail)?;
    file.flush().and_then(|_| file.rewind()).map_err(fail)?;
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_only_local_dependencies() {
        let code = r#"const a = require('./a.js'); import x from "../x.js";
            fs.readFileSync(path.join(__dirname, 'index.html'));
            require.resolve('./m.css'); import('./b.js'); require('fs')"#;
        assert_eq!(
            imports(code).collect::<Vec<_>>(),
            vec!["./a.js", "../x.js", "index.html", "./m.css", "./b.js"]
        );
        assert_eq!(
            relative("src/lib/a.js", "../x.js").as_deref(),
            Some("src/x.js")
        );
        for bad in [
            "../../../x.js",
            "/outside",
            "../.env",
            "./other.test.js",
            "node_modules/a.js",
            ".git/key.js",
        ] {
            assert!(relative("src/lib/a.js", bad).is_none());
        }
    }
}
