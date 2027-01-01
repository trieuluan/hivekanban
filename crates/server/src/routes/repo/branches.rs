//! Branch selection is available before a project has registered its folders.
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use axum::Json;
use db::models::repo::is_direct_branch;
use git2::{BranchType, Repository};
use serde::Deserialize;
use tokio::{process::Command, time::timeout};
use utils::response::ApiResponse;

use super::InspectFolderRequest;
use crate::error::ApiError;

#[derive(Deserialize)]
pub(super) struct TrackRequest {
    path: String,
    remote_branch: String,
}

fn root(path: &str) -> Result<PathBuf, ApiError> {
    let invalid = || ApiError::BadRequest("Select a Git working directory".into());
    let path = Path::new(path);
    if !path.is_absolute() || !path.join(".git").exists() {
        return Err(invalid());
    }
    let path = path.canonicalize().map_err(|_| invalid())?;
    let repo = Repository::open(&path).map_err(|_| invalid())?;
    if repo.workdir().and_then(|p| p.canonicalize().ok()).as_ref() != Some(&path) {
        return Err(invalid());
    }
    Ok(path)
}

fn remotes(path: &Path) -> Result<Vec<String>, ApiError> {
    let invalid = || ApiError::BadRequest("Check the Git remotes for this folder".into());
    let repo = Repository::open(path).map_err(|_| invalid())?;
    let names = repo.remotes().map_err(|_| invalid())?;
    let names: Vec<_> = names
        .iter()
        .map(|name| name.map(str::to_owned).ok_or_else(invalid))
        .collect::<Result<_, _>>()?;
    if names.is_empty()
        || names.iter().any(|name| {
            name.starts_with('-')
                || !git2::Remote::is_valid_name(name)
                || names
                    .iter()
                    .any(|other| other.starts_with(&format!("{name}/")))
        })
    {
        return Err(invalid());
    }
    Ok(names)
}

pub(super) async fn fetch(
    Json(req): Json<InspectFolderRequest>,
) -> Result<Json<ApiResponse<()>>, ApiError> {
    let path = root(&req.path)?;
    let names = remotes(&path)?;
    // Ignore configured fetch destinations (including mirrors). Limit writes to
    // remote-tracking refs. Never checkout, pull, update tags or recurse.
    timeout(Duration::from_secs(60), async {
        for name in names {
            let spec = format!("+refs/heads/*:refs/remotes/{name}/*");
            let status = Command::new("git")
                .current_dir(&path)
                .args([
                    "-c",
                    "core.hooksPath=/dev/null",
                    "fetch",
                    "--atomic",
                    "--no-prune",
                    "--no-tags",
                    "--no-write-fetch-head",
                    "--no-recurse-submodules",
                    "--no-auto-maintenance",
                    "--refmap=",
                    "--",
                    &name,
                    &spec,
                ])
                .env("GIT_TERMINAL_PROMPT", "0")
                .env("GCM_INTERACTIVE", "never")
                .env("GIT_ALLOW_PROTOCOL", "http:https:git:ssh:file")
                .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .kill_on_drop(true)
                .status()
                .await;
            if !status.is_ok_and(|s| s.success()) {
                return Err(ApiError::BadRequest(format!(
                    "Fetch failed for {name}. Check network and Git credentials."
                )));
            }
        }
        Ok(Json(ApiResponse::success(())))
    })
    .await
    .map_err(|_| ApiError::BadRequest("Git fetch timed out".into()))?
}

fn track_local(path: &Path, qualified: &str) -> Result<String, ApiError> {
    let invalid =
        || ApiError::BadRequest("Unknown or unsupported remote branch. Fetch and retry.".into());
    let repo = Repository::open(path).map_err(|_| invalid())?;
    let remote_ref = format!("refs/remotes/{qualified}");
    if qualified.contains('\0') || !git2::Reference::is_valid_name(&remote_ref) {
        return Err(invalid());
    }
    // Resolve through the configured refspec, not the first slash in the name.
    let remote = repo
        .branch_remote_name(&remote_ref)
        .map_err(|_| invalid())?;
    let remote = remote.as_str().ok_or_else(invalid)?;
    let local = qualified
        .strip_prefix(remote)
        .and_then(|s| s.strip_prefix('/'))
        .ok_or_else(invalid)?;
    if local == "HEAD"
        || local.starts_with('-')
        || is_direct_branch(local)
        || !git2::Branch::name_is_valid(local).unwrap_or(false)
    {
        return Err(invalid());
    }
    // Nonstandard mappings may point at a differently named upstream.
    // Never infer a push target from such a ref.
    let origin = repo.find_remote(remote).map_err(|_| invalid())?;
    let expected = format!("refs/heads/{local}");
    if !origin.refspecs().any(|spec| {
        spec.direction() == git2::Direction::Fetch
            && spec.dst_matches(&remote_ref)
            && spec
                .rtransform(&remote_ref)
                .is_ok_and(|src| src.as_str() == Some(expected.as_str()))
    }) || repo.find_branch(qualified, BranchType::Local).is_ok()
    {
        return Err(invalid());
    }
    let reference = repo.find_reference(&remote_ref).map_err(|_| invalid())?;
    if reference.symbolic_target().is_some() {
        return Err(invalid());
    }
    let commit = reference.peel_to_commit().map_err(|_| invalid())?;
    let conflict = || {
        ApiError::BadRequest(format!(
            "Local '{local}' differs or tracks another branch. Select it directly or reconcile it in Git."
        ))
    };
    match repo.find_branch(local, BranchType::Local) {
        Ok(branch) => {
            if branch.get().target() != Some(commit.id())
                || branch.upstream().ok().as_ref().and_then(|b| b.get().name())
                    != Some(remote_ref.as_str())
            {
                return Err(conflict());
            }
        }
        Err(e) if e.code() == git2::ErrorCode::NotFound => {
            // No force, no reset. Never change an existing branch or checkout.
            if repo
                .find_reference("HEAD")
                .ok()
                .as_ref()
                .and_then(|head| head.symbolic_target())
                == Some(format!("refs/heads/{local}").as_str())
            {
                return Err(conflict());
            }
            let mut branch = repo.branch(local, &commit, false).map_err(|_| conflict())?;
            branch.set_upstream(Some(qualified)).map_err(|_| {
                ApiError::BadRequest(format!(
                    "Created '{local}' but could not set upstream. Check Git configuration."
                ))
            })?;
        }
        Err(_) => return Err(conflict()),
    }
    Ok(local.to_owned())
}

