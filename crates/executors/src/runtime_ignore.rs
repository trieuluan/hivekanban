use std::{
    collections::HashSet,
    path::{Component, Path, PathBuf},
    process::Command,
    sync::OnceLock,
};

use strum::IntoEnumIterator;

use crate::executors::BaseCodingAgent;

const HIVEKANBAN_EXCLUDES_HEADER: &str = "# HiveKanban dynamic CLI runtime excludes";
const LEGACY_HIVEDECK_EXCLUDES_HEADER: &str = "# HiveDeck dynamic CLI runtime excludes";
const UNIVERSAL_RUNTIME_GLOBS: [&str; 4] = [
    "**/worktrees/agent-*",
    ".codemap/",
    ".codegraph/",
    ".target-isolated/",
];

/// Aggregate all CLI executor ephemeral paths and universal nested-worktree globs.
pub fn all_runtime_ephemeral_globs() -> Vec<&'static str> {
    let mut seen = HashSet::new();
    let mut globs = Vec::new();

    for agent in BaseCodingAgent::iter() {
        for &pattern in agent.runtime_ephemeral_globs() {
            if seen.insert(pattern) {
                globs.push(pattern);
            }
        }
    }
    for &pattern in &UNIVERSAL_RUNTIME_GLOBS {
        if seen.insert(pattern) {
            globs.push(pattern);
        }
    }

    globs
}

fn sync_ignore_file_lines(ignore_path: &Path, patterns: &[&str]) {
    let existing = std::fs::read_to_string(ignore_path).unwrap_or_default();
    let existing_lines: HashSet<&str> = existing.lines().map(str::trim).collect();
    let missing: Vec<&str> = patterns
        .iter()
        .copied()
        .filter(|pattern| !existing_lines.contains(pattern.trim()))
        .collect();

    if missing.is_empty() {
        return;
    }

    let has_header = existing_lines.contains(HIVEKANBAN_EXCLUDES_HEADER)
        || existing_lines.contains(LEGACY_HIVEDECK_EXCLUDES_HEADER);
    if let Some(parent) = ignore_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    let mut updated = existing;
    if !updated.is_empty() && !updated.ends_with('\n') {
        updated.push('\n');
    }
    if !has_header {
        if !updated.is_empty() {
            updated.push('\n');
        }
        updated.push_str(HIVEKANBAN_EXCLUDES_HEADER);
        updated.push('\n');
    }
    for pattern in missing {
        updated.push_str(pattern);
        updated.push('\n');
    }
    let _ = std::fs::write(ignore_path, updated);
}

/// Synchronize dynamic CLI runtime exclude globs into `<git-common-dir>/info/exclude`
/// so neither main checkouts nor linked worktrees stage or index ephemeral subagent dirs.
pub fn sync_git_info_exclude(repo_or_worktree_dir: &Path) {
    if !repo_or_worktree_dir.exists() {
        return;
    }
    let Ok(output) = Command::new("git")
        .args(["rev-parse", "--git-path", "info/exclude"])
        .current_dir(repo_or_worktree_dir)
        .output()
    else {
        return;
    };
    if !output.status.success() {
        return;
    }

    let rel_or_abs = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if rel_or_abs.is_empty() {
        return;
    }
    let exclude_path = {
        let p = Path::new(&rel_or_abs);
        if p.is_absolute() {
            p.to_path_buf()
        } else {
            repo_or_worktree_dir.join(p)
        }
    };

    let globs = all_runtime_ephemeral_globs();
    sync_ignore_file_lines(&exclude_path, &globs);
}

/// Synchronize dynamic runtime `.ignore` for non-git wrapper / Direct Folder directories
/// so search tools (`rg`, `fd`, `codemap`) skip nested ephemeral directories cleanly.
pub fn sync_container_ignore_file(container_dir: &Path) {
    if !container_dir.exists() || container_dir.join(".git").exists() {
        return;
    }
    let globs = all_runtime_ephemeral_globs();
    sync_ignore_file_lines(&container_dir.join(".ignore"), &globs);
}

pub fn nested_worktree_parent_dirs() -> Vec<String> {
    let mut dirs = Vec::new();
    let mut seen = HashSet::new();
    for glob in all_runtime_ephemeral_globs() {
        if let Some(trimmed) = glob.strip_suffix('/')
            && trimmed.ends_with("/worktrees")
            && !trimmed.contains('*')
            && seen.insert(trimmed)
        {
            dirs.push(trimmed.to_string());
        }
    }
    dirs
}

