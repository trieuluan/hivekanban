use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::SqlitePool;
use uuid::Uuid;

/// Kanban card. Mirrors the wire `Issue` shape consumed by the frontend
/// (served at /v1/fallback/issues, mutated at /v1/issues).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Issue {
    pub id: Uuid,
    pub project_id: Uuid,
    pub issue_number: i64,
    pub simple_id: String,
    pub status_id: Uuid,
    pub title: String,
    pub description: Option<String>,
    /// Serialised IssuePriority value ("urgent" | "high" | "medium" | "low").
    pub priority: Option<String>,
    pub start_date: Option<DateTime<Utc>>,
    pub target_date: Option<DateTime<Utc>>,
    pub completed_at: Option<DateTime<Utc>>,
    pub sort_order: f64,
    pub parent_issue_id: Option<Uuid>,
    pub parent_issue_sort_order: Option<f64>,
    pub extension_metadata: Value,
    /// HIVE-85 approval: who approved this card.
    pub approval_owner: Option<String>,
    /// HIVE-85 approval: when the card was approved.
    pub approval_at: Option<DateTime<Utc>>,
    /// HIVE-85 approval: revision/commit SHA approved for merge/push.
    pub approval_revision: Option<String>,
    /// HIVE-85 approval scope: `issue` marks the card approved; only
    /// `revision` authorizes merge/push for the matching workspace head.
    pub approval_scope: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Row representation: `extension_metadata` is stored as a JSON TEXT column.
#[derive(sqlx::FromRow)]
struct IssueRow {
    id: Uuid,
    project_id: Uuid,
    issue_number: i64,
    simple_id: String,
    status_id: Uuid,
    title: String,
    description: Option<String>,
    priority: Option<String>,
    start_date: Option<DateTime<Utc>>,
    target_date: Option<DateTime<Utc>>,
    completed_at: Option<DateTime<Utc>>,
    sort_order: f64,
    parent_issue_id: Option<Uuid>,
    parent_issue_sort_order: Option<f64>,
    extension_metadata: String,
    approval_owner: Option<String>,
    approval_at: Option<DateTime<Utc>>,
    approval_revision: Option<String>,
    approval_scope: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<IssueRow> for Issue {
    fn from(r: IssueRow) -> Self {
        Issue {
            id: r.id,
            project_id: r.project_id,
            issue_number: r.issue_number,
            simple_id: r.simple_id,
            status_id: r.status_id,
            title: r.title,
            description: r.description,
            priority: r.priority,
            start_date: r.start_date,
            target_date: r.target_date,
            completed_at: r.completed_at,
            sort_order: r.sort_order,
            parent_issue_id: r.parent_issue_id,
            parent_issue_sort_order: r.parent_issue_sort_order,
            extension_metadata: serde_json::from_str(&r.extension_metadata)
                .unwrap_or(Value::Object(Default::default())),
            approval_owner: r.approval_owner,
            approval_at: r.approval_at,
            approval_revision: r.approval_revision,
            approval_scope: r.approval_scope,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

/// Full field set for creating an issue. `id` may be client-generated.
pub struct NewIssue<'a> {
    pub id: Uuid,
    pub project_id: Uuid,
    pub status_id: Uuid,
    pub title: &'a str,
    pub description: Option<&'a str>,
    pub priority: Option<&'a str>,
    pub start_date: Option<DateTime<Utc>>,
    pub target_date: Option<DateTime<Utc>>,
    pub completed_at: Option<DateTime<Utc>>,
    pub sort_order: f64,
    pub parent_issue_id: Option<Uuid>,
    pub parent_issue_sort_order: Option<f64>,
    pub extension_metadata: &'a str,
    /// Project issue prefix used to build `simple_id`.
    pub key: &'a str,
}

/// Full new state for an update (the route merges partial requests first).
pub struct IssueUpdate<'a> {
    pub expected_plan: Option<String>,
    pub status_id: Uuid,
    /// Optional compare-and-swap guard: when set, the UPDATE only matches
    /// if the row is still in this status.
    pub expected_status_id: Option<Uuid>,
    pub title: &'a str,
    pub description: Option<&'a str>,
    pub priority: Option<&'a str>,
    pub start_date: Option<DateTime<Utc>>,
    pub target_date: Option<DateTime<Utc>>,
    pub completed_at: Option<DateTime<Utc>>,
    pub sort_order: f64,
    pub parent_issue_id: Option<Uuid>,
    pub parent_issue_sort_order: Option<f64>,
    pub extension_metadata: &'a str,
}

// Attribute only an MCP write from a live Captain in this project. The
// revision before a consecutive chain of writes must match the watcher's
// baseline. A concurrent owner/crew edit therefore always breaks the chain.
struct CaptainWrite<'a> {
    tx: sqlx::Transaction<'a, sqlx::Sqlite>,
    origin: Option<(Uuid, Option<Uuid>, Option<Uuid>)>,
}

impl CaptainWrite<'_> {
    async fn begin(pool: &SqlitePool, id: Uuid, workspace: Uuid) -> Result<Self, sqlx::Error> {
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
        let origin = sqlx::query_as(
            "SELECT ep.id,v.revision,CASE WHEN v.turn=ep.id THEN v.base ELSE v.revision END
             FROM workspaces w JOIN sessions s ON s.workspace_id=w.id
             JOIN execution_processes ep ON ep.session_id=s.id
             LEFT JOIN captain_card_versions v ON v.issue=?1
             WHERE w.id=?2 AND w.kind='orchestrator' AND w.archived=0
               AND ep.run_reason='codingagent' AND ep.status='running' AND ep.dropped=0
             ORDER BY ep.created_at DESC,ep.rowid DESC LIMIT 1",
        )
        .bind(id)
        .bind(workspace)
        .fetch_optional(&mut *tx)
        .await?;
        Ok(Self { tx, origin })
    }

