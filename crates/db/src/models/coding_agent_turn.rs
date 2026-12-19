use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};
use ts_rs::TS;
use uuid::Uuid;

#[derive(Debug, Clone, FromRow, Serialize, Deserialize, TS)]
pub struct CodingAgentTurn {
    pub id: Uuid,
    pub execution_process_id: Uuid,
    pub agent_session_id: Option<String>,
    pub agent_message_id: Option<String>,
    pub prompt: Option<String>,  // The prompt sent to the executor
    pub summary: Option<String>, // Final assistant message/summary
    pub seen: bool,              // Whether user has viewed this turn
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, TS)]
pub struct CreateCodingAgentTurn {
    pub execution_process_id: Uuid,
    pub prompt: Option<String>,
}

/// Session info from a coding agent turn, used for follow-up requests
#[derive(Debug, FromRow)]
pub struct CodingAgentResumeInfo {
    pub session_id: String,
    pub message_id: Option<String>,
}

impl CodingAgentTurn {
    /// Find session info from the latest coding agent turn for a session.
    /// A reset can drop turns that were appended to the same mutable native
    /// thread. Never replay those discarded turns into the next request.
    pub async fn find_latest_session_info(
        pool: &SqlitePool,
        session_id: Uuid,
        executor: &str,
    ) -> Result<Option<CodingAgentResumeInfo>, sqlx::Error> {
        sqlx::query_as::<_, CodingAgentResumeInfo>(
            r#"WITH latest AS (SELECT cat.agent_session_id AS session_id, cat.agent_message_id AS message_id, ep.session_id AS owner
               FROM execution_processes ep
               JOIN coding_agent_turns cat ON ep.id = cat.execution_process_id
               WHERE ep.session_id = ? AND ep.run_reason = 'codingagent'
                 AND ep.dropped = FALSE AND trim(cat.agent_session_id) <> ''
                 AND json_extract(ep.executor_action, '$.typ.executor_config.executor') = ?
               ORDER BY ep.created_at DESC, ep.rowid DESC
               LIMIT 1)
               SELECT session_id, message_id FROM latest
               WHERE (? NOT IN ('CODEX','OPENCODE','MIMO_CODE','GEMINI','QWEN_CODE','COPILOT')
                      OR NOT EXISTS (
                          SELECT 1 FROM execution_processes discarded
                          JOIN coding_agent_turns t ON t.execution_process_id = discarded.id
                          WHERE discarded.session_id = latest.owner AND discarded.dropped
                            AND t.agent_session_id = latest.session_id
                      ))"#,
        )
        .bind(session_id)
        .bind(executor)
        .bind(executor)
        .fetch_optional(pool)
        .await
    }

    /// Find coding agent turn by execution process ID
    pub async fn find_by_execution_process_id(
        pool: &SqlitePool,
        execution_process_id: Uuid,
    ) -> Result<Option<Self>, sqlx::Error> {
        sqlx::query_as!(
            CodingAgentTurn,
            r#"SELECT
                id as "id!: Uuid",
                execution_process_id as "execution_process_id!: Uuid",
                agent_session_id,
                agent_message_id,
                prompt,
                summary,
                seen as "seen!: bool",
                created_at as "created_at!: DateTime<Utc>",
                updated_at as "updated_at!: DateTime<Utc>"
               FROM coding_agent_turns
               WHERE execution_process_id = $1"#,
            execution_process_id
        )
        .fetch_optional(pool)
        .await
    }

    /// Create a new coding agent turn
    pub async fn create(
        pool: &SqlitePool,
        data: &CreateCodingAgentTurn,
        id: Uuid,
    ) -> Result<Self, sqlx::Error> {
        let now = Utc::now();

        tracing::debug!(
            "Creating coding agent turn: id={}, execution_process_id={}, agent_session_id=None (will be set later)",
            id,
            data.execution_process_id
        );

        sqlx::query_as!(
            CodingAgentTurn,
            r#"INSERT INTO coding_agent_turns (
                id, execution_process_id, agent_session_id, agent_message_id, prompt, summary, seen,
                created_at, updated_at
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
               RETURNING
                id as "id!: Uuid",
                execution_process_id as "execution_process_id!: Uuid",
                agent_session_id,
                agent_message_id,
                prompt,
                summary,
                seen as "seen!: bool",
                created_at as "created_at!: DateTime<Utc>",
                updated_at as "updated_at!: DateTime<Utc>""#,
            id,
            data.execution_process_id,
            None::<String>, // agent_session_id initially None until parsed from output
            None::<String>, // agent_message_id initially None until parsed from output
            data.prompt,
            None::<String>, // summary initially None
            false,          // seen - defaults to unseen
            now,            // created_at
            now             // updated_at
        )
        .fetch_one(pool)
        .await
    }

    /// Update coding agent turn with agent session ID
    pub async fn update_agent_session_id(
        pool: &SqlitePool,
        execution_process_id: Uuid,
        agent_session_id: &str,
    ) -> Result<(), sqlx::Error> {
        let now = Utc::now();
        sqlx::query!(
            r#"UPDATE coding_agent_turns
               SET agent_session_id = $1, updated_at = $2
               WHERE execution_process_id = $3"#,
            agent_session_id,
            now,
            execution_process_id
        )
        .execute(pool)
        .await?;

        Ok(())
    }

    /// Update coding agent turn with agent message ID (for --resume-session-at)
    pub async fn update_agent_message_id(
        pool: &SqlitePool,
        execution_process_id: Uuid,
        agent_message_id: &str,
    ) -> Result<(), sqlx::Error> {
        let now = Utc::now();
        sqlx::query!(
            r#"UPDATE coding_agent_turns
               SET agent_message_id = $1, updated_at = $2
               WHERE execution_process_id = $3"#,
            agent_message_id,
            now,
            execution_process_id
        )
        .execute(pool)
        .await?;

        Ok(())
    }

    /// Update coding agent turn summary
    pub async fn update_summary(
        pool: &SqlitePool,
        execution_process_id: Uuid,
        summary: &str,
    ) -> Result<(), sqlx::Error> {
        let now = Utc::now();
        sqlx::query!(
            r#"UPDATE coding_agent_turns
               SET summary = $1, updated_at = $2
               WHERE execution_process_id = $3"#,
            summary,
            now,
            execution_process_id
        )
        .execute(pool)
        .await?;

        Ok(())
    }

    /// Mark a coding agent turn as unseen by execution process ID.
    pub async fn mark_unseen_by_execution_process_id(
        pool: &SqlitePool,
        execution_process_id: Uuid,
    ) -> Result<(), sqlx::Error> {
        let now = Utc::now();
        sqlx::query(
            r#"UPDATE coding_agent_turns
               SET seen = 0, updated_at = ?
               WHERE execution_process_id = ?
                 AND seen = 1"#,
        )
        .bind(now)
        .bind(execution_process_id.to_string())
        .execute(pool)
        .await?;

        Ok(())
    }

    /// Mark all coding agent turns for a workspace as seen
    pub async fn mark_seen_by_workspace_id(
        pool: &SqlitePool,
        workspace_id: Uuid,
    ) -> Result<(), sqlx::Error> {
        let now = Utc::now();
        sqlx::query!(
            r#"UPDATE coding_agent_turns
               SET seen = 1, updated_at = $1
               WHERE execution_process_id IN (
                   SELECT ep.id FROM execution_processes ep
                   JOIN sessions s ON ep.session_id = s.id
                   WHERE s.workspace_id = $2
               ) AND seen = 0"#,
            now,
            workspace_id
        )
        .execute(pool)
        .await?;

        Ok(())
    }

    /// Check if a workspace has any unseen coding agent turns
    /// Find all workspaces that have unseen coding agent turns, filtered by archived status
    pub async fn find_workspaces_with_unseen(
        pool: &SqlitePool,
        archived: bool,
    ) -> Result<std::collections::HashSet<Uuid>, sqlx::Error> {
        let result: Vec<Uuid> = sqlx::query_scalar!(
            r#"SELECT DISTINCT s.workspace_id as "workspace_id!: Uuid"
               FROM coding_agent_turns cat
               JOIN execution_processes ep ON cat.execution_process_id = ep.id
               JOIN sessions s ON ep.session_id = s.id
               JOIN workspaces w ON s.workspace_id = w.id
               WHERE cat.seen = 0 AND w.archived = $1"#,
            archived
        )
        .fetch_all(pool)
        .await?;

        Ok(result.into_iter().collect())
    }
}

