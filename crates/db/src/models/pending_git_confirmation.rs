use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};
use ts_rs::TS;
use uuid::Uuid;

/// Prefix placed at the top of system notifications sent back into Captain's
/// session after the owner confirms or denies a persistent git confirmation card.
pub const GIT_CONFIRMATION_MARKER: &str = "<!-- hivekanban:git-confirmation -->";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
pub enum PendingGitActionKind {
    ShipIssue,
    MergeWorkspace,
    PushWorkspace,
    ForcePushWorkspace,
    ReleaseTag,
}

impl PendingGitActionKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ShipIssue => "ship_issue",
            Self::MergeWorkspace => "merge_workspace",
            Self::PushWorkspace => "push_workspace",
            Self::ForcePushWorkspace => "force_push_workspace",
            Self::ReleaseTag => "release_tag",
        }
    }

    pub fn is_merge_group(self) -> bool {
        matches!(self, Self::ShipIssue | Self::MergeWorkspace)
    }

    pub fn is_push_group(self) -> bool {
        matches!(self, Self::PushWorkspace | Self::ForcePushWorkspace)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
pub enum PendingGitConfirmationStatus {
    Pending,
    Executing,
    Approved,
    Denied,
    Superseded,
    Failed,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize, TS)]
pub struct PendingGitConfirmation {
    pub id: Uuid,
    pub project_id: Option<Uuid>,
    pub captain_workspace_id: Uuid,
    pub captain_session_id: Option<Uuid>,
    pub issue_id: Option<Uuid>,
    pub workspace_id: Option<Uuid>,
    pub repo_id: Option<Uuid>,
    pub action_kind: PendingGitActionKind,
    pub request_payload_json: String,
    pub summary_json: String,
    pub expected_head_sha: Option<String>,
    pub status: PendingGitConfirmationStatus,
    pub error: Option<String>,
    pub created_at: DateTime<Utc>,
    pub resolved_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone)]
pub struct CreatePendingGitConfirmationInput {
    pub project_id: Option<Uuid>,
    pub captain_workspace_id: Uuid,
    pub captain_session_id: Option<Uuid>,
    pub issue_id: Option<Uuid>,
    pub workspace_id: Option<Uuid>,
    pub repo_id: Option<Uuid>,
    pub action_kind: PendingGitActionKind,
    pub request_payload_json: String,
    pub summary_json: String,
    pub expected_head_sha: Option<String>,
}

