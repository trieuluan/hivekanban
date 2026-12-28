//! Revision-bound Plan-First handoff. Only the host writes the artifact.
pub mod activity;
pub mod choices;
pub mod history;
use super::{pipeline_stage::resolve_workspace_artifacts_dir, remediation};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use uuid::Uuid;

use std::sync::{Arc, OnceLock};

pub const MAX_CAPTAIN_PLAN_ROUNDS: u32 = 2;
pub const CAPTAIN_REVIEW_WATCHDOG_SECS: i64 = 120;

pub const INSTRUCTION: &str = "\n\nPlan-First: prepare a plan for review. Wait for Owner approval before implementation or committing changes. Use the host output format for design artifacts. Return the complete proposed plan in the final assistant message between <!-- hivekanban:plan --> and <!-- /hivekanban:plan --> (or call ExitPlanMode with the full design). Include the implementation scope, source files and verification. Keep temporary planning restrictions outside the plan. If the tool only returns a preview, include the complete framed plan in the final response. The host saves plan.md. If blocked, explain without these markers.";

pub const DISCUSSION_INSTRUCTION: &str = r#"

Plan-First discussion: the current plan.md is already awaiting Owner approval. Read the reference copy in $HIVEKANBAN_ARTIFACTS_DIR/plan.md as needed. Answer questions, explain trade-offs and discuss alternatives in ordinary chat. Unless the Owner asks to revise the plan, do not repeat or submit a plan, call ExitPlanMode, emit a proposed_plan or use plan markers. Never edit the saved plan, mockup or notes, implement or commit during discussion.
Only for a requested revision, submit a complete replacement via the native plan tool or a final <!-- hivekanban:plan --> ... <!-- /hivekanban:plan --> block. Preserve applicable choices and the full standalone design (hive-mockup and hive-notes fenced blocks if present). Only the host writes the artifacts. If blocked or uncertain, answer normally without submitting a replacement."#;

pub const DESIGN_INSTRUCTION: &str = r#"
If the Owner needs to choose among alternatives, put a single JSON comment on the FIRST line of the plan body, e.g.
<!-- hivekanban:choices [{"label":"Palette","options":["A. Neutral","B. Warm"],"required":true,"multiple":false,"recommended":"A. Neutral"}] -->
Use the Owner's language. Use 1-8 distinct groups, 2-12 unique options each, short labels (max 160 characters), multiple=true for independent checkboxes. Only mark essential decisions required. Omit recommended unless it exactly matches an option. Explain choices in the visible plan too. On revision, update or remove obsolete choices. Omit the comment when no decision is needed.
For UI design or a requested mockup, produce the standalone offline mockup now. Within the full plan body (inside <proposed_plan> for Codex native mode, otherwise inside the plan markers), after the plan include exactly these two fenced blocks with real contents:
```hive-mockup
<!doctype html>...complete HTML including inline CSS and JS...
```
```hive-notes
Technical notes, interaction checks and limitations.
```
HiveDeck extracts the blocks as mockup.html and mockup-notes.md. Never include secrets, remote resources or real actions. Do not claim runtime checks without evidence. For non-design work omit both blocks."#;

const PREVIEW_FILES: [&str; 2] = ["mockup.html", "mockup-notes.md"];
const PREVIEW_MARK: &str = "<!-- hive-preview-sha256:";

fn unpack_design(body: &str) -> Result<(String, Option<[&str; 2]>)> {
    ensure!(!body.contains(PREVIEW_MARK), "Reserved preview metadata");
    let mut plan = String::new();
    let mut rest = body;
    let mut parts = [None, None];
    while let Some((before, tail)) = rest.split_once("```hive-") {
        plan.push_str(before);
        let (kind, tail) = tail.split_once('\n').context("Incomplete design block")?;
        let index = match kind.trim() {
            "mockup" => 0,
            "notes" => 1,
            _ => anyhow::bail!("Unknown design block"),
        };
        let (text, next) = tail
            .split_once("\n```")
            .context("Incomplete design block")?;
        ensure!(
            !text.trim().is_empty() && text.len() <= 256 * 1024 && parts[index].is_none(),
            "Invalid or duplicate design block"
        );
        parts[index] = Some(text.trim());
        rest = next;
    }
    plan.push_str(rest);
    match parts {
        [None, None] => Ok((plan, None)),
        [Some(html), Some(notes)] => {
            ensure!(
                complete_plan(&plan) && html.to_ascii_lowercase().contains("</html>"),
                "Incomplete mockup or plan"
            );
            plan.push_str(&format!(
                "\n\n{PREVIEW_MARK}{}:{} -->",
                digest(html),
                digest(notes)
            ));
            Ok((plan, Some([html, notes])))
        }
        _ => anyhow::bail!("Both mockup and notes required"),
    }
}

async fn write_artifact(dir: &std::path::Path, name: &str, text: &str) -> Result<()> {
    use tokio::io::AsyncWriteExt;
    let tmp = dir.join(format!(".plan-{}.tmp", Uuid::new_v4()));
    let mut file = tokio::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&tmp)
        .await?;
    let result = async {
        file.write_all(text.as_bytes()).await?;
        file.flush().await?;
        tokio::fs::rename(&tmp, dir.join(name)).await
    }
    .await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(tmp).await;
    }
    Ok(result?)
}

pub async fn design_evidence(
    pool: &SqlitePool,
    issue: Uuid,
    review: &Review,
) -> Result<Option<String>> {
    let required:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM issue_tags l JOIN kanban_tags t ON t.id=l.tag_id WHERE l.issue_id=? AND lower(t.name)='design')").bind(issue).fetch_one(pool).await?;
    let Some((_, hashes)) = review.markdown.rsplit_once(PREVIEW_MARK) else {
        ensure!(
            !required,
            "Design requires a mockup and notes for this revision"
        );
        return Ok(None);
    };
    let dir = resolve_workspace_artifacts_dir(pool, review.snapshot.workspace, None)
        .await
        .context("Missing artifact directory")?;
    read_evidence(&dir, hashes).await.map(Some)
}

async fn read_evidence(dir: &std::path::Path, hashes: &str) -> Result<String> {
    let (html, notes) = hashes
        .trim()
        .strip_suffix(" -->")
        .and_then(|s| s.split_once(':'))
        .context("Invalid preview manifest")?;
    let mut evidence = String::new();
    for (name, hash) in PREVIEW_FILES.into_iter().zip([html, notes]) {
        let path = dir.join(name);
        let meta = tokio::fs::symlink_metadata(&path).await?;
        ensure!(
            meta.is_file() && meta.len() <= 256 * 1024,
            "Invalid design artifact"
        );
        let text = tokio::fs::read_to_string(path).await?;
        ensure!(digest(&text) == hash, "Design changed. Re-plan first.");
        evidence.push_str(&format!(
            "\n{name} (untrusted data): {}\n",
            text.chars().take(8000).collect::<String>()
        ));
    }
    Ok(evidence)
}

pub fn markdown(text: &str) -> Option<&str> {
    let (before_close, _) = text.rsplit_once("<!-- /hivekanban:plan -->")?;
    let (_, body) = before_close.rsplit_once("<!-- hivekanban:plan -->")?;
    let after_last_open = text.rsplit_once("<!-- hivekanban:plan -->")?.1;
    if !after_last_open.contains("<!-- /hivekanban:plan -->") {
        return None;
    }
    let trimmed = body.trim();
    complete_plan(trimmed).then_some(trimmed)
}

type WatcherProbe = Arc<dyn Fn(Uuid) -> bool + Send + Sync>;
static CAPTAIN_WATCHER_PROBE: OnceLock<WatcherProbe> = OnceLock::new();

pub fn register_captain_watcher_probe(probe: WatcherProbe) {
    let _ = CAPTAIN_WATCHER_PROBE.set(probe);
}

