//! Detects `VK-PIPELINE-STAGE: <n>` markers emitted by a card's execution
//! agent as it begins each numbered `## Pipeline` stage, and persists the
//! most recently reported stage onto the owning workspace
//! (`workspaces.current_pipeline_stage`).
//!
//! Headless (child stdout) and headed (Claude transcript tail) executions
//! both funnel their raw output into the same per-execution `MsgStore` as
//! `LogMsg::Stdout` (see `crates/local-deployment/src/container.rs:993` and
//! `:1931`), so a single regex scan over that shared stream detects the
//! marker identically in both modes with no per-executor knowledge.

use std::{
    collections::HashSet,
    path::PathBuf,
    sync::{Arc, LazyLock, Mutex},
};

use db::{
    DBService,
    models::{
        issue_workspace::IssueWorkspace,
        workspace::{Workspace, WorkspaceKind},
    },
};
use executors::logs::{ActionType, NormalizedEntry, NormalizedEntryType};
use futures::{StreamExt, future};
use json_patch::PatchOperation;
use regex::Regex;
use utils::{log_msg::LogMsg, msg_store::MsgStore};
use uuid::Uuid;

/// Case-insensitive; the value must be a bare integer (so the literal `<n>`
/// placeholder in the authored instruction text never matches). Boundary
/// safety (rejecting the token when fused into a longer identifier) is
/// applied separately in `has_valid_boundary`, not via regex `\b` — see its
/// doc comment for why.
static MARKER_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)VK-PIPELINE-STAGE:\s*(\d+)").expect("valid regex"));

/// Idempotency guard keyed by execution_process_id. The normal execution
/// start path and headed restart re-adoption are separate call sites that
/// both need a tracker on their (fresh) `MsgStore`; this ensures a given
/// execution never gets two trackers running concurrently.
static TRACKED_EXECUTIONS: LazyLock<Mutex<HashSet<Uuid>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));

/// Parse the *last* valid `VK-PIPELINE-STAGE: <n>` marker in a line, if any.
/// Stream order is top-to-bottom stage progression, so within a single line
/// (e.g. an agent quoting the instruction followed by the real marker) the
/// last occurrence wins.
pub fn parse_pipeline_stage_marker(line: &str) -> Option<i64> {
    MARKER_RE
        .captures_iter(line)
        .filter(|caps| has_valid_boundary(line, caps.get(0).expect("group 0 always set").start()))
        .last()
        .and_then(|caps| caps.get(1))
        .and_then(|m| m.as_str().parse::<i64>().ok())
}

/// True when `start` (a byte offset into `line`) is a safe place for the
/// marker token to begin: start-of-string, preceded by a non-alphanumeric
/// character, or preceded by a JSON-*escaped* control character (a literal
/// `\n` / `\r` / `\t` — backslash followed by the letter, two raw ASCII
/// characters, not yet JSON-decoded).
///
/// A plain regex `\b` word-boundary is not enough here: raw (not-yet-decoded)
/// transcript/stdout text represents the newline that normally precedes the
/// agent's own marker line as the two literal characters `\` `n`, and `n` is
/// a word character — so `\b` would spuriously reject the single most common
/// real case (a headed transcript line whose marker follows `"...\nVK-PIPELINE-STAGE: 3\n..."`).
/// This still rejects the false-positive this guards against (the marker
/// fused onto the end of an unrelated identifier, e.g. `FOOVK-PIPELINE-STAGE: 1`).
fn has_valid_boundary(line: &str, start: usize) -> bool {
    let prefix = &line[..start];
    let mut chars = prefix.chars().rev();
    let Some(prev) = chars.next() else {
        return true; // start of string
    };
    if !prev.is_alphanumeric() && prev != '_' {
        return true;
    }
    matches!(prev, 'n' | 'r' | 't') && chars.next() == Some('\\')
}

