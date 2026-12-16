use serde::Serialize;
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::{
    collections::{BTreeMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
    process::Command,
};
pub use utils::crew_resources::fingerprint;
use utils::crew_resources::{allocated, roots};
use uuid::Uuid;

#[derive(Serialize, Default, Clone)]
pub struct Usage {
    pub bytes: u64,
    pub groups: BTreeMap<&'static str, u64>,
    pub incomplete: bool,
}

fn group(name: &str) -> Option<&'static str> {
    match name {
        "target" | "build" | "dist" | ".next" | ".dart_tool" | "DerivedData" => Some("build"),
        "node_modules" | "venv" | ".venv" | "vendor" | "Pods" => Some("dependencies"),
        "__pycache__" | ".pytest_cache" | ".ruff_cache" | ".cache" | ".gradle" | ".turbo" => {
            Some("cache")
        }
        "coverage" | "test-results" | "playwright-report" => Some("tests"),
        _ => None,
    }
}
pub fn usage(path: &Path) -> Usage {
    let mut usage = Usage::default();
    let mut todo = vec![(path.to_owned(), "other")];
    #[cfg(unix)]
    let mut seen = HashSet::new();
    #[cfg(unix)]
    let device = path
        .parent()
        .and_then(|p| p.metadata().ok())
        .map(|m| m.dev());
    while let Some((p, category)) = todo.pop() {
        let Ok(meta) = p.symlink_metadata() else {
            usage.incomplete = true;
            continue;
        };
        #[cfg(unix)]
        if Some(meta.dev()) != device {
            usage.incomplete = true;
            continue;
        }
        if meta.is_dir() {
            let Ok(entries) = fs::read_dir(p) else {
                usage.incomplete = true;
                continue;
            };
            for e in entries {
                let Ok(e) = e else {
                    usage.incomplete = true;
                    continue;
                };
                let kind = if category == "other" {
                    group(&e.file_name().to_string_lossy()).unwrap_or(category)
                } else {
                    category
                };
                todo.push((e.path(), kind));
            }
        } else if meta.is_file() {
            #[cfg(unix)]
            if meta.nlink() > 1 && !seen.insert((meta.dev(), meta.ino())) {
                continue;
            }
            let bytes = allocated(&meta);
            usage.bytes += bytes;
            *usage.groups.entry(category).or_default() += bytes;
        }
    }
    usage
}

pub fn managed(base: &Path, root: &Path) -> bool {
    root.file_name().is_some()
        && root.is_absolute()
        && root.parent() == Some(base)
        && root.symlink_metadata().is_ok_and(|m| m.is_dir())
        && base.symlink_metadata().is_ok_and(|m| m.is_dir())
}

#[derive(Clone, Serialize, Debug, PartialEq, Eq)]
pub struct Cache {
    pub path: String,
    pub bytes: u64,
    pub revision: String,
    pub execution: Option<Uuid>,
}

fn git(repo: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let out = Command::new("git")
        .current_dir(repo)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .args(["-c", "core.fsmonitor=false"])
        .args(args)
        .output()
        .ok()?;
    out.status.success().then_some(out.stdout)
}
fn linked(repo: &Path, source: &Path) -> bool {
    let Ok(common) = source.join(".git").canonicalize() else {
        return false;
    };
    let Some(dir) =
        git(repo, &["rev-parse", "--absolute-git-dir"]).and_then(|v| String::from_utf8(v).ok())
    else {
        return false;
    };
    let dir = Path::new(dir.trim_end());
    dir.parent() == Some(common.join("worktrees").as_path())
        && fs::read_to_string(dir.join("gitdir")).is_ok_and(|s| {
            Path::new(s.trim_end())
                .canonicalize()
                .is_ok_and(|link| repo.join(".git").canonicalize().is_ok_and(|p| link == p))
        })
}

pub type Owners = BTreeMap<String, (String, Uuid)>;
pub fn candidates(
    root: &Path,
    repos: &[(String, PathBuf)],
    owners: &Owners,
    cutoff: Option<u64>,
) -> io::Result<Vec<Cache>> {
    let mut candidates = vec![];
    for (name, source) in repos {
        let repo = root.join(name);
        if repo.parent() != Some(root)
            || !repo.symlink_metadata().is_ok_and(|m| m.is_dir())
            || !repo
                .join(".git")
                .symlink_metadata()
                .is_ok_and(|m| m.is_file())
            || !linked(&repo, source)
        {
            continue;
        }
        let Some(tracked) = git(&repo, &["ls-files", "-z"]) else {
            continue;
        };
        let tracked = tracked.split(|c| *c == 0).collect::<Vec<_>>();
        for (sub, _) in roots(&repo)? {
            let path = format!("{name}/{sub}");
            let owner = owners.get(&path);
            if cutoff.is_some() && owner.is_none() {
                continue;
            }
            let prefix = format!("{sub}/");
            if sub.starts_with(':')
                || tracked
                    .iter()
                    .any(|s| *s == sub.as_bytes() || s.starts_with(prefix.as_bytes()))
                || git(&repo, &["check-ignore", "-q", "--", &sub]).is_none()
            {
                continue;
            }
            let Ok((bytes, revision, latest)) = fingerprint(&repo.join(&sub), &sub) else {
                continue;
            };
            let execution = owner.filter(|(stamp, _)| stamp == &revision).map(|x| x.1);
            if bytes > 0 && cutoff.is_none_or(|c| latest <= c && execution.is_some()) {
                candidates.push(Cache {
                    path,
                    bytes,
                    revision,
                    execution,
                });
            }
        }
    }
    candidates.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(candidates)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires an explicit local inventory fixture, read-only"]
    fn inspect_existing_worktrees() {
        let data =
            std::fs::read_to_string(std::env::var("CREW_READ_ONLY_INVENTORY").unwrap()).unwrap();
        let mut size = 0;
        let mut matched = 0;
        let mut eligible = 0;
        for line in data.lines() {
            let fields = line.split('|').collect::<Vec<_>>();
            let root = Path::new(fields[0]);
            if !managed(
                &workspace_manager::WorkspaceManager::get_workspace_base_dir(),
                root,
            ) {
                continue;
            }
            size += usage(root).bytes;
            let items = candidates(
                root,
                &[(fields[1].to_owned(), PathBuf::from(fields[2]))],
                &Owners::new(),
                None,
            )
            .unwrap();
            if !items.is_empty() {
                matched += 1
            }
            eligible += items.iter().map(|i| i.bytes).sum::<u64>();
        }
        println!("measured {size}, matched {matched}, intermediate bytes {eligible}");
        assert!(size >= eligible);
    }
}