impl PendingGitConfirmation {
    /// Creates a new `pending` confirmation row, or reuses an identical active
    /// `pending` row (idempotency when Captain retries on the same HEAD SHA).
    /// Any active `pending` row for the same logical operation whose SHA or
    /// parameters changed is marked `superseded`.
    pub async fn upsert_pending(
        pool: &SqlitePool,
        input: CreatePendingGitConfirmationInput,
    ) -> Result<(Self, bool), sqlx::Error> {
        let now = Utc::now();
        let mut tx = pool.begin().await?;

        let existing_rows: Vec<Self> = if let Some(issue_id) = input.issue_id {
            if input.action_kind.is_merge_group() {
                sqlx::query_as::<_, Self>(
                    "SELECT id, project_id, captain_workspace_id, captain_session_id,
                            issue_id, workspace_id, repo_id, action_kind, request_payload_json,
                            summary_json, expected_head_sha, status, error, created_at, resolved_at
                     FROM pending_git_confirmations
                     WHERE status = 'pending'
                       AND issue_id = ?1
                       AND action_kind IN ('ship_issue', 'merge_workspace')
                     ORDER BY created_at ASC",
                )
                .bind(issue_id)
                .fetch_all(&mut *tx)
                .await?
            } else if input.action_kind.is_push_group() {
                sqlx::query_as::<_, Self>(
                    "SELECT id, project_id, captain_workspace_id, captain_session_id,
                            issue_id, workspace_id, repo_id, action_kind, request_payload_json,
                            summary_json, expected_head_sha, status, error, created_at, resolved_at
                     FROM pending_git_confirmations
                     WHERE status = 'pending'
                       AND issue_id = ?1
                       AND action_kind IN ('push_workspace', 'force_push_workspace')
                     ORDER BY created_at ASC",
                )
                .bind(issue_id)
                .fetch_all(&mut *tx)
                .await?
            } else {
                sqlx::query_as::<_, Self>(
                    "SELECT id, project_id, captain_workspace_id, captain_session_id,
                            issue_id, workspace_id, repo_id, action_kind, request_payload_json,
                            summary_json, expected_head_sha, status, error, created_at, resolved_at
                     FROM pending_git_confirmations
                     WHERE status = 'pending'
                       AND issue_id = ?1
                       AND action_kind = 'release_tag'
                     ORDER BY created_at ASC",
                )
                .bind(issue_id)
                .fetch_all(&mut *tx)
                .await?
            }
        } else {
            sqlx::query_as::<_, Self>(
                "SELECT id, project_id, captain_workspace_id, captain_session_id,
                        issue_id, workspace_id, repo_id, action_kind, request_payload_json,
                        summary_json, expected_head_sha, status, error, created_at, resolved_at
                 FROM pending_git_confirmations
                 WHERE status = 'pending'
                   AND repo_id IS ?1
                   AND action_kind = 'release_tag'
                 ORDER BY created_at ASC",
            )
            .bind(input.repo_id)
            .fetch_all(&mut *tx)
            .await?
        };

        if existing_rows.len() == 1 {
            let existing = &existing_rows[0];
            let unchanged = existing.action_kind == input.action_kind
                && existing.expected_head_sha == input.expected_head_sha
                && existing.request_payload_json == input.request_payload_json
                && existing.error.is_none();
            if unchanged {
                let row = existing.clone();
                tx.commit().await?;
                return Ok((row, true));
            }
        }

        for old in &existing_rows {
            sqlx::query(
                "UPDATE pending_git_confirmations
                 SET status = 'superseded', resolved_at = ?2
                 WHERE id = ?1 AND status = 'pending'",
            )
            .bind(old.id)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        }

        let id = Uuid::new_v4();
        let row = sqlx::query_as::<_, Self>(
            "INSERT INTO pending_git_confirmations (
                id, project_id, captain_workspace_id, captain_session_id,
                issue_id, workspace_id, repo_id, action_kind,
                request_payload_json, summary_json, expected_head_sha, status
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'pending')
             RETURNING id, project_id, captain_workspace_id, captain_session_id,
                       issue_id, workspace_id, repo_id, action_kind, request_payload_json,
                       summary_json, expected_head_sha, status, error, created_at, resolved_at",
        )
        .bind(id)
        .bind(input.project_id)
        .bind(input.captain_workspace_id)
        .bind(input.captain_session_id)
        .bind(input.issue_id)
        .bind(input.workspace_id)
        .bind(input.repo_id)
        .bind(input.action_kind)
        .bind(input.request_payload_json)
        .bind(input.summary_json)
        .bind(input.expected_head_sha)
        .fetch_one(&mut *tx)
        .await?;