fn nested_worktree_parent_segments() -> &'static [Vec<String>] {
    static SEGMENTS: OnceLock<Vec<Vec<String>>> = OnceLock::new();
    SEGMENTS.get_or_init(|| {
        nested_worktree_parent_dirs()
            .into_iter()
            .map(|dir| {
                dir.split('/')
                    .filter(|seg| !seg.is_empty())
                    .map(str::to_string)
                    .collect()
            })
            .collect()
    })
}

/// True when `rel` (repo-relative, `/` or `\` separated) lives under any CLI's
/// nested ephemeral worktree directory (e.g. `.claude/worktrees/...`, `.cursor/worktrees/...`).
pub fn is_nested_worktree_rel_path(rel: &str) -> bool {
    let parts: Vec<&str> = rel
        .split(['/', '\\'])
        .filter(|seg| !seg.is_empty())
        .collect();
    if parts.is_empty() {
        return false;
    }
    nested_worktree_parent_segments().iter().any(|pattern| {
        !pattern.is_empty()
            && parts.len() >= pattern.len()
            && parts
                .windows(pattern.len())
                .any(|window| window.iter().zip(pattern.iter()).all(|(a, b)| *a == b))
    })
}

/// True when `path`'s trailing normal components match any CLI's nested worktree
/// parent directory (e.g. `.../.claude/worktrees` or `.../.gemini/antigravity/worktrees`).
pub fn is_nested_worktree_dir(path: &Path) -> bool {
    let parts: Vec<String> = path
        .components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    nested_worktree_parent_segments().iter().any(|pattern| {
        !pattern.is_empty()
            && parts.len() >= pattern.len()
            && parts[parts.len() - pattern.len()..]
                .iter()
                .zip(pattern.iter())
                .all(|(a, b)| a == b)
    })
}

fn remove_empty_nested_worktree_parents(base_dir: &Path, rel_parent: &str) {
    let mut cur = base_dir.join(rel_parent);
    while cur != base_dir {
        if std::fs::remove_dir(&cur).is_err() {
            break;
        }
        let Some(parent) = cur.parent() else {
            break;
        };
        cur = parent.to_path_buf();
    }
}

/// Safely remove clean, linked subagent worktrees inside nested `.<cli>/worktrees/*`
/// directories and prune stale `.git/worktrees/*` metadata. Never touches dirty worktrees.
pub fn prune_orphan_nested_worktrees(repo_or_worktree_dir: &Path) {
    if !repo_or_worktree_dir.join(".git").exists() {
        return;
    }

    let mut touched_any = false;
    for rel_parent in nested_worktree_parent_dirs() {
        let parent_dir: PathBuf = repo_or_worktree_dir.join(&rel_parent);
        if !parent_dir.is_dir() {
            continue;
        }
        touched_any = true;

        let Ok(read_dir) = std::fs::read_dir(&parent_dir) else {
            continue;
        };
        for entry in read_dir.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if !ft.is_dir() || ft.is_symlink() {
                continue;
            }
            let entry_path = entry.path();
            if !entry_path.join(".git").is_file() {
                continue;
            }

            if let Err(error) = workspace_utils::worktree_guard::check_sync(&entry_path) {
                tracing::warn!(%error,path=%entry_path.display(),"Nested worktree retained");
                continue;
            }
            let Ok(status_out) = Command::new("git")
                .args(["status", "--porcelain"])
                .current_dir(&entry_path)
                .output()
            else {
                continue;
            };
            if !status_out.status.success() || !status_out.stdout.is_empty() {
                continue;
            }

            let _ = Command::new("git")
                .arg("worktree")
                .arg("remove")
                .arg(&entry_path)
                .current_dir(repo_or_worktree_dir)
                .output();
        }

        remove_empty_nested_worktree_parents(repo_or_worktree_dir, &rel_parent);
    }

    if touched_any {
        let _ = Command::new("git")
            .args(["worktree", "prune"])
            .current_dir(repo_or_worktree_dir)
            .output();
    }
}

