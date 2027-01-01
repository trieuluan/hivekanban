use std::sync::Mutex;

use db::models::{
    issue::{Issue, NewIssue},
    project_status::ProjectStatus,
    workspace::CreateWorkspace,
};
use sqlx::sqlite::SqlitePoolOptions;

use super::*;
use crate::routes::local_kanban::create_project_record;

#[derive(Default)]
struct Fake {
    pool: Option<SqlitePool>,
    stopped: Mutex<Vec<Uuid>>,
    deleted: Mutex<Vec<Uuid>>,
    fail_once: Mutex<BTreeSet<Uuid>>,
}

impl Effects for Fake {
    async fn retire(&self, workspaces: &[Workspace], _: Option<Workspace>) {
        self.stopped
            .lock()
            .unwrap()
            .extend(workspaces.iter().map(|w| w.id));
    }

    async fn delete(&self, w: Workspace) -> Result<(), ApiError> {
        if self.fail_once.lock().unwrap().remove(&w.id) {
            return Err(ApiError::Conflict("locked".into()));
        }
        Workspace::delete(self.pool.as_ref().unwrap(), w.id).await?;
        self.deleted.lock().unwrap().push(w.id);
        Ok(())
    }
}

async fn setup() -> (SqlitePool, Fake, tempfile::TempDir) {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
    let fx = Fake {
        pool: Some(pool.clone()),
        ..Default::default()
    };
    (pool, fx, tempfile::tempdir().unwrap())
}

async fn project(pool: &SqlitePool, parent: Option<Uuid>) -> Uuid {
    let name = format!("P{}", Uuid::new_v4().simple());
    create_project_record(pool, Uuid::new_v4(), &name, "#6366f1", parent)
        .await
        .unwrap()
        .id
}

async fn workspace(pool: &SqlitePool, project: Uuid, dir: &std::path::Path, branch: &str) -> Uuid {
    let status = ProjectStatus::list_by_project(pool, project).await.unwrap()[0].id;
    let issue = Uuid::new_v4();
    Issue::create(
        pool,
        NewIssue {
            id: issue,
            project_id: project,
            status_id: status,
            title: "card",
            description: None,
            priority: None,
            start_date: None,
            target_date: None,
            completed_at: None,
            sort_order: 0.0,
            parent_issue_id: None,
            parent_issue_sort_order: None,
            extension_metadata: "{}",
            key: "T",
        },
    )
    .await
    .unwrap();
    let id = Uuid::new_v4();
    let data = CreateWorkspace {
        branch: branch.into(),
        name: None,
        kind: None,
    };
    Workspace::create(pool, &data, id).await.unwrap();
    sqlx::query("UPDATE workspaces SET container_ref = ? WHERE id = ?")
        .bind(dir.to_str().unwrap())
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    IssueWorkspace::link(pool, issue, id).await.unwrap();
    id
}

fn status(r: &DeleteProjectResponse, id: Uuid) -> WorkspaceDeletionStatus {
    r.results.iter().find(|r| r.id == id).unwrap().status
}

#[tokio::test]
async fn keeps_workspaces_unless_confirmed_and_stops_all_crews() {
    let (pool, fx, dir) = setup().await;
    let p = project(&pool, None).await;
    let id = workspace(&pool, p, dir.path(), "a").await;
    let response = run(&pool, &fx, p, vec![]).await;
    assert!(response.project_deleted && response.results.is_empty());
    assert!(fx.deleted.lock().unwrap().is_empty());
    assert_eq!(*fx.stopped.lock().unwrap(), vec![id]);
}

