use std::path::{Path, PathBuf};

/// Directory name for storing attachments in worktrees
pub const VIBE_ATTACHMENTS_DIR: &str = ".vibe-attachments";

/// Directories that should always be skipped regardless of gitignore.
/// .git is not in .gitignore but should never be watched.
pub const ALWAYS_SKIP_DIRS: &[&str] = &[".git", "node_modules"];

/// Convert absolute paths to relative paths based on worktree path
/// This is a robust implementation that handles symlinks and edge cases
pub fn make_path_relative(path: &str, worktree_path: &str) -> String {
    tracing::trace!("Making path relative: {} -> {}", path, worktree_path);

    let path_obj = normalize_macos_private_alias(Path::new(&path));
    let worktree_path_obj = normalize_macos_private_alias(Path::new(worktree_path));

    // If path is already relative, return as is
    if path_obj.is_relative() {
        return path.to_string();
    }

    if let Ok(relative_path) = path_obj.strip_prefix(&worktree_path_obj) {
        let result = relative_path.to_string_lossy().to_string();
        tracing::trace!("Successfully made relative: '{}' -> '{}'", path, result);
        if result.is_empty() {
            return ".".to_string();
        }
        return result;
    }

    if !path_obj.exists() || !worktree_path_obj.exists() {
        return path.to_string();
    }

    // canonicalize may fail if paths don't exist
    let canonical_path = std::fs::canonicalize(&path_obj);
    let canonical_worktree = std::fs::canonicalize(&worktree_path_obj);

    match (canonical_path, canonical_worktree) {
        (Ok(canon_path), Ok(canon_worktree)) => {
            tracing::debug!(
                "Trying canonical path resolution: '{}' -> '{}', '{}' -> '{}'",
                path,
                canon_path.display(),
                worktree_path,
                canon_worktree.display()
            );

            match canon_path.strip_prefix(&canon_worktree) {
                Ok(relative_path) => {
                    let result = relative_path.to_string_lossy().to_string();
                    tracing::debug!(
                        "Successfully made relative with canonical paths: '{}' -> '{}'",
                        path,
                        result
                    );
                    if result.is_empty() {
                        return ".".to_string();
                    }
                    result
                }
                Err(e) => {
                    tracing::debug!(
                        "Failed to make canonical path relative: '{}' relative to '{}', error: {}, returning original",
                        canon_path.display(),
                        canon_worktree.display(),
                        e
                    );
                    path.to_string()
                }
            }
        }
        _ => {
            tracing::debug!(
                "Could not canonicalize paths (paths may not exist): '{}', '{}', returning original",
                path,
                worktree_path
            );
            path.to_string()
        }
    }
}

/// Normalize macOS prefix /private/var/ and /private/tmp/ to their public aliases without resolving paths.
/// This allows prefix normalization to work when the full paths don't exist.
pub fn normalize_macos_private_alias<P: AsRef<Path>>(p: P) -> PathBuf {
    let p = p.as_ref();
    if cfg!(target_os = "macos")
        && let Some(s) = p.to_str()
    {
        if s == "/private/var" {
            return PathBuf::from("/var");
        }
        if let Some(rest) = s.strip_prefix("/private/var/") {
            return PathBuf::from(format!("/var/{rest}"));
        }
        if s == "/private/tmp" {
            return PathBuf::from("/tmp");
        }
        if let Some(rest) = s.strip_prefix("/private/tmp/") {
            return PathBuf::from(format!("/tmp/{rest}"));
        }
    }
    p.to_path_buf()
}

pub fn get_hivekanban_temp_dir() -> std::path::PathBuf {
    let dir_name = if cfg!(debug_assertions) {
        "hivekanban-dev"
    } else {
        "hivekanban"
    };

    if cfg!(target_os = "macos") {
        // macOS already uses /var/folders/... which is persistent storage
        std::env::temp_dir().join(dir_name)
    } else if cfg!(target_os = "linux") {
        // Linux: use /var/tmp instead of /tmp to avoid RAM usage
        std::path::PathBuf::from("/var/tmp").join(dir_name)
    } else {
        // Windows and other platforms: use temp dir with hivekanban subdirectory
        std::env::temp_dir().join(dir_name)
    }
}

/// Resolve `~/.<primary>` if it exists, otherwise fall back to an existing
/// legacy `~/.<legacy>` directory so existing SQLite/worktree data keeps
/// working seamlessly after the HiveDeck -> HiveKanban rename; falls back to
/// `~/.<primary>` when neither exists yet.
pub fn resolve_dot_dir_with_legacy(
    home: &std::path::Path,
    primary: &str,
    legacy: &str,
) -> std::path::PathBuf {
    let primary_path = home.join(primary);
    if primary_path.exists() {
        return primary_path;
    }
    let legacy_path = home.join(legacy);
    if legacy_path.exists() {
        return legacy_path;
    }
    primary_path
}

/// Persistent hivekanban home directory: `~/.hivekanban` (or `~/.hivekanban-dev`
/// for debug builds, so dev and release worktrees/state never collide). Falls back
/// seamlessly to existing `~/.hivedeck[-dev]` data directories when present.
///
/// Falls back to [`get_hivekanban_temp_dir`] when the home directory can't be
/// determined, preserving the previous temp-dir behaviour in that edge case.
pub fn get_hivekanban_home_dir() -> std::path::PathBuf {
    let (primary, legacy) = if cfg!(debug_assertions) {
        (".hivekanban-dev", ".hivedeck-dev")
    } else {
        (".hivekanban", ".hivedeck")
    };

    dirs::home_dir()
        .map(|home| resolve_dot_dir_with_legacy(&home, primary, legacy))
        .unwrap_or_else(get_hivekanban_temp_dir)
}