    async fn finish(mut self, id: Uuid) -> Result<(), sqlx::Error> {
        if let Some((turn, before, base)) = self.origin {
            sqlx::query("UPDATE captain_card_versions SET turn=?1,base=?2
                WHERE issue=?3 AND revision IS NOT ?4 AND EXISTS(
                  SELECT 1 FROM execution_processes ep JOIN sessions s ON s.id=ep.session_id
                  JOIN workspaces w ON w.id=s.workspace_id JOIN issues i ON i.id=?3
                  WHERE ep.id=?1 AND (w.captain_project_id IS NULL OR w.captain_project_id=i.project_id))")
                .bind(turn).bind(base).bind(id).bind(before).execute(&mut *self.tx).await?;
        }
        self.tx.commit().await
    }
}

impl Issue {
    pub async fn list_by_project(
        pool: &SqlitePool,
        project_id: Uuid,
    ) -> Result<Vec<Self>, sqlx::Error> {
        let rows = sqlx::query_as!(
            IssueRow,
            r#"SELECT id as "id!: Uuid",
                      project_id as "project_id!: Uuid",
                      issue_number,
                      simple_id,
                      status_id as "status_id!: Uuid",
                      title,
                      description,
                      priority,
                      start_date as "start_date: DateTime<Utc>",
                      target_date as "target_date: DateTime<Utc>",
                      completed_at as "completed_at: DateTime<Utc>",
                      sort_order as "sort_order!: f64",
                      parent_issue_id as "parent_issue_id: Uuid",
                      parent_issue_sort_order as "parent_issue_sort_order: f64",
                      extension_metadata,
                      approval_owner,
                      approval_at as "approval_at: DateTime<Utc>",
                      approval_revision,
                      approval_scope,
                      created_at as "created_at!: DateTime<Utc>",
                      updated_at as "updated_at!: DateTime<Utc>"
               FROM issues
               WHERE project_id = $1
               ORDER BY sort_order ASC"#,
            project_id
        )
        .fetch_all(pool)
        .await?;
        Ok(rows.into_iter().map(Issue::from).collect())
    }

    pub async fn find_by_id(pool: &SqlitePool, id: Uuid) -> Result<Option<Self>, sqlx::Error> {
        let row = sqlx::query_as!(
            IssueRow,
            r#"SELECT id as "id!: Uuid",
                      project_id as "project_id!: Uuid",
                      issue_number,
                      simple_id,
                      status_id as "status_id!: Uuid",
                      title,
                      description,
                      priority,
                      start_date as "start_date: DateTime<Utc>",
                      target_date as "target_date: DateTime<Utc>",
                      completed_at as "completed_at: DateTime<Utc>",
                      sort_order as "sort_order!: f64",
                      parent_issue_id as "parent_issue_id: Uuid",
                      parent_issue_sort_order as "parent_issue_sort_order: f64",
                      extension_metadata,
                      approval_owner,
                      approval_at as "approval_at: DateTime<Utc>",
                      approval_revision,
                      approval_scope,
                      created_at as "created_at!: DateTime<Utc>",
                      updated_at as "updated_at!: DateTime<Utc>"
               FROM issues
               WHERE id = $1"#,
            id
        )
        .fetch_optional(pool)
        .await?;
        Ok(row.map(Issue::from))
    }