fn infer_git_repo_root(worktree_dir: &Path) -> Option<PathBuf> {
    let output = Command::new("git")
        .args(["rev-parse", "--git-common-dir"])
        .current_dir(worktree_dir)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if raw.is_empty() {
        return None;
    }
    let common_dir = {
        let p = Path::new(&raw);
        if p.is_absolute() {
            p.to_path_buf()
        } else {
            worktree_dir.join(p)
        }
    };
    if common_dir.file_name() == Some(std::ffi::OsStr::new(".git")) {
        common_dir.parent().map(Path::to_path_buf)
    } else {
        Some(common_dir)
    }
}

/// Force-clean all nested ephemeral CLI subagent worktrees under `base_dir`
/// (including dirty and locked ones) and remove empty `.<cli>/worktrees` shells
/// without deleting sibling config/skills directories.
/// Returns the branch names that were checked out in removed nested worktrees.
pub fn force_clean_nested_worktrees_in_dir(
    base_dir: &Path,
    git_repo_hint: Option<&Path>,
) -> Vec<String> {
    if !base_dir.exists() {
        return Vec::new();
    }

    let mut captured_branches = HashSet::new();
    let mut git_anchors = HashSet::new();

    if let Some(hint) = git_repo_hint
        && hint.join(".git").exists()
    {
        git_anchors.insert(hint.to_path_buf());
    }
    if base_dir.join(".git").exists() {
        git_anchors.insert(base_dir.to_path_buf());
    }

    for rel_parent in nested_worktree_parent_dirs() {
        let parent_dir = base_dir.join(&rel_parent);
        let Ok(meta) = std::fs::symlink_metadata(&parent_dir) else {
            continue;
        };
        if !meta.file_type().is_dir() || meta.file_type().is_symlink() {
            continue;
        }

        let Ok(read_dir) = std::fs::read_dir(&parent_dir) else {
            continue;
        };
        for entry in read_dir.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            let entry_path = entry.path();
            if ft.is_symlink() {
                let _ = std::fs::remove_file(&entry_path);
                continue;
            }
            if !ft.is_dir() {
                continue;
            }

            if let Err(error) = workspace_utils::worktree_guard::check_sync(&entry_path) {
                tracing::warn!(%error,path=%entry_path.display(),"Nested worktree retained");
                continue;
            }
            if entry_path.join(".git").exists() {
                if let Ok(branch_out) = Command::new("git")
                    .args(["symbolic-ref", "--quiet", "--short", "HEAD"])
                    .current_dir(&entry_path)
                    .output()
                    && branch_out.status.success()
                {
                    let branch = String::from_utf8_lossy(&branch_out.stdout)
                        .trim()
                        .to_string();
                    if !branch.is_empty() {
                        captured_branches.insert(branch);
                    }
                }

                let anchor = git_repo_hint
                    .filter(|p| p.join(".git").exists())
                    .map(Path::to_path_buf)
                    .or_else(|| {
                        base_dir
                            .join(".git")
                            .exists()
                            .then(|| base_dir.to_path_buf())
                    })
                    .or_else(|| infer_git_repo_root(&entry_path));

                if let Some(anchor_dir) = anchor {
                    git_anchors.insert(anchor_dir.clone());
                    let _ = Command::new("git")
                        .args(["worktree", "remove", "--force", "--force"])
                        .arg(&entry_path)
                        .current_dir(&anchor_dir)
                        .output();
                }
            }

            if entry_path.exists() {
                let _ = std::fs::remove_dir_all(&entry_path);
            }
        }

        remove_empty_nested_worktree_parents(base_dir, &rel_parent);
    }

    for anchor in git_anchors {
        let _ = Command::new("git")
            .args(["worktree", "prune"])
            .current_dir(&anchor)
            .output();
    }

    captured_branches.into_iter().collect()
}

fn is_builtin_protected_branch(branch: &str) -> bool {
    branch.is_empty()
        || matches!(
            branch,
            "main"
                | "master"
                | "develop"
                | "dev"
                | "trunk"
                | "staging"
                | "production"
                | "release"
                | "__direct__"
        )
}