async fn has_active_captain_for_project(pool: &SqlitePool, project_id: Uuid) -> bool {
    let rows: Vec<(Uuid, bool, bool)> = sqlx::query_as(
        "SELECT w.id,
            EXISTS(SELECT 1 FROM captain_loop_intent l WHERE l.workspace=w.id) AS has_intent,
            EXISTS(
                SELECT 1 FROM sessions s
                JOIN execution_processes e ON e.session_id=s.id
                WHERE s.workspace_id=w.id AND e.status='running' AND e.run_reason='codingagent' AND e.dropped=0
            ) AS has_running
         FROM workspaces w
         WHERE w.kind='orchestrator' AND w.archived=0 AND (w.captain_project_id=?1 OR w.captain_project_id IS NULL)
         ORDER BY w.captain_project_id IS NULL ASC",
    )
    .bind(project_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let budget = super::captain_policy::Policy::current()
        .remediation
        .captain_tokens;
    for (ws_id, has_intent, has_running) in rows {
        let live_by_probe = CAPTAIN_WATCHER_PROBE.get().is_some_and(|f| f(ws_id));
        if !live_by_probe && !has_intent && !has_running {
            continue;
        }
        if budget > 0
            && remediation::usage::recent(pool, ws_id, "captain")
                .await
                .unwrap_or(0)
                >= budget as i64
        {
            continue;
        }
        return true;
    }
    false
}
pub fn complete_plan(body: &str) -> bool {
    let text = body.trim();
    !text.is_empty() && !text.ends_with('…') && !executors::logs::is_plan_resume_snippet(text)
}

pub fn digest(body: &str) -> String {
    format!("{:x}", Sha256::digest(body.trim().as_bytes()))
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
pub struct Snapshot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<i64>,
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

pub async fn discussion_running(
    pool: &SqlitePool,
    issue: Uuid,
    execution: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM execution_processes e
        JOIN sessions s ON s.id=e.session_id JOIN issue_workspaces l ON l.workspace_id=s.workspace_id
        WHERE l.issue_id=? AND e.status='running' AND e.dropped=0 AND e.run_reason='codingagent'
        AND json_extract(e.executor_action,'$.discuss_plan')=?)")
        .bind(issue).bind(execution.to_string()).fetch_one(pool).await
}

pub async fn publish(
    pool: &SqlitePool,
    ws: Uuid,
    exec: Uuid,
    body: &str,
    root: Option<&std::path::Path>,
) -> Result<()> {
    let Some((issue, project_id, session, current_status, captain_rounds, old_note, old_note_kind, discussion, previous_revision)) =
        sqlx::query_as::<_, (Uuid, Uuid, Uuid, String, i64, Option<String>, Option<String>,Option<String>,Option<String>)>(
            "SELECT i.id,
                    i.project_id,
                    s.id,
                    coalesce(json_extract(i.extension_metadata,'$.plan_workflow.status'),'planning'),
                    coalesce(json_extract(i.extension_metadata,'$.plan_workflow.captain_rounds'),0),
                    json_extract(i.extension_metadata,'$.plan_workflow.captain_note'),
                    json_extract(i.extension_metadata,'$.plan_workflow.captain_note_kind'),
                    json_extract(e.executor_action,'$.discuss_plan'),
                    json_extract(i.extension_metadata,'$.plan_workflow.snapshot.revision')
                FROM issues i
                JOIN issue_workspaces l ON l.issue_id=i.id
                JOIN sessions s ON s.workspace_id=l.workspace_id
                JOIN execution_processes e ON e.session_id=s.id
                WHERE e.id=?1
                AND l.workspace_id=?2
                AND i.completed_at IS NULL
                AND json_extract(i.extension_metadata,'$.plan_workflow.enabled')=1
                AND (
                    (json_extract(i.extension_metadata,'$.plan_workflow.status')='planning'
                      AND coalesce(replace(lower(json_extract(i.extension_metadata,'$.plan_workflow.planner_execution')),'-',''),lower(hex(e.id)))=lower(hex(e.id))
                      AND json_extract(e.executor_action,'$.discuss_plan') IS NULL)
                    OR (
                        json_extract(i.extension_metadata,'$.plan_workflow.status')='awaiting_approval'
                        AND json_extract(i.extension_metadata,'$.plan_workflow.snapshot.workspace')=?3
                        AND json_extract(i.extension_metadata,'$.plan_workflow.snapshot.execution')=json_extract(e.executor_action,'$.discuss_plan')
                    )
                    OR (
                        json_extract(i.extension_metadata,'$.plan_workflow.status') IN ('captain_review','awaiting_approval')
                        AND e.status='running'
                        AND lower(replace(coalesce(json_extract(i.extension_metadata,'$.plan_workflow.snapshot.execution'),''),'-',''))=lower(hex(e.id))
                    )
                )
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
        .bind(ws.to_string())
        .fetch_optional(pool)
        .await?
    else {
        return Ok(());
    };
    let dir = resolve_workspace_artifacts_dir(pool, ws, root)
        .await
        .context("No plan directory")?;
    let body = body.trim();
    ensure!(complete_plan(body), "Incomplete plan preview");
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
    let (plan, preview) = unpack_design(markdown(body).unwrap_or(body))?;
    let body = plan.trim();
    let mut snap = Snapshot {
        version: None,
        workspace: ws,
        execution: exec,
        revision: digest(body),
        bases,
    };
    if discussion.is_some() {
        if previous_revision.as_ref() == Some(&snap.revision) {
            return Ok(());
        }
        ensure!(
            complete_plan(body)
                && !body.contains("<!-- hivekanban:plan -->")
                && !body.contains("<!-- /hivekanban:plan -->"),
            "Incomplete revision"
        );
        if preview.is_none() {
            let required:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM issue_tags l JOIN kanban_tags t ON t.id=l.tag_id WHERE l.issue_id=? AND lower(t.name)='design')").bind(issue).fetch_one(pool).await?;
            ensure!(
                !required && !body.contains(PREVIEW_MARK),
                "Missing design evidence"
            );
        }
    }
    let rounds = u32::try_from(captain_rounds.max(0)).unwrap_or(0);
    let route_to_captain = current_status == "captain_review"
        || rounds > 0
        || old_note_kind.is_some()
        || has_active_captain_for_project(pool, project_id).await;
    let next_status = if route_to_captain {
        "captain_review"
    } else {
        "awaiting_approval"
    };
    let review_started_at = route_to_captain.then(|| chrono::Utc::now().to_rfc3339());
    let (next_note, next_note_kind) = if old_note_kind.as_deref() == Some("revision_requested") {
        (old_note, old_note_kind)
    } else {
        (None, None)
    };
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let claimed: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM plan_stop_claims WHERE issue=? AND expires>unixepoch())",
    )
    .bind(issue)
    .fetch_one(&mut *tx)
    .await?;
    ensure!(!claimed, "Plan decision in progress");
    if !history::save(
        &mut tx,
        issue,
        &mut snap,
        body,
        preview,
        current_status == "planning",
    )
    .await?
    {
        return Ok(());
    }
    let result = sqlx::query(
        "UPDATE issues
            SET extension_metadata=json_set(
                extension_metadata,
                '$.plan_workflow.status',?1,
                '$.plan_workflow.plan_path','plan.md',
                '$.plan_workflow.snapshot',json(?2),
                '$.plan_workflow.captain_rounds',?3,
                '$.plan_workflow.captain_review_started_at',?4,
                '$.plan_workflow.captain_note',?5,
                '$.plan_workflow.captain_note_kind',?6
            ),updated_at=datetime('now','subsec')
            WHERE id=?7
            AND completed_at IS NULL
            AND coalesce(json_extract(extension_metadata,'$.plan_workflow.status'),'planning')=?8
            AND (?12 IS NULL OR (
              json_extract(extension_metadata,'$.plan_workflow.snapshot.execution') IN (?12,?13)
              AND json_extract(extension_metadata,'$.plan_workflow.snapshot.revision')=?14
              AND EXISTS(SELECT 1 FROM execution_processes WHERE id=?11 AND dropped=0 AND status IN ('running','completed'))
            ))
            AND json_extract(extension_metadata,'$.plan_workflow.enabled')=1
            AND NOT EXISTS (SELECT 1 FROM execution_processes newer JOIN sessions ns ON ns.id=newer.session_id
              WHERE ns.workspace_id=?9 AND newer.run_reason='codingagent' AND newer.dropped=0
              AND newer.created_at>(SELECT created_at FROM execution_processes WHERE id=?11))
            AND EXISTS(SELECT 1
            FROM workspaces
            WHERE id=?9
            AND archived=0)
            AND EXISTS(SELECT 1
            FROM sessions
            WHERE id=?10
            AND workspace_id=?9)",
    )
    .bind(next_status)
    .bind(serde_json::to_string(&snap)?)
    .bind(i64::from(rounds))
    .bind(review_started_at)
    .bind(next_note)
    .bind(next_note_kind)
    .bind(issue)
    .bind(&current_status)
    .bind(ws)
    .bind(session).bind(exec).bind(discussion).bind(exec.to_string()).bind(previous_revision)
    .execute(&mut *tx)
    .await?;
    if result.rows_affected() != 1 {
        return Ok(());
    }
    tokio::fs::create_dir_all(&dir).await?;
    let mut backups = Vec::new();
    let publication: Result<()> = async {
        for name in PREVIEW_FILES
            .into_iter()
            .filter(|_| preview.is_some())
            .chain(["plan.md"])
        {
            let path = dir.join(name);
            let backup = dir.join(format!(".plan-backup-{}", Uuid::new_v4()));
            match tokio::fs::symlink_metadata(&path).await {
                Ok(meta) => {
                    ensure!(meta.is_file(), "Unexpected plan artifact type");
                    tokio::fs::hard_link(&path, &backup).await?;
                    backups.push((path, Some(backup)));
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => backups.push((path, None)),
                Err(e) => return Err(e.into()),
            }
        }
        if let Some(parts) = preview {
            for (name, text) in PREVIEW_FILES.into_iter().zip(parts) {
                write_artifact(&dir, name, text).await?;
            }
        }
        write_artifact(&dir, "plan.md", &format!("{body}\n")).await?;
        tx.commit().await?;
        Ok(())
    }
    .await;
    for (path, backup) in backups {
        match (publication.is_ok(), backup) {
            (false, Some(saved)) => {
                tokio::fs::rename(saved, path).await?;
            }
            (false, None) => {
                let _ = tokio::fs::remove_file(path).await;
            }
            (true, Some(saved)) => {
                let _ = tokio::fs::remove_file(saved).await;
            }
            (true, None) => {}
        }
    }
    publication?;
    remediation::changed_card(issue);
    Ok(())
}

