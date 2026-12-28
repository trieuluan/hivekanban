use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Utc};
use executors::{
    actions::{ExecutorAction, ExecutorActionType},
    profile::{ExecutorConfig, ExecutorProfileId},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, SqlitePool, Type};
use thiserror::Error;
use ts_rs::TS;
use uuid::Uuid;

use super::{
    execution_process_repo_state::{CreateExecutionProcessRepoState, ExecutionProcessRepoState},
    repo::Repo,
    session::Session,
    workspace::Workspace,
    workspace_repo::WorkspaceRepo,
};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RepoRunningActivity {
    pub has_running_card_workspace: bool,
    pub has_running_orchestrator: bool,
}

impl RepoRunningActivity {
    pub fn is_busy(&self) -> bool {
        self.has_running_card_workspace || self.has_running_orchestrator
    }
}

#[derive(Debug, Error)]
pub enum ExecutionProcessError {
    #[error(transparent)]
    Database(#[from] sqlx::Error),
    #[error("Execution process not found")]
    ExecutionProcessNotFound,
    #[error("Failed to create execution process: {0}")]
    CreateFailed(String),
    #[error("Failed to update execution process: {0}")]
    UpdateFailed(String),
    #[error("Invalid executor action format")]
    InvalidExecutorAction,
    #[error("Validation error: {0}")]
    ValidationError(String),
    /// A coding-agent execution is already running for this session. Raised by
    /// [`ExecutionProcess::create`] when the unique partial index
    /// `execution_processes_one_running_codingagent_per_session` rejects a
    /// second live running coding-agent INSERT — the hard guarantee against the
    /// check-then-act race in dispatch/follow-up.
    #[error("a coding-agent execution is already running for session {session_id}")]
    AlreadyRunningCodingAgent { session_id: Uuid },
}

#[derive(Debug, Clone, Type, Serialize, Deserialize, PartialEq, TS)]
#[sqlx(type_name = "execution_process_status", rename_all = "lowercase")]
#[serde(rename_all = "lowercase")]
#[ts(use_ts_enum)]
pub enum ExecutionProcessStatus {
    Running,
    Completed,
    Failed,
    Killed,
}

#[derive(Debug, Clone, Type, Serialize, Deserialize, PartialEq, TS)]
#[sqlx(type_name = "execution_process_run_reason", rename_all = "lowercase")]
#[serde(rename_all = "lowercase")]
pub enum ExecutionProcessRunReason {
    SetupScript,
    CleanupScript,
    ArchiveScript,
    CodingAgent,
    DevServer,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize, TS)]
pub struct ExecutionProcess {
    pub id: Uuid,
    pub session_id: Uuid,
    pub run_reason: ExecutionProcessRunReason,
    #[ts(type = "ExecutorAction")]
    pub executor_action: sqlx::types::Json<ExecutorActionField>,
    pub status: ExecutionProcessStatus,
    pub exit_code: Option<i64>,
    /// dropped: true if this process is excluded from the current
    /// history view (due to restore/trimming). Hidden from logs/timeline;
    /// still listed in the Processes tab.
    pub dropped: bool,
    pub started_at: DateTime<Utc>,
    pub completed_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, TS)]
pub struct CreateExecutionProcess {
    pub session_id: Uuid,
    pub executor_action: ExecutorAction,
    pub run_reason: ExecutionProcessRunReason,
}

#[derive(Debug)]
pub struct ExecutionContext {
    pub execution_process: ExecutionProcess,
    pub session: Session,
    pub workspace: Workspace,
    pub repos: Vec<Repo>,
}

/// Summary info about the latest execution process for a workspace
#[derive(Debug, Clone, FromRow)]
pub struct LatestProcessInfo {
    pub workspace_id: Uuid,
    pub execution_process_id: Uuid,
    pub session_id: Uuid,
    pub status: ExecutionProcessStatus,
    pub started_at: DateTime<Utc>,
    pub completed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ExecutorActionField {
    ExecutorAction(ExecutorAction),
    Other(Value),
}

#[derive(Debug, Clone)]
pub struct MissingBeforeContext {
    pub id: Uuid,
    pub session_id: Uuid,
    pub workspace_id: Uuid,
    pub repo_id: Uuid,
    pub prev_after_head_commit: Option<String>,
    pub target_branch: String,
    pub repo_path: Option<String>,
}

impl ExecutionProcess {
    /// Find execution process by ID
    pub async fn find_by_id(pool: &SqlitePool, id: Uuid) -> Result<Option<Self>, sqlx::Error> {
        sqlx::query_as!(
            ExecutionProcess,
            r#"SELECT
                    ep.id as "id!: Uuid",
                    ep.session_id as "session_id!: Uuid",
                    ep.run_reason as "run_reason!: ExecutionProcessRunReason",
                    ep.executor_action as "executor_action!: sqlx::types::Json<ExecutorActionField>",
                    ep.status as "status!: ExecutionProcessStatus",
                    ep.exit_code,
                    ep.dropped as "dropped!: bool",
                    ep.started_at as "started_at!: DateTime<Utc>",
                    ep.completed_at as "completed_at?: DateTime<Utc>",
                    ep.created_at as "created_at!: DateTime<Utc>",
                    ep.updated_at as "updated_at!: DateTime<Utc>"
               FROM execution_processes ep WHERE ep.id = ?"#,
            id
        )
        .fetch_optional(pool)
        .await
    }

