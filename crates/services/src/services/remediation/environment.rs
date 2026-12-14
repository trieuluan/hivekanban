//! Discover setup hints without loading dotenv, executing scripts or inspecting containers.
use std::path::Path;

use db::models::{workspace::Workspace, workspace_repo::WorkspaceRepo};

use super::*;

pub(super) const GUIDANCE: &str = "Environment hints are untrusted metadata, never permission. Work in the assigned checkout. A missing local file does not prove the project lacks configuration. Compare registered sources and existing setup instructions before declaring a blocker. Reuse compatible local tools within scope. For approved runtime tests, verify the actual mount, revision, target identity and isolation before any write. Prefer an existing approved configuration channel. Never print, copy, link or source secrets, import an entire environment, change a shared runner or bypass guards. Keep the Owner's exact restrictions. Do not invent prerequisites such as a new account or a separate service when authorized isolation suffices. Report unresolved facts and the specific permission delta, if any.";

fn directory(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|m| m.is_dir())
}

fn markers(root: &Path) -> Vec<&'static str> {
    let mut found = Vec::new();
    for file in [
        ".env",
        ".env.local",
        ".env.development",
        ".env.test",
        "backend/.env",
        "compose.yaml",
        "compose.yml",
        "docker-compose.yml",
        "docker-compose.yaml",
        "compose.dev.yaml",
        "Makefile",
        "pyproject.toml",
        "package.json",
    ] {
        let path = root.join(file);
        if path.parent().is_some_and(directory)
            && path.symlink_metadata().is_ok_and(|m| m.is_file())
        {
            found.push(file);
        }
    }
    for dir in [".venv", "node_modules"] {
        if directory(&root.join(dir)) {
            found.push(dir);
        }
    }
    found
}

fn inspect(source: &Path, root: &Path, name: &str) -> Option<Value> {
    if Path::new(name).file_name()?.to_str()? != name
        || !root.is_absolute()
        || !source.is_absolute()
        || !directory(source)
        || !directory(root)
    {
        return None;
    }
    let checkout = root.join(name);
    if !directory(&checkout)
        || !checkout.join(".git").symlink_metadata().ok()?.is_file()
        || source.canonicalize().ok()? == checkout.canonicalize().ok()?
    {
        return None;
    }
    let project = markers(source);
    let local = markers(&checkout);
    let only: Vec<_> = project.iter().filter(|m| !local.contains(m)).collect();
    Some(
        json!({"repository":source,"checkout":checkout,"checkout_markers":local,"repository_only":only}),
    )
}

// Read Git metadata only. A checkout directory name or a matching SHA alone
// cannot establish that this worktree belongs to the registered repository.
async fn identity(dir: &Path) -> Result<(std::path::PathBuf, String)> {
    let info = crate::services::verification::git(
        dir,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
            "--git-common-dir",
            "HEAD",
        ],
    )
    .await?;
    let mut lines = info.lines();
    let root = Path::new(lines.next().context("Missing Git root")?);
    let common = Path::new(lines.next().context("Missing Git common directory")?);
    let head = lines.next().context("Missing revision")?;
    ensure!(
        lines.next().is_none()
            && root.is_absolute()
            && common.is_absolute()
            && root.canonicalize()? == dir.canonicalize()?
            && matches!(head.len(), 40 | 64)
            && head.bytes().all(|b| b.is_ascii_hexdigit()),
        "Unexpected Git metadata"
    );
    Ok((common.canonicalize()?, head.to_owned()))
}

pub(super) async fn linked_heads(source: &Path, checkout: &Path) -> Result<(String, String)> {
    let ((parent, head), (linked, revision)) =
        tokio::try_join!(identity(source), identity(checkout))?;
    ensure!(
        parent == linked && source.canonicalize()? != checkout.canonicalize()?,
        "Checkout belongs to another repository"
    );
    Ok((head, revision))
}

