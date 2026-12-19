use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    process::Command,
};

use chrono::{DateTime, Utc};
use db::models::{merge::Merge, workspace_repo::WorkspaceRepo};
use deployment::Deployment;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};
use ts_rs::TS;
use uuid::Uuid;

use crate::error::ApiError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceRelationKind {
    Root,
    Stacked,
    Parallel,
    Divergent,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceLineageNode {
    pub workspace_id: Uuid,
    pub issue_id: Uuid,
    pub branch: String,
    pub target_branch: Option<String>,
    pub parent_workspace_id: Option<Uuid>,
    pub root_branch: Option<String>,
    pub depth: usize,
    pub relation_kind: WorkspaceRelationKind,
    pub is_leaf_tip: bool,
    pub child_workspace_ids: Vec<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_issue_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_workspace_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_workspace_issue_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_workspace_issue_key: Option<String>,
}

#[derive(Debug, Clone)]
pub struct LineageInput {
    pub workspace_id: Uuid,
    pub issue_id: Uuid,
    pub branch: String,
    pub target_branch: Option<String>,
    pub repo_id: Option<Uuid>,
    pub repo_path: Option<PathBuf>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, FromRow)]
struct LineageDbRow {
    workspace_id: Uuid,
    issue_id: Uuid,
    branch: String,
    target_branch: Option<String>,
    repo_id: Option<Uuid>,
    repo_path: Option<String>,
    created_at: DateTime<Utc>,
}

impl From<LineageDbRow> for LineageInput {
    fn from(r: LineageDbRow) -> Self {
        Self {
            workspace_id: r.workspace_id,
            issue_id: r.issue_id,
            branch: r.branch,
            target_branch: r.target_branch,
            repo_id: r.repo_id,
            repo_path: r.repo_path.map(PathBuf::from),
            created_at: r.created_at,
        }
    }
}

fn git_ref_is_ancestor(repo_path: &Path, ancestor: &str, descendant: &str) -> bool {
    if ancestor == descendant {
        return true;
    }
    Command::new("git")
        .args(["merge-base", "--is-ancestor", ancestor, descendant])
        .current_dir(repo_path)
        .output()
        .is_ok_and(|out| out.status.success())
}

fn git_is_ancestor(parent: &LineageInput, child: &LineageInput) -> bool {
    if parent.repo_id != child.repo_id {
        return false;
    }
    let Some(repo_path) = &child.repo_path else {
        return false;
    };
    if parent.branch == child.branch {
        return false;
    }
    if parent
        .target_branch
        .as_deref()
        .is_some_and(|tb| git_ref_is_ancestor(repo_path, &parent.branch, tb))
    {
        return false;
    }
    if child
        .target_branch
        .as_deref()
        .filter(|tb| Some(*tb) != parent.target_branch.as_deref())
        .is_some_and(|tb| git_ref_is_ancestor(repo_path, &parent.branch, tb))
    {
        return false;
    }
    git_ref_is_ancestor(repo_path, &parent.branch, &child.branch)
}