    /// Context for backfilling before_head_commit for legacy rows
    /// List processes that have after_head_commit set but missing before_head_commit, with join context
    pub async fn list_missing_before_context(
        pool: &SqlitePool,
    ) -> Result<Vec<MissingBeforeContext>, sqlx::Error> {
        let rows = sqlx::query!(
            r#"SELECT
                ep.id                         as "id!: Uuid",
                ep.session_id                 as "session_id!: Uuid",
                s.workspace_id                as "workspace_id!: Uuid",
                eprs.repo_id                  as "repo_id!: Uuid",
                eprs.after_head_commit        as after_head_commit,
                prev.after_head_commit        as prev_after_head_commit,
                wr.target_branch              as "target_branch!",
                r.path                        as repo_path
            FROM execution_processes ep
            JOIN sessions s ON s.id = ep.session_id
            JOIN execution_process_repo_states eprs ON eprs.execution_process_id = ep.id
            JOIN repos r ON r.id = eprs.repo_id
            JOIN workspaces w ON w.id = s.workspace_id
            JOIN workspace_repos wr ON wr.workspace_id = w.id AND wr.repo_id = eprs.repo_id
            LEFT JOIN execution_process_repo_states prev
              ON prev.execution_process_id = (
                   SELECT id FROM execution_processes
                     WHERE session_id = ep.session_id
                       AND created_at < ep.created_at
                     ORDER BY created_at DESC
                     LIMIT 1
               )
              AND prev.repo_id = eprs.repo_id
            WHERE eprs.before_head_commit IS NULL
              AND eprs.after_head_commit IS NOT NULL"#
        )
        .fetch_all(pool)
        .await?;

        let result = rows
            .into_iter()
            .map(|r| MissingBeforeContext {
                id: r.id,
                session_id: r.session_id,
                workspace_id: r.workspace_id,
                repo_id: r.repo_id,
                prev_after_head_commit: r.prev_after_head_commit,
                target_branch: r.target_branch,
                repo_path: Some(r.repo_path),
            })
            .collect();
        Ok(result)
    }

    /// Find execution process by rowid
    pub async fn find_by_rowid(pool: &SqlitePool, rowid: i64) -> Result<Option<Self>, sqlx::Error> {
        sqlx::query_as!(
            ExecutionProcess,
            r#"SELECT
                    ep.id as "id!: Uuid",
                    ep.session_id as "session_id!: Uuid",
                    ep.run_reason as "run_reason!: ExecutionProcessRunReason",
                    ep.executor_action as "executor_action!: sqlx::types::Json<ExecutorActionField>",
                    ep.status as "status!: ExecutionProcessStatus",
                    ep.exit_code,
                    ep.dropped as "dropped!: bool",
                    ep.started_at as "started_at!: DateTime<Utc>",
                    ep.completed_at as "completed_at?: DateTime<Utc>",
                    ep.created_at as "created_at!: DateTime<Utc>",
                    ep.updated_at as "updated_at!: DateTime<Utc>"
               FROM execution_processes ep WHERE ep.rowid = ?"#,
            rowid
        )
        .fetch_optional(pool)
        .await
    }

    /// Find all execution processes for a session (optionally include soft-deleted)
    pub async fn find_by_session_id(
        pool: &SqlitePool,
        session_id: Uuid,
        show_soft_deleted: bool,
    ) -> Result<Vec<Self>, sqlx::Error> {
        sqlx::query_as!(
            ExecutionProcess,
            r#"SELECT
                      ep.id              as "id!: Uuid",
                      ep.session_id      as "session_id!: Uuid",
                      ep.run_reason      as "run_reason!: ExecutionProcessRunReason",
                      ep.executor_action as "executor_action!: sqlx::types::Json<ExecutorActionField>",
                      ep.status          as "status!: ExecutionProcessStatus",
                      ep.exit_code,
                      ep.dropped as "dropped!: bool",
                      ep.started_at      as "started_at!: DateTime<Utc>",
                      ep.completed_at    as "completed_at?: DateTime<Utc>",
                      ep.created_at      as "created_at!: DateTime<Utc>",
                      ep.updated_at      as "updated_at!: DateTime<Utc>"
               FROM execution_processes ep
               WHERE ep.session_id = ?
                 AND (? OR ep.dropped = FALSE)
               ORDER BY ep.created_at ASC"#,
            session_id,
            show_soft_deleted
        )
        .fetch_all(pool)
        .await
    }

    /// Find running execution processes
    pub async fn find_running(pool: &SqlitePool) -> Result<Vec<Self>, sqlx::Error> {
        sqlx::query_as!(
            ExecutionProcess,
            r#"SELECT
                    ep.id as "id!: Uuid",
                    ep.session_id as "session_id!: Uuid",
                    ep.run_reason as "run_reason!: ExecutionProcessRunReason",
                    ep.executor_action as "executor_action!: sqlx::types::Json<ExecutorActionField>",
                    ep.status as "status!: ExecutionProcessStatus",
                    ep.exit_code,
                    ep.dropped as "dropped!: bool",
                    ep.started_at as "started_at!: DateTime<Utc>",
                    ep.completed_at as "completed_at?: DateTime<Utc>",
                    ep.created_at as "created_at!: DateTime<Utc>",
                    ep.updated_at as "updated_at!: DateTime<Utc>"
               FROM execution_processes ep WHERE ep.status = 'running' ORDER BY ep.created_at ASC"#,
        )
        .fetch_all(pool)
        .await
    }

    /// Check if there's a running coding agent process for a session
    pub async fn has_running_coding_agent_for_session(
        pool: &SqlitePool,
        session_id: Uuid,
    ) -> Result<bool, sqlx::Error> {
        let count: i64 = sqlx::query_scalar(
            r#"SELECT COUNT(*) as "count!: i64"
               FROM execution_processes ep
               WHERE ep.session_id = $1
                 AND ep.status = 'running'
                 AND ep.run_reason = 'codingagent'
                 AND ep.dropped = FALSE"#,
        )
        .bind(session_id)
        .fetch_one(pool)
        .await?;
        Ok(count > 0)
    }

    /// Find the latest running coding-agent execution process for a session.
    ///
    /// Used to route a headed follow-up into an already-live interactive session
    /// (the caller still confirms the action is interactive and its tmux session
    /// is alive) instead of spawning a second `--resume` agent.
    pub async fn find_latest_running_coding_agent_for_session(
        pool: &SqlitePool,
        session_id: Uuid,
    ) -> Result<Option<Self>, sqlx::Error> {
        sqlx::query_as!(
            ExecutionProcess,
            r#"SELECT
                    ep.id as "id!: Uuid",
                    ep.session_id as "session_id!: Uuid",
                    ep.run_reason as "run_reason!: ExecutionProcessRunReason",
                    ep.executor_action as "executor_action!: sqlx::types::Json<ExecutorActionField>",
                    ep.status as "status!: ExecutionProcessStatus",
                    ep.exit_code,
                    ep.dropped as "dropped!: bool",
                    ep.started_at as "started_at!: DateTime<Utc>",
                    ep.completed_at as "completed_at?: DateTime<Utc>",
                    ep.created_at as "created_at!: DateTime<Utc>",
                    ep.updated_at as "updated_at!: DateTime<Utc>"
               FROM execution_processes ep
               WHERE ep.session_id = $1
                 AND ep.status = 'running'
                 AND ep.run_reason = 'codingagent'
                 AND ep.dropped = FALSE
               ORDER BY ep.created_at DESC LIMIT 1"#,
            session_id
        )
        .fetch_optional(pool)
        .await
    }

