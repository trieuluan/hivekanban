//! Bind Captain's global MCP tools to the project of its live orchestrator.
//! Validation errors are tool results so MCP clients can show the actual cause.
use serde_json::{Value, json};
use sqlx::SqlitePool;
use std::collections::HashSet;
use uuid::Uuid;

type Check<T> = Result<T, String>;
fn database_error(error: sqlx::Error) -> String {
    tracing::warn!(%error,"Captain MCP project lookup failed");
    "Could not verify project membership. Check the HiveDeck database and try again.".into()
}
fn uuid(value: &Value, key: &str) -> Check<Uuid> {
    value
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or_else(|| format!("Provide a valid UUID for {key}."))
}

pub(super) fn failure(id: &Value, tool: &str, reason: &str) -> super::Response {
    use axum::response::IntoResponse;
    axum::Json(json!({"jsonrpc":"2.0","id":id,"result":{"isError":true,
        "content":[{"type":"text","text":format!("{tool}: {reason}")}]}}))
    .into_response()
}

// A workspace is owned by its Captain project or by its linked cards. Never
// infer ownership from the repository alone (projects can share a checkout).
macro_rules! workspace_scope {
    () => {
        "(w.captain_project_id=?1
 OR (w.captain_project_id IS NULL AND EXISTS (
 SELECT 1 FROM issue_workspaces l JOIN issues i ON i.id=l.issue_id
 WHERE l.workspace_id=w.id AND i.project_id=?1)
 AND NOT EXISTS (SELECT 1 FROM issue_workspaces l JOIN issues i ON i.id=l.issue_id
 WHERE l.workspace_id=w.id AND i.project_id<>?1)))"
    };
}
const WORKSPACES: &str = concat!("SELECT w.id FROM workspaces w WHERE ", workspace_scope!());
const HAS_WORKSPACE: &str = concat!(
    "SELECT EXISTS(SELECT 1 FROM workspaces w WHERE w.id=?2 AND ",
    workspace_scope!(),
    ")"
);
const REPOS: &str = "SELECT repo_id FROM project_repos WHERE project_id=?1";

pub(super) struct Scope<'a> {
    pub pool: &'a SqlitePool,
    pub project: Uuid,
    pub plan: bool,
}

