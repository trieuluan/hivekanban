use std::path::{Path, PathBuf};

use db::{
    DBService,
    models::{
        file::WorkspaceAttachment,
        repo::{Repo, RepoError},
        requests::WorkspaceRepoInput,
        session::Session,
        workspace::Workspace as DbWorkspace,
        workspace_repo::{CreateWorkspaceRepo, RepoWithTargetBranch, WorkspaceRepo},
    },
};
use git::{GitService, GitServiceError};
use thiserror::Error;
use tracing::{debug, error, info, warn};
use uuid::Uuid;
use worktree_manager::{WorktreeCleanup, WorktreeError, WorktreeManager};

#[derive(Debug, Clone)]
pub struct RepoWorkspaceInput {
    pub repo: Repo,
    pub target_branch: String,
}

impl RepoWorkspaceInput {
    pub fn new(repo: Repo, target_branch: String) -> Self {
        Self {
            repo,
            target_branch,
        }
    }
}

#[derive(Debug, Error)]
pub enum WorkspaceError {
    #[error(transparent)]
    Database(#[from] sqlx::Error),
    #[error(transparent)]
    Repo(#[from] RepoError),
    #[error(transparent)]
    Worktree(#[from] WorktreeError),
    #[error(transparent)]
    GitService(#[from] GitServiceError),
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Workspace not found")]
    WorkspaceNotFound,
    #[error("Repository already attached to workspace")]
    RepoAlreadyAttached,
    #[error("Branch '{branch}' does not exist in repository '{repo_name}'")]
    BranchNotFound { repo_name: String, branch: String },
    #[error("No repositories provided")]
    NoRepositories,
    #[error("Partial workspace creation failed: {0}")]
    PartialCreation(String),
}

/// Info about a single repo's worktree within a workspace
#[derive(Debug, Clone)]
pub struct RepoWorktree {
    pub repo_id: Uuid,
    pub repo_name: String,
    pub source_repo_path: PathBuf,
    pub worktree_path: PathBuf,
}

/// A container directory holding worktrees for all project repos
#[derive(Debug, Clone)]
pub struct WorktreeContainer {
    pub workspace_dir: PathBuf,
    pub worktrees: Vec<RepoWorktree>,
}

#[derive(Debug, Clone)]
pub struct WorkspaceDeletionContext {
    pub workspace_id: Uuid,
    pub branch_name: String,
    pub workspace_dir: Option<PathBuf>,
    pub repositories: Vec<Repo>,
    pub repo_paths: Vec<PathBuf>,
    pub session_ids: Vec<Uuid>,
}

#[derive(Clone)]
pub struct ManagedWorkspace {
    pub workspace: DbWorkspace,
    pub repos: Vec<RepoWithTargetBranch>,
    db: DBService,
}

impl ManagedWorkspace {
    fn new(db: DBService, workspace: DbWorkspace, repos: Vec<RepoWithTargetBranch>) -> Self {
        Self {
            workspace,
            repos,
            db,
        }
    }

    async fn attach_repository(&self, repo: &WorkspaceRepoInput) -> Result<(), sqlx::Error> {
        let create_repo = CreateWorkspaceRepo {
            repo_id: repo.repo_id,
            target_branch: repo.target_branch.clone(),
        };

        WorkspaceRepo::create_many(
            &self.db.pool,
            self.workspace.id,
            std::slice::from_ref(&create_repo),
        )
        .await
        .map(|_| ())
    }

    async fn refresh(&mut self) -> Result<(), WorkspaceError> {
        self.workspace = DbWorkspace::find_by_id(&self.db.pool, self.workspace.id)
            .await?
            .ok_or(WorkspaceError::WorkspaceNotFound)?;
        self.repos = WorkspaceRepo::find_repos_with_target_branch_for_workspace(
            &self.db.pool,
            self.workspace.id,
        )
        .await?;
        Ok(())
    }

    pub async fn add_repository(
        &mut self,
        repo_ref: &WorkspaceRepoInput,
        git: &GitService,
    ) -> Result<(), WorkspaceError> {
        let repo = Repo::find_by_id(&self.db.pool, repo_ref.repo_id)
            .await?
            .ok_or(RepoError::NotFound)?;

        let effective_branch = if db::models::repo::is_direct_branch(&repo_ref.target_branch)
            || !repo.path.join(".git").exists()
            || (repo
                .default_target_branch
                .as_deref()
                .is_some_and(db::models::repo::is_direct_branch)
                && repo_ref.target_branch.trim().is_empty())
        {
            db::models::repo::DIRECT_FOLDER_TARGET_BRANCH.to_string()
        } else {
            // Resolve an existing base branch. If the requested branch doesn't
            // exist, fall back to the repo's configured default, then to the
            // conventional `main`/`master`. Without this, an MCP/orchestrator
            // start with a typo'd or stale branch hard-fails with a 400 that the
            // driving agent may not recover from.
            resolve_existing_branch(
                git,
                &repo.path,
                &repo.name,
                &repo_ref.target_branch,
                repo.default_target_branch.as_deref(),
            )?
        };

        if WorkspaceRepo::find_by_workspace_and_repo_id(
            &self.db.pool,
            self.workspace.id,
            repo_ref.repo_id,
        )
        .await?
        .is_some()
        {
            return Err(WorkspaceError::RepoAlreadyAttached);
        }

        let attach_input = WorkspaceRepoInput {
            repo_id: repo_ref.repo_id,
            target_branch: effective_branch,
        };
        self.attach_repository(&attach_input).await?;
        self.refresh().await?;
        Ok(())
    }

    pub async fn associate_attachments(&self, attachment_ids: &[Uuid]) -> Result<(), sqlx::Error> {
        if attachment_ids.is_empty() {
            return Ok(());
        }

        WorkspaceAttachment::associate_many_dedup(&self.db.pool, self.workspace.id, attachment_ids)
            .await
    }

    pub async fn prepare_deletion_context(&self) -> Result<WorkspaceDeletionContext, sqlx::Error> {
        if let Some(path) = self.workspace.container_ref.as_deref() {
            utils::worktree_guard::check(Path::new(path))
                .await
                .map_err(sqlx::Error::Io)?;
        }
        let repositories =
            WorkspaceRepo::find_repos_for_workspace(&self.db.pool, self.workspace.id).await?;
        let session_ids = Session::find_by_workspace_id(&self.db.pool, self.workspace.id)
            .await?
            .into_iter()
            .map(|session| session.id)
            .collect::<Vec<_>>();
        let repo_paths = repositories
            .iter()
            .map(|repo| repo.path.clone())
            .collect::<Vec<_>>();

        Ok(WorkspaceDeletionContext {
            workspace_id: self.workspace.id,
            branch_name: self.workspace.branch.clone(),
            workspace_dir: self.workspace.container_ref.clone().map(PathBuf::from),
            repositories,
            repo_paths,
            session_ids,
        })
    }

    pub async fn delete_record(&self) -> Result<u64, sqlx::Error> {
        DbWorkspace::delete(&self.db.pool, self.workspace.id).await
    }
}

#[derive(Clone)]
pub struct WorkspaceManager {
    db: DBService,
}

impl WorkspaceManager {
    pub fn new(db: DBService) -> Self {
        Self { db }
    }

    pub async fn load_managed_workspace(
        &self,
        workspace: DbWorkspace,
    ) -> Result<ManagedWorkspace, sqlx::Error> {
        let repos =
            WorkspaceRepo::find_repos_with_target_branch_for_workspace(&self.db.pool, workspace.id)
                .await?;
        Ok(ManagedWorkspace::new(self.db.clone(), workspace, repos))
    }

    pub fn spawn_workspace_deletion_cleanup(
        context: WorkspaceDeletionContext,
        delete_branches: bool,
    ) {
        tokio::spawn(async move {
            let WorkspaceDeletionContext {
                workspace_id,
                branch_name,
                workspace_dir,
                repositories,
                repo_paths,
                session_ids,
            } = context;

            for session_id in session_ids {
                if let Err(e) = Self::remove_session_process_logs(session_id).await {
                    warn!(
                        "Failed to remove filesystem process logs for session {}: {}",
                        session_id, e
                    );
                }
            }

            if let Some(workspace_dir) = workspace_dir {
                info!(
                    "Starting background cleanup for workspace {} at {}",
                    workspace_id,
                    workspace_dir.display()
                );

                if let Err(e) = Self::cleanup_workspace(&workspace_dir, &repositories).await {
                    error!(
                        "Background workspace cleanup failed for {} at {}: {}",
                        workspace_id,
                        workspace_dir.display(),
                        e
                    );
                    return;
                } else {
                    info!(
                        "Background cleanup completed for workspace {}",
                        workspace_id
                    );
                }
            }

            if delete_branches && !db::models::repo::is_direct_branch(&branch_name) {
                let git_service = GitService::new();
                for repo_path in repo_paths {
                    if !repo_path.join(".git").exists() {
                        continue;
                    }
                    match git_service.delete_branch(&repo_path, &branch_name) {
                        Ok(()) => {
                            info!("Deleted branch '{}' from repo {:?}", branch_name, repo_path);
                        }
                        Err(e) => {
                            warn!(
                                "Failed to delete branch '{}' from repo {:?}: {}",
                                branch_name, repo_path, e
                            );
                        }
                    }
                }
            }
        });
    }

    async fn remove_session_process_logs(session_id: Uuid) -> Result<(), std::io::Error> {
        let dir = utils::execution_logs::process_logs_session_dir(session_id);
        match tokio::fs::remove_dir_all(&dir).await {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e),
        }
    }

    /// Create a workspace with worktrees for all repositories.
    /// On failure, rolls back any already-created worktrees.
    pub async fn create_workspace(
        workspace_dir: &Path,
        repos: &[RepoWorkspaceInput],
        branch_name: &str,
    ) -> Result<WorktreeContainer, WorkspaceError> {
        if repos.is_empty() {
            return Err(WorkspaceError::NoRepositories);
        }

        info!(
            "Creating workspace at {} with {} repositories",
            workspace_dir.display(),
            repos.len()
        );

        tokio::fs::create_dir_all(workspace_dir).await?;

        let mut created_worktrees: Vec<RepoWorktree> = Vec::new();
        let mut created_symlinks: Vec<PathBuf> = Vec::new();

        for input in repos {
            let worktree_path = workspace_dir.join(&input.repo.name);

            if is_direct_repo_input(input) {
                debug!(
                    "Linking direct folder '{}' at {} -> {}",
                    input.repo.name,
                    worktree_path.display(),
                    input.repo.path.display()
                );

                let link_result = async {
                    if is_symlink_path(&worktree_path).await {
                        remove_symlink_only(&worktree_path).await?;
                    }
                    create_dir_symlink(&input.repo.path, &worktree_path)
                }
                .await;

                match link_result {
                    Ok(()) => {
                        created_symlinks.push(worktree_path.clone());
                        created_worktrees.push(RepoWorktree {
                            repo_id: input.repo.id,
                            repo_name: input.repo.name.clone(),
                            source_repo_path: input.repo.path.clone(),
                            worktree_path,
                        });
                    }
                    Err(e) => {
                        error!(
                            "Failed to link direct folder '{}': {}. Rolling back...",
                            input.repo.name, e
                        );
                        Self::cleanup_created_symlinks(&created_symlinks).await;
                        Self::cleanup_created_worktrees(&created_worktrees).await;
                        if let Err(cleanup_err) = tokio::fs::remove_dir(workspace_dir).await {
                            debug!(
                                "Could not remove workspace dir during rollback: {}",
                                cleanup_err
                            );
                        }
                        return Err(WorkspaceError::PartialCreation(format!(
                            "Failed to link direct folder '{}': {}",
                            input.repo.name, e
                        )));
                    }
                }
                continue;
            }

            debug!(
                "Creating worktree for repo '{}' at {}",
                input.repo.name,
                worktree_path.display()
            );

            match WorktreeManager::create_worktree(
                &input.repo.path,
                branch_name,
                &worktree_path,
                &input.target_branch,
                true,
            )
            .await
            {
                Ok(()) => {
                    created_worktrees.push(RepoWorktree {
                        repo_id: input.repo.id,
                        repo_name: input.repo.name.clone(),
                        source_repo_path: input.repo.path.clone(),
                        worktree_path,
                    });
                }
                Err(e) => {
                    error!(
                        "Failed to create worktree for repo '{}': {}. Rolling back...",
                        input.repo.name, e
                    );

                    // Rollback: cleanup all symlinks and worktrees we've created so far
                    Self::cleanup_created_symlinks(&created_symlinks).await;
                    Self::cleanup_created_worktrees(&created_worktrees).await;

                    // Also remove the workspace directory if it's empty
                    if let Err(cleanup_err) = tokio::fs::remove_dir(workspace_dir).await {
                        debug!(
                            "Could not remove workspace dir during rollback: {}",
                            cleanup_err
                        );
                    }

                    return Err(WorkspaceError::PartialCreation(format!(
                        "Failed to create worktree for repo '{}': {}",
                        input.repo.name, e
                    )));
                }
            }
        }

        info!(
            "Successfully created workspace with {} repo entry(ies)",
            created_worktrees.len()
        );

        Ok(WorktreeContainer {
            workspace_dir: workspace_dir.to_path_buf(),
            worktrees: created_worktrees,
        })
    }

    /// Ensure all worktrees in a workspace exist (for cold restart scenarios)
    pub async fn ensure_workspace_exists(
        workspace_dir: &Path,
        repos: &[RepoWorkspaceInput],
        branch_name: &str,
    ) -> Result<(), WorkspaceError> {
        if repos.is_empty() {
            return Err(WorkspaceError::NoRepositories);
        }

        // Try legacy migration first (single git repo projects only)
        // Old layout had worktree directly at workspace_dir; new layout has it at workspace_dir/{repo_name}
        if repos.len() == 1
            && !is_direct_repo_input(&repos[0])
            && Self::migrate_legacy_worktree(workspace_dir, &repos[0].repo).await?
        {
            return Ok(());
        }

        if !workspace_dir.exists() {
            tokio::fs::create_dir_all(workspace_dir).await?;
        }

        let git = GitService::new();

        for input in repos {
            let repo = &input.repo;
            let worktree_path = workspace_dir.join(&repo.name);

            if is_direct_repo_input(input) {
                debug!(
                    "Ensuring direct folder symlink exists for '{}' at {}",
                    repo.name,
                    worktree_path.display()
                );
                if !is_symlink_path(&worktree_path).await && !worktree_path.exists() {
                    create_dir_symlink(&repo.path, &worktree_path)?;
                }
                continue;
            }

            debug!(
                "Ensuring worktree exists for repo '{}' at {}",
                repo.name,
                worktree_path.display()
            );

            if git.check_branch_exists(&repo.path, branch_name)? {
                WorktreeManager::ensure_worktree_exists(&repo.path, branch_name, &worktree_path)
                    .await?;
            } else {
                info!(
                    "Workspace branch '{}' missing in repo '{}'; creating from target branch '{}'",
                    branch_name, repo.name, input.target_branch
                );
                WorktreeManager::create_worktree(
                    &repo.path,
                    branch_name,
                    &worktree_path,
                    &input.target_branch,
                    true,
                )
                .await?;
            }
        }

        Ok(())
    }

    /// Clean up all worktrees in a workspace (symlinks for Direct Folders are ONLY unlinked,
    /// never followed or deleted from disk).
    pub async fn cleanup_workspace(
        workspace_dir: &Path,
        repos: &[Repo],
    ) -> Result<(), WorkspaceError> {
        utils::worktree_guard::check(workspace_dir).await?;
        info!("Cleaning up workspace at {}", workspace_dir.display());

        let mut cleanup_data: Vec<WorktreeCleanup> = Vec::new();
        for repo in repos {
            let worktree_path = workspace_dir.join(&repo.name);
            if is_symlink_path(&worktree_path).await {
                if let Err(e) = remove_symlink_only(&worktree_path).await {
                    warn!(
                        "Failed to remove direct folder symlink {}: {}",
                        worktree_path.display(),
                        e
                    );
                }
                continue;
            }
            if !repo.path.join(".git").exists() || repo.is_direct_folder() {
                continue;
            }
            cleanup_data.push(WorktreeCleanup::new(worktree_path, Some(repo.path.clone())));
        }

        if !cleanup_data.is_empty() {
            WorktreeManager::batch_cleanup_worktrees(&cleanup_data).await?;
        }

        // Remove any lingering direct symlinks inside workspace_dir before recursive delete
        if let Ok(entries) = std::fs::read_dir(workspace_dir) {
            for entry in entries.filter_map(|e| e.ok()) {
                let p = entry.path();
                if is_symlink_path(&p).await {
                    let _ = remove_symlink_only(&p).await;
                }
            }
        }

        // Remove the workspace directory itself
        if workspace_dir.try_exists()? {
            utils::worktree_guard::check(workspace_dir).await?;
            tokio::fs::remove_dir_all(workspace_dir).await?;
        }

        Ok(())
    }

    /// Get the base directory for workspaces (same as worktree base dir)
    pub fn get_workspace_base_dir() -> PathBuf {
        WorktreeManager::get_worktree_base_dir()
    }

    /// Migrate a legacy single-worktree layout to the new workspace layout.
    /// Old layout: workspace_dir IS the worktree
    /// New layout: workspace_dir contains worktrees at workspace_dir/{repo_name}
    ///
    /// Returns Ok(true) if migration was performed, Ok(false) if no migration needed.
    async fn migrate_legacy_worktree(
        workspace_dir: &Path,
        repo: &Repo,
    ) -> Result<bool, WorkspaceError> {
        let expected_worktree_path = workspace_dir.join(&repo.name);

        // Detect old-style: workspace_dir exists AND has .git file (worktree marker)
        // AND expected new location doesn't exist
        let git_file = workspace_dir.join(".git");
        let is_old_style = workspace_dir.exists()
            && git_file.exists()
            && git_file.is_file() // .git file = worktree, .git dir = main repo
            && !expected_worktree_path.exists();

        if !is_old_style {
            return Ok(false);
        }

        info!(
            "Detected legacy worktree at {}, migrating to new layout",
            workspace_dir.display()
        );

        // Move old worktree to temp location (can't move into subdirectory of itself)
        let temp_name = format!(
            "{}-migrating",
            workspace_dir
                .file_name()
                .map(|n| n.to_string_lossy())
                .unwrap_or_default()
        );
        let temp_path = workspace_dir.with_file_name(temp_name);

        WorktreeManager::move_worktree(&repo.path, workspace_dir, &temp_path).await?;

        // Create new workspace directory
        tokio::fs::create_dir_all(workspace_dir).await?;

        // Move worktree to final location using git worktree move
        WorktreeManager::move_worktree(&repo.path, &temp_path, &expected_worktree_path).await?;

        if temp_path.exists() {
            tokio::fs::remove_dir(&temp_path).await?;
        }

        info!(
            "Successfully migrated legacy worktree to {}",
            expected_worktree_path.display()
        );

        Ok(true)
    }

    async fn cleanup_created_symlinks(symlinks: &[PathBuf]) {
        for link_path in symlinks {
            if is_symlink_path(link_path).await
                && let Err(e) = remove_symlink_only(link_path).await
            {
                error!(
                    "Failed to remove direct symlink {} during rollback: {}",
                    link_path.display(),
                    e
                );
            }
        }
    }

    /// Helper to cleanup worktrees during rollback
    async fn cleanup_created_worktrees(worktrees: &[RepoWorktree]) {
        for worktree in worktrees {
            if is_symlink_path(&worktree.worktree_path).await {
                let _ = remove_symlink_only(&worktree.worktree_path).await;
                continue;
            }
            let cleanup = WorktreeCleanup::new(
                worktree.worktree_path.clone(),
                Some(worktree.source_repo_path.clone()),
            );

            if let Err(e) = WorktreeManager::cleanup_worktree(&cleanup).await {
                error!(
                    "Failed to cleanup worktree '{}' during rollback: {}",
                    worktree.repo_name, e
                );
            }
        }
    }

    pub async fn cleanup_orphan_workspaces(&self) {
        self.cleanup_orphan_workspaces_with_min_age(None).await;
    }

    /// Periodic variant that skips freshly-created directories (younger than
    /// `min_age`) so an in-flight workspace creation is never reaped before its
    /// DB row is committed.
    pub async fn cleanup_orphan_workspaces_older_than(&self, min_age: std::time::Duration) {
        self.cleanup_orphan_workspaces_with_min_age(Some(min_age))
            .await;
    }

    async fn cleanup_orphan_workspaces_with_min_age(&self, min_age: Option<std::time::Duration>) {
        if std::env::var("DISABLE_WORKTREE_CLEANUP").is_ok() {
            info!(
                "Orphan workspace cleanup is disabled via DISABLE_WORKTREE_CLEANUP environment variable"
            );
            return;
        }

        // Always clean up the default directory
        let default_dir = WorktreeManager::get_default_worktree_base_dir();
        self.cleanup_orphans_in_directory(&default_dir, min_age)
            .await;

        // Also clean up custom directory if it's different from the default
        let current_dir = Self::get_workspace_base_dir();
        if current_dir != default_dir {
            self.cleanup_orphans_in_directory(&current_dir, min_age)
                .await;
        }
    }

    async fn cleanup_orphans_in_directory(
        &self,
        workspace_base_dir: &Path,
        min_age: Option<std::time::Duration>,
    ) {
        if !workspace_base_dir.exists() {
            debug!(
                "Workspace base directory {} does not exist, skipping orphan cleanup",
                workspace_base_dir.display()
            );
            return;
        }

        let entries = match std::fs::read_dir(workspace_base_dir) {
            Ok(entries) => entries,
            Err(e) => {
                error!(
                    "Failed to read workspace base directory {}: {}",
                    workspace_base_dir.display(),
                    e
                );
                return;
            }
        };

        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(e) => {
                    warn!("Failed to read directory entry: {}", e);
                    continue;
                }
            };

            let path = entry.path();
            if !path.is_dir() {
                continue;
            }

            if let Some(min_age) = min_age
                && let Ok(meta) = entry.metadata()
                && let Ok(modified) = meta.modified()
                && let Ok(age) = modified.elapsed()
                && age < min_age
            {
                continue;
            }

            let workspace_path_str = path.to_string_lossy().to_string();
            if let Ok(false) =
                DbWorkspace::container_ref_exists(&self.db.pool, &workspace_path_str).await
            {
                info!("Found orphaned workspace: {}", workspace_path_str);
                if let Err(e) = Self::cleanup_workspace_without_repos(&path).await {
                    error!(
                        "Failed to remove orphaned workspace {}: {}",
                        workspace_path_str, e
                    );
                } else {
                    info!(
                        "Successfully removed orphaned workspace: {}",
                        workspace_path_str
                    );
                }
            }
        }
    }

    async fn cleanup_workspace_without_repos(workspace_dir: &Path) -> Result<(), WorkspaceError> {
        utils::worktree_guard::check(workspace_dir).await?;
        info!(
            "Cleaning up orphaned workspace at {}",
            workspace_dir.display()
        );

        if !workspace_dir.try_exists()? {
            return Ok(());
        }
        for entry in std::fs::read_dir(workspace_dir)? {
            let entry = entry?;
            let path = entry.path();
            if is_symlink_path(&path).await {
                let _ = remove_symlink_only(&path).await;
                continue;
            }
            if path.is_dir() {
                WorktreeManager::cleanup_suspected_worktree(&path).await?;
            }
        }

        if workspace_dir.try_exists()? {
            utils::worktree_guard::check(workspace_dir).await?;
            tokio::fs::remove_dir_all(workspace_dir).await?;
        }

        Ok(())
    }
}

/// Pick an existing branch to use as the worktree base.
///
/// Tries the requested branch first; if it doesn't exist, walks the fallback
/// chain (repo default → `main` → `master`) and returns the first existing
/// one, logging a warning. If none exist, returns
/// [`WorkspaceError::BranchNotFound`] for the *originally requested* branch so
/// the error message stays actionable.
fn resolve_existing_branch(
    git: &GitService,
    repo_path: &Path,
    repo_name: &str,
    requested: &str,
    repo_default: Option<&str>,
) -> Result<String, WorkspaceError> {
    for candidate in fallback_branch_candidates(requested, repo_default) {
        if git.check_branch_exists(repo_path, &candidate)? {
            if candidate != requested {
                warn!(
                    repo = repo_name,
                    requested = requested,
                    fallback = %candidate,
                    "Requested branch does not exist; falling back to existing base branch"
                );
            }
            return Ok(candidate);
        }
    }
    Err(WorkspaceError::BranchNotFound {
        repo_name: repo_name.to_string(),
        branch: requested.to_string(),
    })
}

/// Build the ordered, de-duplicated list of branch candidates for fallback
/// resolution: the requested branch, the repo's configured default, then the
/// conventional `main`/`master`.
fn fallback_branch_candidates(requested: &str, repo_default: Option<&str>) -> Vec<String> {
    let mut candidates: Vec<String> = Vec::new();
    for candidate in [Some(requested), repo_default, Some("main"), Some("master")]
        .into_iter()
        .flatten()
    {
        if !candidates.iter().any(|c| c == candidate) {
            candidates.push(candidate.to_string());
        }
    }
    candidates
}

fn is_direct_repo_input(input: &RepoWorkspaceInput) -> bool {
    db::models::repo::is_direct_branch(&input.target_branch)
        || !input.repo.path.join(".git").exists()
}

fn create_dir_symlink(source: &Path, link_path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(source, link_path)
    }
    #[cfg(windows)]
    {
        std::os::windows::fs::symlink_dir(source, link_path)
    }
}