    /// Find the latest running coding-agent execution process for a workspace
    /// (across all of its sessions).
    ///
    /// Used by the orchestrator singleton to confirm — via the returned
    /// process's tmux session — whether a headed session is genuinely live
    /// before reusing it, rather than trusting the DB `running` status alone
    /// (which lags behind a tmux session that ended out-of-band).
    pub async fn find_latest_running_coding_agent_for_workspace(
        pool: &SqlitePool,
        workspace_id: Uuid,
    ) -> Result<Option<Self>, sqlx::Error> {
        sqlx::query_as!(
            ExecutionProcess,
            r#"SELECT
                    ep.id as "id!: Uuid",
                    ep.session_id as "session_id!: Uuid",
                    ep.run_reason as "run_reason!: ExecutionProcessRunReason",
                    ep.executor_action as "executor_action!: sqlx::types::Json<ExecutorActionField>",
                    ep.status as "status!: ExecutionProcessStatus",
                    ep.exit_code,
                    ep.dropped as "dropped!: bool",
                    ep.started_at as "started_at!: DateTime<Utc>",
                    ep.completed_at as "completed_at?: DateTime<Utc>",
                    ep.created_at as "created_at!: DateTime<Utc>",
                    ep.updated_at as "updated_at!: DateTime<Utc>"
               FROM execution_processes ep
               JOIN sessions s ON ep.session_id = s.id
               WHERE s.workspace_id = $1
                 AND ep.status = 'running'
                 AND ep.run_reason = 'codingagent'
                 AND ep.dropped = FALSE
               ORDER BY ep.created_at DESC LIMIT 1"#,
            workspace_id
        )
        .fetch_optional(pool)
        .await
    }

    /// Check if there are running processes (excluding dev servers) for a workspace (across all sessions)
    pub async fn has_running_non_dev_server_processes_for_workspace(
        pool: &SqlitePool,
        workspace_id: Uuid,
    ) -> Result<bool, sqlx::Error> {
        let count: i64 = sqlx::query_scalar!(
            r#"SELECT COUNT(*) as "count!: i64"
               FROM execution_processes ep
               JOIN sessions s ON ep.session_id = s.id
               WHERE s.workspace_id = $1
                 AND ep.status = 'running'
                 AND ep.run_reason != 'devserver'"#,
            workspace_id
        )
        .fetch_one(pool)
        .await?;
        Ok(count > 0)
    }

    /// Runtime variant of `has_running_non_dev_server_processes_for_workspace`
    /// that ignores logically-dropped (`dropped = TRUE`) rows.
    pub async fn has_active_non_dev_server_processes_for_workspace(
        pool: &SqlitePool,
        workspace_id: Uuid,
    ) -> Result<bool, sqlx::Error> {
        let count: i64 = sqlx::query_scalar(
            r#"SELECT COUNT(*)
               FROM execution_processes ep
               JOIN sessions s ON ep.session_id = s.id
               WHERE s.workspace_id = ?
                 AND ep.status = 'running'
                 AND ep.run_reason != 'devserver'
                 AND ep.dropped = FALSE"#,
        )
        .bind(workspace_id)
        .fetch_one(pool)
        .await?;
        Ok(count > 0)
    }

    /// Inspect whether any other card workspace or Captain orchestrator linked
    /// to `repo_id` currently has an active (non-devserver, non-dropped) execution.
    pub async fn repo_running_activity(
        pool: &SqlitePool,
        repo_id: Uuid,
        exclude_workspace_id: Option<Uuid>,
    ) -> Result<RepoRunningActivity, sqlx::Error> {
        let card_count: i64 = sqlx::query_scalar(
            r#"SELECT COUNT(*)
               FROM execution_processes ep
               JOIN sessions s ON ep.session_id = s.id
               JOIN workspaces w ON s.workspace_id = w.id
               JOIN workspace_repos wr ON wr.workspace_id = w.id
               WHERE wr.repo_id = ?
                 AND (? IS NULL OR w.id != ?)
                 AND (w.kind IS NULL OR w.kind != 'orchestrator')
                 AND ep.status = 'running'
                 AND ep.run_reason != 'devserver'
                 AND ep.dropped = FALSE"#,
        )
        .bind(repo_id)
        .bind(exclude_workspace_id)
        .bind(exclude_workspace_id)
        .fetch_one(pool)
        .await?;

        let orch_count: i64 = sqlx::query_scalar(
            r#"SELECT COUNT(*)
               FROM execution_processes ep
               JOIN sessions s ON ep.session_id = s.id
               JOIN workspaces w ON s.workspace_id = w.id
               WHERE w.kind = 'orchestrator'
                 AND (? IS NULL OR w.id != ?)
                 AND ep.status = 'running'
                 AND ep.run_reason != 'devserver'
                 AND ep.dropped = FALSE
                 AND (
                     w.captain_project_id IS NULL
                     OR EXISTS (
                         SELECT 1 FROM project_repos pr
                         WHERE pr.project_id = w.captain_project_id
                           AND pr.repo_id = ?
                     )
                 )"#,
        )
        .bind(exclude_workspace_id)
        .bind(exclude_workspace_id)
        .bind(repo_id)
        .fetch_one(pool)
        .await?;

        Ok(RepoRunningActivity {
            has_running_card_workspace: card_count > 0,
            has_running_orchestrator: orch_count > 0,
        })
    }

    /// Find running dev servers for a specific workspace (across all sessions)
    pub async fn find_running_dev_servers_by_workspace(
        pool: &SqlitePool,
        workspace_id: Uuid,
    ) -> Result<Vec<Self>, sqlx::Error> {
        sqlx::query_as!(
            ExecutionProcess,
            r#"
        SELECT
            ep.id as "id!: Uuid",
            ep.session_id as "session_id!: Uuid",
            ep.run_reason as "run_reason!: ExecutionProcessRunReason",
            ep.executor_action as "executor_action!: sqlx::types::Json<ExecutorActionField>",
            ep.status as "status!: ExecutionProcessStatus",
            ep.exit_code,
            ep.dropped as "dropped!: bool",
            ep.started_at as "started_at!: DateTime<Utc>",
            ep.completed_at as "completed_at?: DateTime<Utc>",
            ep.created_at as "created_at!: DateTime<Utc>",
            ep.updated_at as "updated_at!: DateTime<Utc>"
        FROM execution_processes ep
        JOIN sessions s ON ep.session_id = s.id
        WHERE s.workspace_id = ?
          AND ep.status = 'running'
          AND ep.run_reason = 'devserver'
        ORDER BY ep.created_at DESC
        "#,
            workspace_id
        )
        .fetch_all(pool)
        .await
    }