#[cfg(test)]
mod native_sessions {
    use super::*;

    #[tokio::test]
    async fn isolates_sessions_and_executors_and_excludes_reset_history() -> Result<(), sqlx::Error>
    {
        let db = SqlitePool::connect("sqlite::memory:").await?;
        sqlx::raw_sql("CREATE TABLE execution_processes(id INTEGER PRIMARY KEY, session_id BLOB, executor_action TEXT, run_reason TEXT, dropped BOOLEAN DEFAULT FALSE, created_at INTEGER DEFAULT 0);
            CREATE TABLE coding_agent_turns(execution_process_id INTEGER,agent_session_id TEXT,agent_message_id TEXT);").execute(&db).await?;
        let session = Uuid::new_v4();
        for executor in [
            "CODEX",
            "OPENCODE",
            "MIMO_CODE",
            "GEMINI",
            "QWEN_CODE",
            "COPILOT",
        ] {
            let action = serde_json::json!({"typ":{"executor_config":{"executor":executor}}});
            for _ in 0..2 {
                let row=sqlx::query("INSERT INTO execution_processes(session_id,executor_action,run_reason) VALUES(?,?,'codingagent')").bind(session).bind(action.to_string()).execute(&db).await?;
                sqlx::query("INSERT INTO coding_agent_turns VALUES(?,?,NULL)")
                    .bind(row.last_insert_rowid())
                    .bind(executor)
                    .execute(&db)
                    .await?;
            }
        }
        for executor in [
            "CODEX",
            "OPENCODE",
            "MIMO_CODE",
            "GEMINI",
            "QWEN_CODE",
            "COPILOT",
        ] {
            assert_eq!(
                CodingAgentTurn::find_latest_session_info(&db, session, executor)
                    .await?
                    .unwrap()
                    .session_id,
                executor
            );
            assert!(
                CodingAgentTurn::find_latest_session_info(&db, Uuid::new_v4(), executor)
                    .await?
                    .is_none()
            );
        }
        sqlx::query("UPDATE execution_processes SET dropped=TRUE WHERE id=2")
            .execute(&db)
            .await?;
        assert!(
            CodingAgentTurn::find_latest_session_info(&db, session, "CODEX")
                .await?
                .is_none()
        );
        Ok(())
    }
}