async fn is_symlink_path(path: &Path) -> bool {
    tokio::fs::symlink_metadata(path)
        .await
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
}

async fn remove_symlink_only(link_path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        tokio::fs::remove_file(link_path).await
    }
    #[cfg(windows)]
    {
        tokio::fs::remove_dir(link_path).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn candidates_start_with_requested() {
        let c = fallback_branch_candidates("feature/x", Some("develop"));
        assert_eq!(c.first().unwrap(), "feature/x");
    }

    #[test]
    fn candidates_include_default_then_main_master() {
        let c = fallback_branch_candidates("feature/x", Some("develop"));
        assert_eq!(c, vec!["feature/x", "develop", "main", "master"]);
    }

    #[test]
    fn candidates_without_repo_default() {
        let c = fallback_branch_candidates("feature/x", None);
        assert_eq!(c, vec!["feature/x", "main", "master"]);
    }

    #[test]
    fn candidates_dedup_when_requested_equals_default() {
        let c = fallback_branch_candidates("main", Some("main"));
        assert_eq!(c, vec!["main", "master"]);
    }

    #[test]
    fn candidates_dedup_when_default_is_master() {
        let c = fallback_branch_candidates("feature", Some("master"));
        assert_eq!(c, vec!["feature", "master", "main"]);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cleanup_preserves_parent_and_children_while_in_use() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let child = root.join("repo");
        std::fs::create_dir_all(&child).unwrap();
        let path = child.join("open");
        let file = std::fs::File::create(&path).unwrap();
        assert!(
            WorkspaceManager::cleanup_workspace(&root, &[])
                .await
                .is_err()
        );
        assert!(
            WorkspaceManager::cleanup_workspace_without_repos(&root)
                .await
                .is_err()
        );
        assert!(path.is_file());
        drop(file);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[tokio::test]
    async fn direct_folder_workspace_links_without_copying_and_cleans_up_safely() {
        use db::models::repo::DIRECT_FOLDER_TARGET_BRANCH;
        use sqlx::types::chrono::Utc;

        let test_root = std::env::temp_dir().join(format!("hd-direct-ws-{}", Uuid::new_v4()));
        let source_folder = test_root.join("my-docs");
        let workspace_dir = test_root.join("workspaces").join("ws-1");
        std::fs::create_dir_all(&source_folder).expect("create source folder");
        let secret_file = source_folder.join("important.md");
        std::fs::write(&secret_file, "Do not lose this").expect("write original file");

        let repo = Repo {
            id: Uuid::new_v4(),
            path: source_folder.clone(),
            name: "my-docs".to_string(),
            display_name: "my-docs".to_string(),
            setup_script: None,
            cleanup_script: None,
            archive_script: None,
            copy_files: None,
            parallel_setup_script: false,
            dev_server_script: None,
            default_target_branch: Some(DIRECT_FOLDER_TARGET_BRANCH.to_string()),
            default_working_dir: None,
            auto_confirm_owner_git_push: false,
            created_at: Utc::now(),
            updated_at: Utc::now(),
        };
        let input = RepoWorkspaceInput::new(repo.clone(), DIRECT_FOLDER_TARGET_BRANCH.to_string());

        let container = WorkspaceManager::create_workspace(
            &workspace_dir,
            std::slice::from_ref(&input),
            "vk/direct",
        )
        .await
        .expect("create direct folder workspace");

        assert_eq!(container.worktrees.len(), 1);
        let linked_path = workspace_dir.join("my-docs");
        assert!(is_symlink_path(&linked_path).await);

        // Agent edits through workspace container path write directly into source folder
        std::fs::write(linked_path.join("agent_note.md"), "Live edit")
            .expect("write through symlink");
        assert_eq!(
            std::fs::read_to_string(source_folder.join("agent_note.md")).unwrap(),
            "Live edit"
        );

        // Cleaning up the workspace must ONLY remove the symlink & container dir, NEVER source_folder!
        WorkspaceManager::cleanup_workspace(&workspace_dir, &[repo])
            .await
            .expect("cleanup workspace");

        assert!(!workspace_dir.exists());
        assert!(source_folder.exists());
        assert_eq!(
            std::fs::read_to_string(&secret_file).unwrap(),
            "Do not lose this"
        );
        assert_eq!(
            std::fs::read_to_string(source_folder.join("agent_note.md")).unwrap(),
            "Live edit"
        );

        let _ = std::fs::remove_dir_all(&test_root);
    }
}