    /// Find latest execution process by session and run reason
    /// Find latest execution process by workspace and run reason (across all sessions)
    pub async fn find_latest_by_workspace_and_run_reason(
        pool: &SqlitePool,
        workspace_id: Uuid,
        run_reason: &ExecutionProcessRunReason,
    ) -> Result<Option<Self>, sqlx::Error> {
        sqlx::query_as!(
            ExecutionProcess,
            r#"SELECT
                    ep.id as "id!: Uuid",
                    ep.session_id as "session_id!: Uuid",
                    ep.run_reason as "run_reason!: ExecutionProcessRunReason",
                    ep.executor_action as "executor_action!: sqlx::types::Json<ExecutorActionField>",
                    ep.status as "status!: ExecutionProcessStatus",
                    ep.exit_code,
                    ep.dropped as "dropped!: bool",
                    ep.started_at as "started_at!: DateTime<Utc>",
                    ep.completed_at as "completed_at?: DateTime<Utc>",
                    ep.created_at as "created_at!: DateTime<Utc>",
                    ep.updated_at as "updated_at!: DateTime<Utc>"
               FROM execution_processes ep
               JOIN sessions s ON ep.session_id = s.id
               WHERE s.workspace_id = ? AND ep.run_reason = ? AND ep.dropped = FALSE
               ORDER BY ep.created_at DESC LIMIT 1"#,
            workspace_id,
            run_reason
        )
        .fetch_optional(pool)
        .await
    }

    /// Create a new execution process
    ///
    /// Note: We intentionally avoid using a transaction here. SQLite update
    /// hooks fire during transactions (before commit), and the hook spawns an
    /// async task that queries `find_by_rowid` on a different connection.
    /// If we used a transaction, that query would not see the uncommitted row,
    /// causing the WebSocket event to be lost.
    /// Find the next execution process in the same session after a certain time.
    pub async fn find_next_execution_in_session(
        pool: &SqlitePool,
        session_id: Uuid,
        after_created_at: DateTime<Utc>,
    ) -> Result<Option<Self>, sqlx::Error> {
        sqlx::query_as::<_, ExecutionProcess>(
            r#"SELECT
                    ep.id,
                    ep.session_id,
                    ep.run_reason,
                    ep.executor_action,
                    ep.status,
                    ep.exit_code,
                    ep.dropped,
                    ep.started_at,
                    ep.completed_at,
                    ep.created_at,
                    ep.updated_at
               FROM execution_processes ep
               WHERE ep.session_id = ? AND ep.created_at > ? AND ep.dropped = FALSE
               ORDER BY ep.created_at ASC LIMIT 1"#,
        )
        .bind(session_id)
        .bind(after_created_at)
        .fetch_optional(pool)
        .await
    }

    pub async fn create(
        pool: &SqlitePool,
        data: &CreateExecutionProcess,
        process_id: Uuid,
        repo_states: &[CreateExecutionProcessRepoState],
    ) -> Result<Self, ExecutionProcessError> {
        let now = Utc::now();
        let executor_action_json = sqlx::types::Json(&data.executor_action);
        let mut tx = pool.begin().await?;

        let insert_result = sqlx::query!(
            r#"INSERT INTO execution_processes (
                    id, session_id, run_reason, executor_action,
                    status, exit_code, started_at, completed_at, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"#,
            process_id,
            data.session_id,
            data.run_reason,
            executor_action_json,
            ExecutionProcessStatus::Running,
            None::<i64>,
            now,
            None::<DateTime<Utc>>,
            now,
            now
        )
        .execute(&mut *tx)
        .await;

        // The unique partial index
        // `execution_processes_one_running_codingagent_per_session` is the hard
        // atomic gate against two concurrent coding-agent launches on the same
        // session. Translate its UNIQUE violation into a typed error so callers
        // can surface a 409 instead of a generic 500.
        if let Err(sqlx::Error::Database(ref db_err)) = insert_result
            && db_err.is_unique_violation()
            && data.run_reason == ExecutionProcessRunReason::CodingAgent
        {
            return Err(ExecutionProcessError::AlreadyRunningCodingAgent {
                session_id: data.session_id,
            });
        }

        insert_result?;

        if data.run_reason == ExecutionProcessRunReason::CodingAgent
            && data.executor_action.discuss_plan.is_none()
            && matches!(
                data.executor_action.typ(),
                ExecutorActionType::CodingAgentInitialRequest(_)
                    | ExecutorActionType::CodingAgentFollowUpRequest(_)
            )
            && let Some(config) = data.executor_action.executor_config()
        {
            bind_plan_launch(
                &mut tx,
                data.session_id,
                process_id,
                config.permission_policy == Some(executors::model_selector::PermissionPolicy::Plan),
            )
            .await?;
        }
        ExecutionProcessRepoState::create_many(&mut tx, process_id, repo_states).await?;
        tx.commit().await?;

        Self::find_by_id(pool, process_id)
            .await?
            .ok_or(ExecutionProcessError::ExecutionProcessNotFound)
    }

    pub async fn was_stopped(pool: &SqlitePool, id: Uuid) -> bool {
        if let Ok(exp_process) = Self::find_by_id(pool, id).await
            && exp_process.is_some_and(|ep| {
                ep.status == ExecutionProcessStatus::Killed
                    || ep.status == ExecutionProcessStatus::Completed
            })
        {
            return true;
        }
        false
    }

    /// Update execution process status and completion info
    pub async fn update_completion(
        pool: &SqlitePool,
        id: Uuid,
        status: ExecutionProcessStatus,
        exit_code: Option<i64>,
    ) -> Result<(), sqlx::Error> {
        let completed_at = if matches!(status, ExecutionProcessStatus::Running) {
            None
        } else {
            Some(Utc::now())
        };

        sqlx::query!(
            r#"UPDATE execution_processes
               SET status = $1, exit_code = $2, completed_at = $3
               WHERE id = $4"#,
            status,
            exit_code,
            completed_at,
            id
        )
        .execute(pool)
        .await?;

        Ok(())
    }