    pub async fn create(pool: &SqlitePool, new: NewIssue<'_>) -> Result<Self, sqlx::Error> {
        Self::create_from(pool, new, None).await
    }

    pub async fn create_from(
        pool: &SqlitePool,
        new: NewIssue<'_>,
        workspace: Option<Uuid>,
    ) -> Result<Self, sqlx::Error> {
        let next = sqlx::query!(
            r#"SELECT COALESCE(MAX(issue_number), 0) + 1 as "n!: i64"
               FROM issues WHERE project_id = $1"#,
            new.project_id
        )
        .fetch_one(pool)
        .await?;
        let issue_number = next.n;
        let simple_id = format!("{}-{}", new.key, issue_number);

        let query = sqlx::query_as!(
            IssueRow,
            r#"INSERT INTO issues (
                   id, project_id, issue_number, simple_id, status_id, title,
                   description, priority, start_date, target_date, completed_at,
                   sort_order, parent_issue_id, parent_issue_sort_order,
                   extension_metadata
               ) VALUES (
                   $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15
               )
               RETURNING id as "id!: Uuid",
                         project_id as "project_id!: Uuid",
                         issue_number,
                         simple_id,
                         status_id as "status_id!: Uuid",
                         title,
                         description,
                         priority,
                         start_date as "start_date: DateTime<Utc>",
                         target_date as "target_date: DateTime<Utc>",
                         completed_at as "completed_at: DateTime<Utc>",
                         sort_order as "sort_order!: f64",
                         parent_issue_id as "parent_issue_id: Uuid",
                         parent_issue_sort_order as "parent_issue_sort_order: f64",
                         extension_metadata,
                         approval_owner,
                         approval_at as "approval_at: DateTime<Utc>",
                         approval_revision,
                         approval_scope,
                         created_at as "created_at!: DateTime<Utc>",
                         updated_at as "updated_at!: DateTime<Utc>""#,
            new.id,
            new.project_id,
            issue_number,
            simple_id,
            new.status_id,
            new.title,
            new.description,
            new.priority,
            new.start_date,
            new.target_date,
            new.completed_at,
            new.sort_order,
            new.parent_issue_id,
            new.parent_issue_sort_order,
            new.extension_metadata,
        );
        let row = if let Some(ws) = workspace {
            let mut write = CaptainWrite::begin(pool, new.id, ws).await?;
            let row = query.fetch_one(&mut *write.tx).await?;
            write.finish(new.id).await?;
            row
        } else {
            query.fetch_one(pool).await?
        };
        Ok(Issue::from(row))
    }

    pub async fn update(
        pool: &SqlitePool,
        id: Uuid,
        u: IssueUpdate<'_>,
    ) -> Result<Option<Self>, sqlx::Error> {
        Self::update_from(pool, id, u, None).await
    }

    pub async fn update_from(
        pool: &SqlitePool,
        id: Uuid,
        u: IssueUpdate<'_>,
        workspace: Option<Uuid>,
    ) -> Result<Option<Self>, sqlx::Error> {
        let query = sqlx::query_as::<_, IssueRow>(
            r#"UPDATE issues
               SET status_id = $2,
                   title = $4,
                   description = $5,
                   priority = $6,
                   start_date = $7,
                   target_date = $8,
                   completed_at = $9,
                   sort_order = $10,
                   parent_issue_id = $11,
                   parent_issue_sort_order = $12,
                   extension_metadata = $13,
                   updated_at = datetime('now', 'subsec')
               WHERE id = $1
                 AND ($3 IS NULL OR status_id = $3)
                 AND ($14 IS NULL OR coalesce(json_extract(extension_metadata,'$.plan_workflow.status'),'') || ':' || coalesce(json_extract(extension_metadata,'$.plan_workflow.snapshot.revision'),'') = $14)
               RETURNING id, project_id, issue_number, simple_id, status_id, title,
                         description, priority, start_date, target_date, completed_at,
                         sort_order, parent_issue_id, parent_issue_sort_order,
                         extension_metadata, approval_owner, approval_at, approval_revision,
                         approval_scope, created_at, updated_at"#,
        )
        .bind(id)
        .bind(u.status_id)
        .bind(u.expected_status_id)
        .bind(u.title)
        .bind(u.description)
        .bind(u.priority)
        .bind(u.start_date)
        .bind(u.target_date)
        .bind(u.completed_at)
        .bind(u.sort_order)
        .bind(u.parent_issue_id)
        .bind(u.parent_issue_sort_order)
        .bind(u.extension_metadata).bind(u.expected_plan);
        let row = if let Some(ws) = workspace {
            let mut write = CaptainWrite::begin(pool, id, ws).await?;
            let row = query.fetch_optional(&mut *write.tx).await?;
            write.finish(id).await?;
            row
        } else {
            query.fetch_optional(pool).await?
        };
        Ok(row.map(Issue::from))
    }