/// Persistent production-namespace home directory (`~/.hivekanban`, falling back
/// to `~/.hivedeck` when already populated on disk), used for shared files like
/// `telegram.toml`, `projects.toml`, and `artifacts/`.
pub fn get_hivekanban_prod_home_dir() -> Option<std::path::PathBuf> {
    dirs::home_dir().map(|home| resolve_dot_dir_with_legacy(&home, ".hivekanban", ".hivedeck"))
}

pub fn artifacts_dir() -> std::io::Result<std::path::PathBuf> {
    get_hivekanban_prod_home_dir()
        .map(|base| base.join("artifacts"))
        .ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::NotFound, "home directory unavailable")
        })
}

/// Directory holding the user-editable pipeline definition files
/// (`~/.hivekanban/pipelines/*.toml`, or `~/.hivekanban-dev/pipelines` in
/// debug builds). Each `*.toml` file is one selectable card pipeline.
pub fn pipelines_dir() -> PathBuf {
    get_hivekanban_home_dir().join("pipelines")
}

/// Directory holding the user-editable recurrent routine definition files
/// (`~/.hivekanban/recurrent/*.toml`, or `~/.hivekanban-dev/recurrent` in
/// debug builds). Each `*.toml` file is one scheduled routine; the file stem
/// is the routine id.
pub fn recurrent_dir() -> PathBuf {
    get_hivekanban_home_dir().join("recurrent")
}

/// The opencode global config directory, matching opencode-ai's own XDG-style
/// resolution (`$XDG_CONFIG_HOME`, else `$HOME/.config/opencode`) — NOT the
/// platform-default config dir — so it lines up with where opencode actually
/// reads `agents/*.md` and `opencode.json`. Used to seed the bundled hivekanban
/// subagent definitions.
pub fn opencode_config_dir() -> PathBuf {
    if let Ok(xdg_config) = std::env::var("XDG_CONFIG_HOME")
        && !xdg_config.is_empty()
    {
        return PathBuf::from(xdg_config).join("opencode");
    }
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    home.join(".config").join("opencode")
}

/// Expand leading ~ to user's home directory.
pub fn expand_tilde(path_str: &str) -> std::path::PathBuf {
    shellexpand::tilde(path_str).as_ref().into()
}

/// Resolve one existing artifact without walking symlinks or escaping its root.
pub fn resolve_artifact_file(issue_dir: &Path, path: &str) -> std::io::Result<PathBuf> {
    let relative = Path::new(path);
    if relative.as_os_str().is_empty()
        || !relative
            .components()
            .all(|component| matches!(component, std::path::Component::Normal(_)))
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Invalid artifact path",
        ));
    }
    if !issue_dir.symlink_metadata()?.file_type().is_dir() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Invalid issue directory",
        ));
    }
    let root = issue_dir.canonicalize()?;
    let mut current = root.clone();
    for component in relative.components() {
        current.push(component);
        if current.symlink_metadata()?.file_type().is_symlink() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "Invalid artifact path",
            ));
        }
    }
    let target = root.join(relative).canonicalize()?;
    if !target.starts_with(&root) || !target.is_file() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Invalid artifact path",
        ));
    }
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_make_path_relative() {
        // Test with relative path (should remain unchanged)
        assert_eq!(
            make_path_relative("src/main.rs", "/tmp/test-worktree"),
            "src/main.rs"
        );

        // Test with absolute path (should become relative if possible)
        let test_worktree = "/tmp/test-worktree";
        let absolute_path = format!("{test_worktree}/src/main.rs");
        let result = make_path_relative(&absolute_path, test_worktree);
        assert_eq!(result, "src/main.rs");

        // Test with path outside worktree (should return original)
        assert_eq!(
            make_path_relative("/other/path/file.js", "/tmp/test-worktree"),
            "/other/path/file.js"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn test_make_path_relative_macos_private_alias() {
        // Simulate a worktree under /var with a path reported under /private/var
        let worktree = "/var/folders/zz/abc123/T/hivekanban-dev/worktrees/vk-test";
        let path_under_private = format!(
            "/private/var{}/hello-world.txt",
            worktree.strip_prefix("/var").unwrap()
        );
        assert_eq!(
            make_path_relative(&path_under_private, worktree),
            "hello-world.txt"
        );

        // Also handle the inverse: worktree under /private and path under /var
        let worktree_private = format!("/private{worktree}");
        let path_under_var = format!("{worktree}/hello-world.txt");
        assert_eq!(
            make_path_relative(&path_under_var, &worktree_private),
            "hello-world.txt"
        );
    }

    #[test]
    fn resolve_dot_dir_with_legacy_prefers_primary_or_falls_back_to_legacy() {
        let home = std::env::temp_dir().join(format!(
            "hivekanban-legacy-dir-test-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&home).unwrap();

        // Neither exists yet -> returns primary
        assert_eq!(
            resolve_dot_dir_with_legacy(&home, ".hivekanban", ".hivedeck"),
            home.join(".hivekanban")
        );

        // Only legacy exists -> falls back to legacy
        std::fs::create_dir_all(home.join(".hivedeck")).unwrap();
        assert_eq!(
            resolve_dot_dir_with_legacy(&home, ".hivekanban", ".hivedeck"),
            home.join(".hivedeck")
        );

        // Primary also exists -> prefers primary
        std::fs::create_dir_all(home.join(".hivekanban")).unwrap();
        assert_eq!(
            resolve_dot_dir_with_legacy(&home, ".hivekanban", ".hivedeck"),
            home.join(".hivekanban")
        );

        let _ = std::fs::remove_dir_all(&home);
    }
}