    pub fn executor_action(&self) -> Result<&ExecutorAction, anyhow::Error> {
        match &self.executor_action.0 {
            ExecutorActionField::ExecutorAction(action) => Ok(action),
            ExecutorActionField::Other(_) => Err(anyhow::anyhow!(
                "Executor action is not a valid ExecutorAction JSON object"
            )),
        }
    }

    /// Soft-drop processes at and after the specified boundary (inclusive)
    pub async fn drop_at_and_after(
        pool: &SqlitePool,
        session_id: Uuid,
        boundary_process_id: Uuid,
    ) -> Result<i64, sqlx::Error> {
        let result = sqlx::query!(
            r#"UPDATE execution_processes
               SET dropped = TRUE
             WHERE session_id = $1
               AND created_at >= (SELECT created_at FROM execution_processes WHERE id = $2)
               AND dropped = FALSE"#,
            session_id,
            boundary_process_id
        )
        .execute(pool)
        .await?;
        Ok(result.rows_affected() as i64)
    }

    /// Find the previous process's after_head_commit before the given boundary process
    /// for a specific repository
    pub async fn find_prev_after_head_commit(
        pool: &SqlitePool,
        session_id: Uuid,
        boundary_process_id: Uuid,
        repo_id: Uuid,
    ) -> Result<Option<String>, sqlx::Error> {
        let result = sqlx::query_scalar!(
            r#"SELECT eprs.after_head_commit
               FROM execution_process_repo_states eprs
               JOIN execution_processes ep ON ep.id = eprs.execution_process_id
              WHERE ep.session_id = $1
                AND eprs.repo_id = $2
                AND ep.created_at < (SELECT created_at FROM execution_processes WHERE id = $3)
              ORDER BY ep.created_at DESC
              LIMIT 1"#,
            session_id,
            repo_id,
            boundary_process_id
        )
        .fetch_optional(pool)
        .await?;
        Ok(result.flatten())
    }

    /// Get both the parent Workspace and Session for this execution process
    pub async fn parent_workspace_and_session(
        &self,
        pool: &SqlitePool,
    ) -> Result<Option<(Workspace, Session)>, sqlx::Error> {
        let session = match Session::find_by_id(pool, self.session_id).await? {
            Some(s) => s,
            None => return Ok(None),
        };
        let workspace = match Workspace::find_by_id(pool, session.workspace_id).await? {
            Some(w) => w,
            None => return Ok(None),
        };
        Ok(Some((workspace, session)))
    }

    /// Load execution context with related session, workspace, task, project, and repos
    pub async fn load_context(
        pool: &SqlitePool,
        exec_id: Uuid,
    ) -> Result<ExecutionContext, sqlx::Error> {
        let execution_process = Self::find_by_id(pool, exec_id)
            .await?
            .ok_or(sqlx::Error::RowNotFound)?;

        let session = Session::find_by_id(pool, execution_process.session_id)
            .await?
            .ok_or(sqlx::Error::RowNotFound)?;

        let workspace = Workspace::find_by_id(pool, session.workspace_id)
            .await?
            .ok_or(sqlx::Error::RowNotFound)?;

        let repos = WorkspaceRepo::find_repos_for_workspace(pool, workspace.id).await?;

        Ok(ExecutionContext {
            execution_process,
            session,
            workspace,
            repos,
        })
    }

    /// Fetch the latest CodingAgent executor profile for a session.
    /// Returns None if no CodingAgent execution process exists for this session.
    pub async fn latest_executor_profile_for_session(
        pool: &SqlitePool,
        session_id: Uuid,
    ) -> Result<Option<ExecutorProfileId>, ExecutionProcessError> {
        Ok(Self::latest_config(pool, session_id)
            .await?
            .map(|c| c.profile_id()))
    }
    pub async fn latest_config(
        pool: &SqlitePool,
        session_id: Uuid,
    ) -> Result<Option<ExecutorConfig>, ExecutionProcessError> {
        // Find the latest CodingAgent execution process for this session
        let latest_execution_process = sqlx::query_as!(
            ExecutionProcess,
            r#"SELECT
                    ep.id as "id!: Uuid",
                    ep.session_id as "session_id!: Uuid",
                    ep.run_reason as "run_reason!: ExecutionProcessRunReason",
                    ep.executor_action as "executor_action!: sqlx::types::Json<ExecutorActionField>",
                    ep.status as "status!: ExecutionProcessStatus",
                    ep.exit_code,
                    ep.dropped as "dropped!: bool",
                    ep.started_at as "started_at!: DateTime<Utc>",
                    ep.completed_at as "completed_at?: DateTime<Utc>",
                    ep.created_at as "created_at!: DateTime<Utc>",
                    ep.updated_at as "updated_at!: DateTime<Utc>"
               FROM execution_processes ep
               WHERE ep.session_id = ? AND ep.run_reason = ? AND ep.dropped = FALSE
               ORDER BY ep.created_at DESC LIMIT 1"#,
            session_id,
            ExecutionProcessRunReason::CodingAgent
        )
        .fetch_optional(pool)
        .await?;

        let Some(latest_execution_process) = latest_execution_process else {
            return Ok(None);
        };

        let action = latest_execution_process
            .executor_action()
            .map_err(|e| ExecutionProcessError::ValidationError(e.to_string()))?;

        match &action.typ {
            ExecutorActionType::CodingAgentInitialRequest(request) => {
                Ok(Some(request.executor_config.clone()))
            }
            ExecutorActionType::CodingAgentFollowUpRequest(request) => {
                Ok(Some(request.executor_config.clone()))
            }
            ExecutorActionType::ReviewRequest(request) => Ok(Some(request.executor_config.clone())),
            _ => Err(ExecutionProcessError::ValidationError(
                "Couldn't find profile from initial request".to_string(),
            )),
        }
    }

