//! Revision-bound Plan-First handoff. Only the host writes the artifact.
use super::{pipeline_stage::resolve_workspace_artifacts_dir, remediation};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use uuid::Uuid;

pub const INSTRUCTION: &str = "\n\nPlan-First: read-only. Return the complete proposed plan in the final assistant message between <!-- hivekanban:plan --> and <!-- /hivekanban:plan -->. The host saves plan.md. Do not attempt writes, commits or implementation. If blocked, explain without these markers.";
pub fn markdown(text: &str) -> Option<&str> {
    if !text.trim_end().ends_with("<!-- /hivekanban:plan -->") {
        return None;
    }
    let (_, body) = text.rsplit_once("<!-- hivekanban:plan -->")?;
    let (body, tail) = body.split_once("<!-- /hivekanban:plan -->")?;
    (tail.trim().is_empty() && !body.trim().is_empty()).then(|| body.trim())
}
pub fn digest(body: &str) -> String {
    format!("{:x}", Sha256::digest(body.trim().as_bytes()))
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
pub struct Snapshot {
    pub workspace: Uuid,
    pub execution: Uuid,
    pub revision: String,
    pub bases: Vec<(Uuid, String)>,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CheckoutState {
    Ready,
    MissingBase,
    BaseChanged,
    BranchChanged,
    DirtyWorktree,
    GitUnwritable,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct CheckoutRepoStatus {
    pub repo_id: Uuid,
    pub repo_name: String,
    pub expected_sha: String,
    pub current_sha: Option<String>,
    pub expected_branch: String,
    pub current_branch: Option<String>,
    pub clean: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct CheckoutInspection {
    pub state: CheckoutState,
    pub message: Option<String>,
    pub repos: Vec<CheckoutRepoStatus>,
}

pub async fn publish(
    pool: &SqlitePool,
    ws: Uuid,
    exec: Uuid,
    body: &str,
    root: Option<&std::path::Path>,
) -> Result<()> {
    let Some((issue, session)) = sqlx::query_as::<_, (Uuid, Uuid)>(
        "SELECT i.id,s.id
            FROM issues i
            JOIN issue_workspaces l ON l.issue_id=i.id
            JOIN sessions s ON s.workspace_id=l.workspace_id
            JOIN execution_processes e ON e.session_id=s.id
            WHERE e.id=?
            AND l.workspace_id=?
            AND i.completed_at IS NULL
            AND json_extract(i.extension_metadata,'$.plan_workflow.enabled')=1
            AND json_extract(i.extension_metadata,'$.plan_workflow.status')='planning'
            AND e.dropped=0
            AND e.run_reason='codingagent'
            AND e.status IN ('running','completed')
            AND NOT EXISTS(SELECT 1
            FROM execution_processes n
            JOIN sessions ns ON ns.id=n.session_id
            WHERE ns.workspace_id=s.workspace_id
            AND n.run_reason='codingagent'
            AND n.created_at>e.created_at
            AND n.dropped=0)",
    )
    .bind(exec)
    .bind(ws)
    .fetch_optional(pool)
    .await?
    else {
        return Ok(());
    };
    let dir = resolve_workspace_artifacts_dir(pool, ws, root)
        .await
        .context("No plan directory")?;
    let body = body.trim();
    ensure!(
        !body.is_empty() && body.len() <= 1024 * 1024,
        "Invalid plan size"
    );
    let bases = sqlx::query_as::<_, (Uuid, String)>(
        "SELECT repo_id,before_head_commit
            FROM execution_process_repo_states
            WHERE execution_process_id=?
            AND before_head_commit IS NOT NULL
            ORDER BY repo_id",
    )
    .bind(exec)
    .fetch_all(pool)
    .await?;
    let snap = Snapshot {
        workspace: ws,
        execution: exec,
        revision: digest(body),
        bases,
    };
    let mut tx = pool.begin().await?;
    let result=sqlx::query("UPDATE issues
            SET extension_metadata=json_set(extension_metadata,'$.plan_workflow.status','awaiting_approval','$.plan_workflow.plan_path','plan.md','$.plan_workflow.snapshot',json(?)),updated_at=datetime('now','subsec')
            WHERE id=?
            AND completed_at IS NULL
            AND json_extract(extension_metadata,'$.plan_workflow.status')='planning'
            AND EXISTS(SELECT 1
            FROM workspaces
            WHERE id=?
            AND archived=0)
            AND EXISTS(SELECT 1
            FROM sessions
            WHERE id=?
            AND workspace_id=?)")
 .bind(serde_json::to_string(&snap)?).bind(issue).bind(ws).bind(session).bind(ws).execute(&mut *tx).await?;
    if result.rows_affected() != 1 {
        return Ok(());
    }
    tokio::fs::create_dir_all(&dir).await?;
    let tmp = dir.join(format!(".plan-{}.tmp", Uuid::new_v4()));
    let target = dir.join("plan.md");
    tokio::fs::write(&tmp, format!("{body}\n")).await?;
    if let Err(e) = tokio::fs::rename(&tmp, &target).await {
        let _ = tokio::fs::remove_file(tmp).await;
        return Err(e.into());
    }
    tx.commit().await?;
    remediation::changed_card(issue);
    Ok(())
}

#[derive(Serialize)]
pub struct Review {
    pub snapshot: Snapshot,
    pub markdown: String,
    pub session: Uuid,
    pub status: String,
    pub issue_simple_id: String,
    pub issue_title: String,
    pub workspace_name: Option<String>,
    pub workspace_branch: String,
    pub checkout: CheckoutInspection,
    #[serde(skip)]
    raw: String,
    #[serde(skip)]
    prior: Value,
    #[serde(skip)]
    pub decision: Option<Uuid>,
}

fn missing_base_checkout(msg: &str) -> CheckoutInspection {
    CheckoutInspection {
        state: CheckoutState::MissingBase,
        message: Some(msg.to_string()),
        repos: vec![],
    }
}

pub async fn review(pool: &SqlitePool, issue: Uuid) -> Result<Review> {
    let (issue_simple_id, issue_title, raw): (String, String, String) = sqlx::query_as(
        "SELECT simple_id,title,json_extract(extension_metadata,'$.plan_workflow')
            FROM issues
            WHERE id=?
            AND completed_at IS NULL
            AND json_extract(extension_metadata,'$.plan_workflow.enabled')=1",
    )
    .bind(issue)
    .fetch_one(pool)
    .await?;
    let wf: Value = serde_json::from_str(&raw)?;
    let wf_status = wf["status"].as_str().unwrap_or_default();
    if wf["snapshot"].is_null() && matches!(wf_status, "planning" | "awaiting_approval") {
        let linked = sqlx::query_as::<_, (Uuid, Uuid, Uuid, Option<String>, String)>(
            "SELECT w.id,e.id,s.id,w.name,w.branch
            FROM issue_workspaces l
            JOIN workspaces w ON w.id=l.workspace_id
            JOIN sessions s ON s.workspace_id=w.id
            JOIN execution_processes e ON e.session_id=s.id
            WHERE l.issue_id=?
            AND w.archived=0
            AND w.worktree_deleted=0
            AND e.dropped=0
            AND e.run_reason='codingagent'
            ORDER BY e.created_at DESC,e.id LIMIT 1",
        )
        .bind(issue)
        .fetch_optional(pool)
        .await?;
        if wf_status == "planning" {
            let (workspace, execution, session, workspace_name, workspace_branch) = match linked {
                Some(row) => row,
                None => {
                    let ws_row = sqlx::query_as::<_, (Uuid, Option<Uuid>, Option<String>, String)>(
                        "SELECT w.id,s.id,w.name,w.branch
                        FROM issue_workspaces l
                        JOIN workspaces w ON w.id=l.workspace_id
                        LEFT JOIN sessions s ON s.workspace_id=w.id
                        WHERE l.issue_id=?
                        AND w.archived=0
                        ORDER BY w.created_at DESC LIMIT 1",
                    )
                    .bind(issue)
                    .fetch_optional(pool)
                    .await?;
                    match ws_row {
                        Some((ws, sess, name, branch)) => (
                            ws,
                            Uuid::nil(),
                            sess.unwrap_or_else(Uuid::nil),
                            name,
                            branch,
                        ),
                        None => (Uuid::nil(), Uuid::nil(), Uuid::nil(), None, String::new()),
                    }
                }
            };
            return Ok(Review {
                raw,
                prior: wf,
                decision: None,
                snapshot: Snapshot {
                    workspace,
                    execution,
                    revision: String::new(),
                    bases: vec![],
                },
                session,
                status: "planning".into(),
                issue_simple_id,
                issue_title,
                workspace_name,
                workspace_branch,
                checkout: missing_base_checkout("Plan is still in progress."),
                markdown: String::new(),
            });
        }
        // Legacy plans have no trustworthy association with a base. Offer a
        // read-only re-plan in the last active workspace, never an approval.
        let (workspace, execution, session, workspace_name, workspace_branch) =
            linked.context("Plan workspace or session is no longer active")?;
        return Ok(Review {
            raw,
            prior: wf,
            decision: None,
            snapshot: Snapshot {
                workspace,
                execution,
                revision: String::new(),
                bases: vec![],
            },
            session,
            status: "awaiting_approval".into(),
            issue_simple_id,
            issue_title,
            workspace_name,
            workspace_branch,
            checkout: missing_base_checkout(
                "Legacy plan without a verified base. Re-plan before approval.",
            ),
            markdown: "Legacy plan without a verified base. Re-plan before approval.".into(),
        });
    }
    let mut snapshot: Snapshot =
        serde_json::from_value(wf["snapshot"].clone()).context("Missing plan revision")?;
    let ws = snapshot.workspace;
    let (session, workspace_name, workspace_branch) =
        sqlx::query_as::<_, (Uuid, Option<String>, String)>(
            "SELECT s.id,w.name,w.branch
            FROM sessions s
            JOIN execution_processes e ON e.session_id=s.id
            JOIN workspaces w ON w.id=s.workspace_id
            JOIN issue_workspaces l ON l.workspace_id=w.id
            WHERE w.id=?
            AND l.issue_id=?
            AND e.id=?
            AND w.archived=0
            AND w.worktree_deleted=0
            AND e.dropped=0",
        )
        .bind(ws)
        .bind(issue)
        .bind(snapshot.execution)
        .fetch_one(pool)
        .await
        .context("Plan workspace or session is no longer active")?;
    let path = resolve_workspace_artifacts_dir(pool, ws, None)
        .await
        .context("No plan directory")?
        .join("plan.md");
    let markdown = match tokio::fs::symlink_metadata(&path).await {
        Ok(stat) if stat.is_file() && stat.len() <= 1024 * 1024 => {
            tokio::fs::read_to_string(path).await.ok()
        }
        _ => None,
    };
    let markdown = markdown
        .filter(|text| !text.trim().is_empty() && digest(text) == snapshot.revision)
        .unwrap_or_else(|| {
            // Do not pass modified artifact content to the next executor.
            snapshot.revision.clear();
            "Missing or changed plan. Re-plan before approval.".into()
        });
    let checkout = if snapshot.revision.is_empty() {
        missing_base_checkout("Missing or changed plan. Re-plan before approval.")
    } else {
        inspect_checkout(pool, &snapshot).await?
    };
    Ok(Review {
        raw,
        prior: wf.clone(),
        decision: None,
        snapshot,
        markdown,
        session,
        status: wf_status.into(),
        issue_simple_id,
        issue_title,
        workspace_name,
        workspace_branch,
        checkout,
    })
}

pub async fn inspect_checkout(pool: &SqlitePool, snap: &Snapshot) -> Result<CheckoutInspection> {
    if snap.workspace.is_nil() || snap.bases.is_empty() {
        return Ok(missing_base_checkout(
            "Missing plan base. Re-plan for this checkout.",
        ));
    }
    let paths = sqlx::query_as::<_, (Uuid, Option<String>, String, String)>(
        "SELECT r.id,w.container_ref,r.name,w.branch
            FROM workspaces w
            JOIN workspace_repos wr ON wr.workspace_id=w.id
            JOIN repos r ON r.id=wr.repo_id
            WHERE w.id=?
            ORDER BY r.id",
    )
    .bind(snap.workspace)
    .fetch_all(pool)
    .await?;
    let bases = snap.bases.clone();
    tokio::task::spawn_blocking(move || -> Result<CheckoutInspection> {
        if paths.is_empty() || paths.len() != bases.len() {
            return Ok(missing_base_checkout(
                "Missing plan base. Re-plan for this checkout.",
            ));
        }
        let git = git::GitService::new();
        let mut repos = Vec::with_capacity(paths.len());
        let mut first_failure: Option<(CheckoutState, String)> = None;
        for ((id, dir, name, branch), (repo, sha)) in paths.into_iter().zip(bases) {
            let Some(dir) = dir else {
                first_failure.get_or_insert((
                    CheckoutState::MissingBase,
                    "Missing plan base. Re-plan for this checkout.".into(),
                ));
                repos.push(CheckoutRepoStatus {
                    repo_id: repo,
                    repo_name: name,
                    expected_sha: sha,
                    current_sha: None,
                    expected_branch: branch,
                    current_branch: None,
                    clean: false,
                });
                continue;
            };
            let path = std::path::Path::new(&dir).join(&name);
            let head = git.get_head_info(&path).ok();
            let clean = head
                .as_ref()
                .and_then(|_| git.is_worktree_clean(&path).ok())
                .unwrap_or(false);
            let (current_sha, current_branch) = match &head {
                Some(info) => (Some(info.oid.clone()), Some(info.branch.clone())),
                None => (None, None),
            };
            if id != repo || head.is_none() {
                first_failure.get_or_insert((
                    CheckoutState::MissingBase,
                    "Missing plan base. Re-plan for this checkout.".into(),
                ));
            } else if current_branch.as_deref() != Some(branch.as_str()) {
                first_failure.get_or_insert((
                    CheckoutState::BranchChanged,
                    "Checkout changed since planning. Review the new base.".into(),
                ));
            } else if current_sha.as_deref() != Some(sha.as_str()) {
                first_failure.get_or_insert((
                    CheckoutState::BaseChanged,
                    "Checkout changed since planning. Review the new base.".into(),
                ));
            } else if !clean {
                first_failure.get_or_insert((
                    CheckoutState::DirtyWorktree,
                    "Checkout changed since planning. Review the new base.".into(),
                ));
            } else if let (Ok(git_dir), Ok(common_dir)) =
                (git.get_git_dir(&path), git.get_common_dir(&path))
            {
                for root in [git_dir, common_dir] {
                    let probe = root.join(format!(".hivekanban-preflight-{}", Uuid::new_v4()));
                    if std::fs::File::create_new(&probe).is_err() {
                        first_failure.get_or_insert((
                            CheckoutState::GitUnwritable,
                            "Git metadata is not writable".into(),
                        ));
                        break;
                    }
                    let _ = std::fs::remove_file(probe);
                }
            } else {
                first_failure.get_or_insert((
                    CheckoutState::GitUnwritable,
                    "Git metadata is not writable".into(),
                ));
            }
            repos.push(CheckoutRepoStatus {
                repo_id: repo,
                repo_name: name,
                expected_sha: sha,
                current_sha,
                expected_branch: branch,
                current_branch,
                clean,
            });
        }
        if let Some((state, message)) = first_failure {
            Ok(CheckoutInspection {
                state,
                message: Some(message),
                repos,
            })
        } else {
            Ok(CheckoutInspection {
                state: CheckoutState::Ready,
                message: None,
                repos,
            })
        }
    })
    .await?
}

pub async fn validate_checkout(pool: &SqlitePool, snap: &Snapshot) -> Result<()> {
    let check = inspect_checkout(pool, snap).await?;
    ensure!(
        check.state == CheckoutState::Ready,
        "{}",
        check
            .message
            .unwrap_or_else(|| "Checkout changed since planning. Review the new base.".into())
    );
    Ok(())
}

pub async fn decide(
    pool: &SqlitePool,
    issue: Uuid,
    expected: &Snapshot,
    approve: bool,
) -> Result<Review> {
    let mut r = review(pool, issue).await?;
    ensure!(
        r.status == "awaiting_approval" && r.snapshot == *expected,
        "Plan is stale or already handled"
    );
    let boundary = remediation::admission(pool, expected.workspace, true).await?;
    ensure!(!boundary.held && !boundary.scoped, "Owner hold");
    ensure!(
        !remediation::usage::card_limited(
            pool,
            issue,
            &super::captain_policy::Policy::current().remediation
        )
        .await?,
        "Execution budget exhausted"
    );
    if approve {
        ensure!(!expected.revision.is_empty(), "Re-plan first");
        validate_checkout(pool, expected).await?;
    }
    let mut patch = if approve {
        json!({"status":"approved","approved_at":chrono::Utc::now().to_rfc3339()})
    } else {
        json!({"status":"planning","snapshot":null,"approved_at":null,"plan_path":null})
    };
    let token = Uuid::new_v4();
    patch["decision_id"] = json!(token);
    r.decision = Some(token);
    let result=sqlx::query("UPDATE issues
            SET extension_metadata=json_patch(extension_metadata,json_object('plan_workflow',json(?))),updated_at=datetime('now','subsec')
            WHERE id=?
            AND completed_at IS NULL
            AND json_extract(extension_metadata,'$.plan_workflow.status')='awaiting_approval'
            AND json(json_extract(extension_metadata,'$.plan_workflow'))=json(?)
            AND NOT EXISTS(SELECT 1
            FROM execution_processes e
            JOIN sessions s ON s.id=e.session_id
            JOIN issue_workspaces l ON l.workspace_id=s.workspace_id
            WHERE l.issue_id=issues.id
            AND e.status='running')").bind(patch.to_string()).bind(issue).bind(&r.raw).execute(pool).await?;
    ensure!(
        result.rows_affected() == 1,
        "Plan changed or another execution is active"
    );
    remediation::changed_card(issue);
    Ok(r)
}

/// Explicit Owner disable action when Plan-First gating is no longer wanted
/// before approval (must be idle and without owner holds).
pub async fn disable(pool: &SqlitePool, issue: Uuid, expected: Option<&Snapshot>) -> Result<()> {
    let raw: String = sqlx::query_scalar(
        "SELECT json_extract(extension_metadata,'$.plan_workflow')
            FROM issues
            WHERE id=?
            AND completed_at IS NULL
            AND json_extract(extension_metadata,'$.plan_workflow.enabled')=1",
    )
    .bind(issue)
    .fetch_one(pool)
    .await
    .context("Plan-First is not enabled on this card")?;
    let wf: Value = serde_json::from_str(&raw)?;
    ensure!(wf["status"] != "approved", "Plan is already approved");
    if !wf["snapshot"].is_null()
        && let Some(exp) = expected
    {
        let cur: Snapshot =
            serde_json::from_value(wf["snapshot"].clone()).context("Missing plan revision")?;
        ensure!(cur == *exp, "Plan is stale or already handled");
    }
    let linked_ws: Vec<Uuid> = sqlx::query_scalar(
        "SELECT l.workspace_id
            FROM issue_workspaces l
            JOIN workspaces w ON w.id=l.workspace_id
            WHERE l.issue_id=?
            AND w.archived=0",
    )
    .bind(issue)
    .fetch_all(pool)
    .await?;
    for ws in linked_ws {
        let boundary = remediation::admission(pool, ws, true).await?;
        ensure!(!boundary.scoped, "Owner hold");
    }
    let held_on_tree: bool = sqlx::query_scalar(
        "WITH RECURSIVE tree(id, project) AS (
            SELECT id, project_id FROM issues WHERE id=?1
            UNION SELECT p.id, p.project_id FROM tree t JOIN issues i ON i.id=t.id JOIN issues p ON p.id=i.parent_issue_id AND p.project_id=t.project
        )
        SELECT EXISTS(SELECT 1 FROM tree t JOIN remediation_findings f ON f.issue=t.id WHERE f.paused AND f.kind!='PASS')
            OR EXISTS(SELECT 1 FROM tree t JOIN execution_holds h ON h.issue=t.id)",
    )
    .bind(issue)
    .fetch_one(pool)
    .await?;
    ensure!(!held_on_tree, "Owner hold");

    let result = sqlx::query(
        "UPDATE issues
            SET extension_metadata=json_set(extension_metadata,'$.plan_workflow',json('{\"enabled\":false}')),updated_at=datetime('now','subsec')
            WHERE id=?
            AND completed_at IS NULL
            AND json_extract(extension_metadata,'$.plan_workflow.enabled')=1
            AND json_extract(extension_metadata,'$.plan_workflow.status') IN ('planning','awaiting_approval')
            AND json(json_extract(extension_metadata,'$.plan_workflow'))=json(?)
            AND NOT EXISTS(SELECT 1
            FROM execution_processes e
            JOIN sessions s ON s.id=e.session_id
            JOIN issue_workspaces l ON l.workspace_id=s.workspace_id
            WHERE l.issue_id=issues.id
            AND e.status='running')",
    )
    .bind(issue)
    .bind(&raw)
    .execute(pool)
    .await?;
    ensure!(
        result.rows_affected() == 1,
        "Wait for the active turn to finish or refresh plan state"
    );
    remediation::changed_card(issue);
    Ok(())
}

/// A failed dispatch must not leave the approval gate open. A newer decision
/// or a published replacement always wins over this rollback.
pub async fn restore_failed_dispatch(pool: &SqlitePool, issue: Uuid, r: &Review) -> Result<()> {
    let token = r.decision.context("Missing decision")?;
    let result=sqlx::query("UPDATE issues
            SET extension_metadata=json_set(extension_metadata,'$.plan_workflow',json(?)),updated_at=datetime('now','subsec')
            WHERE id=?
            AND json_extract(extension_metadata,'$.plan_workflow.decision_id')=?
            AND json_extract(extension_metadata,'$.plan_workflow.status') IN ('approved','planning')
            AND NOT EXISTS(SELECT 1
            FROM execution_processes e
            JOIN sessions s ON s.id=e.session_id
            WHERE s.workspace_id=?
            AND e.status='running')").bind(r.prior.to_string()).bind(issue).bind(token.to_string()).bind(r.snapshot.workspace).execute(pool).await?;
    ensure!(
        result.rows_affected() == 1,
        "Check plan state before retrying"
    );
    remediation::changed_card(issue);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn publication_is_once_per_planning_turn() -> Result<()> {
        let (pool, id) = super::super::remediation::tests::fixture().await;
        let tmp = tempfile::tempdir()?;
        sqlx::query("UPDATE issues SET extension_metadata=?")
            .bind(json!({"plan_workflow":{"enabled":true,"status":"planning"}}).to_string())
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO execution_processes(id,session_id,run_reason,status) VALUES(?1,?1,'codingagent','completed')").bind(id).execute(&pool).await?;
        publish(&pool, id, id, "# Proposed", Some(tmp.path())).await?;
        publish(&pool, id, id, "# Late duplicate", Some(tmp.path())).await?;
        assert!(remediation::boundary(&pool, id).await?.held);
        let path = tmp
            .path()
            .join(id.to_string())
            .join(id.to_string())
            .join("plan.md");
        assert_eq!(std::fs::read_to_string(path)?, "# Proposed\n");
        Ok(())
    }
    #[test]
    fn only_complete_final_frames_are_reviewable() {
        assert_eq!(markdown("ok <!-- hivekanban:plan --># steps"), None);
        assert_eq!(
            markdown("<!-- hivekanban:plan --> <!-- /hivekanban:plan -->"),
            None
        );
        assert_eq!(
            markdown("<!-- hivekanban:plan -->abc<!-- /hivekanban:plan --> blocked"),
            None
        );
        assert_eq!(
            markdown("ok <!-- hivekanban:plan --> # steps <!-- /hivekanban:plan --> "),
            Some("# steps")
        );
        assert_ne!(digest("A"), digest("B"));
    }

    #[tokio::test]
    async fn disable_clears_idle_plan_gate_and_blocks_running_or_approved() -> Result<()> {
        let (pool, id) = super::super::remediation::tests::fixture().await;
        sqlx::query("UPDATE issues SET extension_metadata=?")
            .bind(json!({"plan_workflow":{"enabled":true,"status":"planning"}}).to_string())
            .execute(&pool)
            .await?;
        assert!(remediation::boundary(&pool, id).await?.planning);

        // Running turn prevents disabling Plan-First.
        sqlx::query("INSERT INTO execution_processes(id,session_id,run_reason,status) VALUES(?1,?1,'codingagent','running')")
            .bind(id)
            .execute(&pool)
            .await?;
        assert!(disable(&pool, id, None).await.is_err());

        // Completing the turn allows explicit Owner disable.
        sqlx::query("UPDATE execution_processes SET status='completed' WHERE id=?")
            .bind(id)
            .execute(&pool)
            .await?;
        disable(&pool, id, None).await?;
        let b = remediation::boundary(&pool, id).await?;
        assert!(!b.planning && !b.held);

        // Already approved plans cannot be disabled via this path.
        sqlx::query("UPDATE issues SET extension_metadata=?")
            .bind(json!({"plan_workflow":{"enabled":true,"status":"approved"}}).to_string())
            .execute(&pool)
            .await?;
        assert!(disable(&pool, id, None).await.is_err());
        Ok(())
    }

    #[tokio::test]
    async fn inspect_checkout_reports_missing_base_when_bases_empty() -> Result<()> {
        let (pool, id) = super::super::remediation::tests::fixture().await;
        let check = inspect_checkout(
            &pool,
            &Snapshot {
                workspace: id,
                execution: id,
                revision: "abc".into(),
                bases: vec![],
            },
        )
        .await?;
        assert_eq!(check.state, CheckoutState::MissingBase);
        assert!(check.repos.is_empty());
        Ok(())
    }
}