/// Spawn a task that watches an execution's raw log stream for
/// `VK-PIPELINE-STAGE: N` markers and persists the most recent value onto
/// `workspace_id`. Writes are debounced (only on change) to avoid redundant
/// UPDATEs when an agent re-emits the same marker.
///
/// The underlying `MsgStore::stdout_lines_stream()` assembles complete lines
/// from chunked `LogMsg::Stdout` bytes (via `LinesCodec`), so a marker split
/// across two chunks is still detected, and internally stops at
/// `LogMsg::Finished` — so this task cannot leak holding `Arc<MsgStore>`
/// once the execution completes.
///
/// No-op (idempotent) if a tracker for `execution_process_id` is already
/// running.
pub fn spawn_pipeline_stage_tracker(
    store: Arc<MsgStore>,
    workspace_id: Uuid,
    execution_process_id: Uuid,
    db: DBService,
) {
    {
        let mut tracked = TRACKED_EXECUTIONS.lock().unwrap();
        if !tracked.insert(execution_process_id) {
            return;
        }
    }

    let mirror_store = store.clone();
    let mirror_db = db.clone();
    tokio::spawn(async move {
        run_plan_artifact_mirror_watcher(
            mirror_store,
            workspace_id,
            mirror_db,
            None,
            execution_process_id,
        )
        .await;
    });

    tokio::spawn(async move {
        let mut lines = store.stdout_lines_stream();
        let mut last_stage: Option<i64> = None;

        while let Some(line) = lines.next().await {
            let Ok(line) = line else { continue };
            if let Some(stage) = parse_pipeline_stage_marker(&line)
                && last_stage != Some(stage)
            {
                last_stage = Some(stage);
                if let Err(e) =
                    Workspace::set_current_pipeline_stage(&db.pool, workspace_id, Some(stage)).await
                {
                    tracing::warn!(
                        "Failed to persist pipeline stage {stage} for workspace {workspace_id}: {e}"
                    );
                }
            }
        }

        TRACKED_EXECUTIONS
            .lock()
            .unwrap()
            .remove(&execution_process_id);
    });
}

pub(super) async fn resolve_workspace_artifacts_dir(
    pool: &sqlx::SqlitePool,
    workspace_id: Uuid,
    root_override: Option<&std::path::Path>,
) -> Option<PathBuf> {
    let ws = Workspace::find_by_id(pool, workspace_id).await.ok()??;
    if ws.kind == Some(WorkspaceKind::Orchestrator) {
        return None;
    }
    let root = match root_override {
        Some(dir) => dir.to_path_buf(),
        None => utils::path::artifacts_dir().ok()?,
    };
    match IssueWorkspace::find_issue_and_project_by_workspace(pool, workspace_id)
        .await
        .ok()
        .flatten()
    {
        Some((issue_id, _)) => Some(
            root.join(issue_id.to_string())
                .join(workspace_id.to_string()),
        ),
        None => Some(root.join(workspace_id.to_string())),
    }
}

