//! Project the task graph without prescribing actions or conferring authority.
use super::*;
use sqlx::SqliteConnection;

#[derive(Serialize, sqlx::FromRow)]
pub(super) struct Child {
    pub id: Uuid,
    card: String,
    pub terminal: bool,
    done: bool,
    attached: bool,
    plan_status: Option<String>,
    status: String,
}

pub(super) async fn children(c: &mut SqliteConnection, issue: Uuid) -> Result<Vec<Child>> {
    Ok(sqlx::query_as("SELECT i.id,i.simple_id card,p.is_terminal terminal,
      (p.is_terminal AND lower(trim(p.name))='done' AND p.hidden=0) done,
      EXISTS(SELECT 1 FROM issue_workspaces l JOIN workspaces w ON l.workspace_id=w.id WHERE l.issue_id=i.id AND w.archived=0) attached,
      json_extract(CASE WHEN json_valid(i.extension_metadata) THEN i.extension_metadata END,'$.plan_workflow.status') plan_status,p.name status
      FROM issues i JOIN issues parent ON parent.id=i.parent_issue_id AND parent.project_id=i.project_id
      JOIN project_statuses p ON p.id=i.status_id AND p.project_id=i.project_id
      WHERE parent.id=? ORDER BY i.id").bind(issue).fetch_all(c).await?)
}

pub(super) fn changed(required: &Value, rows: &[Child]) -> bool {
    rows.iter().any(|r| r.terminal && !r.done)
        || *required != json!(rows.iter().map(|r| r.id).collect::<Vec<_>>())
}

// Only return structured keys for the verified origin and its direct children.
// These are evidence leads, never prerequisites or sources of authority.
async fn references(c: &mut SqliteConnection, issue: Uuid) -> Result<Vec<String>> {
    Ok(sqlx::query_scalar("SELECT i.simple_id FROM issues t
      JOIN issues src ON src.project_id=t.project_id AND src.id<>t.id
       AND lower(hex(src.id))=replace(json_extract(CASE WHEN json_valid(t.extension_metadata) THEN t.extension_metadata END,'$.task_origin.source_issue_id'),'-','')
      JOIN issues i ON (i.id=src.id OR i.parent_issue_id=src.id) AND i.project_id=t.project_id AND i.id<>t.id
      WHERE t.id=? AND EXISTS(SELECT 1 FROM issue_relationships r WHERE r.relationship_type='related'
        AND ((r.issue_id=t.id AND r.related_issue_id=src.id) OR (r.issue_id=src.id AND r.related_issue_id=t.id)))
      ORDER BY i.issue_number LIMIT 16").bind(issue).fetch_all(c).await?)
}

pub(super) async fn facts(pool: &SqlitePool, issue: Uuid, key: &str) -> Result<Value> {
    let mut c = pool.acquire().await?;
    let project: Uuid = sqlx::query_scalar("SELECT project_id FROM issues WHERE id=?")
        .bind(issue)
        .fetch_one(&mut *c)
        .await?;
    let registered = delegation::owner::target(&delegation::targets(project), key).is_some();
    Ok(json!({
        "children": children(&mut c, issue).await?,
        "evidence_only": references(&mut c, issue).await?,
        "offline_target_registered": registered,
        "grants_authority": false
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "Requires the owner's read-only local board"]
    async fn live_parent_and_child_facts() {
        let db = std::env::var("HD_BOARD_READONLY").unwrap();
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                sqlx::sqlite::SqliteConnectOptions::new()
                    .filename(db)
                    .read_only(true),
            )
            .await
            .unwrap();
        // The running app may still be on the preceding schema. Shadow only missing receipts.
        if !sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='plan_runs')",
        )
        .fetch_one(&pool)
        .await
        .unwrap()
        {
            sqlx::query("CREATE TEMP TABLE plan_runs(issue,project,parent,state,revision,scope,started,approved_plan)").execute(&pool).await.unwrap();
        }
        let (parent, child): (Uuid, Uuid) = sqlx::query_as(
            "SELECT a.workspace_id,b.workspace_id FROM issues p
            JOIN issues c ON c.parent_issue_id=p.id AND c.project_id=p.project_id
            JOIN issue_workspaces a ON a.issue_id=p.id JOIN issue_workspaces b ON b.issue_id=c.id
            JOIN workspaces x ON x.id=a.workspace_id AND x.archived=0
            JOIN workspaces y ON y.id=b.workspace_id AND y.archived=0
            WHERE p.simple_id='BOTT-132' AND c.simple_id='BOTT-133'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_ne!(parent, child);
        let data = status(&pool, parent).await.unwrap();
        let children = data["dependencies"]["children"].as_array().unwrap();
        assert_eq!(
            children.iter().filter(|c| c["card"] == "BOTT-133").count(),
            1
        );
        assert_eq!(data["dependencies"]["grants_authority"], false);
        assert_eq!(data["items"][0]["execution"]["dispatch"], false);
        assert!(data["items"][0].get("next_action").is_none());
        assert!(data.get("plan").is_none());
        let b = boundary(&pool, child).await.unwrap();
        let plan = children.iter().find(|c| c["card"] == "BOTT-133").unwrap();
        assert!(b.scoped);
        if plan["plan_status"] == "approved" {
            assert!(!b.planning);
            assert_eq!(plan["plan_run"]["grants_authority"], false);
        } else {
            assert!(b.planning && b.held);
        }
        let child_status = status(&pool, child).await.unwrap();
        assert!(child_status["task_goal"].is_null());
        eprintln!(
            "{} children={} child_hold={} parent_dispatch=false",
            data["simple_id"],
            children.len(),
            b.held
        );
    }
}