    /// Record an approval on the issue. `scope` is either `issue` (card is
    /// accepted) or `revision` (a specific commit SHA is cleared for
    /// merge/push). Only `revision` scope authorizes git operations.
    pub async fn set_approval(
        pool: &SqlitePool,
        id: Uuid,
        owner: &str,
        revision: Option<&str>,
        scope: &str,
    ) -> Result<Option<Self>, sqlx::Error> {
        let row = sqlx::query_as::<_, IssueRow>(
            r#"UPDATE issues
               SET approval_owner = $2,
                   approval_at = datetime('now', 'subsec'),
                   approval_revision = $3,
                   approval_scope = $4,
                   extension_metadata = CASE WHEN json_type(extension_metadata) = 'object' THEN json_remove(json_remove(extension_metadata, '$.hivekanban_approval_proposal'), '$.hivedeck_approval_proposal') ELSE extension_metadata END,
                   updated_at = datetime('now', 'subsec')
               WHERE id = $1
               RETURNING id, project_id, issue_number, simple_id, status_id, title,
                         description, priority, start_date, target_date, completed_at,
                         sort_order, parent_issue_id, parent_issue_sort_order,
                         extension_metadata, approval_owner, approval_at, approval_revision,
                         approval_scope, created_at, updated_at"#,
        )
        .bind(id)
        .bind(owner)
        .bind(revision)
        .bind(scope)
        .fetch_optional(pool)
        .await?;
        Ok(row.map(Issue::from))
    }

    pub async fn propose_revision_approval(
        pool: &SqlitePool,
        id: Uuid,
        proposal_id: Uuid,
        revision: &str,
        reason: &str,
    ) -> Result<Option<Self>, sqlx::Error> {
        let result = sqlx::query(
            "UPDATE issues SET extension_metadata = json_set(CASE WHEN json_type(extension_metadata) = 'object' THEN extension_metadata ELSE '{}' END, '$.hivekanban_approval_proposal', json_object('id', ?2, 'revision', ?3, 'reason', ?4)), approval_owner = NULL, approval_at = NULL, approval_revision = NULL, approval_scope = NULL, updated_at = datetime('now', 'subsec') WHERE id = ?1 AND json_type(extension_metadata) IN ('object', 'null')",
        )
        .bind(id)
        .bind(proposal_id.to_string())
        .bind(revision)
        .bind(reason)
        .execute(pool)
        .await?;
        if result.rows_affected() == 0 {
            return Ok(None);
        }
        Self::find_by_id(pool, id).await
    }

    pub async fn confirm_revision_approval(
        pool: &SqlitePool,
        id: Uuid,
        proposal_id: Uuid,
        revision: &str,
        owner: &str,
    ) -> Result<Option<Self>, sqlx::Error> {
        let result = sqlx::query(
            "UPDATE issues SET approval_owner = ?4, approval_at = datetime('now', 'subsec'), approval_revision = ?3, approval_scope = 'revision', extension_metadata = json_remove(json_remove(extension_metadata, '$.hivekanban_approval_proposal'), '$.hivedeck_approval_proposal'), updated_at = datetime('now', 'subsec') WHERE id = ?1 AND COALESCE(json_extract(extension_metadata, '$.hivekanban_approval_proposal.id'), json_extract(extension_metadata, '$.hivedeck_approval_proposal.id')) = ?2 AND COALESCE(json_extract(extension_metadata, '$.hivekanban_approval_proposal.revision'), json_extract(extension_metadata, '$.hivedeck_approval_proposal.revision')) = ?3",
        )
        .bind(id)
        .bind(proposal_id.to_string())
        .bind(revision)
        .bind(owner)
        .execute(pool)
        .await?;
        if result.rows_affected() == 0 {
            return Ok(None);
        }
        Self::find_by_id(pool, id).await
    }

    pub async fn delete(pool: &SqlitePool, id: Uuid) -> Result<u64, sqlx::Error> {
        let result = sqlx::query!("DELETE FROM issues WHERE id = $1", id)
            .execute(pool)
            .await?;
        Ok(result.rows_affected())
    }
}
