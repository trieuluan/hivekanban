//! Both surfaces render the same card ledger. Proposing never grants a turn.
use super::*;
use sqlx::SqliteConnection;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Proposal {
    pub code: String,
    pub version: i64,
    pub brief: DecisionBrief,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    #[serde(default)]
    pub schema_tables: Vec<String>,
    pub captain: Option<Uuid>,
    pub locale: String,
    pub option_id: Option<String>,
    #[serde(default)]
    pub from_chat: bool,
    #[serde(default)]
    pub local_scope: bool,
    #[serde(default)]
    pub recovery: bool,
    pub recovery_policy: Option<Value>,
}

#[derive(sqlx::FromRow)]
struct Row {
    #[sqlx(flatten)]
    finding: Finding,
    simple_id: String,
    parent_key: Option<String>,
    target: Uuid,
    issue: Uuid,
}

// Never redirect a grant to a guessed session. For legacy data without a
// reporter or execution only a unique active Crew session is unambiguous.
const TARGET:&str="CASE WHEN f.grant_once=1 THEN f.grant_session ELSE COALESCE(
    f.report_session,f.captain_session,
    (SELECT e.session_id FROM remediation_runs r JOIN execution_processes e ON e.id=r.execution
      JOIN sessions prior ON prior.id=e.session_id
      JOIN issue_workspaces current_link ON current_link.workspace_id=prior.workspace_id AND current_link.issue_id=f.issue
      JOIN workspaces active ON active.id=prior.workspace_id AND active.archived=0
      WHERE r.issue=f.issue AND r.code=f.code ORDER BY r.rowid DESC LIMIT 1),
    f.grant_session,
    (SELECT MIN(s.id) FROM issue_workspaces iw JOIN workspaces w ON w.id=iw.workspace_id
     JOIN sessions s ON s.workspace_id=w.id WHERE iw.issue_id=f.issue AND w.archived=0 AND w.kind IS NULL HAVING COUNT(*)=1)) END";

pub async fn inbox(pool: &SqlitePool, captain: Uuid) -> Result<Value> {
    let sql = format!(
        "SELECT {FINDING_COLUMNS}, i.simple_id, (SELECT p.simple_id FROM issues p WHERE p.id=i.parent_issue_id AND p.project_id=i.project_id) AS parent_key, crew.id AS target
      FROM sessions cs JOIN workspaces cw ON cw.id=cs.workspace_id
      JOIN issues i ON cw.captain_project_id IS NULL OR cw.captain_project_id=i.project_id
      JOIN project_statuses ps ON ps.id=i.status_id
      JOIN remediation_findings f ON f.issue=i.id
      JOIN sessions crew ON crew.id={TARGET}
      JOIN workspaces w ON w.id=crew.workspace_id
      JOIN issue_workspaces link ON link.issue_id=i.id AND link.workspace_id=w.id
      WHERE cs.id=? AND cw.kind='orchestrator' AND cw.archived=0 AND w.archived=0
        AND ps.hidden=0 AND ps.is_terminal=0 AND f.kind!='PASS'
      ORDER BY f.rowid DESC"
    );
    let rows: Vec<Row> = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(captain)
        .fetch_all(pool)
        .await?;
    let settings = Policy::current().remediation;
    let mut result = vec![];
    for row in &rows {
        let f = &row.finding;
        if f.waiting(&settings)
            || f.grant_once
            || f.owner_paused()
            || f.local_stopped()
            || (f.phase.is_some() && !f.decision.is_empty())
        {
            result.push(json!({"id":row.target,"issue":row.issue,"simple_id":row.simple_id,"finding":present(f,rows.iter().filter(|x|x.issue==row.issue).map(|x|&x.finding),&row.simple_id,row.parent_key.as_deref(),&settings)}));
        }
    }
    Ok(Value::Array(result))
}