    /// Fetch latest execution process info for all workspaces with the given archived status.
    /// Returns a map of workspace_id -> LatestProcessInfo for the most recent
    /// non-dropped execution process (excluding dev servers).
    pub async fn find_latest_for_workspaces(
        pool: &SqlitePool,
        archived: bool,
    ) -> Result<HashMap<Uuid, LatestProcessInfo>, sqlx::Error> {
        let rows: Vec<LatestProcessInfo> = sqlx::query_as!(
            LatestProcessInfo,
            r#"
            SELECT
                workspace_id as "workspace_id!: Uuid",
                execution_process_id as "execution_process_id!: Uuid",
                session_id as "session_id!: Uuid",
                status as "status!: ExecutionProcessStatus",
                started_at as "started_at!: DateTime<Utc>",
                completed_at as "completed_at?: DateTime<Utc>"
            FROM (
                SELECT
                    s.workspace_id,
                    ep.id as execution_process_id,
                    ep.session_id,
                    ep.status,
                    ep.started_at,
                    ep.completed_at,
                    ROW_NUMBER() OVER (
                        PARTITION BY s.workspace_id
                        ORDER BY ep.created_at DESC
                    ) as rn
                FROM execution_processes ep
                JOIN sessions s ON ep.session_id = s.id
                JOIN workspaces w ON s.workspace_id = w.id
                WHERE w.archived = $1
                  AND ep.run_reason IN ('codingagent', 'setupscript', 'cleanupscript')
                  AND ep.dropped = FALSE
            )
            WHERE rn = 1
            "#,
            archived
        )
        .fetch_all(pool)
        .await?;

        let result = rows
            .into_iter()
            .map(|info| (info.workspace_id, info))
            .collect();

        Ok(result)
    }