pub(super) async fn track(
    Json(req): Json<TrackRequest>,
) -> Result<Json<ApiResponse<String>>, ApiError> {
    let path = root(&req.path)?;
    let branch = tokio::task::spawn_blocking(move || track_local(&path, &req.remote_branch))
        .await
        .map_err(|_| ApiError::BadRequest("Could not prepare branch".into()))??;
    Ok(Json(ApiResponse::success(branch)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use git::GitService;

    #[tokio::test]
    async fn fetch_track_worktree_and_merge_without_switching_head() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("source");
        let path = tmp.path().join("client");
        let wt = tmp.path().join("task");
        let git = GitService::new();
        git.initialize_repo_with_main_branch(&src).unwrap();
        git.create_branch(&src, "feature/dev", "main").unwrap();
        git.initialize_repo_with_main_branch(&path).unwrap();
        let repo = Repository::open(&path).unwrap();
        let initial = repo.head().unwrap().target().unwrap();
        repo.remote("upstream", src.to_str().unwrap()).unwrap();
        let _ = fetch(Json(InspectFolderRequest {
            path: path.to_string_lossy().into_owned(),
        }))
        .await
        .unwrap();
        let branch = track_local(&path, "upstream/feature/dev").unwrap();
        assert_eq!(branch, "feature/dev");
        assert_eq!(track_local(&path, "upstream/feature/dev").unwrap(), branch);
        assert_eq!(
            git.resolve_remote_for_branch(&path, &branch).unwrap().name,
            "upstream"
        );
        let base = repo
            .refname_to_id("refs/remotes/upstream/feature/dev")
            .unwrap();
        git.create_branch(&path, "vk/test", &branch).unwrap();
        git.add_worktree(&path, &wt, "vk/test", false).unwrap();
        assert_eq!(
            Repository::open(&wt).unwrap().head().unwrap().target(),
            Some(base)
        );
        let mut config = repo.config().unwrap();
        config.set_str("user.name", "QA").unwrap();
        config.set_str("user.email", "qa@example.invalid").unwrap();
        config.set_bool("commit.gpgsign", false).unwrap();
        std::fs::write(wt.join("feature.txt"), "qa").unwrap();
        git.commit(&wt, "qa").unwrap();
        let sha = git
            .merge_changes(&path, &wt, "vk/test", &branch, "merge")
            .unwrap();
        assert_eq!(
            repo.refname_to_id("refs/heads/feature/dev")
                .unwrap()
                .to_string(),
            sha
        );
        assert_eq!(repo.head().unwrap().target(), Some(initial));
        assert_eq!(
            repo.refname_to_id("refs/remotes/upstream/feature/dev")
                .unwrap(),
            base
        );
        assert!(track_local(&path, "upstream/feature/dev").is_err());
        assert_eq!(
            repo.refname_to_id("refs/heads/feature/dev")
                .unwrap()
                .to_string(),
            sha
        );
    }

    #[test]
    fn refuses_invalid_or_ambiguous_targets() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path();
        GitService::new()
            .initialize_repo_with_main_branch(path)
            .unwrap();
        let repo = Repository::open(path).unwrap();
        let initial = repo.head().unwrap().target().unwrap();
        for remote in ["origin", "other"] {
            repo.remote(remote, path.to_str().unwrap()).unwrap();
            for branch in ["main", "dev", "__direct__", "-bad", "HEAD"] {
                repo.reference(
                    &format!("refs/remotes/{remote}/{branch}"),
                    initial,
                    false,
                    "fixture",
                )
                .unwrap();
            }
        }
        for bad in [
            "origin/main",
            "origin/HEAD",
            "origin/unknown",
            "origin/__direct__",
            "origin/-bad",
            "origin/../dev",
            "dev",
            "origin/dev\0",
        ] {
            assert!(track_local(path, bad).is_err(), "{bad}");
        }
        track_local(path, "origin/dev").unwrap();
        assert!(track_local(path, "other/dev").is_err());
        assert_eq!(
            repo.branch_upstream_remote("refs/heads/dev")
                .unwrap()
                .as_str(),
            Some("origin")
        );
        assert!(root(path.join(".git").to_str().unwrap()).is_err());
    }
}