/// Build an ordered DFS forest of workspace lineage for a single issue.
pub fn compute_issue_lineage(
    inputs: &[LineageInput],
    is_ancestor: impl Fn(&LineageInput, &LineageInput) -> bool,
) -> Vec<WorkspaceLineageNode> {
    if inputs.is_empty() {
        return Vec::new();
    }

    let mut sorted: Vec<&LineageInput> = inputs.iter().collect();
    sorted.sort_by_key(|w| (w.created_at, w.workspace_id));
    let by_id: HashMap<Uuid, &LineageInput> = sorted.iter().map(|w| (w.workspace_id, *w)).collect();

    let mut parent_of: HashMap<Uuid, Uuid> = HashMap::new();

    for w in &sorted {
        // 1. Explicit target_branch match against another workspace's branch on the same card.
        let explicit_parent = w.target_branch.as_deref().and_then(|tb| {
            sorted
                .iter()
                .filter(|p| p.workspace_id != w.workspace_id && p.branch == tb)
                .min_by_key(|p| {
                    let older_bias = i32::from(p.created_at > w.created_at);
                    (older_bias, p.created_at, p.workspace_id)
                })
                .map(|p| p.workspace_id)
        });

        if let Some(pid) = explicit_parent {
            parent_of.insert(w.workspace_id, pid);
            continue;
        }

        // 2. Git ancestor fallback with transitive reduction.
        let ancestors: Vec<&LineageInput> = sorted
            .iter()
            .copied()
            .filter(|p| {
                p.workspace_id != w.workspace_id
                    && p.branch != w.branch
                    && is_ancestor(p, w)
                    && (!is_ancestor(w, p)
                        || (p.created_at, p.workspace_id) < (w.created_at, w.workspace_id))
            })
            .collect();

        if !ancestors.is_empty() {
            let nearest = ancestors
                .iter()
                .copied()
                .filter(|a| {
                    !ancestors.iter().any(|b| {
                        b.workspace_id != a.workspace_id && is_ancestor(a, b) && !is_ancestor(b, a)
                    })
                })
                .max_by_key(|p| (p.created_at, p.workspace_id));

            if let Some(pid) = nearest {
                parent_of.insert(w.workspace_id, pid.workspace_id);
            }
        }
    }

    // 3. Cycle guard.
    let ids: Vec<Uuid> = sorted.iter().map(|w| w.workspace_id).collect();
    for id in &ids {
        let mut seen = HashSet::new();
        let mut cur = *id;
        while let Some(&pid) = parent_of.get(&cur) {
            if !seen.insert(cur) {
                parent_of.remove(&cur);
                break;
            }
            cur = pid;
        }
    }

    // 4. Children map & root metadata.
    let mut children_of: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    for w in &sorted {
        if let Some(&pid) = parent_of.get(&w.workspace_id) {
            children_of.entry(pid).or_default().push(w.workspace_id);
        }
    }

    let roots: Vec<Uuid> = sorted
        .iter()
        .filter(|w| !parent_of.contains_key(&w.workspace_id))
        .map(|w| w.workspace_id)
        .collect();

    let root_targets: HashSet<Option<&str>> = roots
        .iter()
        .map(|rid| by_id[rid].target_branch.as_deref())
        .collect();

    let root_relation = if roots.len() <= 1 {
        WorkspaceRelationKind::Root
    } else if root_targets.len() <= 1 {
        WorkspaceRelationKind::Parallel
    } else {
        WorkspaceRelationKind::Divergent
    };

    let mut out = Vec::with_capacity(sorted.len());

    #[expect(
        clippy::too_many_arguments,
        reason = "Pass immutable lineage indexes separately from traversal state"
    )]
    fn push_dfs(
        id: Uuid,
        depth: usize,
        root_branch: Option<String>,
        by_id: &HashMap<Uuid, &LineageInput>,
        parent_of: &HashMap<Uuid, Uuid>,
        children_of: &HashMap<Uuid, Vec<Uuid>>,
        root_relation: WorkspaceRelationKind,
        out: &mut Vec<WorkspaceLineageNode>,
    ) {
        let w = by_id[&id];
        let children = children_of.get(&id).cloned().unwrap_or_default();
        let parent_id = parent_of.get(&id).copied();
        let relation_kind = if parent_id.is_some() {
            WorkspaceRelationKind::Stacked
        } else {
            root_relation
        };
        let resolved_root_branch = root_branch.or_else(|| w.target_branch.clone());

        out.push(WorkspaceLineageNode {
            workspace_id: id,
            issue_id: w.issue_id,
            branch: w.branch.clone(),
            target_branch: w.target_branch.clone(),
            parent_workspace_id: parent_id,
            root_branch: resolved_root_branch.clone(),
            depth,
            relation_kind,
            is_leaf_tip: children.is_empty(),
            child_workspace_ids: children.clone(),
            parent_issue_id: None,
            target_workspace_id: None,
            target_workspace_issue_id: None,
            target_workspace_issue_key: None,
        });

        for cid in children {
            push_dfs(
                cid,
                depth + 1,
                resolved_root_branch.clone(),
                by_id,
                parent_of,
                children_of,
                root_relation,
                out,
            );
        }
    }

    for rid in roots {
        push_dfs(
            rid,
            0,
            None,
            &by_id,
            &parent_of,
            &children_of,
            root_relation,
            &mut out,
        );
    }

    out
}