pub async fn replace(pool: &SqlitePool, session: &Session, input: Proposal) -> Result<Value> {
    let (issue, _) = card(pool, session.workspace_id).await?;
    let settings = Policy::read()?.remediation;
    ensure!(settings.enabled, "Remediation disabled");
    let f = open(pool, issue)
        .await?
        .into_iter()
        .find(|f| {
            f.code == input.code
                && f.version == input.version
                && (f.waiting(&settings) || f.can_revise_pause(&settings))
                && !f.grant_once
        })
        .context("Decision changed or not waiting for Owner. Read context_status.")?;
    let brief = localized::for_issue(pool, issue, input.brief).await?;
    ensure!(
        brief.locale.is_some()
            && (2..=3).contains(&brief.options.len())
            && brief.options.iter().any(|o| o.action == "pause"),
        "Supply 2–3 localized options including pause"
    );
    if resolution::interrupts(&brief) {
        resolution::guard(&f, "restart service").await?;
    }
    let body = serde_json::to_string(&brief)?;
    if f.brief == body && f.waiting(&settings) {
        return Ok(json!({"version":f.version,"updated":false,"waiting":true}));
    }
    let mut tx = pool.begin().await?;
    let update = format!(
        "UPDATE remediation_findings AS f SET brief=?,version=version+1,report_session=coalesce(report_session,?)
      WHERE {TARGET}=?
      AND EXISTS(SELECT 1 FROM sessions s JOIN workspaces w ON w.id=s.workspace_id
        JOIN issue_workspaces iw ON iw.workspace_id=w.id AND iw.issue_id=f.issue
        JOIN issues i ON i.id=f.issue JOIN project_statuses ps ON ps.id=i.status_id
        WHERE s.id=? AND w.archived=0 AND w.kind IS NULL AND ps.hidden=0 AND ps.is_terminal=0)
      AND issue=? AND code=? AND version=? AND kind!='PASS' AND grant_once=0 AND captain_pending=0
      AND NOT EXISTS(SELECT 1 FROM remediation_activity WHERE issue=?)"
    );
    let n = sqlx::query(sqlx::AssertSqlSafe(update))
        .bind(&body)
        .bind(session.id)
        .bind(session.id)
        .bind(session.id)
        .bind(issue)
        .bind(&f.code)
        .bind(f.version)
        .bind(issue)
        .execute(&mut *tx)
        .await?;
    ensure!(
        n.rows_affected() == 1,
        "Stale decision. Read context_status again."
    );
    sqlx::query("INSERT INTO remediation_proposals(issue,code,version,session_id,previous,brief)
      VALUES(?,?,?,?,COALESCE(NULLIF(?,''),(SELECT body FROM remediation_briefs WHERE issue=? AND code=? AND locale=? AND version=?),''),?)")
      .bind(issue).bind(&f.code).bind(f.version+1).bind(session.id).bind(f.brief).bind(issue).bind(&f.code).bind(&brief.locale).bind(f.version).bind(body).execute(&mut *tx).await?;
    tx.commit().await?;
    changed_card(issue);
    Ok(
        json!({"updated":true,"version":f.version+1,"waiting":true,"message":"Options updated in Captain and Crew. No turn granted."}),
    )
}

pub(super) async fn validate_selection<'a>(
    conn: &mut SqliteConnection,
    issue: Uuid,
    project: Uuid,
    session: Uuid,
    d: &'a Decision,
) -> Result<(&'static str, Option<&'a str>)> {
    let Some(selection) = &d.selection else {
        return Ok(("crew", None));
    };
    ensure!(
        selection.schema_tables.is_empty()
            || (selection.option_id.is_some() && d.action == "resume" && !selection.local_scope),
        "Schema access requires an explicit option"
    );
    let origin = if let Some(captain) = selection.captain {
        let sql=format!("SELECT EXISTS(SELECT 1 FROM sessions cs JOIN workspaces cw ON cw.id=cs.workspace_id
          JOIN remediation_findings f ON f.issue=? AND f.code=?
          JOIN sessions s ON s.id={TARGET} JOIN workspaces w ON w.id=s.workspace_id
          JOIN issues i ON i.id=f.issue JOIN project_statuses ps ON ps.id=i.status_id
          WHERE cs.id=? AND cw.kind='orchestrator' AND cw.archived=0 AND s.id=? AND w.archived=0
          AND ps.is_terminal=0 AND ps.hidden=0 AND (cw.captain_project_id IS NULL OR cw.captain_project_id=?))");
        let ok: bool = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
            .bind(issue)
            .bind(&d.code)
            .bind(captain)
            .bind(session)
            .bind(project)
            .fetch_one(&mut *conn)
            .await?;
        ensure!(
            ok,
            "Card no longer belongs to this Captain or Crew session."
        );
        if selection.from_chat {
            "chat"
        } else {
            "captain"
        }
    } else {
        "crew"
    };
    if let Some(option) = selection.option_id.as_deref() {
        let raw:Option<String>=sqlx::query_scalar("SELECT CASE WHEN json_extract(NULLIF(f.brief,''),'$.locale')=? THEN f.brief ELSE b.body END
           FROM remediation_findings f LEFT JOIN remediation_briefs b ON b.issue=f.issue AND b.code=f.code AND b.version=f.version AND b.locale=?
           WHERE f.issue=? AND f.code=? AND f.version=?")
            .bind(&selection.locale).bind(&selection.locale).bind(issue).bind(&d.code).bind(d.version).fetch_optional(&mut *conn).await?.flatten();
        let brief = sanitize_brief(serde_json::from_str(
            &raw.context("Stale choice. Reopen the decision.")?,
        )?)?;
        let (id, parent) = localized::target(&mut *conn, issue).await?;
        let brief = localized::checked(brief, &id, parent.as_deref())?;
        let opt = brief
            .options
            .iter()
            .find(|o| o.id == option)
            .context("Unknown option")?;
        ensure!(
            opt.schema_tables == selection.schema_tables,
            "Schema scope changed. Review the listed tables."
        );
        if let Some(effect) = opt.effect {
            ensure!(
                !selection.local_scope || effect == api_types::remediation::Effect::Worktree,
                "Only a worktree edit can use offline recovery"
            );
        }
        let scope = if opt.scope.trim().is_empty() {
            &opt.label
        } else {
            &opt.scope
        };
        ensure!(
            d.action == opt.action && d.note.trim() == scope.trim(),
            "Option scope changed. Review again."
        );
    }
    Ok((origin, selection.option_id.as_deref()))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Reminder {
    pub code: String,
    pub version: i64,
}

// Requeue the notification, never the turn. The existing ledger still gates dispatch.
pub async fn remind(pool: &SqlitePool, session: &Session, input: Reminder) -> Result<()> {
    let (issue, _) = card(pool, session.workspace_id).await?;
    let changed = sqlx::query(
        "UPDATE remediation_findings SET notice_count=0,notified_at=NULL
      WHERE issue=? AND code=? AND version=? AND grant_session=? AND grant_once=1
      AND paused=0 AND notice_count>=2 AND kind!='PASS' AND strategy!='preflight_blocked'
      AND NOT EXISTS(SELECT 1 FROM remediation_activity WHERE issue=?)",
    )
    .bind(issue)
    .bind(input.code)
    .bind(input.version)
    .bind(session.id)
    .bind(issue)
    .execute(pool)
    .await?;
    ensure!(
        changed.rows_affected() == 1,
        "This grant changed or a notification is already pending."
    );
    changed_card(issue);
    Ok(())
}

#[cfg(test)]
mod origin_tests {
    use super::*;
    #[tokio::test]
    async fn split_skips_foreign_history_but_never_redirects_a_grant() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(
            "CREATE TABLE workspaces(id,archived,kind);
        CREATE TABLE sessions(id,workspace_id);
        CREATE TABLE issue_workspaces(issue_id,workspace_id);
        CREATE TABLE execution_processes(id,session_id);
        CREATE TABLE remediation_runs(issue,code,execution);
        CREATE TABLE findings(issue,code,report_session,captain_session,grant_session,grant_once);
        INSERT INTO workspaces VALUES(1,0,NULL),(2,0,NULL);
        INSERT INTO sessions VALUES(11,1),(22,2);
        INSERT INTO issue_workspaces VALUES(128,1),(132,2);
        INSERT INTO execution_processes VALUES(10,11);
        INSERT INTO remediation_runs VALUES(132,'test',10);
        INSERT INTO findings VALUES(132,'test',NULL,NULL,NULL,0);",
        )
        .execute(&pool)
        .await
        .unwrap();
        let sql = format!("SELECT {TARGET} FROM findings f");
        let target = || {
            sqlx::query_scalar::<_, Option<i64>>(sqlx::AssertSqlSafe(sql.clone())).fetch_one(&pool)
        };
        assert_eq!(target().await.unwrap(), Some(22));
        sqlx::query("UPDATE findings SET grant_once=1")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(target().await.unwrap(), None);
        sqlx::raw_sql("UPDATE findings SET grant_once=0; INSERT INTO sessions VALUES(23,2);")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(target().await.unwrap(), None);
    }
}