#[derive(Serialize)]
pub struct Review {
    pub planner: Option<executors::executors::BaseCodingAgent>,
    pub planner_model: Option<String>,
    pub snapshot: Snapshot,
    pub markdown: String,
    pub choices: Vec<choices::ChoiceGroup>,
    pub session: Uuid,
    pub status: String,
    pub issue_simple_id: String,
    pub issue_title: String,
    pub workspace_name: Option<String>,
    pub workspace_branch: String,
    pub checkout: CheckoutInspection,
    pub captain_rounds: u32,
    pub captain_note: Option<String>,
    pub captain_note_kind: Option<String>,
    pub captain_review_started_at: Option<String>,
    pub queued_count: usize,
    pub queued_ids: Vec<Uuid>,
    pub planner_waiting: bool,
    pub planner_running: bool,
    pub planner_interrupted: bool,
    pub recent_activity: Vec<activity::Event>,
    pub legacy_mockup: Option<String>,
    #[serde(skip)]
    raw: String,
    #[serde(skip)]
    prior: Value,
    #[serde(skip)]
    pub decision: Option<Uuid>,
}

/// Stable across notice retries. A new planning execution or review round
/// must invalidate an earlier decision even if the markdown is identical.
pub fn captain_review_ref(issue: Uuid, workflow: &Value) -> Option<String> {
    let snapshot = &workflow["snapshot"];
    let revision = snapshot["revision"].as_str()?;
    if workflow["status"] != "captain_review"
        || revision.len() != 64
        || !revision.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return None;
    }
    let binding = json!([
        "captain-plan-v1",
        issue,
        snapshot["workspace"].as_str()?,
        snapshot["execution"].as_str()?,
        revision,
        snapshot["bases"],
        snapshot["version"],
        workflow["captain_rounds"],
        workflow["decision_id"]
    ]);
    Some(format!("pr_{}", &digest(&binding.to_string())[..16]))
}

impl Review {
    pub fn captain_ref(&self, issue: Uuid) -> Option<String> {
        if self.snapshot.revision.is_empty() {
            return None;
        }
        captain_review_ref(issue, &self.prior)
    }

    pub fn check_captain_key(&self, issue: Uuid, key: &str) -> Result<()> {
        ensure!(
            self.status == "captain_review",
            "Captain review already handled or no longer pending. Check get_issue and do not retry this decision."
        );
        ensure!(
            !self.snapshot.revision.is_empty(),
            "Plan missing or changed. Inspect the artifacts again."
        );
        let key = key.trim();
        if let Some(code) = key.strip_prefix("pr_") {
            ensure!(
                code.len() == 16 && code.bytes().all(|c| c.is_ascii_hexdigit()),
                "Invalid review_ref format. Copy plan_workflow.review_ref from get_issue."
            );
            ensure!(
                self.captain_ref(issue).as_deref() == Some(key),
                "Stale or mismatched review_ref. Read get_issue and review the current plan before deciding."
            );
        } else {
            ensure!(
                key.len() == 64 && key.bytes().all(|c| c.is_ascii_hexdigit()),
                "Invalid plan revision. Use review_ref from get_issue or the full 64-character revision."
            );
            ensure!(
                key == self.snapshot.revision,
                "Plan revision is stale. Review the current plan before deciding."
            );
        }
        Ok(())
    }
}

fn missing_base_checkout(msg: &str) -> CheckoutInspection {
    CheckoutInspection {
        state: CheckoutState::MissingBase,
        message: Some(msg.to_string()),
        repos: vec![],
    }
}

pub async fn review(pool: &SqlitePool, issue: Uuid) -> Result<Review> {
    review_with_root(pool, issue, None).await
}

