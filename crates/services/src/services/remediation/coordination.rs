//! Compute the next handoff from current evidence. This module never grants access.
use super::*;
use sqlx::SqliteConnection;

#[derive(Serialize, sqlx::FromRow)]
pub(super) struct Child {
    pub id: Uuid,
    card: String,
    pub terminal: bool,
    done: bool,
    attached: bool,
}

pub(super) async fn children(c: &mut SqliteConnection, issue: Uuid) -> Result<Vec<Child>> {
    Ok(sqlx::query_as("SELECT i.id,i.simple_id card,p.is_terminal terminal,
      (p.is_terminal AND lower(trim(p.name))='done' AND p.hidden=0) done,
      EXISTS(SELECT 1 FROM issue_workspaces l JOIN workspaces w ON l.workspace_id=w.id WHERE l.issue_id=i.id AND w.archived=0) attached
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

pub(super) async fn plan(
    pool: &SqlitePool,
    issue: Uuid,
    key: &str,
    findings: &[Finding],
    items: &[Value],
) -> Result<Value> {
    let settings = Policy::current().remediation;
    let Some((f, item)) = findings
        .iter()
        .zip(items)
        .filter(|(f, _)| f.kind != "PASS")
        .min_by_key(|(f, _)| {
            if f.paused {
                0
            } else if f.waiting(&settings) || f.pending_inspection().is_some() {
                1
            } else if f.crew_running || f.captain_pending || f.retry_at.is_some() {
                2
            } else if f.preflight() {
                3
            } else {
                4
            }
        })
    else {
        return Ok(Value::Null);
    };
    let mut result = json!({"code":f.code,"version":f.version,"session":f.grant_session,"grants_authority":false});
    let state = item["execution"]["state"].as_str();
    let action = if !settings.enabled || f.paused {
        "hold"
    } else if f.waiting(&settings) || f.pending_inspection().is_some() {
        "owner_decision"
    } else if f.crew_running
        || f.captain_pending
        || f.retry_at.is_some()
        || matches!(state, Some("running" | "review"))
    {
        "follow_execution"
    } else if item["execution"]["dispatch"] == true {
        "dispatch_crew"
    } else if f.strategy == "preflight_blocked" && f.grant_once && !f.resolution.is_empty() {
        let mut c = pool.acquire().await?;
        let direct = children(&mut c, issue).await?;
        result["children"] = json!(direct);
        result["evidence_only"] = json!(references(&mut c, issue).await?);
        let plan: Value = serde_json::from_str(&f.resolution).unwrap_or_default();
        result["condition"] = plan["wake_when"].clone();
        if !f.offline_setup.is_empty() {
            "inspect_receipt"
        } else if plan["dependency"] == "sub_issues" {
            if changed(&plan["required"], &direct) {
                "review_changed_children"
            } else {
                "wait_children"
            }
        } else if plan["dependency"].is_string() {
            "wait_dependency"
        } else if direct.iter().any(|r| !r.terminal) {
            "review_children"
        } else if matches!(plan["cause"].as_str(), Some("setup" | "isolation")) {
            let project: Uuid = sqlx::query_scalar("SELECT project_id FROM issues WHERE id=?")
                .bind(issue)
                .fetch_one(&mut *c)
                .await?;
            let configured =
                delegation::owner::target(&delegation::targets(project), key).is_some();
            let eligible = configured
                && delegation::owner::reservation(&mut c, issue, project)
                    .await
                    .is_ok();
            result["offline_setup"] = json!({"registered":configured,"requires_direct_assignment":true,"eligible":eligible});
            result["guidance"] = json!(
                "Reuse evidence first. If required work is missing, check existing direct children before create_issue(parent_issue_id). For new work use start_workspace with the child issue_id and its own checkout. Check child status and existing workspace first. Never share sessions or relax policy. Never inherit permission or duplicate a related task. For deployment or broker work obtain distinct authority. An offline fixture cannot prove integration."
            );
            if eligible {
                "offer_offline_setup"
            } else {
                "assess_prerequisite"
            }
        } else {
            "wait_dependency"
        }
    } else {
        "follow_execution"
    };
    result["action"] = json!(action);
    Ok(result)
}