async fn run_plan_artifact_mirror_watcher(
    store: Arc<MsgStore>,
    workspace_id: Uuid,
    db: DBService,
    root_override: Option<PathBuf>,
    execution: Uuid,
) {
    let mut last = None;
    let mut cached_dir: Option<Option<PathBuf>> = None;
    let mut stream = store
        .history_plus_stream()
        .take_while(|res| future::ready(!matches!(res, Ok(LogMsg::Finished))));

    while let Some(item) = stream.next().await {
        let Ok(LogMsg::JsonPatch(patch)) = item else {
            continue;
        };
        for op in &patch.0 {
            let raw_value = match op {
                PatchOperation::Add(add) => &add.value,
                PatchOperation::Replace(rep) => &rep.value,
                _ => continue,
            };
            let entry_val =
                if raw_value.get("type").and_then(|t| t.as_str()) == Some("NORMALIZED_ENTRY") {
                    raw_value.get("content")
                } else if raw_value.get("entry_type").is_some() {
                    Some(raw_value)
                } else {
                    None
                };
            let Some(entry_val) = entry_val else {
                continue;
            };
            if entry_val
                .pointer("/entry_type/type")
                .and_then(|v| v.as_str())
                == Some("assistant_message")
            {
                last = entry_val
                    .get("content")
                    .and_then(|s| s.as_str())
                    .and_then(super::plan_first::markdown)
                    .map(str::to_owned);
                continue;
            }
            if entry_val
                .get("entry_type")
                .and_then(|e| e.get("type"))
                .and_then(|t| t.as_str())
                != Some("tool_use")
            {
                continue;
            }
            let Ok(entry) = serde_json::from_value::<NormalizedEntry>(entry_val.clone()) else {
                continue;
            };
            if let NormalizedEntryType::ToolUse {
                tool_name,
                action_type: ActionType::PlanPresentation { plan },
                status:
                    executors::logs::ToolStatus::Success
                    | executors::logs::ToolStatus::PendingApproval { .. },
                ..
            } = entry.entry_type
                && !executors::logs::is_enter_plan_tool_name(&tool_name)
                && super::plan_first::complete_plan(&plan)
            {
                let dir = match &cached_dir {
                    Some(dir) => dir.as_deref(),
                    None => {
                        let resolved = resolve_workspace_artifacts_dir(
                            &db.pool,
                            workspace_id,
                            root_override.as_deref(),
                        )
                        .await;
                        cached_dir = Some(resolved);
                        cached_dir.as_ref().and_then(|d| d.as_deref())
                    }
                };
                // Never replace an unpacked, revision-bound plan with the raw
                // presentation when the same patch is replayed.
                let managed:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM issues i JOIN issue_workspaces l ON i.id=l.issue_id WHERE l.workspace_id=? AND json_extract(i.extension_metadata,'$.plan_workflow.enabled')=1)").bind(workspace_id).fetch_one(&db.pool).await.unwrap_or(false);
                if !managed {
                    executors::logs::mirror_plan_to_artifacts_dir(dir, &plan);
                }
                if let Err(error) = super::plan_first::publish(
                    &db.pool,
                    workspace_id,
                    execution,
                    &plan,
                    root_override.as_deref(),
                )
                .await
                {
                    tracing::warn!(%error,%execution,"Cannot publish native plan");
                }
            }
        }
    }
    if last.is_none()
        && let Ok(still_planning) = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(
                SELECT 1
                FROM issues i
                JOIN issue_workspaces l ON l.issue_id=i.id
                WHERE l.workspace_id=?1
                  AND i.completed_at IS NULL
                  AND json_extract(i.extension_metadata,'$.plan_workflow.enabled')=1
                  AND json_extract(i.extension_metadata,'$.plan_workflow.status')='planning'
            )",
        )
        .bind(workspace_id)
        .fetch_one(&db.pool)
        .await
        && still_planning
        && let Some(dir) = match &cached_dir {
            Some(dir) => dir.as_deref(),
            None => {
                let resolved = resolve_workspace_artifacts_dir(
                    &db.pool,
                    workspace_id,
                    root_override.as_deref(),
                )
                .await;
                cached_dir = Some(resolved);
                cached_dir.as_ref().and_then(|d| d.as_deref())
            }
        }
    {
        let plan_path = dir.join("plan.md");
        if let Ok(meta) = tokio::fs::symlink_metadata(&plan_path).await
            && meta.is_file()
            && meta.len() > 0
            && meta.len() <= 1024 * 1024
        {
            let started_ms = sqlx::query_scalar::<_, i64>(
                "SELECT CAST(unixepoch(started_at,'subsec')*1000 AS INTEGER) FROM execution_processes WHERE id=?1",
            )
            .bind(execution)
            .fetch_optional(&db.pool)
            .await
            .ok()
            .flatten()
            .unwrap_or(0);
            let modified_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .and_then(|d| i64::try_from(d.as_millis()).ok())
                .unwrap_or(0);
            if started_ms > 0
                && modified_ms >= started_ms
                && let Ok(disk_body) = tokio::fs::read_to_string(&plan_path).await
                && !disk_body.trim().is_empty()
            {
                last = Some(disk_body);
            }
        }
    }
    if let Some(body) = last
        && let Err(error) = super::plan_first::publish(
            &db.pool,
            workspace_id,
            execution,
            &body,
            root_override.as_deref(),
        )
        .await
    {
        tracing::warn!(%error,%execution,"Cannot publish final plan");
    }
}

