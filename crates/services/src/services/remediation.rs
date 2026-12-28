//! Shared execution admission and historical evidence. Methods belong to the agent.
pub mod environment;
pub mod meter;
pub mod usage;
use super::captain_policy::Policy;
use anyhow::{Context, Result, ensure};
use db::models::issue_workspace::IssueWorkspace;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::SqlitePool;
use tokio::sync::broadcast;
use uuid::Uuid;

// Invalidation hints only. All readers re-check the committed ledger.
static CHANGES: std::sync::LazyLock<broadcast::Sender<Uuid>> =
    std::sync::LazyLock::new(|| broadcast::channel(128).0);
pub fn subscribe() -> broadcast::Receiver<Uuid> {
    CHANGES.subscribe()
}
pub fn changed_card(issue: Uuid) {
    let _ = CHANGES.send(issue);
}

pub async fn execution_finished(pool: &SqlitePool, execution: Uuid) {
    if let Ok(issues) =
        sqlx::query_scalar::<_, Uuid>("SELECT iw.issue_id FROM execution_processes e JOIN sessions s ON s.id=e.session_id JOIN issue_workspaces iw ON iw.workspace_id=s.workspace_id WHERE e.id=?1 UNION SELECT issue FROM captain_turns WHERE execution=?1 AND issue IS NOT NULL")
            .bind(execution)
            .fetch_all(pool)
            .await
    {
        for issue in issues {changed_card(issue);}
    }
}

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Settings {
    pub card_tokens: u64,
    pub captain_tokens: u64,
    pub crew_tokens: u64,
}
impl Settings {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            [self.card_tokens, self.captain_tokens, self.crew_tokens]
                .into_iter()
                .all(|n| n <= 1_000_000_000),
            "Invalid token budgets"
        );
        Ok(())
    }
}

#[derive(Debug, sqlx::FromRow)]
pub struct Boundary {
    pub held: bool,
    pub planning: bool,
    pub scoped: bool,
}

// Only explicit holds propagate. A failed check on a parent is evidence,
// not an instruction to disable the tools of its prerequisite worker.
pub async fn boundary(pool: &SqlitePool, ws: Uuid) -> Result<Boundary, sqlx::Error> {
    admission(pool, ws, false).await
}

pub(super) async fn admission(
    pool: &SqlitePool,
    ws: Uuid,
    reviewing: bool,
) -> Result<Boundary, sqlx::Error> {
    sqlx::query_as("WITH RECURSIVE tree(id, project, direct) AS (
 SELECT i.id,i.project_id,1 FROM issues i JOIN issue_workspaces l ON l.issue_id=i.id WHERE l.workspace_id=?1
 UNION SELECT p.id,p.project_id,0 FROM tree t JOIN issues i ON i.id=t.id JOIN issues p ON p.id=i.parent_issue_id AND p.project_id=t.project
 ), facts AS (SELECT t.id,t.direct,json_extract(CASE WHEN json_valid(i.extension_metadata) THEN i.extension_metadata END,'$.plan_workflow.status') plan, json_extract(CASE WHEN json_valid(i.extension_metadata) THEN i.extension_metadata END,'$.plan_workflow.snapshot.workspace') owner_ws FROM tree t JOIN issues i ON i.id=t.id)
 SELECT EXISTS(SELECT 1 FROM facts WHERE direct AND ((plan IN ('captain_review','awaiting_approval') AND NOT ?2) OR (plan='approved' AND replace(lower(owner_ws),'-','')!=lower(hex(?1)))))
 OR EXISTS(SELECT 1 FROM facts t JOIN remediation_findings f ON f.issue=t.id WHERE f.paused AND f.kind!='PASS') AS held,
 EXISTS(SELECT 1 FROM facts WHERE direct AND plan='planning') AS planning,
 EXISTS(SELECT 1 FROM facts t JOIN execution_holds h ON h.issue=t.id) AS scoped")
 .bind(ws).bind(reviewing).fetch_one(pool).await
}

pub async fn check_launch(pool: &SqlitePool, ws: Uuid) -> Result<()> {
    check_agent_launch(pool, ws, None).await
}

/// Only a server-authorized discussion may run through the review hold.
/// Recheck at spawn: queued messages must not follow a replaced or approved plan.
pub async fn agent_boundary(
    pool: &SqlitePool,
    ws: Uuid,
    discussion: Option<Uuid>,
) -> Result<Boundary, sqlx::Error> {
    let Some(expected) = discussion else {
        return boundary(pool, ws).await;
    };
    let mut gate = admission(pool, ws, true).await?;
    let matches: bool = sqlx::query_scalar(
        "SELECT count(*)=1 AND coalesce(min(
           json_extract(i.extension_metadata,'$.plan_workflow.enabled')=1
           AND json_extract(i.extension_metadata,'$.plan_workflow.status')='awaiting_approval'
           AND json_extract(i.extension_metadata,'$.plan_workflow.snapshot.workspace')=?2
           AND json_extract(i.extension_metadata,'$.plan_workflow.snapshot.execution')=?3
         ),0) FROM issues i JOIN issue_workspaces l ON l.issue_id=i.id
         WHERE l.workspace_id=?1 AND i.completed_at IS NULL
         AND json_extract(i.extension_metadata,'$.plan_workflow.enabled')=1",
    )
    .bind(ws)
    .bind(ws.to_string())
    .bind(expected.to_string())
    .fetch_one(pool)
    .await?;
    gate.held |= !matches;
    gate.planning = true;
    Ok(gate)
}