        tx.commit().await?;
        Ok((row, false))
    }

    pub async fn find_by_id(pool: &SqlitePool, id: Uuid) -> Result<Option<Self>, sqlx::Error> {
        sqlx::query_as::<_, Self>(
            "SELECT id, project_id, captain_workspace_id, captain_session_id,
                    issue_id, workspace_id, repo_id, action_kind, request_payload_json,
                    summary_json, expected_head_sha, status, error, created_at, resolved_at
             FROM pending_git_confirmations
             WHERE id = ?1",
        )
        .bind(id)
        .fetch_optional(pool)
        .await
    }

    /// Lists active `pending` git confirmations for a Captain workspace (or its
    /// project scope) in FIFO order (`created_at ASC`).
    pub async fn list_pending_for_captain(
        pool: &SqlitePool,
        captain_workspace_id: Uuid,
        project_id: Option<Uuid>,
    ) -> Result<Vec<Self>, sqlx::Error> {
        sqlx::query_as::<_, Self>(
            "SELECT id, project_id, captain_workspace_id, captain_session_id,
                    issue_id, workspace_id, repo_id, action_kind, request_payload_json,
                    summary_json, expected_head_sha, status, error, created_at, resolved_at
             FROM pending_git_confirmations
             WHERE status = 'pending'
               AND (captain_workspace_id = ?1 OR (?2 IS NOT NULL AND project_id = ?2))
             ORDER BY created_at ASC, rowid ASC",
        )
        .bind(captain_workspace_id)
        .bind(project_id)
        .fetch_all(pool)
        .await
    }

    pub async fn find_pending_for_issue(
        pool: &SqlitePool,
        issue_id: Uuid,
    ) -> Result<Option<Self>, sqlx::Error> {
        sqlx::query_as::<_, Self>(
            "SELECT id, project_id, captain_workspace_id, captain_session_id,
                    issue_id, workspace_id, repo_id, action_kind, request_payload_json,
                    summary_json, expected_head_sha, status, error, created_at, resolved_at
             FROM pending_git_confirmations
             WHERE issue_id = ?1 AND status = 'pending'
             ORDER BY created_at ASC, rowid ASC
             LIMIT 1",
        )
        .bind(issue_id)
        .fetch_optional(pool)
        .await
    }

    /// Atomically claims a `pending` row for execution, preventing concurrent
    /// double-confirm clicks from executing the git action twice.
    pub async fn claim_executing(pool: &SqlitePool, id: Uuid) -> Result<bool, sqlx::Error> {
        let res = sqlx::query(
            "UPDATE pending_git_confirmations
             SET status = 'executing', error = NULL, notice=NULL, notice_id=NULL
             WHERE id = ?1 AND status = 'pending'",
        )
        .bind(id)
        .execute(pool)
        .await?;
        Ok(res.rows_affected() > 0)
    }

    pub async fn resolve_with_notice(
        pool: &SqlitePool,
        id: Uuid,
        approved: bool,
        reason: Option<&str>,
        notice: &str,
        urgent: bool,
    ) -> Result<bool, sqlx::Error> {
        let (before, after) = if approved {
            ("executing", "approved")
        } else {
            ("pending", "denied")
        };
        let result = sqlx::query(
            "UPDATE pending_git_confirmations
             SET status=?, error=?, resolved_at=?, notice=?, notice_id=randomblob(16), urgent=?
             WHERE id=? AND status=?",
        )
        .bind(after)
        .bind(reason)
        .bind(Utc::now())
        .bind(notice)
        .bind(urgent)
        .bind(id)
        .bind(before)
        .execute(pool)
        .await?;
        Ok(result.rows_affected() == 1)
    }

    /// Returns a failed `executing` confirmation back to `pending` with the
    /// failure message attached so the owner sees why it failed in the tray
    /// and can resolve/retry or deny.
    pub async fn requeue_pending_with_error(
        pool: &SqlitePool,
        id: Uuid,
        error: &str,
    ) -> Result<Option<Self>, sqlx::Error> {
        sqlx::query_as::<_, Self>(
            "UPDATE pending_git_confirmations
             SET status = 'pending', error = ?2, resolved_at = NULL, urgent=1,
                 notice_id=randomblob(16), notice='[Git Confirmation Failed] ' || action_kind ||
                 ' failed. The owner can review the error in the confirmation tray. Do NOT retry automatically.'
             WHERE id = ?1 AND status='executing'
             RETURNING id, project_id, captain_workspace_id, captain_session_id,
                       issue_id, workspace_id, repo_id, action_kind, request_payload_json,
                       summary_json, expected_head_sha, status, error, created_at, resolved_at",
        )
        .bind(id)
        .bind(error)
        .fetch_optional(pool)
        .await
    }

    /// On server startup, any row left in `executing` because the process died
    /// mid-confirm returns to `pending` with a recovery note so the owner can
    /// inspect git status and retry or deny safely.
    pub async fn recover_interrupted_executing(pool: &SqlitePool) -> Result<u64, sqlx::Error> {
        let res = sqlx::query(
            "UPDATE pending_git_confirmations
             SET status = 'pending',
                 error = COALESCE(error, 'Quá trình thực thi trước đó bị ngắt khi khởi động lại máy chủ. Hãy kiểm tra lại diff trước khi xác nhận lại.')
             WHERE status = 'executing'",
        )
        .execute(pool)
        .await?;
        Ok(res.rows_affected())
    }
}

#[cfg(test)]
mod tests {
    use sqlx::sqlite::SqlitePoolOptions;

    use super::*;
    use crate::models::{
        issue::Issue,
        project::Project,
        project_status::ProjectStatus,
        workspace::{CreateWorkspace, Workspace, WorkspaceKind},
    };