impl Scope<'_> {
    async fn check(&self, key: &str, value: &Value, query: &'static str) -> Check<()> {
        if value.is_null() {
            return Ok(());
        }
        let id = uuid(value, key)?;
        let found = sqlx::query_scalar::<_, bool>(query)
            .bind(self.project)
            .bind(id)
            .fetch_one(self.pool)
            .await
            .map_err(database_error)?;
        if !found {
            return Err(format!(
                "{key} was not found in this Captain's project. Refresh the project IDs before retrying."
            ));
        }
        Ok(())
    }

    async fn workspace(&self, key: &str, value: &Value) -> Check<()> {
        if value.is_null() {
            return Ok(());
        }
        let id = uuid(value, key)?;
        let workspace = match key {
            "session_id" => "SELECT workspace_id FROM sessions WHERE id=?1",
            "execution_id" | "execution_process_id" | "source_execution_id" => {
                "SELECT s.workspace_id FROM execution_processes e JOIN sessions s ON s.id=e.session_id WHERE e.id=?1 AND e.dropped=0"
            }
            "wakeup_id" => "SELECT workspace_id FROM session_wakeups WHERE id=?1",
            _ => return self.check(key, value, HAS_WORKSPACE).await,
        };
        let wid = sqlx::query_scalar::<_, Uuid>(workspace)
            .bind(id)
            .fetch_optional(self.pool)
            .await
            .map_err(database_error)?;
        let Some(wid) = wid else {
            return Err(format!(
                "No active reference for {key}. Refresh the project IDs."
            ));
        };
        self.check(key, &json!(wid), HAS_WORKSPACE).await
    }

    pub async fn validate(&self, name: &str, args: &mut Value) -> Check<HashSet<Uuid>> {
        if self.plan && !executors::permissions::CAPTAIN_READ.contains(&name) {
            return Err(
                "Captain is in read-only Plan mode. Use an execution session to make changes."
                    .into(),
            );
        }
        if name == "confirm_revision_approval" {
            return Err(
                "Revision confirmation requires the owner. Use propose_revision_approval.".into(),
            );
        }
        if !args["project_id"].is_null() && uuid(&args["project_id"], "project_id")? != self.project
        {
            return Err(
                "project_id does not match this Captain. Use list_projects to refresh it.".into(),
            );
        }
        if matches!(
            name,
            "create_issue"
                | "list_issues"
                | "list_tags"
                | "create_tag"
                | "get_orchestrator_prompt"
                | "list_project_statuses"
                | "list_memories"
                | "upsert_memory"
                | "inspect_release_tag"
                | "create_release_tag"
        ) {
            args["project_id"] = json!(self.project);
        }
        const ISSUE: &str = "SELECT EXISTS(SELECT 1 FROM issues WHERE project_id=?1 AND id=?2)";
        for key in ["issue_id", "parent_issue_id", "related_issue_id", "issue"] {
            self.check(key, &args[key], ISSUE).await?;
        }
        for key in [
            "workspace_id",
            "session_id",
            "execution_id",
            "execution_process_id",
            "source_execution_id",
            "wakeup_id",
        ] {
            self.workspace(key, &args[key]).await?;
        }
        for value in args["workspace_ids"].as_array().into_iter().flatten() {
            self.workspace("workspace_ids", value).await?;
        }
        const REPO: &str =
            "SELECT EXISTS(SELECT 1 FROM project_repos WHERE project_id=?1 AND repo_id=?2)";
        self.check("repo_id", &args["repo_id"], REPO).await?;
        self.check(
            "tag_id",
            &args["tag_id"],
            "SELECT EXISTS(SELECT 1 FROM kanban_tags WHERE project_id=?1 AND id=?2)",
        )
        .await?;
        self.check(
            "issue_tag_id",
            &args["issue_tag_id"],
            "SELECT EXISTS(SELECT 1 FROM issue_tags t JOIN issues i ON i.id=t.issue_id
             WHERE i.project_id=?1 AND t.id=?2)",
        )
        .await?;
        self.check(
            "relationship_id",
            &args["relationship_id"],
            "SELECT EXISTS(SELECT 1 FROM issue_relationships r
             JOIN issues a ON a.id=r.issue_id JOIN issues b ON b.id=r.related_issue_id
             WHERE a.project_id=?1 AND b.project_id=?1 AND r.id=?2)",
        )
        .await?;
        self.check(
            "memory_id",
            &args["memory_id"],
            "SELECT EXISTS(SELECT 1 FROM project_memories WHERE project_id=?1 AND id=?2)",
        )
        .await?;
        if name == "create_issue" && !args["task_origin"].is_null() {
            let origin = &args["task_origin"];
            self.check("source_issue_id", &origin["source_issue_id"], ISSUE)
                .await?;
            self.check("repo_id", &origin["repo_id"], REPO).await?;
            self.workspace("source_workspace_id", &origin["source_workspace_id"])
                .await?;
            let linked = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM issue_workspaces l
                 JOIN workspace_repos r ON r.workspace_id=l.workspace_id
                 WHERE l.issue_id=? AND l.workspace_id=? AND r.repo_id=?)",
            )
            .bind(uuid(&origin["source_issue_id"], "source_issue_id")?)
            .bind(uuid(&origin["source_workspace_id"], "source_workspace_id")?)
            .bind(uuid(&origin["repo_id"], "repo_id")?)
            .fetch_one(self.pool)
            .await
            .map_err(database_error)?;
            if !linked {
                return Err("task_origin must reference a workspace and repository linked to its source issue.".into());
            }
        }
        if name == "start_workspace" {
            let issue = uuid(&args["issue_id"], "issue_id")?;
            let card = db::models::issue::Issue::find_by_id(self.pool, issue)
                .await
                .map_err(database_error)?
                .ok_or("Issue no longer exists.")?;
            let statuses =
                db::models::project_status::ProjectStatus::list_by_project(self.pool, self.project)
                    .await
                    .map_err(database_error)?;
            if card.project_id != self.project
                || card.completed_at.is_some()
                || !statuses
                    .iter()
                    .any(|s| s.id == card.status_id && !s.is_terminal && !s.hidden)
            {
                return Err(
                    "Choose an open, visible card in this project before starting a workspace."
                        .into(),
                );
            }
            super::validate_captain_start(args, &card.extension_metadata)?;
            for repo in args["repositories"].as_array().into_iter().flatten() {
                uuid(&repo["repo_id"], "repositories[].repo_id")?;
                self.check("repositories[].repo_id", &repo["repo_id"], REPO)
                    .await?;
            }
        }
        // The MCP status resolver validates both UUID and legacy name against
        // the issue's own statuses. The REST handler owns transition rules.
        let query = match name {
            "list_projects" => return Ok(HashSet::from([self.project])),
            "list_repos" => REPOS,
            "list_workspaces" => WORKSPACES,
            _ => return Ok(HashSet::new()),
        };
        Ok(sqlx::query_scalar(query)
            .bind(self.project)
            .fetch_all(self.pool)
            .await
            .map_err(database_error)?
            .into_iter()
            .collect())
    }
}

#[cfg(test)]
mod tests;