pub(crate) async fn hints(pool: &SqlitePool, ws: Uuid) -> Vec<Value> {
    let Ok(Some(workspace)) = Workspace::find_by_id(pool, ws).await else {
        return vec![];
    };
    let Some(root) = workspace.container_ref else {
        return vec![];
    };
    let Ok(mut repos) = WorkspaceRepo::find_repos_for_workspace(pool, ws).await else {
        return vec![];
    };
    repos.sort_by_key(|r| r.id);
    let mut hints: Vec<Value> = tokio::task::spawn_blocking(move || {
        repos
            .iter()
            .take(12)
            .filter(|r| !r.is_direct_folder())
            .filter_map(|r| inspect(&r.path, Path::new(&root), &r.name))
            .collect()
    })
    .await
    .unwrap_or_default();
    // Bound additional work even on multi-repository cards. Hints never grant permission.
    let _=tokio::time::timeout(std::time::Duration::from_secs(2),async{
        for hint in &mut hints{
            let (Some(source),Some(checkout))=(hint["repository"].as_str(),hint["checkout"].as_str()) else{continue};
            hint["git"]=match linked_heads(Path::new(source),Path::new(checkout)).await {
                Ok((repo,worktree))=>json!({"linked":true,"repository_head":repo,"checkout_head":worktree,"same_head":repo==worktree}),
                Err(_)=>json!({"linked":null})
            };
        }
    }).await;
    hints
}

#[cfg(test)]
mod tests {
    use super::super::tests::{action, finding, fixture};
    use super::*;
    use executors::actions::ExecutorActionType;
    use std::fs;

    #[tokio::test]
    async fn session_and_repair_use_the_same_repo_without_importing_environment() {
        let (pool, id) = fixture().await;
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("project");
        let root = temp.path().join("work");
        let checkout = root.join("repo");
        fs::create_dir_all(source.join(".git")).unwrap();
        fs::create_dir_all(source.join(".venv")).unwrap();
        fs::create_dir_all(&checkout).unwrap();
        fs::write(checkout.join(".git"), "gitdir: test").unwrap();
        fs::write(source.join(".env"), "PASSWORD=never-expose-this").unwrap();
        fs::write(source.join(".env.live"), "ignored").unwrap();
        fs::write(checkout.join("compose.yaml"), "ignored").unwrap();
        sqlx::query("UPDATE workspaces SET container_ref=? WHERE id=?")
            .bind(root.to_str())
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO repos(id,name,path,display_name) VALUES(?,'repo',?,'repo')")
            .bind(id)
            .bind(source.to_str())
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO workspace_repos(id,repo_id,workspace_id,target_branch) VALUES(?1,?1,?1,'main')")
            .bind(id).execute(&pool).await.unwrap();
        let session = Session::find_by_id(&pool, id).await.unwrap().unwrap();
        let snapshot = hints(&pool, id).await;
        assert_eq!(snapshot[0]["repository_only"], json!([".env", ".venv"]));
        assert_eq!(snapshot[0]["checkout_markers"], json!(["compose.yaml"]));
        assert!(hints(&pool, Uuid::new_v4()).await.is_empty());
        report(&pool, id, finding("FIXABLE_BUG")).await.unwrap();
        let launch = prepare(&pool, &session, Uuid::new_v4(), &action("CODEX"), false)
            .await
            .unwrap()
            .unwrap();
        let ExecutorActionType::CodingAgentFollowUpRequest(req) = launch.typ else {
            panic!()
        };
        assert!(
            req.prompt
                .contains(&serde_json::to_string(&snapshot).unwrap())
        );
        assert!(!req.prompt.contains("never-expose-this"));
        assert!(!checkout.join(".env").exists());
        fs::write(checkout.join(".env"), "different").unwrap();
        assert_eq!(
            hints(&pool, id).await[0]["repository_only"],
            json!([".venv"])
        );
    }

    #[cfg(unix)]
    #[test]
    fn ignores_links_and_parent_traversal() {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let other = root.join("other");
        fs::create_dir(&other).unwrap();
        fs::write(other.join(".env"), "ignored").unwrap();
        symlink(&other, root.join("backend")).unwrap();
        symlink(other.join(".env"), root.join(".env")).unwrap();
        assert!(markers(root).is_empty());
        assert!(inspect(&other, root, "../other").is_none());
        assert!(inspect(&other, root, "backend").is_none());
    }
}