    /// Find all workspaces with running dev servers, filtered by archived status.
    /// Returns a set of workspace IDs that have at least one running dev server.
    pub async fn find_workspaces_with_running_dev_servers(
        pool: &SqlitePool,
        archived: bool,
    ) -> Result<HashSet<Uuid>, sqlx::Error> {
        let rows: Vec<Uuid> = sqlx::query_scalar!(
            r#"
            SELECT DISTINCT s.workspace_id as "workspace_id!: Uuid"
            FROM execution_processes ep
            JOIN sessions s ON ep.session_id = s.id
            JOIN workspaces w ON s.workspace_id = w.id
            WHERE w.archived = $1
              AND ep.status = 'running'
              AND ep.run_reason = 'devserver'
            "#,
            archived
        )
        .fetch_all(pool)
        .await?;

        Ok(rows.into_iter().collect())
    }
}

// Bind a linked Crew's resolved mode before its process is visible. The insert
// already holds the SQLite writer lock, including across concurrent sessions.
async fn bind_plan_launch(
    conn: &mut sqlx::SqliteConnection,
    session: Uuid,
    process: Uuid,
    planning: bool,
) -> Result<(), ExecutionProcessError> {
    let links: Vec<(Uuid, Option<String>)> = sqlx::query_as(
        "SELECT i.id,json_extract(i.extension_metadata,'$.plan_workflow.status')
         FROM sessions s JOIN workspaces w ON w.id=s.workspace_id
         JOIN issue_workspaces l ON l.workspace_id=w.id JOIN issues i ON i.id=l.issue_id
         WHERE s.id=? AND w.kind IS NULL AND i.completed_at IS NULL",
    )
    .bind(session)
    .fetch_all(&mut *conn)
    .await?;
    if planning && links.len() > 1 {
        return Err(ExecutionProcessError::ValidationError(
            "Ambiguous Plan owner".into(),
        ));
    }
    for (issue, status) in links {
        match status.as_deref() {
            Some("captain_review" | "awaiting_approval") => {
                return Err(ExecutionProcessError::ValidationError(
                    "Plan review in progress".into(),
                ));
            }
            Some("planning") if !planning => {
                return Err(ExecutionProcessError::ValidationError(
                    "Plan required".into(),
                ));
            }
            Some("approved") if planning => {
                return Err(ExecutionProcessError::ValidationError(
                    "Reopen the approved plan before planning again".into(),
                ));
            }
            _ if !planning => continue,
            _ => {}
        }
        let busy: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM issue_workspaces l JOIN sessions s ON s.workspace_id=l.workspace_id
             JOIN execution_processes e ON e.session_id=s.id WHERE l.issue_id=? AND e.id<>?
             AND e.run_reason='codingagent' AND e.status='running' AND e.dropped=0)"
        ).bind(issue).bind(process).fetch_one(&mut *conn).await?;
        if busy {
            return Err(ExecutionProcessError::AlreadyRunningCodingAgent {
                session_id: session,
            });
        }
        sqlx::query(
            "UPDATE issues SET extension_metadata=json_set(coalesce(extension_metadata,'{}'),
             '$.plan_workflow.enabled',json('true'),'$.plan_workflow.status','planning',
             '$.plan_workflow.planner_execution',?),updated_at=datetime('now','subsec') WHERE id=?",
        )
        .bind(process.to_string())
        .bind(issue)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    /// In-memory DB with all migrations applied, so the
    /// `execution_processes_one_running_codingagent_per_session` partial unique
    /// index exists.
    async fn pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        pool
    }

    async fn seed_session(pool: &SqlitePool) -> Uuid {
        let ws_id = Uuid::new_v4();
        sqlx::query("INSERT INTO workspaces (id, branch, name) VALUES (?, 'b', 'ws')")
            .bind(ws_id)
            .execute(pool)
            .await
            .unwrap();
        let session_id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO sessions (id, workspace_id, created_at, updated_at) \
             VALUES (?, ?, datetime('now'), datetime('now'))",
        )
        .bind(session_id)
        .bind(ws_id)
        .execute(pool)
        .await
        .unwrap();
        session_id
    }

    async fn insert_running(
        pool: &SqlitePool,
        session_id: Uuid,
        run_reason: &str,
    ) -> sqlx::Result<()> {
        sqlx::query(
            "INSERT INTO execution_processes \
             (id, session_id, run_reason, executor_action, status, started_at, created_at, updated_at) \
             VALUES (?, ?, ?, '{}', 'running', datetime('now'), datetime('now'), datetime('now'))",
        )
        .bind(Uuid::new_v4())
        .bind(session_id)
        .bind(run_reason)
        .execute(pool)
        .await
        .map(|_| ())
    }

    #[tokio::test]
    async fn index_blocks_second_running_codingagent_for_same_session() {
        let pool = pool().await;
        let session = seed_session(&pool).await;

        insert_running(&pool, session, "codingagent")
            .await
            .expect("first running codingagent inserts");

        let err = insert_running(&pool, session, "codingagent")
            .await
            .expect_err("second running codingagent must be rejected");
        match err {
            sqlx::Error::Database(db) => assert!(
                db.is_unique_violation(),
                "expected UNIQUE violation, got: {}",
                db.message()
            ),
            other => panic!("expected database unique violation, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn index_allows_other_run_reasons_and_sessions() {
        let pool = pool().await;
        let session = seed_session(&pool).await;

        // A running codingagent and a running setupscript coexist (different
        // run_reason, same session).
        insert_running(&pool, session, "codingagent")
            .await
            .expect("codingagent inserts");
        insert_running(&pool, session, "setupscript")
            .await
            .expect("setupscript coexists");

        // A different session can host its own running codingagent.
        let other = seed_session(&pool).await;
        insert_running(&pool, other, "codingagent")
            .await
            .expect("different session is independent");
    }

    #[tokio::test]
    async fn index_ignores_dropped_rows() {
        let pool = pool().await;
        let session = seed_session(&pool).await;

        // A dropped (logically-removed) running codingagent must not block a new
        // live one — only non-dropped rows participate in the index.
        sqlx::query(
            "INSERT INTO execution_processes \
             (id, session_id, run_reason, executor_action, status, dropped, started_at, created_at, updated_at) \
             VALUES (?, ?, 'codingagent', '{}', 'running', 1, datetime('now'), datetime('now'), datetime('now'))",
        )
        .bind(Uuid::new_v4())
        .bind(session)
        .execute(&pool)
        .await
        .expect("dropped row inserts");

        insert_running(&pool, session, "codingagent")
            .await
            .expect("live codingagent is allowed despite the dropped row");
    }

    #[tokio::test]
    async fn create_maps_unique_violation_to_already_running() {
        let pool = pool().await;
        let session = seed_session(&pool).await;

        // Occupy the single running-codingagent slot for this session.
        insert_running(&pool, session, "codingagent")
            .await
            .expect("seed running codingagent");

        // The second codingagent ExecutionProcess::create must surface as
        // AlreadyRunningCodingAgent (not a raw sqlx error).
        let action = ExecutorAction::new(
            ExecutorActionType::CodingAgentInitialRequest(
                executors::actions::coding_agent_initial::CodingAgentInitialRequest {
                    prompt: "p".to_string(),
                    executor_config: executors::profile::ExecutorConfig::new(
                        executors::executors::BaseCodingAgent::ClaudeCode,
                    ),
                    working_dir: None,
                    interactive: None,
                },
            ),
            None,
        );
        let data = CreateExecutionProcess {
            session_id: session,
            executor_action: action,
            run_reason: ExecutionProcessRunReason::CodingAgent,
        };
        let result = ExecutionProcess::create(&pool, &data, Uuid::new_v4(), &[]).await;
        match result {
            Err(ExecutionProcessError::AlreadyRunningCodingAgent { session_id }) => {
                assert_eq!(session_id, session);
            }
            other => panic!("expected AlreadyRunningCodingAgent, got {other:?}"),
        }
    }

    /// A `dropped` running coding-agent row must NOT block a new dispatch: the
    /// unique partial index tolerates dropped rows (`WHERE dropped = FALSE`),
    /// so the advisory preflight mirrors the index. Without this filter a
    /// stale leaked dropped+running row would lock the session out with 409.
    #[tokio::test]
    async fn has_running_ignores_dropped_rows() {
        let pool = pool().await;
        let session = seed_session(&pool).await;

        sqlx::query(
            "INSERT INTO execution_processes \
             (id, session_id, run_reason, executor_action, status, dropped, started_at, created_at, updated_at) \
             VALUES (?, ?, 'codingagent', '{}', 'running', 1, datetime('now'), datetime('now'), datetime('now'))",
        )
        .bind(Uuid::new_v4())
        .bind(session)
        .execute(&pool)
        .await
        .unwrap();

        assert!(
            !ExecutionProcess::has_running_coding_agent_for_session(&pool, session)
                .await
                .unwrap(),
            "dropped running coding-agent row must not count as running"
        );
    }

    #[tokio::test]
    async fn setup_completed_plus_codingagent_running_updates_session_and_next_execution() {
        let pool = pool().await;
        let ws_id = Uuid::new_v4();
        sqlx::query("INSERT INTO workspaces (id, branch, name) VALUES (?, 'b', 'ws')")
            .bind(ws_id)
            .execute(&pool)
            .await
            .unwrap();
        let session_id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO sessions (id, workspace_id, created_at, updated_at)              VALUES (?, ?, datetime('now'), datetime('now'))",
        )
        .bind(session_id)
        .bind(ws_id)
        .execute(&pool)
        .await
        .unwrap();

        let setup_id = Uuid::new_v4();
        let codingagent_id = Uuid::new_v4();
        let t_setup = Utc::now();
        let t_coding = t_setup + chrono::Duration::seconds(1);

        sqlx::query(
            "INSERT INTO execution_processes              (id, session_id, run_reason, executor_action, status, exit_code, started_at, completed_at, created_at, updated_at)              VALUES (?, ?, 'setupscript', '{}', 'completed', 0, ?, ?, ?, ?)",
        )
        .bind(setup_id)
        .bind(session_id)
        .bind(t_setup)
        .bind(t_coding)
        .bind(t_setup)
        .bind(t_coding)
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO execution_processes              (id, session_id, run_reason, executor_action, status, started_at, created_at, updated_at)              VALUES (?, ?, 'codingagent', '{}', 'running', ?, ?, ?)",
        )
        .bind(codingagent_id)
        .bind(session_id)
        .bind(t_coding)
        .bind(t_coding)
        .bind(t_coding)
        .execute(&pool)
        .await
        .unwrap();

        let sessions = Session::find_by_workspace_id(&pool, ws_id).await.unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].latest_execution_id, Some(codingagent_id));
        assert_eq!(
            sessions[0].latest_execution_status,
            Some(ExecutionProcessStatus::Running)
        );
        assert_eq!(
            sessions[0].latest_execution_run_reason,
            Some(ExecutionProcessRunReason::CodingAgent)
        );

        let session = Session::find_by_id(&pool, session_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(session.latest_execution_id, Some(codingagent_id));

        let next = ExecutionProcess::find_next_execution_in_session(&pool, session_id, t_setup)
            .await
            .unwrap()
            .expect("codingagent must follow completed setupscript");
        assert_eq!(next.id, codingagent_id);
    }

    #[tokio::test]
    async fn repo_running_activity_guards_parallel_cards_and_captains() {
        let pool = pool().await;

        let project_a = Uuid::new_v4();
        let project_b = Uuid::new_v4();
        sqlx::query("INSERT INTO projects (id, name) VALUES (?, 'proj-a')")
            .bind(project_a)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO projects (id, name) VALUES (?, 'proj-b')")
            .bind(project_b)
            .execute(&pool)
            .await
            .unwrap();

        let repo_id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO repos (id, path, name, display_name) VALUES (?, '/tmp/r', 'r', 'r')",
        )
        .bind(repo_id)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO project_repos (id, project_id, repo_id) VALUES (?, ?, ?)")
            .bind(Uuid::new_v4())
            .bind(project_a)
            .bind(repo_id)
            .execute(&pool)
            .await
            .unwrap();

        let ws_card_1 = Uuid::new_v4();
        let ws_card_2 = Uuid::new_v4();
        let ws_cap_a = Uuid::new_v4();
        let ws_cap_b = Uuid::new_v4();
        let ws_cap_global = Uuid::new_v4();
        for (ws_id, branch) in [(ws_card_1, "b1"), (ws_card_2, "b2")] {
            sqlx::query("INSERT INTO workspaces (id, branch, name) VALUES (?, ?, 'card')")
                .bind(ws_id)
                .bind(branch)
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query(
                "INSERT INTO workspace_repos (id, workspace_id, repo_id, target_branch) VALUES (?, ?, ?, 'main')",
            )
            .bind(Uuid::new_v4())
            .bind(ws_id)
            .bind(repo_id)
            .execute(&pool)
            .await
            .unwrap();
        }
        for (ws_id, cap_proj) in [
            (ws_cap_a, Some(project_a)),
            (ws_cap_b, Some(project_b)),
            (ws_cap_global, None),
        ] {
            sqlx::query(
                "INSERT INTO workspaces (id, branch, name, kind, captain_project_id) VALUES (?, '__captain__', 'cap', 'orchestrator', ?)",
            )
            .bind(ws_id)
            .bind(cap_proj)
            .execute(&pool)
            .await
            .unwrap();
        }

        let create_session = |ws_id: Uuid| {
            let pool = &pool;
            async move {
                let sid = Uuid::new_v4();
                sqlx::query(
                    "INSERT INTO sessions (id, workspace_id, created_at, updated_at) VALUES (?, ?, datetime('now'), datetime('now'))",
                )
                .bind(sid)
                .bind(ws_id)
                .execute(pool)
                .await
                .unwrap();
                sid
            }
        };

        let s_card_1 = create_session(ws_card_1).await;
        let s_card_2 = create_session(ws_card_2).await;
        let s_cap_a = create_session(ws_cap_a).await;
        let s_cap_b = create_session(ws_cap_b).await;
        let s_cap_global = create_session(ws_cap_global).await;

        // Idle initially
        assert_eq!(
            ExecutionProcess::repo_running_activity(&pool, repo_id, None)
                .await
                .unwrap(),
            RepoRunningActivity::default()
        );

        // Dropped and devserver processes are ignored
        sqlx::query(
            "INSERT INTO execution_processes (id, session_id, run_reason, executor_action, status, dropped, started_at, created_at, updated_at)
             VALUES (?, ?, 'codingagent', '{}', 'running', 1, datetime('now'), datetime('now'), datetime('now'))",
        )
        .bind(Uuid::new_v4())
        .bind(s_card_1)
        .execute(&pool)
        .await
        .unwrap();
        insert_running(&pool, s_card_1, "devserver").await.unwrap();
        assert!(
            !ExecutionProcess::has_active_non_dev_server_processes_for_workspace(&pool, ws_card_1)
                .await
                .unwrap()
        );
        assert_eq!(
            ExecutionProcess::repo_running_activity(&pool, repo_id, None)
                .await
                .unwrap(),
            RepoRunningActivity::default()
        );

        // Unrelated project Captain does not mark repo busy
        insert_running(&pool, s_cap_b, "codingagent").await.unwrap();
        assert_eq!(
            ExecutionProcess::repo_running_activity(&pool, repo_id, None)
                .await
                .unwrap(),
            RepoRunningActivity::default()
        );

        // Linked project Captain marks has_running_orchestrator = true
        let cap_a_ep = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO execution_processes (id, session_id, run_reason, executor_action, status, started_at, created_at, updated_at)
             VALUES (?, ?, 'codingagent', '{}', 'running', datetime('now'), datetime('now'), datetime('now'))",
        )
        .bind(cap_a_ep)
        .bind(s_cap_a)
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(
            ExecutionProcess::repo_running_activity(&pool, repo_id, None)
                .await
                .unwrap(),
            RepoRunningActivity {
                has_running_card_workspace: false,
                has_running_orchestrator: true,
            }
        );

        // Complete project A Captain; test global Captain
        sqlx::query("UPDATE execution_processes SET status = 'completed' WHERE id = ?")
            .bind(cap_a_ep)
            .execute(&pool)
            .await
            .unwrap();
        let cap_g_ep = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO execution_processes (id, session_id, run_reason, executor_action, status, started_at, created_at, updated_at)
             VALUES (?, ?, 'codingagent', '{}', 'running', datetime('now'), datetime('now'), datetime('now'))",
        )
        .bind(cap_g_ep)
        .bind(s_cap_global)
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(
            ExecutionProcess::repo_running_activity(&pool, repo_id, None)
                .await
                .unwrap(),
            RepoRunningActivity {
                has_running_card_workspace: false,
                has_running_orchestrator: true,
            }
        );
        sqlx::query("UPDATE execution_processes SET status = 'completed' WHERE id = ?")
            .bind(cap_g_ep)
            .execute(&pool)
            .await
            .unwrap();

        // Sibling card running marks has_running_card_workspace unless excluded
        insert_running(&pool, s_card_2, "codingagent")
            .await
            .unwrap();
        assert_eq!(
            ExecutionProcess::repo_running_activity(&pool, repo_id, Some(ws_card_1))
                .await
                .unwrap(),
            RepoRunningActivity {
                has_running_card_workspace: true,
                has_running_orchestrator: false,
            }
        );
        assert_eq!(
            ExecutionProcess::repo_running_activity(&pool, repo_id, Some(ws_card_2))
                .await
                .unwrap(),
            RepoRunningActivity {
                has_running_card_workspace: false,
                has_running_orchestrator: false,
            }
        );
    }
}