    async fn pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        pool
    }

    async fn create_fixture(pool: &SqlitePool) -> (Uuid, Uuid, Uuid) {
        let project_id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO projects (id, name, color, sort_order) VALUES (?1, 'Test', '#000000', 0)",
        )
        .bind(project_id)
        .execute(pool)
        .await
        .unwrap();

        let status_id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO project_statuses (id, project_id, name, color, sort_order, hidden, is_terminal)
             VALUES (?1, ?2, 'In Review', '#ff0', 1, 0, 0)",
        )
        .bind(status_id)
        .bind(project_id)
        .execute(pool)
        .await
        .unwrap();

        let issue_id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO issues (id, project_id, issue_number, simple_id, status_id, title, sort_order)
             VALUES (?1, ?2, 1, 'TST-1', ?3, 'Card 1', 0)",
        )
        .bind(issue_id)
        .bind(project_id)
        .bind(status_id)
        .execute(pool)
        .await
        .unwrap();

        let _ = (
            std::marker::PhantomData::<Issue>,
            std::marker::PhantomData::<Project>,
            std::marker::PhantomData::<ProjectStatus>,
        );

        let captain_ws = Workspace::create(
            pool,
            &CreateWorkspace {
                branch: "__captain__".to_string(),
                name: Some("Captain".to_string()),
                kind: Some(WorkspaceKind::Orchestrator),
            },
            Uuid::new_v4(),
        )
        .await
        .unwrap();
        Workspace::set_captain_project_id(pool, captain_ws.id, project_id)
            .await
            .unwrap();

        (project_id, captain_ws.id, issue_id)
    }

    #[tokio::test]
    async fn upsert_reuses_same_sha_and_supersedes_on_new_sha() {
        let pool = pool().await;
        let (project_id, captain_ws_id, issue_id) = create_fixture(&pool).await;

        let base_input = CreatePendingGitConfirmationInput {
            project_id: Some(project_id),
            captain_workspace_id: captain_ws_id,
            captain_session_id: None,
            issue_id: Some(issue_id),
            workspace_id: None,
            repo_id: None,
            action_kind: PendingGitActionKind::MergeWorkspace,
            request_payload_json: "{\"kind\":\"merge_workspace\"}".to_string(),
            summary_json: "{\"action\":\"merge\"}".to_string(),
            expected_head_sha: Some("sha_1".to_string()),
        };

        let (first, reused_first) =
            PendingGitConfirmation::upsert_pending(&pool, base_input.clone())
                .await
                .unwrap();
        assert!(!reused_first);
        assert_eq!(first.status, PendingGitConfirmationStatus::Pending);

        // Exact retry reuses existing pending row.
        let (retry, reused_retry) =
            PendingGitConfirmation::upsert_pending(&pool, base_input.clone())
                .await
                .unwrap();
        assert!(reused_retry);
        assert_eq!(retry.id, first.id);

        // New commit changes HEAD SHA -> old row becomes Superseded, new row created.
        let mut updated = base_input;
        updated.expected_head_sha = Some("sha_2".to_string());
        let (second, reused_second) = PendingGitConfirmation::upsert_pending(&pool, updated)
            .await
            .unwrap();
        assert!(!reused_second);
        assert_ne!(second.id, first.id);

        let reloaded_first = PendingGitConfirmation::find_by_id(&pool, first.id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            reloaded_first.status,
            PendingGitConfirmationStatus::Superseded
        );
    }

    #[tokio::test]
    async fn claim_requeue_and_startup_recovery_preserve_safety() {
        let pool = pool().await;
        let (project_id, captain_ws_id, issue_id) = create_fixture(&pool).await;

        let (row, _) = PendingGitConfirmation::upsert_pending(
            &pool,
            CreatePendingGitConfirmationInput {
                project_id: Some(project_id),
                captain_workspace_id: captain_ws_id,
                captain_session_id: None,
                issue_id: Some(issue_id),
                workspace_id: None,
                repo_id: None,
                action_kind: PendingGitActionKind::ShipIssue,
                request_payload_json: "{}".to_string(),
                summary_json: "{}".to_string(),
                expected_head_sha: Some("sha_abc".to_string()),
            },
        )
        .await
        .unwrap();

        // First claim wins, second claim fails (double-click guard).
        assert!(
            PendingGitConfirmation::claim_executing(&pool, row.id)
                .await
                .unwrap()
        );
        assert!(
            !PendingGitConfirmation::claim_executing(&pool, row.id)
                .await
                .unwrap()
        );

        // Startup recovery moves interrupted `executing` rows back to `pending`.
        assert_eq!(
            PendingGitConfirmation::recover_interrupted_executing(&pool)
                .await
                .unwrap(),
            1
        );
        let recovered = PendingGitConfirmation::find_by_id(&pool, row.id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(recovered.status, PendingGitConfirmationStatus::Pending);
        assert!(recovered.error.is_some());

        // Re-claim and fail with error -> returns to Pending with error.
        assert!(
            PendingGitConfirmation::claim_executing(&pool, row.id)
                .await
                .unwrap()
        );
        let failed = PendingGitConfirmation::requeue_pending_with_error(
            &pool,
            row.id,
            "Merge conflict in src/main.rs",
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(failed.status, PendingGitConfirmationStatus::Pending);
        assert_eq!(
            failed.error.as_deref(),
            Some("Merge conflict in src/main.rs")
        );

        let list = PendingGitConfirmation::list_pending_for_captain(
            &pool,
            captain_ws_id,
            Some(project_id),
        )
        .await
        .unwrap();
        assert_eq!(list.len(), 1);
    }
}