#[tokio::test]
async fn deletes_only_confirmed_eligible_ids() {
    use WorkspaceDeletionStatus::{Deleted, Kept};
    let (pool, fx, dir) = setup().await;
    let (p, other) = (project(&pool, None).await, project(&pool, None).await);
    let chosen = workspace(&pool, p, dir.path(), "a").await;
    let unchosen = workspace(&pool, p, dir.path(), "b").await;
    let pinned = workspace(&pool, p, dir.path(), "c").await;
    let direct = workspace(&pool, p, dir.path(), "__direct__").await;
    let foreign = workspace(&pool, other, dir.path(), "d").await;
    sqlx::query("UPDATE workspaces SET pinned = 1 WHERE id = ?")
        .bind(pinned)
        .execute(&pool)
        .await
        .unwrap();

    let preview = preview_of(&pool, p).await.unwrap();
    assert_eq!(
        preview
            .workspaces
            .iter()
            .filter(|w| w.kept.is_none())
            .count(),
        2
    );
    // No repo to read: never reported clean or merged.
    assert!(
        preview
            .workspaces
            .iter()
            .all(|w| matches!(w.git, None | Some(WorkspaceGitState::Unknown)))
    );

    let response = run(&pool, &fx, p, vec![chosen, pinned, direct, foreign]).await;
    assert_eq!(status(&response, chosen), Deleted);
    for id in [pinned, direct, foreign] {
        assert_eq!(status(&response, id), Kept);
    }
    assert_eq!(*fx.deleted.lock().unwrap(), vec![chosen]);
    assert!(
        Workspace::find_by_id(&pool, unchosen)
            .await
            .unwrap()
            .is_some()
    );
}

#[tokio::test]
async fn child_board_blocks_without_side_effects() {
    let (pool, fx, dir) = setup().await;
    let p = project(&pool, None).await;
    project(&pool, Some(p)).await;
    let id = workspace(&pool, p, dir.path(), "a").await;
    let response = run(&pool, &fx, p, vec![id]).await;
    assert!(!response.project_deleted && response.error.is_some());
    assert!(fx.stopped.lock().unwrap().is_empty());
    assert!(fx.deleted.lock().unwrap().is_empty());
    assert!(Project::find_by_id(&pool, p).await.unwrap().is_some());
}

#[tokio::test]
async fn one_failure_does_not_stop_others_and_can_be_retried() {
    use WorkspaceDeletionStatus::{Deleted, Failed, Unverified};
    let (pool, fx, dir) = setup().await;
    let p = project(&pool, None).await;
    let bad = workspace(&pool, p, dir.path(), "a").await;
    let good = workspace(&pool, p, dir.path(), "b").await;
    fx.fail_once.lock().unwrap().insert(bad);
    let first = run(&pool, &fx, p, vec![bad, good]).await;
    assert_eq!(status(&first, bad), Failed);
    assert_eq!(status(&first, good), Deleted);

    // Same request again (lost response / retry): nothing is deleted twice.
    let second = run(&pool, &fx, p, vec![bad, good]).await;
    assert_eq!(status(&second, bad), Deleted);
    assert_eq!(status(&second, good), Deleted);
    assert_eq!(*fx.deleted.lock().unwrap(), vec![good, bad]);

    // A project this server never confirmed deletes nothing.
    let stray = workspace(&pool, project(&pool, None).await, dir.path(), "c").await;
    IssueWorkspace::unlink_by_workspace(&pool, stray)
        .await
        .unwrap();
    let unknown = run(&pool, &fx, Uuid::new_v4(), vec![stray]).await;
    assert_eq!(status(&unknown, stray), Unverified);
}

#[tokio::test]
async fn workspace_created_after_the_preview_is_kept() {
    let (pool, fx, dir) = setup().await;
    let p = project(&pool, None).await;
    let seen = workspace(&pool, p, dir.path(), "a").await;
    let shown = preview_of(&pool, p).await.unwrap();
    let late = workspace(&pool, p, dir.path(), "late").await;
    let ids = shown.workspaces.iter().map(|w| w.id).collect();
    let response = run(&pool, &fx, p, ids).await;
    assert_eq!(status(&response, seen), WorkspaceDeletionStatus::Deleted);
    assert_eq!(*fx.deleted.lock().unwrap(), vec![seen]);
    assert!(Workspace::find_by_id(&pool, late).await.unwrap().is_some());
}