async fn enrich_cross_issue_targets(
    pool: &SqlitePool,
    nodes: &mut [WorkspaceLineageNode],
    project_id: Option<Uuid>,
) -> Result<(), ApiError> {
    if nodes.is_empty() {
        return Ok(());
    }

    let project_id = match project_id {
        Some(pid) => pid,
        None => {
            let Some(pid) =
                sqlx::query_scalar::<_, Uuid>("SELECT project_id FROM issues WHERE id = ?")
                    .bind(nodes[0].issue_id)
                    .fetch_optional(pool)
                    .await?
            else {
                return Ok(());
            };
            pid
        }
    };

    let issue_parents: Vec<(Uuid, Option<Uuid>)> =
        sqlx::query_as("SELECT id, parent_issue_id FROM issues WHERE project_id = ?")
            .bind(project_id)
            .fetch_all(pool)
            .await?;
    let parent_by_issue: HashMap<Uuid, Option<Uuid>> = issue_parents.into_iter().collect();

    let active_ws_rows: Vec<(Uuid, Uuid, String, String)> = sqlx::query_as(
        r#"SELECT w.id, iw.issue_id, i.simple_id, w.branch
           FROM workspaces w
           JOIN issue_workspaces iw ON iw.workspace_id = w.id
           JOIN issues i ON i.id = iw.issue_id
           WHERE i.project_id = ? AND w.archived = 0
           ORDER BY w.created_at DESC"#,
    )
    .bind(project_id)
    .fetch_all(pool)
    .await?;

    let mut owner_by_branch: HashMap<String, (Uuid, Uuid, String)> = HashMap::new();
    for (ws_id, iss_id, simple_id, branch) in active_ws_rows {
        if !db::models::repo::is_direct_branch(&branch) {
            owner_by_branch
                .entry(branch)
                .or_insert((ws_id, iss_id, simple_id));
        }
    }

    for node in nodes.iter_mut() {
        node.parent_issue_id = parent_by_issue.get(&node.issue_id).copied().flatten();
        if let Some(tb) = node.target_branch.as_deref()
            && !db::models::repo::is_direct_branch(tb)
            && let Some((target_ws_id, target_issue_id, target_issue_key)) = owner_by_branch.get(tb)
            && *target_ws_id != node.workspace_id
        {
            node.target_workspace_id = Some(*target_ws_id);
            node.target_workspace_issue_id = Some(*target_issue_id);
            node.target_workspace_issue_key = Some(target_issue_key.clone());
        }
    }

    Ok(())
}