#[cfg(test)]
mod tests {
    use utils::log_msg::LogMsg;

    use super::*;

    #[test]
    fn parses_digit_marker() {
        assert_eq!(parse_pipeline_stage_marker("VK-PIPELINE-STAGE: 3"), Some(3));
    }

    #[test]
    fn parses_case_insensitive_and_extra_whitespace() {
        assert_eq!(
            parse_pipeline_stage_marker("vk-pipeline-stage:   7"),
            Some(7)
        );
    }

    #[test]
    fn no_match_returns_none() {
        assert_eq!(parse_pipeline_stage_marker("nothing to see here"), None);
    }

    #[test]
    fn embedded_in_json_substring_matches() {
        // A transcript line is itself a JSON-encoded string; the newlines in
        // the agent's text are escaped (`\n`, two literal characters) rather
        // than actual line breaks, so the marker still lands within one raw
        // `LogMsg::Stdout` line.
        let json_line = r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Starting stage.\nVK-PIPELINE-STAGE: 2\n"}]}}"#;
        assert_eq!(parse_pipeline_stage_marker(json_line), Some(2));
    }

    #[test]
    fn placeholder_token_does_not_match() {
        assert_eq!(
            parse_pipeline_stage_marker(
                "output a single line exactly `VK-PIPELINE-STAGE: <n>` so progress can be tracked"
            ),
            None
        );
    }

    #[test]
    fn word_boundary_rejects_suffixed_token() {
        assert_eq!(parse_pipeline_stage_marker("FOOVK-PIPELINE-STAGE: 1"), None);
    }

    #[test]
    fn returns_last_valid_marker_in_line() {
        assert_eq!(
            parse_pipeline_stage_marker("VK-PIPELINE-STAGE: 1 ... VK-PIPELINE-STAGE: 2"),
            Some(2)
        );
    }

