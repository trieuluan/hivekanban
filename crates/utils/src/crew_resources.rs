//! Probe only tool-specific cache roots. Never infer ownership from a name alone.
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::{
    collections::BTreeMap,
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    io,
    path::Path,
};

pub type Roots = BTreeMap<String, String>;

pub fn identity(m: &fs::Metadata) -> String {
    #[cfg(unix)]
    {
        format!("{}:{}:{:?}", m.dev(), m.ino(), m.created().ok())
    }
    #[cfg(not(unix))]
    {
        format!("{:?}", m.created().ok())
    }
}

fn directory(p: &Path) -> bool {
    p.symlink_metadata().is_ok_and(|m| m.is_dir())
}
fn file(p: &Path) -> bool {
    p.symlink_metadata().is_ok_and(|m| m.is_file())
}
fn cache_tag(p: &Path) -> bool {
    use std::io::Read;
    let mut signature = [0; 43];
    file(p)
        && fs::File::open(p)
            .and_then(|mut f| f.read_exact(&mut signature))
            .is_ok()
        && signature == *b"Signature: 8a477f597d28d172789f06886806bc55"
}

pub fn roots(repo: &Path) -> io::Result<Roots> {
    scan(repo, false)
}

// Include pre-existing directories even when the tool hasn't written its marker yet.
pub fn baseline(repo: &Path) -> io::Result<Roots> {
    scan(repo, true)
}

fn scan(repo: &Path, before: bool) -> io::Result<Roots> {
    let mut result = Roots::new();
    let mut todo = vec![repo.to_owned()];
    let mut visited = 0;
    while let Some(dir) = todo.pop() {
        visited += 1;
        if visited > 20000 {
            return Err(io::Error::other("cache scan limit"));
        }
        let mut add = |name: &str| {
            let path = dir.join(name);
            if let Ok(m) = path.symlink_metadata()
                && m.is_dir()
                && let Some(key) = path.strip_prefix(repo).ok().and_then(Path::to_str)
            {
                result.insert(key.to_owned(), identity(&m));
            }
        };
        for e in fs::read_dir(&dir)? {
            let e = e?;
            if !e.file_type()?.is_dir() {
                continue;
            }
            let p = e.path();
            let name = e.file_name();
            let Some(name) = name.to_str() else { continue };
            match name {
                "target" => {
                    if before
                        || file(&dir.join("Cargo.toml"))
                            && cache_tag(&p.join("CACHEDIR.TAG"))
                            && directory(&p.join("debug"))
                            && file(&p.join("debug/.cargo-lock"))
                    {
                        add("target/debug");
                    }
                }
                "build" => {
                    if (before || file(&dir.join("pubspec.yaml"))) && directory(&p.join("app")) {
                        add("build/app/intermediates");
                    }
                }
                ".dart_tool" => {
                    if before || file(&dir.join("pubspec.yaml")) {
                        add(".dart_tool/flutter_build");
                    }
                }
                "node_modules" => {
                    if before || file(&dir.join("package.json")) {
                        add("node_modules/.vite");
                        add("node_modules/.cache");
                    }
                }
                ".next" => {
                    if before || file(&dir.join("package.json")) {
                        add(".next/cache");
                    }
                }
                ".pytest_cache" | ".ruff_cache" => {
                    if before || cache_tag(&p.join("CACHEDIR.TAG")) {
                        add(name);
                    }
                }
                "__pycache__" => add(name),
                ".git" | ".venv" | ".gradle" | "venv" | "vendor" | "dist" | "Pods"
                | ".hivekanban" | "artifacts" | ".artifacts" | ".claude" | ".cursor" => (),
                _ => {
                    if !p.join(".git").try_exists()? {
                        todo.push(p)
                    }
                }
            }
        }
    }
    Ok(result)
}
pub fn allocated(m: &fs::Metadata) -> u64 {
    #[cfg(unix)]
    {
        m.blocks() * 512
    }
    #[cfg(not(unix))]
    {
        m.len()
    }
}

fn safe_file(name: &str, py: bool) -> bool {
    let lower = name.to_ascii_lowercase();
    if py {
        return lower.ends_with(".pyc");
    }
    !matches!(
        lower.as_str(),
        ".git" | ".env" | "artifacts" | ".hivekanban" | "uploads" | "secrets" | "backups"
    ) && !lower.starts_with(".env.")
        && ![
            ".db",
            ".sqlite",
            ".sqlite3",
            ".sql",
            ".pem",
            ".key",
            ".p12",
            ".keystore",
            ".dump",
            ".bak",
            ".dmg",
            ".ipa",
            ".aab",
            ".apk",
        ]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

// Cargo hard-links object files between these directories. Treat them as one
// set, without ever moving the enclosing debug directory or built executables.
pub fn cargo_parts(dir: &Path) -> io::Result<Vec<std::path::PathBuf>> {
    let mut result = Vec::new();
    for name in ["build", "incremental", "deps", ".fingerprint"] {
        let child = dir.join(name);
        match child.symlink_metadata() {
            Ok(meta) if meta.is_dir() => result.push(child),
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            _ => return Err(io::Error::other("unexpected Cargo cache entry")),
        }
    }
    Ok(result)
}

pub fn fingerprint(dir: &Path, key: &str) -> io::Result<(u64, String, u64)> {
    let py = key.ends_with("__pycache__");
    let mut hash = DefaultHasher::new();
    // Count an inode once. A link outside the selected tree invalidates the entire candidate.
    #[cfg(unix)]
    let mut links = BTreeMap::new();
    let mut bytes = 0;
    let mut latest = 0;
    let mut todo = if key.ends_with("target/debug") {
        cargo_parts(dir)?
    } else {
        vec![dir.to_owned()]
    };
    #[cfg(unix)]
    let device = dir
        .parent()
        .ok_or_else(|| io::Error::other("invalid root"))?
        .metadata()?
        .dev();
    while let Some(path) = todo.pop() {
        let m = path.symlink_metadata()?;
        #[cfg(unix)]
        if m.dev() != device {
            return Err(io::Error::other("mount boundary"));
        }
        if path != dir {
            let name = path
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or_else(|| io::Error::other("invalid name"))?;
            if !safe_file(name, py) || (py && m.is_dir()) {
                return Err(io::Error::other("protected data"));
            }
        }
        path.strip_prefix(dir).unwrap().hash(&mut hash);
        identity(&m).hash(&mut hash);
        m.modified()?.hash(&mut hash);
        latest = latest.max(
            m.modified()?
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs(),
        );
        if m.is_dir() {
            let mut children = fs::read_dir(&path)?
                .map(|e| e.map(|e| e.path()))
                .collect::<Result<Vec<_>, _>>()?;
            children.sort_unstable();
            todo.extend(children);
        } else if m.is_file() {
            #[cfg(unix)]
            if m.nlink() > 1 {
                let pair = links.entry((m.dev(), m.ino())).or_insert((m.nlink(), 0));
                pair.1 += 1;
                if pair.1 > 1 {
                    continue;
                }
            }
            #[cfg(unix)]
            (m.ctime(), m.ctime_nsec()).hash(&mut hash);
            m.len().hash(&mut hash);
            bytes += allocated(&m);
        } else {
            return Err(io::Error::other("link or special file"));
        }
    }
    #[cfg(unix)]
    if links.values().any(|(count, seen)| count != seen) {
        return Err(io::Error::other("externally shared file"));
    }
    Ok((bytes, format!("{:016x}", hash.finish()), latest))
}