/// Resolves whether `target_branch` belongs to an active workspace in `project_id`.
pub async fn resolve_target_workspace_owner(
    pool: &SqlitePool,
    project_id: Uuid,
    exclude_workspace_id: Option<Uuid>,
    target_branch: &str,
) -> Result<Option<(Uuid, Uuid, String)>, ApiError> {
    if db::models::repo::is_direct_branch(target_branch) || target_branch.trim().is_empty() {
        return Ok(None);
    }
    let row: Option<(Uuid, Uuid, String)> = sqlx::query_as(
        r#"SELECT w.id, iw.issue_id, i.simple_id
           FROM workspaces w
           JOIN issue_workspaces iw ON iw.workspace_id = w.id
           JOIN issues i ON i.id = iw.issue_id
           WHERE i.project_id = ?
             AND w.archived = 0
             AND w.branch = ?
             AND (? IS NULL OR w.id != ?)
           ORDER BY w.created_at DESC
           LIMIT 1"#,
    )
    .bind(project_id)
    .bind(target_branch)
    .bind(exclude_workspace_id)
    .bind(exclude_workspace_id)
    .fetch_optional(pool)
    .await?;
    Ok(row)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParentRepoTipResolution {
    Unique { workspace_id: Uuid, branch: String },
    None,
    Ambiguous(Vec<String>),
}

/// Finds unmerged active leaf-tip workspace branches on `parent_issue_id`, keyed by `repo_id`.
pub async fn resolve_parent_issue_repo_tips(
    pool: &SqlitePool,
    parent_issue_id: Uuid,
) -> Result<HashMap<Uuid, ParentRepoTipResolution>, ApiError> {
    let nodes = load_issue_lineage(pool, parent_issue_id).await?;
    let mut branches_by_repo: HashMap<Uuid, Vec<(Uuid, String)>> = HashMap::new();

    for node in nodes {
        if !node.is_leaf_tip || db::models::repo::is_direct_branch(&node.branch) {
            continue;
        }
        let ws_repos = WorkspaceRepo::find_by_workspace_id(pool, node.workspace_id).await?;
        for wr in ws_repos {
            if db::models::repo::is_direct_branch(&wr.target_branch) {
                continue;
            }
            let merges =
                Merge::find_by_workspace_and_repo_id(pool, node.workspace_id, wr.repo_id).await?;
            let root_target = node.root_branch.as_deref().unwrap_or(&wr.target_branch);
            let already_merged_to_root = merges.iter().any(|m| {
                matches!(m, Merge::Direct(dm) if dm.target_branch_name == root_target || dm.target_branch_name == wr.target_branch)
            });
            if already_merged_to_root {
                continue;
            }
            branches_by_repo
                .entry(wr.repo_id)
                .or_default()
                .push((node.workspace_id, node.branch.clone()));
        }
    }

    let mut out = HashMap::new();
    for (repo_id, list) in branches_by_repo {
        let resolution = match list.len() {
            0 => ParentRepoTipResolution::None,
            1 => {
                let (workspace_id, branch) = list.into_iter().next().unwrap();
                ParentRepoTipResolution::Unique {
                    workspace_id,
                    branch,
                }
            }
            _ => ParentRepoTipResolution::Ambiguous(
                list.into_iter().map(|(_, branch)| branch).collect(),
            ),
        };
        out.insert(repo_id, resolution);
    }

    Ok(out)
}

pub async fn load_issue_lineage(
    pool: &SqlitePool,
    issue_id: Uuid,
) -> Result<Vec<WorkspaceLineageNode>, ApiError> {
    let rows: Vec<LineageDbRow> = sqlx::query_as(
        r#"SELECT iw.workspace_id,
                  iw.issue_id,
                  w.branch,
                  (SELECT wr.target_branch FROM workspace_repos wr WHERE wr.workspace_id = w.id LIMIT 1) AS target_branch,
                  (SELECT wr.repo_id FROM workspace_repos wr WHERE wr.workspace_id = w.id LIMIT 1) AS repo_id,
                  (SELECT r.path FROM workspace_repos wr JOIN repos r ON r.id = wr.repo_id WHERE wr.workspace_id = w.id LIMIT 1) AS repo_path,
                  w.created_at
           FROM issue_workspaces iw
           JOIN workspaces w ON w.id = iw.workspace_id
           WHERE iw.issue_id = ? AND w.archived = 0
           ORDER BY w.created_at ASC"#,
    )
    .bind(issue_id)
    .fetch_all(pool)
    .await?;

    let inputs: Vec<LineageInput> = rows.into_iter().map(Into::into).collect();
    let mut nodes = compute_issue_lineage(&inputs, git_is_ancestor);
    enrich_cross_issue_targets(pool, &mut nodes, None).await?;
    Ok(nodes)
}

pub async fn load_project_lineage(
    pool: &SqlitePool,
    project_id: Uuid,
) -> Result<Vec<WorkspaceLineageNode>, ApiError> {
    let rows: Vec<LineageDbRow> = sqlx::query_as(
        r#"SELECT iw.workspace_id,
                  iw.issue_id,
                  w.branch,
                  (SELECT wr.target_branch FROM workspace_repos wr WHERE wr.workspace_id = w.id LIMIT 1) AS target_branch,
                  (SELECT wr.repo_id FROM workspace_repos wr WHERE wr.workspace_id = w.id LIMIT 1) AS repo_id,
                  (SELECT r.path FROM workspace_repos wr JOIN repos r ON r.id = wr.repo_id WHERE wr.workspace_id = w.id LIMIT 1) AS repo_path,
                  w.created_at
           FROM issue_workspaces iw
           JOIN issues i ON i.id = iw.issue_id
           JOIN workspaces w ON w.id = iw.workspace_id
           WHERE i.project_id = ? AND w.archived = 0
           ORDER BY w.created_at ASC"#,
    )
    .bind(project_id)
    .fetch_all(pool)
    .await?;

    let mut by_issue: HashMap<Uuid, Vec<LineageInput>> = HashMap::new();
    for row in rows {
        by_issue.entry(row.issue_id).or_default().push(row.into());
    }

    let mut all_nodes = Vec::new();
    for (_, inputs) in by_issue {
        all_nodes.extend(compute_issue_lineage(&inputs, git_is_ancestor));
    }
    enrich_cross_issue_targets(pool, &mut all_nodes, Some(project_id)).await?;
    Ok(all_nodes)
}

/// Returns active child workspaces on the same issue that depend on `workspace_id`'s branch.
pub async fn find_active_child_workspaces(
    pool: &SqlitePool,
    workspace_id: Uuid,
) -> Result<Vec<Uuid>, ApiError> {
    let issue_id: Option<Uuid> =
        sqlx::query_scalar("SELECT issue_id FROM issue_workspaces WHERE workspace_id = ?")
            .bind(workspace_id)
            .fetch_optional(pool)
            .await?;

    let Some(issue_id) = issue_id else {
        return Ok(Vec::new());
    };

    let nodes = load_issue_lineage(pool, issue_id).await?;
    Ok(nodes
        .into_iter()
        .find(|n| n.workspace_id == workspace_id)
        .map(|n| n.child_workspace_ids)
        .unwrap_or_default())
}

pub async fn get_workspace_lineage(
    axum::Extension(workspace): axum::Extension<db::models::workspace::Workspace>,
    axum::extract::State(deployment): axum::extract::State<crate::DeploymentImpl>,
) -> Result<axum::response::Json<utils::response::ApiResponse<Vec<WorkspaceLineageNode>>>, ApiError>
{
    let pool = &deployment.db().pool;
    let issue_id: Option<Uuid> =
        sqlx::query_scalar("SELECT issue_id FROM issue_workspaces WHERE workspace_id = ?")
            .bind(workspace.id)
            .fetch_optional(pool)
            .await?;
    let nodes = match issue_id {
        Some(iid) => load_issue_lineage(pool, iid).await?,
        None => Vec::new(),
    };
    Ok(axum::response::Json(utils::response::ApiResponse::success(
        nodes,
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;

    fn mk_input(id_byte: u8, mins: i64, branch: &str, target: &str) -> LineageInput {
        LineageInput {
            workspace_id: Uuid::from_bytes([id_byte; 16]),
            issue_id: Uuid::from_bytes([99; 16]),
            branch: branch.to_string(),
            target_branch: Some(target.to_string()),
            repo_id: Some(Uuid::from_bytes([1; 16])),
            repo_path: None,
            created_at: DateTime::UNIX_EPOCH + Duration::minutes(mins),
        }
    }

    #[test]
    fn stacked_chain_with_transitive_reduction() {
        let ws1 = mk_input(1, 0, "vk/ws1", "main");
        let ws2 = mk_input(2, 10, "vk/ws2", "vk/ws1");
        let ws3 = mk_input(3, 20, "vk/ws3", "main"); // fallback via git ancestor
        let inputs = vec![ws1.clone(), ws2.clone(), ws3.clone()];

        let nodes = compute_issue_lineage(&inputs, |a, b| {
            matches!(
                (a.branch.as_str(), b.branch.as_str()),
                ("vk/ws1", "vk/ws2") | ("vk/ws1", "vk/ws3") | ("vk/ws2", "vk/ws3")
            )
        });

        assert_eq!(nodes.len(), 3);
        assert_eq!(nodes[0].workspace_id, ws1.workspace_id);
        assert_eq!(nodes[0].depth, 0);
        assert_eq!(nodes[0].relation_kind, WorkspaceRelationKind::Root);
        assert!(!nodes[0].is_leaf_tip);

        assert_eq!(nodes[1].workspace_id, ws2.workspace_id);
        assert_eq!(nodes[1].parent_workspace_id, Some(ws1.workspace_id));
        assert_eq!(nodes[1].depth, 1);
        assert_eq!(nodes[1].relation_kind, WorkspaceRelationKind::Stacked);

        assert_eq!(nodes[2].workspace_id, ws3.workspace_id);
        assert_eq!(nodes[2].parent_workspace_id, Some(ws2.workspace_id));
        assert_eq!(nodes[2].depth, 2);
        assert_eq!(nodes[2].root_branch.as_deref(), Some("main"));
        assert!(nodes[2].is_leaf_tip);
    }

    #[test]
    fn forest_fork_and_parallel_root() {
        let ws1 = mk_input(1, 0, "vk/ws1", "main");
        let ws2 = mk_input(2, 10, "vk/ws2", "vk/ws1");
        let ws3 = mk_input(3, 20, "vk/ws3", "vk/ws1");
        let ws4 = mk_input(4, 30, "vk/ws4", "main");
        let inputs = vec![ws1.clone(), ws2.clone(), ws3.clone(), ws4.clone()];

        let nodes = compute_issue_lineage(&inputs, |_, _| false);
        assert_eq!(nodes.len(), 4);
        assert_eq!(nodes[0].workspace_id, ws1.workspace_id);
        assert_eq!(nodes[0].relation_kind, WorkspaceRelationKind::Parallel);
        assert_eq!(nodes[0].child_workspace_ids.len(), 2);

        assert_eq!(nodes[1].workspace_id, ws2.workspace_id);
        assert_eq!(nodes[1].depth, 1);
        assert!(nodes[1].is_leaf_tip);

        assert_eq!(nodes[2].workspace_id, ws3.workspace_id);
        assert_eq!(nodes[2].depth, 1);
        assert!(nodes[2].is_leaf_tip);

        assert_eq!(nodes[3].workspace_id, ws4.workspace_id);
        assert_eq!(nodes[3].depth, 0);
        assert_eq!(nodes[3].relation_kind, WorkspaceRelationKind::Parallel);
        assert!(nodes[3].is_leaf_tip);
    }

    fn run_git(dir: &Path, args: &[&str]) {
        let out = Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .expect("git command should spawn");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    }

    fn init_temp_repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("tempdir");
        run_git(dir.path(), &["init", "-b", "main"]);
        run_git(dir.path(), &["config", "user.name", "Test"]);
        run_git(dir.path(), &["config", "user.email", "test@example.com"]);
        run_git(
            dir.path(),
            &[
                "-c",
                "commit.gpgsign=false",
                "commit",
                "--allow-empty",
                "-m",
                "init",
            ],
        );
        dir
    }

    fn commit_on_new_branch(dir: &Path, base: &str, branch: &str, msg: &str) {
        run_git(dir, &["checkout", "-b", branch, base]);
        run_git(
            dir,
            &[
                "-c",
                "commit.gpgsign=false",
                "commit",
                "--allow-empty",
                "-m",
                msg,
            ],
        );
    }

    fn mk_repo_input(
        id_byte: u8,
        mins: i64,
        branch: &str,
        target: &str,
        repo_path: &Path,
    ) -> LineageInput {
        LineageInput {
            repo_path: Some(repo_path.to_path_buf()),
            ..mk_input(id_byte, mins, branch, target)
        }
    }

    #[test]
    fn uncommitted_sibling_on_base_is_not_parent_of_committed_sibling() {
        let dir = init_temp_repo();
        commit_on_new_branch(dir.path(), "main", "vk/ws1", "ws1 work");
        run_git(dir.path(), &["checkout", "-b", "vk/ws2", "main"]);

        let ws1 = mk_repo_input(1, 0, "vk/ws1", "main", dir.path());
        let ws2 = mk_repo_input(2, 10, "vk/ws2", "main", dir.path());
        let nodes = compute_issue_lineage(&[ws1.clone(), ws2.clone()], git_is_ancestor);

        assert_eq!(nodes.len(), 2);
        for node in &nodes {
            assert_eq!(node.depth, 0);
            assert_eq!(node.parent_workspace_id, None);
            assert!(node.child_workspace_ids.is_empty());
            assert_eq!(node.relation_kind, WorkspaceRelationKind::Parallel);
            assert!(node.is_leaf_tip);
        }
    }

    #[test]
    fn two_uncommitted_siblings_on_base_are_parallel() {
        let dir = init_temp_repo();
        run_git(dir.path(), &["checkout", "-b", "vk/ws1", "main"]);
        run_git(dir.path(), &["checkout", "-b", "vk/ws2", "main"]);

        let ws1 = mk_repo_input(1, 0, "vk/ws1", "main", dir.path());
        let ws2 = mk_repo_input(2, 10, "vk/ws2", "main", dir.path());
        let nodes = compute_issue_lineage(&[ws1, ws2], git_is_ancestor);

        assert_eq!(nodes.len(), 2);
        for node in &nodes {
            assert_eq!(node.depth, 0);
            assert_eq!(node.parent_workspace_id, None);
            assert!(node.child_workspace_ids.is_empty());
            assert_eq!(node.relation_kind, WorkspaceRelationKind::Parallel);
            assert!(node.is_leaf_tip);
        }
    }

    #[test]
    fn merged_workspace_is_not_parent_of_new_sibling() {
        let dir = init_temp_repo();
        commit_on_new_branch(dir.path(), "main", "vk/ws1", "ws1 work");
        run_git(dir.path(), &["checkout", "main"]);
        run_git(dir.path(), &["merge", "--ff-only", "vk/ws1"]);
        commit_on_new_branch(dir.path(), "main", "vk/ws2", "ws2 work");

        let ws1 = mk_repo_input(1, 0, "vk/ws1", "main", dir.path());
        let ws2 = mk_repo_input(2, 10, "vk/ws2", "main", dir.path());
        let nodes = compute_issue_lineage(&[ws1, ws2], git_is_ancestor);

        assert_eq!(nodes.len(), 2);
        for node in &nodes {
            assert_eq!(node.depth, 0);
            assert_eq!(node.parent_workspace_id, None);
            assert!(node.child_workspace_ids.is_empty());
            assert_eq!(node.relation_kind, WorkspaceRelationKind::Parallel);
            assert!(node.is_leaf_tip);
        }
    }

    #[test]
    fn git_ancestor_fallback_detects_real_stacked_branch() {
        let dir = init_temp_repo();
        commit_on_new_branch(dir.path(), "main", "vk/ws1", "ws1 work");
        commit_on_new_branch(dir.path(), "vk/ws1", "vk/ws2", "ws2 work");

        let ws1 = mk_repo_input(1, 0, "vk/ws1", "main", dir.path());
        let ws2 = mk_repo_input(2, 10, "vk/ws2", "main", dir.path());
        let nodes = compute_issue_lineage(&[ws1.clone(), ws2.clone()], git_is_ancestor);

        assert_eq!(nodes.len(), 2);
        assert_eq!(nodes[0].workspace_id, ws1.workspace_id);
        assert_eq!(nodes[0].relation_kind, WorkspaceRelationKind::Root);
        assert_eq!(nodes[0].child_workspace_ids, vec![ws2.workspace_id]);
        assert!(!nodes[0].is_leaf_tip);

        assert_eq!(nodes[1].workspace_id, ws2.workspace_id);
        assert_eq!(nodes[1].parent_workspace_id, Some(ws1.workspace_id));
        assert_eq!(nodes[1].depth, 1);
        assert_eq!(nodes[1].relation_kind, WorkspaceRelationKind::Stacked);
        assert!(nodes[1].is_leaf_tip);
    }
}