    #[tokio::test]
    async fn tracker_advances_stage_and_ends_on_finished() {
        let pool = test_pool().await;
        let workspace_id = create_workspace(&pool).await;
        let db = DBService { pool: pool.clone() };

        let store = Arc::new(MsgStore::new());
        spawn_pipeline_stage_tracker(store.clone(), workspace_id, Uuid::new_v4(), db);

        store.push(LogMsg::Stdout("VK-PIPELINE-STAGE: 1\n".to_string()));
        wait_for_stage(&pool, workspace_id, Some(1)).await;

        store.push(LogMsg::Stdout("VK-PIPELINE-STAGE: 2\n".to_string()));
        wait_for_stage(&pool, workspace_id, Some(2)).await;

        // Split a marker across two Stdout chunks — must still be detected.
        store.push(LogMsg::Stdout("VK-PIPELINE-STAGE".to_string()));
        store.push(LogMsg::Stdout(": 3\n".to_string()));
        wait_for_stage(&pool, workspace_id, Some(3)).await;

        store.push(LogMsg::Finished);

        // The task must terminate promptly after Finished (no leaked Arc<MsgStore>).
        for _ in 0..50 {
            if Arc::strong_count(&store) == 1 {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        panic!("pipeline stage tracker did not release its MsgStore handle after Finished");
    }

    #[tokio::test]
    async fn plain_stdout_headless_variant_detected() {
        let pool = test_pool().await;
        let workspace_id = create_workspace(&pool).await;
        let db = DBService { pool: pool.clone() };

        let store = Arc::new(MsgStore::new());
        spawn_pipeline_stage_tracker(store.clone(), workspace_id, Uuid::new_v4(), db);

        store.push(LogMsg::Stdout(
            "Running stage 1 of pipeline\nVK-PIPELINE-STAGE: 1\n".to_string(),
        ));
        wait_for_stage(&pool, workspace_id, Some(1)).await;
        store.push(LogMsg::Finished);
    }

    // -- test helpers -----------------------------------------------------

    async fn test_pool() -> sqlx::SqlitePool {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        pool
    }

    async fn create_workspace(pool: &sqlx::SqlitePool) -> Uuid {
        use db::models::workspace::CreateWorkspace;

        let ws = Workspace::create(
            pool,
            &CreateWorkspace {
                branch: "vk/pipeline-stage-test".to_string(),
                name: Some("pipeline-stage-test".to_string()),
                kind: None,
            },
            Uuid::new_v4(),
        )
        .await
        .unwrap();
        ws.id
    }

    async fn wait_for_stage(pool: &sqlx::SqlitePool, workspace_id: Uuid, expected: Option<i64>) {
        for _ in 0..100 {
            let ws = Workspace::find_by_id(pool, workspace_id)
                .await
                .unwrap()
                .unwrap();
            if ws.current_pipeline_stage == expected {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        panic!("workspace {workspace_id} never reached stage {expected:?}");
    }

    #[tokio::test]
    async fn plan_discussion_only_replaces_on_complete_submission() -> anyhow::Result<()> {
        use super::super::plan_first;
        use executors::logs::utils::ConversationPatch;

        let (pool, id) = super::super::remediation::tests::fixture().await;
        let temp = tempfile::tempdir()?;
        let root = Some(temp.path());
        sqlx::query("UPDATE issues SET extension_metadata=?")
            .bind(
                serde_json::json!({"plan_workflow":{"enabled":true,"status":"planning"}})
                    .to_string(),
            )
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO execution_processes(id,session_id,run_reason,status) VALUES(?1,?1,'codingagent','completed')").bind(id).execute(&pool).await?;
        plan_first::publish(&pool, id, id, "# V1", root).await?;
        sqlx::query("UPDATE issues SET extension_metadata=json_set(extension_metadata,'$.plan_workflow.captain_note_kind','endorsed','$.plan_workflow.captain_note','OK')").execute(&pool).await?;
        let first = plan_first::review_with_root(&pool, id, root).await?;
        for (content, revised) in [
            ("Here is why the plan uses this approach.", false),
            ("<!-- hivekanban:plan --># Interrupted", false),
            (
                "<!-- hivekanban:plan --># V2<!-- /hivekanban:plan -->",
                true,
            ),
        ] {
            let chat = Uuid::new_v4();
            sqlx::query("INSERT INTO execution_processes(id,session_id,run_reason,status,executor_action) VALUES(?,?,'codingagent','completed',?)")
                .bind(chat).bind(id).bind(serde_json::json!({"discuss_plan":id}).to_string()).execute(&pool).await?;
            let store = Arc::new(MsgStore::new());
            let entry = NormalizedEntry {
                timestamp: None,
                entry_type: NormalizedEntryType::AssistantMessage,
                content: content.into(),
                metadata: None,
            };
            store.push(LogMsg::JsonPatch(ConversationPatch::add_normalized_entry(
                0, entry,
            )));
            store.push(LogMsg::Finished);
            run_plan_artifact_mirror_watcher(
                store,
                id,
                DBService { pool: pool.clone() },
                Some(temp.path().to_path_buf()),
                chat,
            )
            .await;
            let after = plan_first::review_with_root(&pool, id, root).await?;
            if revised {
                assert_eq!(after.status, "captain_review");
                assert_eq!(after.snapshot.execution, chat);
                assert_eq!(after.snapshot.version, Some(2));
            } else {
                assert_eq!(after.status, "awaiting_approval");
                assert_eq!(after.snapshot, first.snapshot);
                assert_eq!(after.captain_note_kind.as_deref(), Some("endorsed"));
            }
        }
        Ok(())
    }

    #[tokio::test]
    async fn bott164_clipped_exit_cannot_overwrite_the_complete_design() {
        use executors::logs::{ToolStatus, utils::ConversationPatch};
        let (pool, id) = super::super::remediation::tests::fixture().await;
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join(id.to_string()).join(id.to_string());
        std::fs::create_dir_all(&dir).unwrap();
        sqlx::query("UPDATE issues SET extension_metadata=?")
            .bind(
                serde_json::json!({"plan_workflow":{"enabled":true,"status":"planning"}})
                    .to_string(),
            )
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO execution_processes(id,session_id,run_reason,status) VALUES(?1,?1,'codingagent','completed')").bind(id).execute(&pool).await.unwrap();
        let design = "# Chart labels\n## Implementation\nBuild the approved UI";
        std::fs::write(dir.join("plan.md"), design).unwrap();
        let store = Arc::new(MsgStore::new());
        let entry = NormalizedEntry {
            timestamp: None,
            entry_type: NormalizedEntryType::ToolUse {
                tool_name: "exit_plan_mode".into(),
                action_type: ActionType::PlanPresentation {
                    plan: format!("{}…", "x".repeat(512)),
                },
                status: ToolStatus::Success,
            },
            content: "Plan".into(),
            metadata: None,
        };
        store.push(LogMsg::JsonPatch(ConversationPatch::add_normalized_entry(
            0, entry,
        )));
        store.push(LogMsg::Finished);
        run_plan_artifact_mirror_watcher(
            store,
            id,
            DBService { pool: pool.clone() },
            Some(temp.path().to_path_buf()),
            id,
        )
        .await;
        let review = super::super::plan_first::review_with_root(&pool, id, Some(temp.path()))
            .await
            .unwrap();
        assert_eq!(review.markdown.trim(), design);
        assert_eq!(
            review.snapshot.revision,
            super::super::plan_first::digest(design)
        );
    }

    #[tokio::test]
    async fn watcher_mirrors_plan_presentation_patch_and_releases_store() {
        use executors::logs::{ToolStatus, utils::ConversationPatch};

        let pool = test_pool().await;
        let workspace_id = create_workspace(&pool).await;
        let db = DBService { pool: pool.clone() };
        let temp = tempfile::tempdir().unwrap();

        let store = Arc::new(MsgStore::new());
        let handle = tokio::spawn(run_plan_artifact_mirror_watcher(
            store.clone(),
            workspace_id,
            db,
            Some(temp.path().to_path_buf()),
            Uuid::new_v4(),
        ));

        let entry = NormalizedEntry {
            timestamp: None,
            entry_type: NormalizedEntryType::ToolUse {
                tool_name: "ExitPlanMode".to_string(),
                action_type: ActionType::PlanPresentation {
                    plan: "# Mirrored Plan\n\n## Steps\n- Step 1".to_string(),
                },
                status: ToolStatus::Success,
            },
            content: "Plan".to_string(),
            metadata: None,
        };
        store.push(LogMsg::JsonPatch(ConversationPatch::add_normalized_entry(
            0, entry,
        )));

        let expected_path = temp.path().join(workspace_id.to_string()).join("plan.md");
        for _ in 0..50 {
            if expected_path.is_file() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert_eq!(
            std::fs::read_to_string(&expected_path).unwrap(),
            "# Mirrored Plan\n\n## Steps\n- Step 1\n"
        );

        store.push(LogMsg::Finished);
        handle.await.unwrap();
        assert_eq!(Arc::strong_count(&store), 1);
    }
}