/// Delete orphan subagent branches from `repo_dir`, preserving built-in branches,
/// caller-specified `protected_branches`, and any branch still checked out in a worktree.
pub fn cleanup_nested_worktree_branches(
    repo_dir: &Path,
    captured_branches: &[String],
    protected_branches: &HashSet<String>,
    sweep_ephemeral_prefixes: bool,
) {
    if !repo_dir.join(".git").exists() {
        return;
    }

    let _ = Command::new("git")
        .args(["worktree", "prune"])
        .current_dir(repo_dir)
        .output();

    let mut checked_out_branches = HashSet::new();
    if let Ok(wt_out) = Command::new("git")
        .args(["worktree", "list", "--porcelain"])
        .current_dir(repo_dir)
        .output()
        && wt_out.status.success()
    {
        let stdout = String::from_utf8_lossy(&wt_out.stdout);
        for line in stdout.lines() {
            if let Some(branch) = line.strip_prefix("branch refs/heads/") {
                checked_out_branches.insert(branch.trim().to_string());
            }
        }
    }

    let mut candidates: HashSet<String> = captured_branches.iter().cloned().collect();
    if sweep_ephemeral_prefixes
        && let Ok(ref_out) = Command::new("git")
            .args([
                "for-each-ref",
                "--format=%(refname:short)",
                "refs/heads/worktree-agent-*",
            ])
            .current_dir(repo_dir)
            .output()
        && ref_out.status.success()
    {
        for line in String::from_utf8_lossy(&ref_out.stdout).lines() {
            let trimmed = line.trim();
            if !trimmed.is_empty() {
                candidates.insert(trimmed.to_string());
            }
        }
    }

    for branch in candidates {
        if is_builtin_protected_branch(&branch)
            || protected_branches.contains(&branch)
            || checked_out_branches.contains(&branch)
        {
            continue;
        }
        let _ = Command::new("git")
            .args(["branch", "-D", "--", &branch])
            .current_dir(repo_dir)
            .output();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(dir: &Path, args: &[&str]) -> std::process::Output {
        Command::new("git")
            .args(args)
            .current_dir(dir)
            .output()
            .expect("git command should run")
    }

    #[test]
    fn all_globs_include_executor_and_universal_patterns_without_blocking_tracked_skills() {
        let globs = all_runtime_ephemeral_globs();
        for required in [
            ".claude/worktrees/",
            ".cursor/worktrees/",
            "**/worktrees/agent-*",
            ".codemap/",
            ".agents/mcp_config.json",
        ] {
            assert!(
                globs.contains(&required),
                "expected '{required}' in runtime ephemeral globs: {globs:?}"
            );
        }
        assert!(!globs.contains(&".claude/"));
        assert!(!globs.contains(&".claude/skills/"));
    }

    #[test]
    fn sync_git_info_exclude_applies_across_main_repo_and_linked_worktree() {
        let tmp = tempfile::TempDir::new().unwrap();
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        assert!(git(&repo, &["init"]).status.success());
        std::fs::write(repo.join("README.md"), "hello\n").unwrap();
        assert!(git(&repo, &["add", "."]).status.success());
        assert!(
            git(
                &repo,
                &[
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.com",
                    "commit",
                    "-m",
                    "init",
                ],
            )
            .status
            .success()
        );

        let exclude_path = repo.join(".git/info/exclude");
        std::fs::create_dir_all(exclude_path.parent().unwrap()).unwrap();
        std::fs::write(&exclude_path, "# custom rule\n*.tmp\n").unwrap();

        let wt = tmp.path().join("wt-1");
        assert!(
            git(
                &repo,
                &[
                    "worktree",
                    "add",
                    "-b",
                    "feat/test",
                    wt.to_string_lossy().as_ref(),
                ],
            )
            .status
            .success()
        );

        std::fs::create_dir_all(wt.join(".claude/skills/demo")).unwrap();
        std::fs::write(wt.join(".claude/skills/demo/SKILL.md"), "# skill\n").unwrap();
        std::fs::create_dir_all(wt.join(".claude/worktrees/agent-abc")).unwrap();
        std::fs::write(wt.join(".claude/worktrees/agent-abc/dummy.txt"), "noise\n").unwrap();

        sync_git_info_exclude(&wt);
        // Idempotent second run
        sync_git_info_exclude(&repo);

        assert!(
            git(&wt, &["check-ignore", ".claude/worktrees/agent-abc"])
                .status
                .success()
        );
        assert!(
            !git(&wt, &["check-ignore", ".claude/skills/demo/SKILL.md"])
                .status
                .success()
        );

        let status =
            String::from_utf8_lossy(&git(&wt, &["status", "--porcelain"]).stdout).into_owned();
        assert!(
            status.contains(".claude/"),
            "tracked skills folder under .claude/ should remain visible: {status}"
        );
        assert!(
            !status.contains("worktrees/agent-abc"),
            "nested agent worktree must be excluded: {status}"
        );

        let exclude_contents = std::fs::read_to_string(&exclude_path).unwrap();
        assert!(exclude_contents.contains("*.tmp"));
        assert_eq!(
            exclude_contents.matches(HIVEKANBAN_EXCLUDES_HEADER).count(),
            1
        );
    }

    #[test]
    fn sync_container_ignore_file_writes_only_in_non_git_container_dirs() {
        let tmp = tempfile::TempDir::new().unwrap();
        let wrapper = tmp.path().join("wrapper");
        std::fs::create_dir_all(&wrapper).unwrap();

        sync_container_ignore_file(&wrapper);
        let ignore_file = wrapper.join(".ignore");
        assert!(ignore_file.is_file());
        let content = std::fs::read_to_string(&ignore_file).unwrap();
        assert!(content.contains(".claude/worktrees/"));
        assert!(content.contains("**/worktrees/agent-*"));

        let git_dir = tmp.path().join("git-repo");
        std::fs::create_dir_all(git_dir.join(".git")).unwrap();
        sync_container_ignore_file(&git_dir);
        assert!(!git_dir.join(".ignore").exists());
    }

    #[test]
    fn prune_orphan_nested_worktrees_removes_clean_and_preserves_dirty() {
        let tmp = tempfile::TempDir::new().unwrap();
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        assert!(git(&repo, &["init"]).status.success());
        std::fs::write(repo.join("README.md"), "hello\n").unwrap();
        assert!(git(&repo, &["add", "."]).status.success());
        assert!(
            git(
                &repo,
                &[
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.com",
                    "commit",
                    "-m",
                    "init",
                ],
            )
            .status
            .success()
        );

        sync_git_info_exclude(&repo);

        let clean_wt = repo.join(".claude/worktrees/agent-clean");
        let dirty_wt = repo.join(".claude/worktrees/agent-dirty");
        assert!(
            git(
                &repo,
                &[
                    "worktree",
                    "add",
                    "-b",
                    "agent/clean",
                    clean_wt.to_string_lossy().as_ref(),
                ],
            )
            .status
            .success()
        );
        assert!(
            git(
                &repo,
                &[
                    "worktree",
                    "add",
                    "-b",
                    "agent/dirty",
                    dirty_wt.to_string_lossy().as_ref(),
                ],
            )
            .status
            .success()
        );

        std::fs::write(dirty_wt.join("uncommitted.txt"), "keep me\n").unwrap();

        prune_orphan_nested_worktrees(&repo);

        assert!(
            !clean_wt.exists(),
            "clean nested worktree should be removed"
        );
        assert!(
            dirty_wt.join("uncommitted.txt").is_file(),
            "dirty nested worktree and its changes must be preserved"
        );

        let wt_list =
            String::from_utf8_lossy(&git(&repo, &["worktree", "list"]).stdout).into_owned();
        assert!(!wt_list.contains("agent-clean"));
        assert!(wt_list.contains("agent-dirty"));
    }

    #[test]
    fn nested_worktree_path_matchers_cover_all_clis() {
        for matched in [
            ".claude/worktrees/agent-1/src/lib.rs",
            ".cursor/worktrees/sub-1/README.md",
            ".codex/worktrees/task-1/Cargo.toml",
            ".opencode/worktrees/oc-1/main.rs",
            ".gemini/antigravity/worktrees/ag-1/file.ts",
            "sub/.claude/worktrees/agent-2/a.rs",
            r".cursor\worktrees\sub-2\a.rs",
        ] {
            assert!(
                is_nested_worktree_rel_path(matched),
                "expected rel path to match: {matched}"
            );
        }

        for rejected in [
            ".claude/skills/demo/SKILL.md",
            "src/worktrees/mod.rs",
            ".gemini/antigravity/skills/a.md",
        ] {
            assert!(
                !is_nested_worktree_rel_path(rejected),
                "expected rel path NOT to match: {rejected}"
            );
        }

        assert!(is_nested_worktree_dir(Path::new("/repo/.claude/worktrees")));
        assert!(is_nested_worktree_dir(Path::new("/repo/.cursor/worktrees")));
        assert!(is_nested_worktree_dir(Path::new(
            "/repo/.gemini/antigravity/worktrees"
        )));
        assert!(!is_nested_worktree_dir(Path::new("/repo/.claude/skills")));
        assert!(!is_nested_worktree_dir(Path::new("/repo/src/worktrees")));
    }

    #[test]
    fn force_clean_nested_worktrees_removes_dirty_and_locked_across_clis_preserving_skills() {
        let tmp = tempfile::TempDir::new().unwrap();
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        assert!(git(&repo, &["init", "-b", "main"]).status.success());
        std::fs::write(repo.join("README.md"), "hello\n").unwrap();
        assert!(git(&repo, &["add", "."]).status.success());
        assert!(
            git(
                &repo,
                &[
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.com",
                    "commit",
                    "-m",
                    "init",
                ],
            )
            .status
            .success()
        );

        std::fs::create_dir_all(repo.join(".claude/skills/demo")).unwrap();
        std::fs::write(repo.join(".claude/skills/demo/SKILL.md"), "# skill\n").unwrap();

        let claude_wt = repo.join(".claude/worktrees/agent-dirty");
        let cursor_wt = repo.join(".cursor/worktrees/sub-locked");
        let codex_wt = repo.join(".codex/worktrees/task-1");
        let sibling_wt = tmp.path().join("sibling-card");

        assert!(
            git(
                &repo,
                &[
                    "worktree",
                    "add",
                    "-b",
                    "worktree-agent-dirty",
                    claude_wt.to_string_lossy().as_ref(),
                ],
            )
            .status
            .success()
        );
        assert!(
            git(
                &repo,
                &[
                    "worktree",
                    "add",
                    "-b",
                    "cursor/sub-locked",
                    cursor_wt.to_string_lossy().as_ref(),
                ],
            )
            .status
            .success()
        );
        assert!(
            git(
                &repo,
                &[
                    "worktree",
                    "lock",
                    "--reason",
                    "busy",
                    cursor_wt.to_string_lossy().as_ref(),
                ],
            )
            .status
            .success()
        );
        assert!(
            git(
                &repo,
                &[
                    "worktree",
                    "add",
                    "-b",
                    "codex/task-1",
                    codex_wt.to_string_lossy().as_ref(),
                ],
            )
            .status
            .success()
        );
        assert!(
            git(
                &repo,
                &[
                    "worktree",
                    "add",
                    "-b",
                    "vk/sibling-card",
                    sibling_wt.to_string_lossy().as_ref(),
                ],
            )
            .status
            .success()
        );
        assert!(
            git(&repo, &["branch", "worktree-agent-stale"])
                .status
                .success()
        );
        assert!(
            git(&repo, &["branch", "worktree-agent-protected"])
                .status
                .success()
        );

        std::fs::write(claude_wt.join("dirty.txt"), "dirty\n").unwrap();
        std::fs::write(cursor_wt.join("locked.txt"), "locked\n").unwrap();

        let captured = force_clean_nested_worktrees_in_dir(&repo, Some(&repo));
        let mut protected = HashSet::new();
        protected.insert("worktree-agent-protected".to_string());
        cleanup_nested_worktree_branches(&repo, &captured, &protected, true);

        assert!(!claude_wt.exists());
        assert!(!cursor_wt.exists());
        assert!(!codex_wt.exists());
        assert!(!repo.join(".claude/worktrees").exists());
        assert!(!repo.join(".cursor/worktrees").exists());
        assert!(!repo.join(".cursor").exists());
        assert!(!repo.join(".codex").exists());
        assert!(repo.join(".claude/skills/demo/SKILL.md").is_file());

        let branches = String::from_utf8_lossy(
            &git(
                &repo,
                &["for-each-ref", "--format=%(refname:short)", "refs/heads"],
            )
            .stdout,
        )
        .into_owned();
        assert!(!branches.contains("worktree-agent-dirty"));
        assert!(!branches.contains("cursor/sub-locked"));
        assert!(!branches.contains("codex/task-1"));
        assert!(!branches.contains("worktree-agent-stale"));
        assert!(branches.contains("main"));
        assert!(branches.contains("vk/sibling-card"));
        assert!(branches.contains("worktree-agent-protected"));
    }
}