pub(super) async fn check_agent_launch(
    pool: &SqlitePool,
    ws: Uuid,
    discussion: Option<Uuid>,
) -> Result<()> {
    let b = agent_boundary(pool, ws, discussion).await?;
    ensure!(!b.held && !b.scoped, "Owner hold or pending review");
    if let Some((issue, _)) = IssueWorkspace::find_issue_and_project_by_workspace(pool, ws).await? {
        ensure!(
            !usage::card_limited(pool, issue, &Policy::current().remediation).await?,
            "Execution budget exhausted"
        );
    }
    Ok(())
}
pub async fn live_blocked(pool: &SqlitePool, session: Uuid) -> Result<bool, sqlx::Error> {
    let Some(ws) = sqlx::query_scalar("SELECT workspace_id FROM sessions WHERE id=?")
        .bind(session)
        .fetch_optional(pool)
        .await?
    else {
        return Ok(true);
    };
    Ok(check_launch(pool, ws).await.is_err())
}

pub async fn guard(pool: &SqlitePool, issue: Uuid) -> Result<()> {
    let held:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM remediation_findings WHERE issue=?1 AND paused AND kind!='PASS') OR EXISTS(SELECT 1 FROM execution_holds WHERE issue=?1)").bind(issue).fetch_one(pool).await?;
    ensure!(!held, "Owner review required before completion");
    Ok(())
}

pub async fn status(pool: &SqlitePool, ws: Uuid) -> Result<Value> {
    let Some((issue, project)) =
        IssueWorkspace::find_issue_and_project_by_workspace(pool, ws).await?
    else {
        return Ok(Value::Null);
    };
    let rows:Vec<String>=sqlx::query_scalar("SELECT json_object('code',code,'kind',kind,'evidence',evidence,'paused',json(iif(paused,'true','false')),'version',version) FROM remediation_findings WHERE issue=? AND kind!='PASS'").bind(issue).fetch_all(pool).await?;
    let items = rows
        .iter()
        .map(|s| serde_json::from_str::<Value>(s))
        .collect::<Result<Vec<_>, _>>()?;
    let history:Vec<String>=sqlx::query_scalar("SELECT json_object('run',lower(hex(run)),'revision',revision,'result',result,'recorded_at',recorded_at) FROM execution_evidence WHERE project=?1 AND (issue=?2 OR child=?2) ORDER BY recorded_at DESC LIMIT 20").bind(project).bind(issue).fetch_all(pool).await?;
    let evidence = history
        .iter()
        .map(|s| serde_json::from_str::<Value>(s))
        .collect::<Result<Vec<_>, _>>()?;
    let b = boundary(pool, ws).await?;
    if items.is_empty() && evidence.is_empty() && !b.held && !b.scoped && !b.planning {
        return Ok(Value::Null);
    }
    Ok(
        json!({"issue":issue,"items":items,"evidence":evidence,"held":b.held||b.scoped,"planning":b.planning}),
    )
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    pub(crate) async fn fixture() -> (SqlitePool, Uuid) {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        seed_fixture(pool).await
    }

    pub(crate) async fn seed_fixture(pool: SqlitePool) -> (SqlitePool, Uuid) {
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        let id = Uuid::new_v4();
        for q in [
            "INSERT INTO projects(id,name,key) VALUES(?,'Remediation','REM')",
            "INSERT INTO project_statuses(id,project_id,name,color) VALUES(?1,?1,'In Review','#888888')",
            "INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title) VALUES(?1,?1,1,'REM-1',?1,'Test')",
            "INSERT INTO workspaces(id,branch) VALUES(?,'demo')",
            "INSERT INTO issue_workspaces(id,issue_id,workspace_id) VALUES(?1,?1,?1)",
            "INSERT INTO sessions(id,workspace_id) VALUES(?1,?1)",
        ] {
            sqlx::query(q).bind(id).execute(&pool).await.unwrap();
        }
        (pool, id)
    }

    #[tokio::test]
    async fn plan_review_is_bound_to_the_selected_checkout() {
        let (pool, id) = fixture().await;
        for (status, workspace, held, planning, blocked_live) in [
            ("planning", id, false, true, false),
            ("captain_review", id, true, false, true),
            ("awaiting_approval", id, true, false, true),
            ("approved", Uuid::new_v4(), true, false, true),
            ("approved", id, false, false, false),
        ] {
            let metadata = json!({"plan_workflow":{"enabled":true,"status":status,"snapshot":{"workspace":workspace}}});
            sqlx::query("UPDATE issues SET extension_metadata=?")
                .bind(metadata.to_string())
                .execute(&pool)
                .await
                .unwrap();
            let b = boundary(&pool, id).await.unwrap();
            assert_eq!((b.held, b.planning), (held, planning));
            assert_eq!(live_blocked(&pool, id).await.unwrap(), blocked_live);
        }
    }

    #[tokio::test]
    async fn evidence_does_not_restrict_prerequisites_but_owner_pauses_do() {
        let (pool, id) = fixture().await;
        let child = Uuid::new_v4();
        sqlx::query("INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title,parent_issue_id) VALUES(?1,?2,2,'REM-2',?2,'Child',?2)").bind(child).bind(id).execute(&pool).await.unwrap();
        sqlx::query("UPDATE issue_workspaces SET issue_id=?")
            .bind(child)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO remediation_findings(issue,code,kind,evidence,baseline,version) VALUES(?,'blocked','FIXABLE_BUG','failure','rev',1)").bind(id).execute(&pool).await.unwrap();
        let b = boundary(&pool, id).await.unwrap();
        assert!(!b.held && !b.scoped && !b.planning);
        sqlx::query("UPDATE remediation_findings SET paused=1")
            .execute(&pool)
            .await
            .unwrap();
        assert!(boundary(&pool, id).await.unwrap().held);
        assert!(live_blocked(&pool, id).await.unwrap());
        assert!(guard(&pool, id).await.is_err());
    }
}