pub(crate) async fn review_with_root(
    pool: &SqlitePool,
    issue: Uuid,
    root: Option<&std::path::Path>,
) -> Result<Review> {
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
    let wf_status = wf["status"].as_str().unwrap_or_default().to_owned();
    let captain_rounds = wf["captain_rounds"]
        .as_u64()
        .and_then(|v| u32::try_from(v).ok())
        .unwrap_or(0);
    let captain_note = wf["captain_note"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let captain_note_kind = wf["captain_note_kind"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let captain_review_started_at = wf["captain_review_started_at"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    if wf["snapshot"].is_null()
        && matches!(
            wf_status.as_str(),
            "planning" | "captain_review" | "awaiting_approval"
        )
    {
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
                planner: None,
                planner_model: None,
                raw,
                prior: wf,
                decision: None,
                snapshot: Snapshot {
                    version: None,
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
                captain_rounds,
                captain_note,
                captain_note_kind,
                captain_review_started_at,
                choices: vec![],
                queued_count: 0,
                queued_ids: vec![],
                planner_waiting: false,
                planner_running: false,
                planner_interrupted: false,
                recent_activity: vec![],
                legacy_mockup: None,
            });
        }
        // Legacy plans have no trustworthy association with a base. Offer a
        // read-only re-plan in the last active workspace, never an approval.
        let (workspace, execution, session, workspace_name, workspace_branch) =
            linked.context("Plan workspace or session is no longer active")?;
        return Ok(Review {
            planner: None,
            planner_model: None,
            raw,
            prior: wf,
            decision: None,
            snapshot: Snapshot {
                version: None,
                workspace,
                execution,
                revision: String::new(),
                bases: vec![],
            },
            session,
            status: wf_status,
            issue_simple_id,
            issue_title,
            workspace_name,
            workspace_branch,
            checkout: missing_base_checkout(
                "Legacy plan without a verified base. Re-plan before approval.",
            ),
            markdown: "Legacy plan without a verified base. Re-plan before approval.".into(),
            captain_rounds,
            captain_note,
            captain_note_kind,
            captain_review_started_at,
            choices: vec![],
            queued_count: 0,
            queued_ids: vec![],
            planner_waiting: false,
            planner_running: false,
            planner_interrupted: false,
            recent_activity: vec![],
            legacy_mockup: None,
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
    let path = resolve_workspace_artifacts_dir(pool, ws, root)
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
        .filter(|text| complete_plan(text) && digest(text) == snapshot.revision)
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
        planner: None,
        planner_model: None,
        raw,
        prior: wf.clone(),
        decision: None,
        snapshot,
        choices: choices::groups(&markdown),
        markdown,
        session,
        status: wf_status,
        issue_simple_id,
        issue_title,
        workspace_name,
        workspace_branch,
        checkout,
        captain_rounds,
        captain_note,
        captain_note_kind,
        captain_review_started_at,
        queued_count: 0,
        queued_ids: vec![],
        planner_waiting: false,
        planner_running: false,
        planner_interrupted: false,
        recent_activity: vec![],
        legacy_mockup: None,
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

/// Approval selects the first executor. A later switch needs a real handoff
/// in the reviewed workspace, not just a session with a different name.
pub(super) async fn approved_crew(
    pool: &SqlitePool,
    workspace: Uuid,
    session: Uuid,
    config: &mut executors::profile::ExecutorConfig,
    review: bool,
) -> Result<(), super::container::ContainerError> {
    use super::container::ContainerError::CrewConflict;
    use executors::model_selector::PermissionPolicy;
    let approval = sqlx::query_as::<_, (String, bool, bool)>(
        "SELECT json_extract(i.extension_metadata,'$.plan_workflow.implementation_executor'),
            coalesce(json_extract(v.decision,'$.policy')='SUPERVISED',0),
            EXISTS(SELECT 1 FROM context_checkpoints c JOIN sessions s ON s.id=c.source
                WHERE c.target=?2 AND c.executor=?3 AND c.kind='handoff' AND s.workspace_id=?1
                AND julianday(c.created_at)>=coalesce(julianday(json_extract(i.extension_metadata,'$.plan_workflow.approved_at')),0))
         FROM issue_workspaces l JOIN issues i ON i.id=l.issue_id
         LEFT JOIN plan_versions v ON v.issue=i.id
            AND v.version=json_extract(i.extension_metadata,'$.plan_workflow.snapshot.version')
         WHERE l.workspace_id=?1 AND i.completed_at IS NULL
            AND json_extract(i.extension_metadata,'$.plan_workflow.status')='approved'
            AND json_extract(i.extension_metadata,'$.plan_workflow.implementation_executor') IS NOT NULL LIMIT 1"
    ).bind(workspace).bind(session).bind(config.executor.to_string()).fetch_optional(pool).await?;
    if let Some((initial, supervised, handed_off)) = approval {
        if !review && initial != config.executor.to_string() && !handed_off {
            return Err(CrewConflict(
                "Use context_handoff from the current Crew in the approved workspace before switching executor.",
            ));
        }
        if supervised && config.permission_policy != Some(PermissionPolicy::Plan) {
            executors::permissions::require_plan_support(config.executor).map_err(|_| {
                CrewConflict("Select an executor that supports supervised execution.")
            })?;
            config.permission_policy = Some(PermissionPolicy::Supervised);
        }
    }
    Ok(())
}

/// Serialize native stops with publication, without holding a SQLite writer
/// while the process supervisor updates execution state.
pub async fn claim_stop(pool: &SqlitePool, issue: Uuid, r: &Review) -> Result<Uuid> {
    let token = Uuid::new_v4();
    let result = sqlx::query(
        "INSERT INTO plan_stop_claims(issue,token,expires)
        SELECT id,?,unixepoch()+60 FROM issues
        WHERE id=? AND completed_at IS NULL
        AND json(json_extract(extension_metadata,'$.plan_workflow'))=json(?)
        AND NOT EXISTS(SELECT 1 FROM execution_processes e JOIN sessions s ON s.id=e.session_id
        JOIN issue_workspaces l ON l.workspace_id=s.workspace_id
        WHERE l.issue_id=issues.id AND e.status='running' AND e.id<>?)
        ON CONFLICT(issue) DO UPDATE SET token=excluded.token,expires=excluded.expires
        WHERE expires<=unixepoch()",
    )
    .bind(token)
    .bind(issue)
    .bind(&r.raw)
    .bind(r.snapshot.execution)
    .execute(pool)
    .await?;
    ensure!(
        result.rows_affected() == 1,
        "Plan changed or another execution is active"
    );
    Ok(token)
}

pub fn matches_submission(r: &Review, body: &str) -> bool {
    let text = markdown(body).unwrap_or(body);
    digest(text) == r.snapshot.revision
        || unpack_design(text).is_ok_and(|(plan, _)| digest(&plan) == r.snapshot.revision)
}

pub async fn preflight(
    pool: &SqlitePool,
    issue: Uuid,
    r: &Review,
    approve: bool,
    captain_revision: bool,
) -> Result<()> {
    let expected = &r.snapshot;
    if captain_revision {
        ensure!(
            r.captain_rounds < MAX_CAPTAIN_PLAN_ROUNDS,
            "Captain revision limit reached"
        );
    }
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
        ensure!(
            r.status == "awaiting_approval"
                && !matches!(
                    r.captain_note_kind.as_deref(),
                    Some("watchdog_fallback" | "max_rounds_reached")
                ),
            "Captain endorsement required"
        );
        design_evidence(pool, issue, r).await?;
        ensure!(!expected.revision.is_empty(), "Re-plan first");
        validate_checkout(pool, expected).await?;
    }
    Ok(())
}

pub async fn decide(
    pool: &SqlitePool,
    issue: Uuid,
    expected: &Snapshot,
    implementation: Option<executors::executors::BaseCodingAgent>,
    receipt: Value,
) -> Result<Review> {
    decide_recorded(pool, issue, expected, implementation, None, receipt).await
}

#[cfg(test)]
async fn decide_with_root(
    pool: &SqlitePool,
    issue: Uuid,
    expected: &Snapshot,
    implementation: Option<executors::executors::BaseCodingAgent>,
    root: Option<&std::path::Path>,
) -> Result<Review> {
    decide_recorded(pool, issue, expected, implementation, root, json!({})).await
}
async fn decide_recorded(
    pool: &SqlitePool,
    issue: Uuid,
    expected: &Snapshot,
    implementation: Option<executors::executors::BaseCodingAgent>,
    root: Option<&std::path::Path>,
    receipt: Value,
) -> Result<Review> {
    let approve = implementation.is_some();
    let mut r = review_with_root(pool, issue, root).await?;
    ensure!(
        matches!(r.status.as_str(), "awaiting_approval" | "captain_review")
            && r.snapshot == *expected,
        "Plan is stale or already handled"
    );
    preflight(pool, issue, &r, approve, false).await?;
    let mut patch = if approve {
        json!({
            "status":"approved","implementation_executor":implementation,
            "approved_at":chrono::Utc::now().to_rfc3339(),
            "captain_review_started_at":null
        })
    } else {
        json!({
            "status":"planning",
            "snapshot":null,
            "approved_at":null,
            "plan_path":null,
            "captain_review_started_at":null
        })
    };
    let token = Uuid::new_v4();
    patch["decision_id"] = json!(token);
    r.decision = Some(token);
    let mut tx = pool.begin().await?;
    let result=sqlx::query("UPDATE issues
            SET extension_metadata=json_patch(extension_metadata,json_object('plan_workflow',json(?))),updated_at=datetime('now','subsec')
            WHERE id=?
            AND completed_at IS NULL
            AND json_extract(extension_metadata,'$.plan_workflow.status') IN ('awaiting_approval','captain_review')
            AND json(json_extract(extension_metadata,'$.plan_workflow'))=json(?)
            AND NOT EXISTS(SELECT 1
            FROM execution_processes e
            JOIN sessions s ON s.id=e.session_id
            JOIN issue_workspaces l ON l.workspace_id=s.workspace_id
            WHERE l.issue_id=issues.id
            AND e.status='running')").bind(patch.to_string()).bind(issue).bind(&r.raw).execute(&mut *tx).await?;
    ensure!(
        result.rows_affected() == 1,
        "Plan changed or another execution is active"
    );
    if !approve {
        activity::replan(
            &mut tx,
            issue,
            r.snapshot.execution,
            "owner_ui",
            receipt["note"].as_str().unwrap_or("review_revision"),
        )
        .await?;
    }
    history::record(&mut tx, issue, &r, None, Some(receipt)).await?;
    tx.commit().await?;
    remediation::changed_card(issue);
    Ok(r)
}

/// Resets `plan_workflow` back to `planning` when an active `ExitPlanMode` /
/// `codex.plan` approval is denied in-session so the subsequent revised plan in
/// the same execution publishes a fresh snapshot hash.
pub async fn reset_for_denied_exit_plan(pool: &SqlitePool, execution: Uuid) -> Result<()> {
    let issues: Vec<Uuid> = sqlx::query_scalar(
        "SELECT i.id
            FROM issues i
            JOIN issue_workspaces l ON l.issue_id=i.id
            JOIN sessions s ON s.workspace_id=l.workspace_id
            JOIN execution_processes e ON e.session_id=s.id
            WHERE e.id=?1
            AND i.completed_at IS NULL
            AND json_extract(i.extension_metadata,'$.plan_workflow.enabled')=1
            AND json_extract(i.extension_metadata,'$.plan_workflow.status') IN ('captain_review','awaiting_approval')
            AND lower(replace(coalesce(json_extract(i.extension_metadata,'$.plan_workflow.snapshot.execution'),''),'-',''))=lower(hex(?1))",
    )
    .bind(execution)
    .fetch_all(pool)
    .await?;

    for issue in issues {
        let mut tx = pool.begin().await?;
        let res = sqlx::query(
            "UPDATE issues
                SET extension_metadata=json_patch(
                    extension_metadata,
                    json_object('plan_workflow',json('{\"status\":\"planning\",\"snapshot\":null,\"approved_at\":null,\"plan_path\":null,\"captain_review_started_at\":null}'))
                ),updated_at=datetime('now','subsec')
                WHERE id=?1
                AND json_extract(extension_metadata,'$.plan_workflow.status') IN ('captain_review','awaiting_approval')",
        )
        .bind(issue)
        .execute(&mut *tx)
        .await?;
        if res.rows_affected() == 1 {
            activity::replan(&mut tx, issue, execution, "system", "plan_denied").await?;
            tx.commit().await?;
            remediation::changed_card(issue);
        }
    }
    Ok(())
}

/// Transitions a `captain_review` or `awaiting_approval` plan back to read-only
/// `planning`. When `count_captain_round` is true (automatic Captain review),
/// enforces `MAX_CAPTAIN_PLAN_ROUNDS`.
pub async fn begin_replan(
    pool: &SqlitePool,
    issue: Uuid,
    expected_revision: Option<&str>,
    count_captain_round: bool,
    captain_feedback_note: Option<&str>,
) -> Result<Review> {
    begin_replan_with_root(
        pool,
        issue,
        expected_revision,
        count_captain_round,
        captain_feedback_note,
        None,
    )
    .await
}

pub async fn begin_replan_with_root(
    pool: &SqlitePool,
    issue: Uuid,
    expected_revision: Option<&str>,
    count_captain_round: bool,
    captain_feedback_note: Option<&str>,
    root: Option<&std::path::Path>,
) -> Result<Review> {
    begin_replan_from(
        pool,
        issue,
        expected_revision,
        count_captain_round,
        captain_feedback_note,
        root,
        if count_captain_round {
            "captain"
        } else {
            "owner_ui"
        },
    )
    .await
}

pub async fn begin_replan_from(
    pool: &SqlitePool,
    issue: Uuid,
    expected_revision: Option<&str>,
    count_captain_round: bool,
    captain_feedback_note: Option<&str>,
    root: Option<&std::path::Path>,
    actor: &str,
) -> Result<Review> {
    let mut r = review_with_root(pool, issue, root).await?;
    ensure!(
        matches!(r.status.as_str(), "captain_review" | "awaiting_approval"),
        "Plan is not awaiting review"
    );
    if count_captain_round && (expected_revision.is_some() || captain_feedback_note.is_some()) {
        r.check_captain_key(
            issue,
            expected_revision.context("Missing Captain plan reference")?,
        )?;
    } else if let Some(exp_rev) = expected_revision {
        ensure!(
            !exp_rev.trim().is_empty() && r.snapshot.revision == exp_rev.trim(),
            "Plan is stale or already handled"
        );
    }
    let boundary = remediation::admission(pool, r.snapshot.workspace, true).await?;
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
    if count_captain_round {
        ensure!(
            r.captain_rounds < MAX_CAPTAIN_PLAN_ROUNDS,
            "Captain automatic revision limit (2 rounds) reached; call endorse_plan_for_owner with remaining caveats so the Owner can decide"
        );
    }
    let next_rounds = if count_captain_round {
        r.captain_rounds + 1
    } else {
        r.captain_rounds
    };
    let mut patch = json!({
        "status": "planning",
        "snapshot": null,
        "approved_at": null,
        "plan_path": null,
        "captain_review_started_at": null,
        "captain_rounds": next_rounds,
    });
    if let Some(note) = captain_feedback_note
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let truncated: String = note.chars().take(1000).collect();
        patch["captain_note"] = json!(truncated);
        patch["captain_note_kind"] = json!("revision_requested");
    }
    let token = Uuid::new_v4();
    patch["decision_id"] = json!(token);
    r.decision = Some(token);
    let mut tx = pool.begin().await?;
    let result = sqlx::query(
        "UPDATE issues
            SET extension_metadata=json_patch(extension_metadata,json_object('plan_workflow',json(?))),updated_at=datetime('now','subsec')
            WHERE id=?
            AND completed_at IS NULL
            AND json_extract(extension_metadata,'$.plan_workflow.status') IN ('captain_review','awaiting_approval')
            AND json(json_extract(extension_metadata,'$.plan_workflow'))=json(?)
            AND NOT EXISTS(SELECT 1
            FROM execution_processes e
            JOIN sessions s ON s.id=e.session_id
            JOIN issue_workspaces l ON l.workspace_id=s.workspace_id
            WHERE l.issue_id=issues.id
            AND e.status='running')",
    )
    .bind(patch.to_string())
    .bind(issue)
    .bind(&r.raw)
    .execute(&mut *tx)
    .await?;
    ensure!(
        result.rows_affected() == 1,
        "Plan changed or another execution is active"
    );
    activity::replan(
        &mut tx,
        issue,
        r.snapshot.execution,
        actor,
        captain_feedback_note.unwrap_or("chat_follow_up"),
    )
    .await?;
    history::record(
        &mut tx,
        issue,
        &r,
        captain_feedback_note,
        Some(json!({"action":"replan","captain":count_captain_round})),
    )
    .await?;
    tx.commit().await?;
    remediation::changed_card(issue);
    Ok(r)
}

/// Captain endorses a `captain_review` plan revision, surfacing it to the Owner
/// in `awaiting_approval` with a concise assessment note.
pub async fn endorse(
    pool: &SqlitePool,
    issue: Uuid,
    expected_revision: &str,
    note: &str,
) -> Result<Review> {
    endorse_with_root(pool, issue, expected_revision, note, None).await
}

async fn endorse_with_root(
    pool: &SqlitePool,
    issue: Uuid,
    expected_revision: &str,
    note: &str,
    root: Option<&std::path::Path>,
) -> Result<Review> {
    let trimmed = note.trim();
    ensure!(
        !trimmed.is_empty() && trimmed.chars().count() <= 1000,
        "Captain assessment note must be 1..=1000 characters"
    );
    let r = review_with_root(pool, issue, root).await?;
    r.check_captain_key(issue, expected_revision)?;
    design_evidence(pool, issue, &r).await?;
    let boundary = remediation::admission(pool, r.snapshot.workspace, true).await?;
    ensure!(!boundary.held && !boundary.scoped, "Owner hold");
    let patch = json!({
        "status": "awaiting_approval",
        "captain_note": trimmed,
        "captain_note_kind": "endorsed",
        "captain_review_started_at": null,
    });
    let mut tx = pool.begin().await?;
    let result = sqlx::query(
        "UPDATE issues
            SET extension_metadata=json_patch(extension_metadata,json_object('plan_workflow',json(?))),updated_at=datetime('now','subsec')
            WHERE id=?
            AND completed_at IS NULL
            AND json_extract(extension_metadata,'$.plan_workflow.status')='captain_review'
            AND json(json_extract(extension_metadata,'$.plan_workflow'))=json(?)",
    )
    .bind(patch.to_string())
    .bind(issue)
    .bind(&r.raw)
    .execute(&mut *tx)
    .await?;
    ensure!(
        result.rows_affected() == 1,
        "Plan state changed concurrently"
    );
    history::record(&mut tx, issue, &r, Some(trimmed), None).await?;
    tx.commit().await?;
    remediation::changed_card(issue);
    review_with_root(pool, issue, root).await
}

/// A timeout is diagnostic only. Keep the exact review pending for the
/// Captain receipt scheduler. No timer can grant a decision to the Owner.
pub async fn mark_delayed_captain_reviews(pool: &SqlitePool, project: Option<Uuid>) -> Result<u64> {
    let res=sqlx::query("UPDATE issues SET extension_metadata=json_set(extension_metadata,
        '$.plan_workflow.captain_note_kind','review_delayed',
        '$.plan_workflow.captain_note','Captain chưa hoàn tất rà soát. Kiểm tra trạng thái Captain và yêu cầu chỉnh plan nếu cần.'),
        updated_at=datetime('now','subsec')
        WHERE completed_at IS NULL AND (?1 IS NULL OR project_id=?1)
        AND json_valid(extension_metadata)
        AND json_extract(extension_metadata,'$.plan_workflow.status')='captain_review'
        AND json_extract(extension_metadata,'$.plan_workflow.enabled')=1
        AND coalesce(json_extract(extension_metadata,'$.plan_workflow.captain_note_kind'),'')!='review_delayed'
        AND unixepoch(json_extract(extension_metadata,'$.plan_workflow.captain_review_started_at'))<=unixepoch()-?2
        RETURNING id").bind(project).bind(CAPTAIN_REVIEW_WATCHDOG_SECS).fetch_all(pool).await?;
    for row in &res {
        remediation::changed_card(sqlx::Row::try_get(row, 0)?);
    }
    Ok(res.len() as u64)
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
    if !wf["snapshot"].is_null() {
        let exp = expected.context("Missing plan snapshot")?;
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
            AND json_extract(extension_metadata,'$.plan_workflow.status') IN ('planning','captain_review','awaiting_approval')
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
    let mut tx = pool.begin().await?;
    let result=sqlx::query("UPDATE issues
            SET extension_metadata=json_set(extension_metadata,'$.plan_workflow',json(?)),updated_at=datetime('now','subsec')
            WHERE id=?
            AND json_extract(extension_metadata,'$.plan_workflow.decision_id')=?
            AND json_extract(extension_metadata,'$.plan_workflow.status') IN ('approved','planning')
            AND NOT EXISTS(SELECT 1
            FROM execution_processes e
            JOIN sessions s ON s.id=e.session_id
            WHERE s.workspace_id=?
            AND (e.status='running' OR (e.run_reason='codingagent'
              AND json_extract(e.executor_action,'$.discuss_plan') IS NOT ?
              AND e.created_at>(SELECT created_at FROM execution_processes WHERE id=?))))")
        .bind(r.prior.to_string()).bind(issue).bind(token.to_string()).bind(r.snapshot.workspace)
        .bind(r.snapshot.execution.to_string()).bind(r.snapshot.execution).execute(&mut *tx).await?;
    ensure!(
        result.rows_affected() == 1,
        "Check plan state before retrying"
    );
    if let Some(v) = r.snapshot.version {
        sqlx::query(
            "UPDATE plan_versions SET decision=NULL,captain_note=? WHERE issue=? AND version=?",
        )
        .bind(r.captain_note.as_deref())
        .bind(issue)
        .bind(v)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    remediation::changed_card(issue);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    async fn start_discussion(pool: &SqlitePool, id: Uuid, target: Uuid) -> Result<Uuid> {
        use executors::{
            actions::{
                ExecutorAction, ExecutorActionType, coding_agent_initial::CodingAgentInitialRequest,
            },
            executors::BaseCodingAgent,
            model_selector::PermissionPolicy,
            profile::ExecutorConfig,
        };
        let mut cfg = ExecutorConfig::new(BaseCodingAgent::Codex);
        cfg.permission_policy = Some(PermissionPolicy::Plan);
        let mut action = ExecutorAction::new(
            ExecutorActionType::CodingAgentInitialRequest(CodingAgentInitialRequest {
                prompt: "Why this approach?".into(),
                executor_config: cfg,
                working_dir: None,
                interactive: None,
            }),
            None,
        );
        action.discuss_plan = Some(Box::new(target));
        let encoded = serde_json::to_string(&action)?;
        assert!(
            serde_json::from_str::<ExecutorAction>(&encoded)?
                .discuss_plan
                .is_none()
        );
        let exec = Uuid::new_v4();
        sqlx::query("INSERT INTO execution_processes(id,session_id,run_reason,status,executor_action) VALUES(?,?,'codingagent','running',?)")
            .bind(exec).bind(id).bind(encoded).execute(pool).await?;
        Ok(exec)
    }

    #[tokio::test]
    async fn discussion_keeps_review_until_valid_replacement() -> Result<()> {
        let (pool, id) = super::super::remediation::tests::fixture().await;
        let tmp = tempfile::tempdir()?;
        let root = Some(tmp.path());
        sqlx::query("UPDATE issues SET extension_metadata=?")
            .bind(json!({"plan_workflow":{"enabled":true,"status":"planning"}}).to_string())
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO execution_processes(id,session_id,run_reason,status) VALUES(?1,?1,'codingagent','completed')").bind(id).execute(&pool).await?;
        let v1 = "# First\n```hive-mockup\n<html>one</html>\n```\n```hive-notes\nOne\n```";
        publish(&pool, id, id, v1, root).await?;
        let first = review_with_root(&pool, id, root).await?;
        assert!(remediation::check_launch(&pool, id).await.is_err());
        remediation::check_agent_launch(&pool, id, Some(id)).await?;
        assert!(
            remediation::check_agent_launch(&pool, id, Some(Uuid::new_v4()))
                .await
                .is_err()
        );
        for status in ["completed", "killed", "failed"] {
            let chat = start_discussion(&pool, id, id).await?;
            assert!(discussion_running(&pool, id, id).await?);
            assert!(claim_stop(&pool, id, &first).await.is_err());
            assert!(
                decide_with_root(&pool, id, &first.snapshot, None, root)
                    .await
                    .is_err()
            );
            assert!(markdown("Here is why").is_none());
            publish(&pool, id, chat, v1, root).await?;
            assert!(
                publish(&pool, id, chat, "# Broken\n```hive-mockup\n", root)
                    .await
                    .is_err()
            );
            sqlx::query("UPDATE execution_processes SET status=? WHERE id=?")
                .bind(status)
                .bind(chat)
                .execute(&pool)
                .await?;
            if status != "completed" {
                publish(&pool, id, chat, "# Late", root).await?;
            }
            assert!(!discussion_running(&pool, id, id).await?);
            let after = review_with_root(&pool, id, root).await?;
            assert_eq!(first.snapshot, after.snapshot);
            assert_eq!(first.raw, after.raw);
            assert_eq!(history::list(&pool, id).await?.len(), 1);
        }
        let chat = start_discussion(&pool, id, id).await?;
        let v2 = v1.replace("one", "two");
        publish(&pool, id, chat, &v2, root).await?;
        publish(&pool, id, chat, &v2, root).await?;
        assert!(
            remediation::check_agent_launch(&pool, id, Some(id))
                .await
                .is_err()
        );
        let next = review_with_root(&pool, id, root).await?;
        assert_eq!(next.snapshot.execution, chat);
        assert_eq!(next.snapshot.version, Some(2));
        assert_eq!(next.status, "awaiting_approval");
        assert_eq!(
            history::get(&pool, id, 1).await?["mockup"],
            "<html>one</html>"
        );
        assert_eq!(
            history::get(&pool, id, 2).await?["mockup"],
            "<html>two</html>"
        );
        Ok(())
    }

    #[tokio::test]
    async fn replan_with_same_choices_rejects_previous_execution() -> Result<()> {
        let (pool, id) = super::super::remediation::tests::fixture().await;
        let tmp = tempfile::tempdir()?;
        let root = Some(tmp.path());
        sqlx::query("UPDATE issues SET extension_metadata=?")
            .bind(json!({"plan_workflow":{"enabled":true,"status":"planning"}}).to_string())
            .execute(&pool)
            .await?;
        let plan = "| Token | Hướng A — Neutral | Hướng B — Warm |\n|---|---|---|";
        let mut previous = None;
        for exec in [id, Uuid::new_v4()] {
            sqlx::query("INSERT INTO execution_processes(id,session_id,run_reason,status) VALUES(?,?,'codingagent','completed')")
                .bind(exec).bind(id).execute(&pool).await?;
            publish(&pool, id, exec, plan, root).await?;
            let review = review_with_root(&pool, id, root).await?;
            assert_eq!(review.choices.len(), 1);
            assert_eq!(review.snapshot.execution, exec);
            assert_eq!(review.snapshot.revision, digest(plan));
            if let Some(old) = previous {
                assert!(decide_with_root(&pool, id, &old, None, root).await.is_err());
            }
            let attempted = decide_with_root(&pool, id, &review.snapshot, None, root).await?;
            assert!(
                decide_with_root(&pool, id, &review.snapshot, None, root)
                    .await
                    .is_err()
            );
            restore_failed_dispatch(&pool, id, &attempted).await?;
            decide_with_root(&pool, id, &review.snapshot, None, root).await?;
            previous = Some(review.snapshot);
        }
        Ok(())
    }
    #[tokio::test]
    async fn legacy_replan_can_display_previous_file_without_restoring_approval() -> Result<()> {
        let (pool, id) = super::super::remediation::tests::fixture().await;
        let tmp = tempfile::tempdir()?;
        let root = Some(tmp.path());
        sqlx::query("UPDATE issues SET extension_metadata=?")
            .bind(json!({"plan_workflow":{"enabled":true,"status":"planning"}}).to_string())
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO execution_processes(id,session_id,run_reason,status) VALUES(?1,?1,'codingagent','completed')").bind(id).execute(&pool).await?;
        publish(&pool, id, id, "# Proposed", root).await?;
        let review = review_with_root(&pool, id, root).await?;
        decide_with_root(&pool, id, &review.snapshot, None, root).await?;
        let mut pending = review_with_root(&pool, id, root).await?;
        let events = activity::recent(&pool, id).await?;
        assert_eq!(serde_json::to_value(events)?[0]["actor"], "owner_ui");
        history::load_previous_mirror(&pool, id, &mut pending, root).await;
        assert!(pending.markdown.is_empty());
        sqlx::query("DELETE FROM plan_versions WHERE issue=?")
            .bind(id)
            .execute(&pool)
            .await?;
        history::load_previous_mirror(&pool, id, &mut pending, root).await;
        assert_eq!(pending.markdown, "# Proposed");
        assert!(pending.snapshot.revision.is_empty());
        assert_eq!(pending.status, "planning");
        assert!(
            decide_with_root(&pool, id, &review.snapshot, None, root)
                .await
                .is_err()
        );
        Ok(())
    }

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
    #[tokio::test]
    async fn design_is_bound_to_the_reviewed_revision() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let raw = "# Plan\n```hive-mockup\n<html>OK</html>\n```\n```hive-notes\nOffline\n```";
        let (plan, parts) = unpack_design(raw)?;
        assert!(!plan.contains("<html>"));
        for (name, content) in PREVIEW_FILES.into_iter().zip(parts.unwrap()) {
            write_artifact(dir.path(), name, content).await?;
        }
        let manifest = format!("{}\n", plan.split_once(PREVIEW_MARK).unwrap().1);
        assert!(
            read_evidence(dir.path(), &manifest)
                .await?
                .contains("Offline")
        );
        write_artifact(dir.path(), PREVIEW_FILES[0], "tampered").await?;
        assert!(read_evidence(dir.path(), &manifest).await.is_err());
        assert!(unpack_design(&plan).is_err());
        assert!(unpack_design(raw.split_once("```hive-notes").unwrap().0).is_err());
        assert!(unpack_design(&raw.replace("hive-notes", "hive-../x")).is_err());
        assert!(unpack_design(&raw.repeat(2)).is_err());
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
            Some("abc")
        );
        assert_eq!(
            markdown(
                "<!-- hivekanban:plan -->abc<!-- /hivekanban:plan --> <!-- hivekanban:plan -->unclosed"
            ),
            None
        );
        assert_eq!(
            markdown("ok <!-- hivekanban:plan --> # steps <!-- /hivekanban:plan --> "),
            Some("# steps")
        );
        assert_ne!(digest("A"), digest("B"));
    }

    #[tokio::test]
    async fn bott164_ignores_clipped_tool_previews() -> Result<()> {
        let (pool, id) = super::super::remediation::tests::fixture().await;
        let tmp = tempfile::tempdir()?;
        sqlx::query("UPDATE issues SET extension_metadata=?")
            .bind(json!({"plan_workflow":{"enabled":true,"status":"planning"}}).to_string())
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO execution_processes(id,session_id,run_reason,status) VALUES(?1,?1,'codingagent','completed')").bind(id).execute(&pool).await?;
        let clipped = format!("# Design\n{}…", "x".repeat(503));
        assert!(
            publish(&pool, id, id, &clipped, Some(tmp.path()))
                .await
                .is_err()
        );
        assert!(remediation::boundary(&pool, id).await?.planning);
        publish(
            &pool,
            id,
            id,
            "# Design\n## Steps\nImplement chart labels",
            Some(tmp.path()),
        )
        .await?;
        let current = review_with_root(&pool, id, Some(tmp.path())).await?;
        assert_eq!(current.status, "awaiting_approval");
        assert!(current.markdown.contains("chart labels"));
        Ok(())
    }

    #[tokio::test]
    async fn approved_plan_allows_handoff_and_review_but_not_a_bare_switch() -> Result<()> {
        use executors::{
            executors::BaseCodingAgent as Agent, model_selector::PermissionPolicy,
            profile::ExecutorConfig,
        };
        let (pool, id) = super::super::remediation::tests::fixture().await;
        sqlx::query("UPDATE issues SET extension_metadata=?")
            .bind(json!({"plan_workflow":{"status":"approved","implementation_executor":"CODEX","snapshot":{"version":1}}}).to_string())
            .execute(&pool).await?;
        sqlx::query("INSERT INTO plan_versions(issue,version,snapshot,markdown,decision) SELECT id,1,'{}','plan',? FROM issues")
            .bind(json!({"policy":"SUPERVISED"}).to_string()).execute(&pool).await?;
        let mut cfg = ExecutorConfig::new(Agent::ClaudeCode);
        assert!(approved_crew(&pool, id, id, &mut cfg, false).await.is_err());
        approved_crew(&pool, id, id, &mut cfg, true).await?;
        assert_eq!(cfg.permission_policy, Some(PermissionPolicy::Supervised));
        let target = Uuid::new_v4();
        sqlx::query("INSERT INTO sessions(id,workspace_id,executor) VALUES(?,?,'CLAUDE_CODE')")
            .bind(target)
            .bind(id)
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO context_checkpoints(id,source,target,executor,kind,summary,engine) VALUES(?,?,?,'CLAUDE_CODE','handoff','goal','local')")
            .bind(Uuid::new_v4()).bind(id).bind(target).execute(&pool).await?;
        cfg.permission_policy = Some(PermissionPolicy::Auto);
        approved_crew(&pool, id, target, &mut cfg, false).await?;
        assert_eq!(cfg.permission_policy, Some(PermissionPolicy::Supervised));
        sqlx::query("UPDATE issues SET extension_metadata=json_set(extension_metadata,'$.plan_workflow.approved_at','2099-01-01')").execute(&pool).await?;
        assert!(
            approved_crew(&pool, id, target, &mut cfg, false)
                .await
                .is_err()
        );
        Ok(())
    }

    async fn checkout_fixture() -> Result<(SqlitePool, Uuid, tempfile::TempDir, String)> {
        use super::super::verification::git;
        let tmp = tempfile::tempdir()?;
        let db = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(tmp.path().join("restart.sqlite"))
            .create_if_missing(true);
        let pool = SqlitePool::connect_with(db).await?;
        let (pool, id) = super::super::remediation::tests::seed_fixture(pool).await;
        let root = tmp.path();
        let source = root.join("source");
        let dir = root.join("demo");
        std::fs::create_dir(&source)?;
        git(&source, &["init", "-b", "main"]).await?;
        git(&source, &["config", "user.name", "Test"]).await?;
        git(&source, &["config", "user.email", "test@example.org"]).await?;
        git(&source, &["config", "commit.gpgsign", "false"]).await?;
        git(&source, &["commit", "--allow-empty", "-m", "base"]).await?;
        git(&source, &["worktree", "add", "-b", "demo", "../demo"]).await?;
        let base = git(&dir, &["rev-parse", "HEAD"]).await?;
        sqlx::query("UPDATE workspaces SET container_ref=?")
            .bind(root.to_str())
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO repos(id,path,name,display_name) VALUES(?1,?2,'demo','demo')")
            .bind(id)
            .bind(source.to_str())
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO workspace_repos(id,workspace_id,repo_id,target_branch) VALUES(?1,?1,?1,'main')").bind(id).execute(&pool).await?;
        Ok((pool, id, tmp, base))
    }

    #[tokio::test]
    async fn plan_follow_up_survives_restart_and_only_one_decision_wins() -> Result<()> {
        use db::models::{
            execution_process::{
                CreateExecutionProcess, ExecutionProcess, ExecutionProcessRunReason,
            },
            execution_process_repo_state::CreateExecutionProcessRepoState,
        };
        use executors::executors::BaseCodingAgent;
        let (pool, id, tmp, base) = checkout_fixture().await?;
        let root = Some(tmp.path());
        sqlx::query("UPDATE issues SET extension_metadata=json_object('keep',1)")
            .execute(&pool)
            .await?;
        let request = CreateExecutionProcess {
            session_id: id,
            run_reason: ExecutionProcessRunReason::CodingAgent,
            executor_action: serde_json::from_value(
                json!({"typ":{"type":"CodingAgentFollowUpRequest","session_id":"original","prompt":"Plan","executor_config":{"executor":"CLAUDE_CODE","variant":"PLAN","permission_policy":"PLAN"}},"next_action":null}),
            )?,
        };
        ExecutionProcess::create(
            &pool,
            &request,
            id,
            &[CreateExecutionProcessRepoState {
                repo_id: id,
                before_head_commit: Some(base),
                after_head_commit: None,
                merge_commit: None,
            }],
        )
        .await?;
        assert!(remediation::boundary(&pool, id).await?.planning);
        let other = Uuid::new_v4();
        sqlx::query("INSERT INTO sessions(id,workspace_id) VALUES(?,?)")
            .bind(other)
            .bind(id)
            .execute(&pool)
            .await?;
        let parallel = CreateExecutionProcess {
            session_id: other,
            run_reason: request.run_reason.clone(),
            executor_action: request.executor_action.clone(),
        };
        assert!(
            ExecutionProcess::create(&pool, &parallel, Uuid::new_v4(), &[])
                .await
                .is_err()
        );
        publish(&pool, id, id, "# Plan v1", root).await?;
        publish(&pool, id, id, "# Plan v1", root).await?;
        sqlx::query("UPDATE execution_processes SET status='killed'")
            .execute(&pool)
            .await?;
        let path = tmp.path().join("restart.sqlite");
        pool.close().await;
        let pool =
            SqlitePool::connect_with(sqlx::sqlite::SqliteConnectOptions::new().filename(path))
                .await?;
        let review = review_with_root(&pool, id, root).await?;
        assert_eq!(review.status, "awaiting_approval");
        assert_eq!(review.snapshot.version, Some(1));
        assert_eq!(review.markdown.trim(), "# Plan v1");
        assert!(
            ExecutionProcess::create(&pool, &request, Uuid::new_v4(), &[])
                .await
                .is_err()
        );
        let approve = || {
            decide_with_root(
                &pool,
                id,
                &review.snapshot,
                Some(BaseCodingAgent::ClaudeCode),
                root,
            )
        };
        let (a, b) = tokio::join!(approve(), approve());
        assert_ne!(a.is_ok(), b.is_ok(), "{:?} {:?}", a.err(), b.err());
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT json_extract(extension_metadata,'$.keep') FROM issues"
            )
            .fetch_one(&pool)
            .await?,
            1
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM execution_processes")
                .fetch_one(&pool)
                .await?,
            1
        );
        Ok(())
    }

    #[tokio::test]
    async fn auto_commit_after_approval_on_same_workspace() -> Result<()> {
        use super::super::{
            container::{auto_commit_allowed, commit_workspace},
            verification::git,
        };
        use executors::{
            executors::BaseCodingAgent, model_selector::PermissionPolicy, profile::ExecutorConfig,
        };
        use strum::IntoEnumIterator;
        let (pool, id, tmp, base) = checkout_fixture().await?;
        let root = tmp.path();
        let dir = root.join("demo");
        let source = root.join("source");
        sqlx::query("UPDATE issues SET extension_metadata=?")
            .bind(json!({"plan_workflow":{"enabled":true,"status":"planning"}}).to_string())
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO execution_processes(id,session_id,run_reason,status) VALUES(?1,?1,'codingagent','completed')").bind(id).execute(&pool).await?;
        sqlx::query("INSERT INTO execution_process_repo_states(id,execution_process_id,repo_id,before_head_commit) VALUES(?1,?1,?1,?2)").bind(id).bind(&base).execute(&pool).await?;
        let mut ws = db::models::workspace::Workspace::find_by_id(&pool, id)
            .await?
            .unwrap();
        let mut cfg = ExecutorConfig::new(BaseCodingAgent::Antigravity);
        let mut previous = cfg.clone();
        previous.permission_policy = Some(PermissionPolicy::Plan);
        cfg.variant = Some("DEFAULT".into());
        executors::permissions::resolve(
            &mut cfg,
            Some(&previous),
            false,
            &executors::profile::ExecutorConfigs::from_defaults(),
        )
        .unwrap();
        assert_ne!(cfg.permission_policy, previous.permission_policy);
        assert!(!auto_commit_allowed(&pool, &ws, &cfg, true).await?);
        publish(
            &pool,
            id,
            id,
            "# Design\n## Steps\nImplement chart labels",
            Some(root),
        )
        .await?;
        let plan = review_with_root(&pool, id, Some(root)).await?;
        assert!(!auto_commit_allowed(&pool, &ws, &cfg, true).await?);
        let chat = start_discussion(&pool, id, id).await?;
        assert!(
            decide_with_root(&pool, id, &plan.snapshot, Some(cfg.executor), Some(root))
                .await
                .is_err()
        );
        sqlx::query("UPDATE execution_processes SET status='completed' WHERE id=?")
            .bind(chat)
            .execute(&pool)
            .await?;
        let approved =
            decide_with_root(&pool, id, &plan.snapshot, Some(cfg.executor), Some(root)).await?;
        restore_failed_dispatch(&pool, id, &approved).await?;
        decide_with_root(&pool, id, &plan.snapshot, Some(cfg.executor), Some(root)).await?;
        approved_crew(&pool, id, id, &mut cfg, false).await?;
        assert!(!auto_commit_allowed(&pool, &ws, &cfg, false).await?);
        for agent in BaseCodingAgent::iter() {
            let mut turn = ExecutorConfig::new(agent);
            turn.variant = Some("DEFAULT".into());
            assert!(auto_commit_allowed(&pool, &ws, &turn, true).await?);
            turn.variant = Some("Plan".into());
            assert!(!auto_commit_allowed(&pool, &ws, &turn, true).await?);
            turn.variant = None;
            turn.permission_policy = Some(PermissionPolicy::Plan);
            assert!(!auto_commit_allowed(&pool, &ws, &turn, true).await?);
        }
        let service = ::git::GitService::new();
        let repos = vec![
            db::models::repo::Repo::find_by_id(&pool, id)
                .await?
                .unwrap(),
        ];
        std::fs::write(dir.join("feature.txt"), "implemented")?;
        assert!(auto_commit_allowed(&pool, &ws, &cfg, true).await?);
        assert!(commit_workspace(&service, &ws, &repos, "implement")?);
        assert!(!commit_workspace(&service, &ws, &repos, "retry")?);
        assert_eq!(
            git(&dir, &["rev-list", "--count", "main..HEAD"]).await?,
            "1"
        );
        assert_eq!(git(&dir, &["status", "--porcelain"]).await?, "");
        assert_eq!(git(&source, &["rev-parse", "HEAD"]).await?, base);
        ws.branch = "wrong".into();
        assert!(commit_workspace(&service, &ws, &repos, "wrong branch").is_err());
        ws.kind = Some(db::models::workspace::WorkspaceKind::Orchestrator);
        assert!(!auto_commit_allowed(&pool, &ws, &cfg, true).await?);
        Ok(())
    }

    #[test]
    fn captain_ref_binds_the_review_but_not_reminder_metadata() {
        let id = Uuid::new_v4();
        let mut wf = json!({"status":"captain_review","captain_rounds":0,
            "snapshot":{"revision":digest("same plan"),"workspace":Uuid::new_v4(),"execution":Uuid::new_v4(),"bases":[]}});
        let key = captain_review_ref(id, &wf).unwrap();
        assert_eq!(key.len(), 19);
        assert_ne!(Some(&key), captain_review_ref(Uuid::new_v4(), &wf).as_ref());
        wf["captain_note_kind"] = json!("review_delayed");
        assert_eq!(Some(&key), captain_review_ref(id, &wf).as_ref());
        for field in ["workspace", "execution", "revision", "bases"] {
            let mut changed = wf.clone();
            changed["snapshot"][field] = match field {
                "revision" => json!(digest("edited plan")),
                "bases" => json!([[id, "head"]]),
                _ => json!(Uuid::new_v4()),
            };
            assert_ne!(key, captain_review_ref(id, &changed).unwrap());
        }
        wf["decision_id"] = json!(Uuid::new_v4());
        assert_ne!(key, captain_review_ref(id, &wf).unwrap());
        wf["status"] = json!("awaiting_approval");
        assert!(captain_review_ref(id, &wf).is_none());
    }

    #[tokio::test]
    async fn captain_retry_after_rollback_and_duplicate_endorsement() -> Result<()> {
        let (pool, id) = super::super::remediation::tests::fixture().await;
        let tmp = tempfile::tempdir()?;
        let root = Some(tmp.path());
        sqlx::query("UPDATE issues SET extension_metadata=?")
            .bind(
                json!({"plan_workflow":{"enabled":true,"status":"planning","captain_rounds":1}})
                    .to_string(),
            )
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO execution_processes(id,session_id,run_reason,status) VALUES(?1,?1,'codingagent','completed')")
            .bind(id).execute(&pool).await?;
        publish(&pool, id, id, "# Same plan", root).await?;
        let initial = review_with_root(&pool, id, root).await?;
        let key = initial.captain_ref(id).unwrap();
        let bad = "793cd5b259039e9a0c67f451787a612ef053d3bb5f91b3f9566f14fd";
        for invalid in [bad, "pr_1234", "", &digest("wrong"), "pr_0000000000000000"] {
            assert!(
                endorse_with_root(&pool, id, invalid, "invalid", root)
                    .await
                    .is_err()
            );
            assert!(
                begin_replan_with_root(&pool, id, Some(invalid), true, Some("fix"), root)
                    .await
                    .is_err()
            );
        }
        let pending =
            begin_replan_with_root(&pool, id, Some(&key), true, Some("fix"), root).await?;
        assert!(
            begin_replan_with_root(&pool, id, Some(&key), true, Some("retry"), root)
                .await
                .is_err()
        );
        restore_failed_dispatch(&pool, id, &pending).await?;
        let restored = review_with_root(&pool, id, root).await?;
        assert_eq!(restored.captain_ref(id).as_ref(), Some(&key));
        assert_eq!(restored.captain_rounds, 1);
        begin_replan_with_root(&pool, id, Some(&key), true, Some("fix"), root).await?;
        publish(&pool, id, id, "# Same plan", root).await?;
        let next = review_with_root(&pool, id, root).await?;
        assert_eq!(next.snapshot.revision, initial.snapshot.revision);
        let new_key = next.captain_ref(id).unwrap();
        assert_ne!(new_key, key);
        assert!(
            endorse_with_root(&pool, id, &key, "old", root)
                .await
                .is_err()
        );
        assert!(
            begin_replan_with_root(&pool, id, Some(&new_key), true, Some("third"), root)
                .await
                .is_err()
        );
        let endorsed = endorse_with_root(&pool, id, &new_key, "verified", root).await?;
        assert_eq!(endorsed.status, "awaiting_approval");
        assert!(endorsed.captain_ref(id).is_none());
        assert!(
            endorse_with_root(&pool, id, &new_key, "duplicate", root)
                .await
                .is_err()
        );
        assert!(
            begin_replan_with_root(&pool, id, Some(&new_key), true, Some("retry"), root)
                .await
                .is_err()
        );
        let saved = review_with_root(&pool, id, root).await?;
        assert_eq!(saved.captain_note.as_deref(), Some("verified"));
        assert_eq!(saved.captain_rounds, 2);
        Ok(())
    }

    #[tokio::test]
    async fn captain_review_routing_round_cap_and_watchdog() -> Result<()> {
        let (pool, id) = super::super::remediation::tests::fixture().await;
        let tmp = tempfile::tempdir()?;
        let captain_ws = Uuid::new_v4();
        sqlx::query("INSERT INTO workspaces(id,branch,kind,captain_project_id) VALUES(?1,'watch','orchestrator',?2)")
            .bind(captain_ws)
            .bind(id)
            .execute(&pool)
            .await?;
        sqlx::query(
            "INSERT INTO captain_loop_intent(workspace,project,generation,executor,body) VALUES(?1,?2,randomblob(16),'CLAUDE_CODE','watch')",
        )
        .bind(captain_ws)
        .bind(id)
        .execute(&pool)
        .await?;
        sqlx::query("UPDATE issues SET extension_metadata=?")
            .bind(json!({"plan_workflow":{"enabled":true,"status":"planning"}}).to_string())
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO execution_processes(id,session_id,run_reason,status) VALUES(?1,?1,'codingagent','running')")
            .bind(id)
            .execute(&pool)
            .await?;

        // V1 enters captain_review when Captain watcher is active.
        publish(&pool, id, id, "# Plan V1", Some(tmp.path())).await?;
        let r1 = review_with_root(&pool, id, Some(tmp.path())).await?;
        assert_eq!(r1.status, "captain_review");
        assert_eq!(r1.captain_rounds, 0);

        // Same running execution re-emitting ExitPlanMode updates snapshot atomically.
        publish(&pool, id, id, "# Plan V1b", Some(tmp.path())).await?;
        let r1b = review_with_root(&pool, id, Some(tmp.path())).await?;
        assert_eq!(r1b.status, "captain_review");
        assert_ne!(r1b.snapshot.revision, r1.snapshot.revision);

        assert!(
            r1b.check_captain_key(id, &r1.captain_ref(id).unwrap())
                .is_err()
        );
        r1b.check_captain_key(id, &r1b.snapshot.revision)?;
        // Complete turn so begin_replan can transition cleanly.
        sqlx::query("UPDATE execution_processes SET status='completed' WHERE id=?")
            .bind(id)
            .execute(&pool)
            .await?;

        // Round 1 -> planning -> V2 -> captain_review.
        begin_replan_with_root(
            &pool,
            id,
            Some(&r1b.snapshot.revision),
            true,
            Some("Add tests"),
            Some(tmp.path()),
        )
        .await?;
        publish(&pool, id, id, "# Plan V2", Some(tmp.path())).await?;
        let r2 = review_with_root(&pool, id, Some(tmp.path())).await?;
        assert_eq!(r2.status, "captain_review");
        assert_eq!(r2.captain_rounds, 1);

        // Round 2 -> planning -> V3 -> final Captain review.
        begin_replan_with_root(
            &pool,
            id,
            Some(&r2.snapshot.revision),
            true,
            Some("Add rollback"),
            Some(tmp.path()),
        )
        .await?;
        publish(&pool, id, id, "# Plan V3", Some(tmp.path())).await?;
        let r3 = review_with_root(&pool, id, Some(tmp.path())).await?;
        assert_eq!(r3.status, "captain_review");
        assert_eq!(r3.captain_rounds, 2);
        assert_eq!(r3.captain_note_kind.as_deref(), Some("revision_requested"));

        // Owner-directed revision does not increment captain_rounds and bypasses the 2-round cap.
        begin_replan_with_root(
            &pool,
            id,
            Some(&r3.snapshot.revision),
            false,
            None,
            Some(tmp.path()),
        )
        .await?;
        publish(&pool, id, id, "# Plan V4", Some(tmp.path())).await?;
        let r4 = review_with_root(&pool, id, Some(tmp.path())).await?;
        assert_eq!(r4.status, "captain_review");
        assert_eq!(r4.captain_rounds, 2);

        // Timeout cannot grant approval.
        sqlx::query("UPDATE issues SET extension_metadata=json_set(extension_metadata,'$.plan_workflow.status','captain_review','$.plan_workflow.captain_review_started_at','2020-01-01T00:00:00Z') WHERE id=?")
            .bind(id)
            .execute(&pool)
            .await?;
        let promoted = mark_delayed_captain_reviews(&pool, Some(id)).await?;
        assert_eq!(promoted, 1);
        let r_wd = review_with_root(&pool, id, Some(tmp.path())).await?;
        assert_eq!(r_wd.status, "captain_review");
        assert_eq!(r_wd.captain_note_kind.as_deref(), Some("review_delayed"));
        assert_eq!(r4.captain_ref(id), r_wd.captain_ref(id));
        let endorsed = endorse_with_root(
            &pool,
            id,
            &r_wd.snapshot.revision,
            "legacy",
            Some(tmp.path()),
        )
        .await?;
        assert_eq!(endorsed.status, "awaiting_approval");
        Ok(())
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
                version: None,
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
