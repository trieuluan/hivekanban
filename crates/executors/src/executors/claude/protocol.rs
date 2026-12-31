use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::Duration,
};

use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{ChildStdin, ChildStdout},
    sync::{Mutex, oneshot},
    time::Instant,
};
use tokio_util::sync::CancellationToken;

use super::types::{CLIMessage, ControlRequestType, ControlResponseMessage, ControlResponseType};
use crate::executors::background::{DAEMON_GRACE, daemon_label, daemon_only};
use crate::{
    approvals::ExecutorApprovalError,
    executors::{
        ExecutorError, ExecutorExitResult, SteerCommand, SteerError,
        claude::{
            client::ClaudeAgentClient,
            types::{Message, PermissionMode, SDKControlRequest, SDKControlRequestType},
        },
        synthetic_user_steer_log_line,
    },
};

const POST_TURN_BG_STALL_TIMEOUT: Duration = Duration::from_secs(120);
const POST_TURN_BG_MAX_TIMEOUT: Duration = Duration::from_secs(300);
const POST_TURN_BG_BASH_DEFAULT_TIMEOUT: Duration = Duration::from_secs(600);
const POST_TURN_BG_BASH_MIN_TIMEOUT: Duration = Duration::from_secs(120);
const POST_TURN_BG_BASH_MAX_TIMEOUT: Duration = Duration::from_secs(600);
const POST_TURN_STDIN_CLOSE_GRACE: Duration = Duration::from_millis(1500);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BgTaskKind {
    Subagent,
    Bash,
    /// Background bash that is a never-ending server/watcher.
    Daemon(&'static str),
}

#[derive(Debug, Clone)]
struct BgTaskInfo {
    kind: BgTaskKind,
    timeout: Duration,
    task_id: Option<String>,
}

#[derive(Debug, Clone)]
struct PostTurnWatchdogOutcome {
    exit_result: ExecutorExitResult,
    is_fatal_error: bool,
    notice_summary: &'static str,
    stopped_tool_use_ids: Vec<String>,
}

fn post_turn_bg_bash_default_timeout() -> Duration {
    let secs = std::env::var("HIVEKANBAN_BG_BASH_TIMEOUT_SECS")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .unwrap_or(POST_TURN_BG_BASH_DEFAULT_TIMEOUT.as_secs());
    Duration::from_secs(secs.clamp(
        POST_TURN_BG_BASH_MIN_TIMEOUT.as_secs(),
        POST_TURN_BG_BASH_MAX_TIMEOUT.as_secs(),
    ))
}

fn resolve_bg_bash_timeout(input: Option<&serde_json::Value>) -> Duration {
    if let Some(ms) = input
        .and_then(|v| v.get("timeout"))
        .and_then(|v| v.as_u64())
        .filter(|&ms| ms > 0)
    {
        let secs = ms.div_ceil(1000);
        return Duration::from_secs(secs)
            .clamp(POST_TURN_BG_BASH_MIN_TIMEOUT, POST_TURN_BG_BASH_MAX_TIMEOUT);
    }
    post_turn_bg_bash_default_timeout()
}

impl BgTaskInfo {
    fn from_tool_use(item: &serde_json::Value) -> Self {
        let is_bash = item
            .get("name")
            .and_then(|v| v.as_str())
            .is_some_and(|n| n.eq_ignore_ascii_case("bash"));
        let (kind, timeout) = if !is_bash {
            (BgTaskKind::Subagent, POST_TURN_BG_MAX_TIMEOUT)
        } else if let Some(label) = item
            .pointer("/input/command")
            .and_then(|v| v.as_str())
            .and_then(daemon_label)
        {
            (BgTaskKind::Daemon(label), DAEMON_GRACE)
        } else {
            (BgTaskKind::Bash, resolve_bg_bash_timeout(item.get("input")))
        };
        Self {
            kind,
            timeout,
            task_id: None,
        }
    }
}

fn compute_post_turn_watchdog_deadline(
    active_bg_tasks: &HashMap<String, BgTaskInfo>,
    last_step_progress_at: Instant,
    post_turn_started_at: Instant,
) -> Option<(Instant, BgTaskKind)> {
    if active_bg_tasks.is_empty() {
        return None;
    }

    // The watchdog closes the entire session, so a daemon must never cut
    // short a concurrent build, test or subagent.
    let only_daemons = daemon_only(
        active_bg_tasks.len(),
        active_bg_tasks
            .values()
            .map(|t| matches!(t.kind, BgTaskKind::Daemon(_))),
    );
    let mut earliest: Option<(Instant, BgTaskKind)> = None;
    for info in active_bg_tasks.values() {
        let deadline = match info.kind {
            BgTaskKind::Subagent => {
                let stall_at = last_step_progress_at + POST_TURN_BG_STALL_TIMEOUT;
                let max_at = post_turn_started_at + POST_TURN_BG_MAX_TIMEOUT;
                stall_at.min(max_at)
            }
            BgTaskKind::Daemon(_) if !only_daemons => continue,
            BgTaskKind::Bash | BgTaskKind::Daemon(_) => post_turn_started_at + info.timeout,
        };
        if earliest.is_none_or(|(best, _)| deadline < best) {
            earliest = Some((deadline, info.kind));
        }
    }
    earliest
}

fn bg_wait_status_line(tasks: &HashMap<String, BgTaskInfo>) -> String {
    let mut summary = format!("Waiting for {} background task(s) to finish", tasks.len());
    if tasks.len() == 1
        && let Some(BgTaskKind::Daemon(label)) = tasks.values().next().map(|t| t.kind)
    {
        summary.push_str(" · ");
        summary.push_str(label);
    }
    bg_notice_status_line(&summary)
}

fn bg_notice_status_line(summary: &str) -> String {
    serde_json::json!({
        "type": "system",
        "subtype": "hivekanban_bg_wait",
        "summary": summary
    })
    .to_string()
}

fn synthetic_task_notification_line(tool_use_id: &str, status: &str, summary: &str) -> String {
    serde_json::json!({
        "type": "system",
        "subtype": "task_notification",
        "tool_use_id": tool_use_id,
        "status": status,
        "summary": summary
    })
    .to_string()
}

fn result_message_succeeded(res: &serde_json::Value) -> bool {
    let is_error = res
        .get("is_error")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let subtype = res.get("subtype").and_then(|v| v.as_str());
    !is_error
        && !matches!(
            subtype,
            Some("error_during_execution") | Some("error_max_turns")
        )
}

fn is_terminal_abort_status(status: &str) -> bool {
    matches!(
        status,
        "failed"
            | "error"
            | "killed"
            | "stopped"
            | "cancelled"
            | "canceled"
            | "timed_out"
            | "timeout"
    )
}

/// Remove background tasks whose `task_id` reached a terminal failure/abort status in `task_updated`.
/// Returns `(tool_use_id, status)` pairs so callers can synthesize `task_notification` entries.
/// Deliberately ignores `"completed"` because Claude emits `task_notification` right after with the summary.
fn prune_bg_tasks_on_task_updated(
    active_bg_tasks: &mut HashMap<String, BgTaskInfo>,
    val: &serde_json::Value,
) -> Vec<(String, String)> {
    let Some(task_id) = val
        .get("task_id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    else {
        return Vec::new();
    };
    let Some(status) = val
        .pointer("/patch/status")
        .and_then(|v| v.as_str())
        .filter(|s| is_terminal_abort_status(s))
    else {
        return Vec::new();
    };

    let matched: Vec<String> = active_bg_tasks
        .iter()
        .filter(|(_, info)| info.task_id.as_deref() == Some(task_id))
        .map(|(tool_use_id, _)| tool_use_id.clone())
        .collect();
    for tool_use_id in &matched {
        active_bg_tasks.remove(tool_use_id);
    }
    matched
        .into_iter()
        .map(|tool_use_id| (tool_use_id, status.to_string()))
        .collect()
}

/// Reconcile `active_bg_tasks` when Claude reports the current active `tasks` list.
/// Only removes tasks that already have a `task_id` assigned so newly emitted `assistant` `tool_use`
/// entries waiting for `task_started` are preserved.
fn prune_bg_tasks_on_list_changed(
    active_bg_tasks: &mut HashMap<String, BgTaskInfo>,
    val: &serde_json::Value,
) -> Vec<String> {
    let Some(tasks) = val.get("tasks").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let live_task_ids: HashSet<&str> = tasks
        .iter()
        .filter_map(|t| t.get("task_id").and_then(|v| v.as_str()))
        .filter(|s| !s.is_empty())
        .collect();

    let vanished: Vec<String> = active_bg_tasks
        .iter()
        .filter_map(|(tool_use_id, info)| {
            info.task_id
                .as_deref()
                .filter(|tid| !live_task_ids.contains(tid))
                .map(|_| tool_use_id.clone())
        })
        .collect();
    for tool_use_id in &vanished {
        active_bg_tasks.remove(tool_use_id);
    }
    vanished
}

fn remove_bg_task_by_id_or_task_id(
    active_bg_tasks: &mut HashMap<String, BgTaskInfo>,
    tool_use_id: Option<&str>,
    task_id: Option<&str>,
) -> bool {
    if let Some(id) = tool_use_id.filter(|s| !s.is_empty())
        && active_bg_tasks.remove(id).is_some()
    {
        return true;
    }
    if let Some(tid) = task_id.filter(|s| !s.is_empty()) {
        let matched: Vec<String> = active_bg_tasks
            .iter()
            .filter(|(_, info)| info.task_id.as_deref() == Some(tid))
            .map(|(id, _)| id.clone())
            .collect();
        if !matched.is_empty() {
            for id in matched {
                active_bg_tasks.remove(&id);
            }
            return true;
        }
    }
    false
}

fn resolve_post_turn_watchdog_outcome(
    main_turn_succeeded: bool,
    expired_kind: BgTaskKind,
    active_bg_tasks: &HashMap<String, BgTaskInfo>,
) -> PostTurnWatchdogOutcome {
    let mut stopped_tool_use_ids: Vec<String> = active_bg_tasks.keys().cloned().collect();
    stopped_tool_use_ids.sort();

    let has_pending_bash = active_bg_tasks
        .values()
        .any(|info| info.kind == BgTaskKind::Bash);
    let graceful_subagent_cleanup =
        main_turn_succeeded && expired_kind == BgTaskKind::Subagent && !has_pending_bash;
    let graceful_daemon_cleanup =
        main_turn_succeeded && matches!(expired_kind, BgTaskKind::Daemon(_)) && !has_pending_bash;

    if graceful_daemon_cleanup {
        return PostTurnWatchdogOutcome {
            exit_result: ExecutorExitResult::Success,
            is_fatal_error: false,
            notice_summary: "Background server/watcher was left running after the turn finished; stopped it and closed the completed session.",
            stopped_tool_use_ids,
        };
    }

    if graceful_subagent_cleanup {
        return PostTurnWatchdogOutcome {
            exit_result: ExecutorExitResult::Success,
            is_fatal_error: false,
            notice_summary: "Background subagent did not finish after main turn completed (no progress for 2m); closing completed session.",
            stopped_tool_use_ids,
        };
    }

    let notice_summary = match expired_kind {
        BgTaskKind::Subagent => {
            "Background subagent stalled after main turn completed (no step progress for 2m); automatically stopping session."
        }
        BgTaskKind::Bash | BgTaskKind::Daemon(_) => {
            "Background bash command exceeded post-turn timeout (up to 10m); automatically stopping session. For waits > 2m, prefer calling `schedule_wakeup` and ending the turn."
        }
    };
    PostTurnWatchdogOutcome {
        exit_result: ExecutorExitResult::Failure,
        is_fatal_error: true,
        notice_summary,
        stopped_tool_use_ids,
    }
}

// Claude emits prompt_suggestion after result and cancels it on EOF.
// Reuse the interruptible stdin timer so steers and cancellation stay live.
fn prediction_grace(requested: bool, succeeded: bool, pending_steers: usize) -> Option<Duration> {
    if pending_steers > 0 {
        Some(POST_TURN_STDIN_CLOSE_GRACE)
    } else if requested && succeeded {
        Some(Duration::from_secs(3))
    } else {
        None
    }
}

/// Handles bidirectional control protocol communication
#[derive(Clone)]
pub struct ProtocolPeer {
    request_prediction: bool,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
}

impl ProtocolPeer {
    pub fn spawn(
        stdin: ChildStdin,
        stdout: ChildStdout,
        client: Arc<ClaudeAgentClient>,
        cancel: CancellationToken,
        exit_signal_tx: Option<oneshot::Sender<ExecutorExitResult>>,
        steer_rx: Option<tokio::sync::mpsc::Receiver<SteerCommand>>,
        request_prediction: bool,
    ) -> Self {
        let peer = Self {
            request_prediction,
            stdin: Arc::new(Mutex::new(Some(stdin))),
        };

        let reader_peer = peer.clone();
        tokio::spawn(async move {
            if let Err(e) = reader_peer
                .read_loop(stdout, client, cancel, exit_signal_tx, steer_rx)
                .await
            {
                tracing::error!("Protocol reader loop error: {}", e);
            }
        });

        peer
    }

    pub async fn close_stdin(&self) {
        let mut guard = self.stdin.lock().await;
        if let Some(mut stdin) = guard.take() {
            let _ = stdin.shutdown().await;
        }
    }

    async fn read_loop(
        &self,
        stdout: ChildStdout,
        client: Arc<ClaudeAgentClient>,
        cancel: CancellationToken,
        mut exit_signal_tx: Option<oneshot::Sender<ExecutorExitResult>>,
        mut steer_rx: Option<tokio::sync::mpsc::Receiver<SteerCommand>>,
    ) -> Result<(), ExecutorError> {
        // next_line retains partial JSON across watchdog ticks in select!.
        let mut reader = BufReader::new(stdout).lines();
        let mut interrupt_sent = false;
        let mut active_bg_tasks: HashMap<String, BgTaskInfo> = HashMap::new();
        let mut main_turn_finished = false;
        let mut main_turn_succeeded = false;
        let mut unconsumed_steers: usize = 0;
        let mut wake = workspace_utils::wake_guard::WakeGuard::new();
        let mut wake_tick = tokio::time::interval(std::time::Duration::from_secs(5));
        wake_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut last_step_progress_at = Instant::now();
        let mut post_turn_started_at: Option<Instant> = None;
        let mut awaiting_prediction = false;
        let mut pending_stdin_close_at: Option<Instant> = None;

        loop {
            let recovering = wake.recovering();
            let pause = wake.take_pause();
            if !pause.is_zero() {
                let now = Instant::now();
                last_step_progress_at = (last_step_progress_at + pause).min(now);
                post_turn_started_at = post_turn_started_at.map(|start| (start + pause).min(now));
            }
            let watchdog_target =
                if !recovering && main_turn_finished && !active_bg_tasks.is_empty() {
                    let post_turn_start = post_turn_started_at.unwrap_or(last_step_progress_at);
                    compute_post_turn_watchdog_deadline(
                        &active_bg_tasks,
                        last_step_progress_at,
                        post_turn_start,
                    )
                } else {
                    None
                };
            let watchdog_deadline = watchdog_target.map(|(deadline, _)| deadline);

            tokio::select! {
                biased;
                _ = cancel.cancelled(), if !interrupt_sent => {
                    interrupt_sent = true;
                    tracing::info!("Cancellation received in read_loop, sending interrupt to Claude");
                    if let Err(e) = self.interrupt().await {
                        tracing::warn!("Failed to send interrupt to Claude: {e}");
                    }
                    // Continue the loop to read Claude's response (it should send a result)
                }
                _ = wake_tick.tick() => continue,
                maybe_steer = async {
                    if let Some(rx) = steer_rx.as_mut() {
                        rx.recv().await
                    } else {
                        std::future::pending::<Option<SteerCommand>>().await
                    }
                }, if steer_rx.is_some() => {
                    match maybe_steer {
                        Some(cmd) => {
                            let res = if main_turn_finished
                                && active_bg_tasks.is_empty()
                                && pending_stdin_close_at.is_none()
                            {
                                Err(SteerError::TurnAlreadyFinishing)
                            } else {
                                let delivery = crate::image_activity::Delivery::new(
                                    &cmd.input,
                                    crate::image_activity::Transport::ClaudeStdin,
                                );
                                match self.send_user_message_checked(cmd.input).await {
                                    Ok(()) => {
                                        main_turn_finished = false;
                                        main_turn_succeeded = false;
                                        post_turn_started_at = None;
                                        pending_stdin_close_at = None;
                                        awaiting_prediction = false;
                                        unconsumed_steers = unconsumed_steers.saturating_add(1);
                                        last_step_progress_at = Instant::now();
                                        let steer_line = synthetic_user_steer_log_line(&cmd.prompt);
                                        let _ = client.log_message(&steer_line).await;
                                        if let Some(line) = delivery.line(true) {
                                            let _ = client.log_message(&line).await;
                                        }
                                        Ok(())
                                    }
                                    Err(err) => Err(err),
                                }
                            };
                            let _ = cmd.reply_tx.send(res);
                        }
                        None => {
                            steer_rx = None;
                        }
                    }
                }
                _ = async {
                    if let Some(deadline) = pending_stdin_close_at {
                        tokio::time::sleep_until(deadline).await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                }, if pending_stdin_close_at.is_some() => {
                    pending_stdin_close_at = None;
                    awaiting_prediction = false;
                    unconsumed_steers = 0;
                    if main_turn_finished && active_bg_tasks.is_empty() {
                        self.close_stdin().await;
                    }
                }
                _ = async {
                    if let Some(deadline) = watchdog_deadline {
                        tokio::time::sleep_until(deadline).await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                }, if watchdog_deadline.is_some() => {
                    if wake.recovering() { continue; }
                    let expired_kind = watchdog_target
                        .map(|(_, kind)| kind)
                        .unwrap_or(BgTaskKind::Subagent);
                    let outcome = resolve_post_turn_watchdog_outcome(
                        main_turn_succeeded,
                        expired_kind,
                        &active_bg_tasks,
                    );
                    tracing::warn!(
                        "Post-turn background task(s) ({:?}, fatal={}) exceeded deadline ({:?}); stopping orphaned tasks",
                        expired_kind,
                        outcome.is_fatal_error,
                        outcome.stopped_tool_use_ids
                    );
                    for tool_use_id in &outcome.stopped_tool_use_ids {
                        let synth_line = synthetic_task_notification_line(
                            tool_use_id,
                            "stopped",
                            "Background task stopped automatically after main turn completed.",
                        );
                        let _ = client.log_message(&synth_line).await;
                    }
                    let notice_line = if outcome.is_fatal_error {
                        serde_json::json!({
                            "type": "system",
                            "subtype": "hivekanban_watchdog_error",
                            "summary": outcome.notice_summary
                        })
                        .to_string()
                    } else {
                        bg_notice_status_line(outcome.notice_summary)
                    };
                    let _ = client.log_message(&notice_line).await;
                    if !interrupt_sent {
                        let _ = self.interrupt().await;
                    }
                    self.close_stdin().await;
                    if let Some(tx) = exit_signal_tx.take() {
                        let _ = tx.send(outcome.exit_result);
                    }
                    break;
                }
                line_result = reader.next_line() => {
                    match line_result {
                        Ok(None) => break, // EOF
                        Ok(Some(buffer)) => {
                            let line = buffer.trim();
                            if line.is_empty() {
                                continue;
                            }
                            client.log_message(line).await?;

                            if let Ok(val) = serde_json::from_str::<serde_json::Value>(line) {
                                let msg_type = val.get("type").and_then(|v| v.as_str());
                                let subtype = val.get("subtype").and_then(|v| v.as_str());
                                let is_top_level_turn_wakeup = main_turn_finished
                                    && match (msg_type, subtype) {
                                        (Some("system"), Some("init")) => true,
                                        (Some("system"), Some("status")) => {
                                            val.get("status").and_then(|v| v.as_str())
                                                == Some("requesting")
                                        }
                                        (Some("assistant"), _) => {
                                            val.get("parent_tool_use_id")
                                                .is_none_or(|v| v.is_null())
                                        }
                                        _ => false,
                                    };
                                if awaiting_prediction && msg_type == Some("prompt_suggestion")
                                    && val.get("parent_tool_use_id").is_none_or(|v| v.is_null())
                                {
                                    awaiting_prediction = false;
                                    if main_turn_finished && active_bg_tasks.is_empty() {
                                        pending_stdin_close_at = None;
                                        self.close_stdin().await;
                                    }
                                }
                                if is_top_level_turn_wakeup {
                                    awaiting_prediction = false;
                                    main_turn_finished = false;
                                    main_turn_succeeded = false;
                                    post_turn_started_at = None;
                                    pending_stdin_close_at = None;
                                }
                                if msg_type == Some("assistant")
                                    || (msg_type == Some("queue-operation")
                                        && val.get("operation").and_then(|v| v.as_str())
                                            == Some("dequeue"))
                                {
                                    unconsumed_steers = 0;
                                    if msg_type == Some("queue-operation") {
                                        awaiting_prediction = false;
                                        main_turn_finished = false;
                                        post_turn_started_at = None;
                                        pending_stdin_close_at = None;
                                    }
                                }

                                let mut bg_tasks_removed = false;
                                match msg_type {
                                    Some("system") => match subtype {
                                        Some("task_started") => {
                                            let task_id = val
                                                .get("task_id")
                                                .and_then(|v| v.as_str())
                                                .filter(|s| !s.is_empty())
                                                .map(str::to_string);
                                            if let Some(id) = val
                                                .get("tool_use_id")
                                                .and_then(|v| v.as_str())
                                                .filter(|s| !s.is_empty())
                                            {
                                                // Preserve `BgTaskKind::Bash` if already recorded from the assistant tool_use.
                                                match active_bg_tasks.get_mut(id) {
                                                    Some(existing) => {
                                                        if existing.task_id.is_none() {
                                                            existing.task_id = task_id;
                                                        }
                                                    }
                                                    None => {
                                                        active_bg_tasks.insert(
                                                            id.to_string(),
                                                            BgTaskInfo {
                                                                kind: BgTaskKind::Subagent,
                                                                timeout: POST_TURN_BG_MAX_TIMEOUT,
                                                                task_id,
                                                            },
                                                        );
                                                    }
                                                }
                                                last_step_progress_at = Instant::now();
                                            }
                                        }
                                        Some("task_progress") => {
                                            last_step_progress_at = Instant::now();
                                        }
                                        Some("task_notification") => {
                                            let tool_use_id =
                                                val.get("tool_use_id").and_then(|v| v.as_str());
                                            let task_id =
                                                val.get("task_id").and_then(|v| v.as_str());
                                            if remove_bg_task_by_id_or_task_id(
                                                &mut active_bg_tasks,
                                                tool_use_id,
                                                task_id,
                                            ) {
                                                last_step_progress_at = Instant::now();
                                                bg_tasks_removed = true;
                                            }
                                        }
                                        Some("task_updated") => {
                                            let pruned = prune_bg_tasks_on_task_updated(
                                                &mut active_bg_tasks,
                                                &val,
                                            );
                                            if !pruned.is_empty() {
                                                last_step_progress_at = Instant::now();
                                                bg_tasks_removed = true;
                                                for (tool_use_id, status) in pruned {
                                                    let synth_line =
                                                        synthetic_task_notification_line(
                                                            &tool_use_id,
                                                            &status,
                                                            "Background task ended.",
                                                        );
                                                    let _ = client.log_message(&synth_line).await;
                                                }
                                            }
                                        }
                                        Some("background_tasks_changed") => {
                                            let vanished = prune_bg_tasks_on_list_changed(
                                                &mut active_bg_tasks,
                                                &val,
                                            );
                                            if !vanished.is_empty() {
                                                last_step_progress_at = Instant::now();
                                                bg_tasks_removed = true;
                                                for tool_use_id in vanished {
                                                    let synth_line =
                                                        synthetic_task_notification_line(
                                                            &tool_use_id,
                                                            "stopped",
                                                            "Background task ended without notification.",
                                                        );
                                                    let _ = client.log_message(&synth_line).await;
                                                }
                                            }
                                        }
                                        _ => {}
                                    },
                                    Some("assistant") => {
                                        if let Some(items) = val
                                            .pointer("/message/content")
                                            .and_then(|v| v.as_array())
                                        {
                                            for item in items {
                                                if item.get("type").and_then(|v| v.as_str())
                                                    == Some("tool_use")
                                                    && item
                                                        .pointer("/input/run_in_background")
                                                        .and_then(|v| v.as_bool())
                                                        == Some(true)
                                                    && let Some(id) =
                                                        item.get("id").and_then(|v| v.as_str())
                                                {
                                                    let info = BgTaskInfo::from_tool_use(item);
                                                    active_bg_tasks.insert(id.to_string(), info);
                                                }
                                            }
                                        }
                                        last_step_progress_at = Instant::now();
                                    }
                                    Some("user") => {
                                        last_step_progress_at = Instant::now();
                                    }
                                    // Intentionally ignore `tool_progress` heartbeats when updating
                                    // `last_step_progress_at` so a hung child command (e.g. `find /`)
                                    // cannot keep the watchdog alive indefinitely.
                                    _ => {}
                                }

                                if bg_tasks_removed && main_turn_finished {
                                    if active_bg_tasks.is_empty() {
                                        pending_stdin_close_at =
                                            Some(Instant::now() + POST_TURN_STDIN_CLOSE_GRACE);
                                    } else {
                                        pending_stdin_close_at = None;
                                        let _ = client
                                            .log_message(&bg_wait_status_line(&active_bg_tasks))
                                            .await;
                                    }
                                }
                            }

                            // Parse and handle control messages
                            match serde_json::from_str::<CLIMessage>(line) {
                                Ok(CLIMessage::ControlRequest {
                                    request_id,
                                    request,
                                }) => {
                                    self.handle_control_request(&client, request_id, request)
                                        .await;
                                }
                                Ok(CLIMessage::Result(ref res)) => {
                                    main_turn_finished = true;
                                    main_turn_succeeded = result_message_succeeded(res);
                                    if post_turn_started_at.is_none() {
                                        post_turn_started_at = Some(Instant::now());
                                    }
                                    if active_bg_tasks.is_empty() {
                                        awaiting_prediction = false;
                                        if let Some(grace) = prediction_grace(self.request_prediction, main_turn_succeeded, unconsumed_steers) {
                                            awaiting_prediction = unconsumed_steers == 0;
                                            pending_stdin_close_at = Some(Instant::now() + grace);
                                        } else {
                                            pending_stdin_close_at = None;
                                            self.close_stdin().await;
                                        }
                                    } else {
                                        let _ = client
                                            .log_message(&bg_wait_status_line(&active_bg_tasks))
                                            .await;
                                    }
                                }
                                _ => {}
                            }
                        }
                        Err(e) => {
                            tracing::error!("Error reading stdout: {}", e);
                            break;
                        }
                    }
                }
            }
        }

        // If the child closed stdout naturally (not via watchdog), give the OS exit watcher
        // time to observe the real process exit code before dropping exit_signal_tx.
        if let Some(tx) = exit_signal_tx.take() {
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(600)).await;
                drop(tx);
            });
        }
        Ok(())
    }

    async fn handle_control_request(
        &self,
        client: &Arc<ClaudeAgentClient>,
        request_id: String,
        request: ControlRequestType,
    ) {
        match request {
            ControlRequestType::CanUseTool {
                tool_name,
                input,
                permission_suggestions,
                blocked_paths: _,
                tool_use_id,
            } => {
                match client
                    .on_can_use_tool(tool_name, input, permission_suggestions, tool_use_id)
                    .await
                {
                    Ok(result) => {
                        if let Err(e) = self
                            .send_hook_response(request_id, serde_json::to_value(result).unwrap())
                            .await
                        {
                            tracing::error!("Failed to send permission result: {e}");
                        }
                    }
                    Err(ExecutorError::ExecutorApprovalError(ExecutorApprovalError::Cancelled)) => {
                    }
                    Err(e) => {
                        tracing::error!("Error in on_can_use_tool: {e}");
                        if let Err(e2) = self.send_error(request_id, e.to_string()).await {
                            tracing::error!("Failed to send error response: {e2}");
                        }
                    }
                }
            }
            ControlRequestType::HookCallback {
                callback_id,
                input,
                tool_use_id,
            } => {
                match client
                    .on_hook_callback(callback_id, input, tool_use_id)
                    .await
                {
                    Ok(hook_output) => {
                        if let Err(e) = self.send_hook_response(request_id, hook_output).await {
                            tracing::error!("Failed to send hook callback result: {e}");
                        }
                    }
                    Err(e) => {
                        tracing::error!("Error in on_hook_callback: {e}");
                        if let Err(e2) = self.send_error(request_id, e.to_string()).await {
                            tracing::error!("Failed to send error response: {e2}");
                        }
                    }
                }
            }
        }
    }

    pub async fn send_hook_response(
        &self,
        request_id: String,
        hook_output: serde_json::Value,
    ) -> Result<(), ExecutorError> {
        self.send_json(&ControlResponseMessage::new(ControlResponseType::Success {
            request_id,
            response: Some(hook_output),
        }))
        .await
    }

    /// Send error response to CLI
    async fn send_error(&self, request_id: String, error: String) -> Result<(), ExecutorError> {
        self.send_json(&ControlResponseMessage::new(ControlResponseType::Error {
            request_id,
            error: Some(error),
        }))
        .await
    }

    async fn send_json<T: serde::Serialize>(&self, message: &T) -> Result<(), ExecutorError> {
        let json = serde_json::to_string(message)?;
        let mut guard = self.stdin.lock().await;
        let Some(stdin) = guard.as_mut() else {
            return Ok(());
        };
        stdin.write_all(json.as_bytes()).await?;
        stdin.write_all(b"\n").await?;
        stdin.flush().await?;
        Ok(())
    }

    /// Sends a user message while checking that stdin has not already been closed.
    pub async fn send_user_message_checked(
        &self,
        content: crate::agent_input::AgentInput,
    ) -> Result<(), SteerError> {
        let message = Message::new_user(content);
        let json =
            serde_json::to_string(&message).map_err(|e| SteerError::Protocol(e.to_string()))?;
        let mut guard = self.stdin.lock().await;
        let Some(stdin) = guard.as_mut() else {
            return Err(SteerError::TurnAlreadyFinishing);
        };
        stdin
            .write_all(json.as_bytes())
            .await
            .map_err(|_| SteerError::TurnAlreadyFinishing)?;
        stdin
            .write_all(b"\n")
            .await
            .map_err(|_| SteerError::TurnAlreadyFinishing)?;
        stdin
            .flush()
            .await
            .map_err(|_| SteerError::TurnAlreadyFinishing)?;
        Ok(())
    }

    pub async fn initialize(&self, hooks: Option<serde_json::Value>) -> Result<(), ExecutorError> {
        self.send_json(&SDKControlRequest::new(SDKControlRequestType::Initialize {
            hooks,
        }))
        .await
    }
    pub async fn interrupt(&self) -> Result<(), ExecutorError> {
        self.send_json(&SDKControlRequest::new(SDKControlRequestType::Interrupt {}))
            .await
    }

    pub async fn set_permission_mode(&self, mode: PermissionMode) -> Result<(), ExecutorError> {
        self.send_json(&SDKControlRequest::new(
            SDKControlRequestType::SetPermissionMode { mode },
        ))
        .await
    }
}

#[cfg(test)]
mod tests {
    use std::{collections::HashMap, time::Duration};

    use tokio::time::Instant;

    use super::{
        BgTaskInfo, BgTaskKind, DAEMON_GRACE, ExecutorExitResult, POST_TURN_BG_BASH_MAX_TIMEOUT,
        POST_TURN_BG_BASH_MIN_TIMEOUT, POST_TURN_BG_STALL_TIMEOUT, bg_wait_status_line,
        compute_post_turn_watchdog_deadline, prune_bg_tasks_on_list_changed,
        prune_bg_tasks_on_task_updated, resolve_bg_bash_timeout,
        resolve_post_turn_watchdog_outcome, result_message_succeeded,
    };

    #[cfg(unix)]
    #[tokio::test]
    async fn prediction_window_accepts_steer_and_closes_early_on_next_prediction() {
        use crate::{
            agent_input::AgentInput, env::RepoContext, executors::codex::client::LogWriter,
        };
        use std::process::Stdio;
        use tokio::io::{AsyncBufReadExt, BufReader};

        let mut child = tokio::process::Command::new("sh")
            .args([
                "-c",
                r#"
                echo '{"type":"result","subtype":"success"}'
                read -r steer || exit 1
                echo '{"type":"assistant"}'
                echo '{"type":"result","subtype":"success"}'
                echo '{"type":"prompt_suggestion","suggestion":"Check coverage"}'
                if read -r extra; then exit 2; fi
            "#,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let (writer, reader) = tokio::io::duplex(4096);
        let cancel = super::CancellationToken::new();
        let client = super::ClaudeAgentClient::new(
            LogWriter::new(writer),
            None,
            false,
            false,
            None,
            RepoContext::default(),
            String::new(),
            cancel.clone(),
        );
        let (tx, rx) = tokio::sync::mpsc::channel(1);
        let _peer = super::ProtocolPeer::spawn(
            child.stdin.take().unwrap(),
            child.stdout.take().unwrap(),
            client,
            cancel,
            None,
            Some(rx),
            true,
        );
        let mut logs = BufReader::new(reader).lines();
        tokio::time::timeout(Duration::from_secs(2), async {
            assert!(logs.next_line().await.unwrap().unwrap().contains("result"));
            let (reply_tx, reply) = super::oneshot::channel();
            tx.send(super::SteerCommand {
                prompt: "continue".into(),
                input: AgentInput {
                    text: "continue".into(),
                    ..Default::default()
                },
                reply_tx,
            })
            .await
            .unwrap();
            reply.await.unwrap().unwrap();
            assert!(child.wait().await.unwrap().success());
            while let Some(line) = logs.next_line().await.unwrap() {
                if line.contains("Check coverage") {
                    return;
                }
            }
            panic!("missing native suggestion");
        })
        .await
        .unwrap();
    }

    #[test]
    fn prediction_wait_only_for_requested_successful_turns() {
        use super::prediction_grace;
        assert_eq!(
            prediction_grace(true, true, 0),
            Some(Duration::from_secs(3))
        );
        assert_eq!(prediction_grace(false, true, 0), None);
        assert_eq!(prediction_grace(true, false, 0), None);
        assert_eq!(
            prediction_grace(true, true, 1),
            Some(super::POST_TURN_STDIN_CLOSE_GRACE)
        );
    }

    #[test]
    fn daemon_is_cut_after_short_grace_and_finite_bash_keeps_long_timeout() {
        let t0 = Instant::now();
        let mut tasks = HashMap::new();
        let server = BgTaskInfo::from_tool_use(&serde_json::json!({
            "name":"Bash", "input": {
                "command":r#"API_PROXY_TARGET=http://127.0.0.1:18000 npm --prefix frontend run dev -- --host 127.0.0.1 --port 5180 --strictPort > "$HIVEKANBAN_ARTIFACTS_DIR/qa-bott-122-vite.log" 2>&1"#,
                "timeout":600000, "run_in_background":true
            }
        }));
        tasks.insert("daemon".into(), server);
        let (deadline, kind) = compute_post_turn_watchdog_deadline(&tasks, t0, t0).unwrap();
        assert_eq!(kind, BgTaskKind::Daemon("npm run dev"));
        assert!(bg_wait_status_line(&tasks).contains(" · npm run dev"));
        assert_eq!(deadline, t0 + DAEMON_GRACE);

        // A finite build running alongside keeps the session alive: the daemon's expiry
        // alone must not be treated as a clean cleanup when bash is still pending.
        tasks.insert(
            "build".to_string(),
            BgTaskInfo {
                kind: BgTaskKind::Bash,
                timeout: Duration::from_secs(600),
                task_id: None,
            },
        );
        assert_eq!(
            compute_post_turn_watchdog_deadline(&tasks, t0, t0),
            Some((t0 + Duration::from_secs(600), BgTaskKind::Bash))
        );
        assert!(!bg_wait_status_line(&tasks).contains("npm run dev"));
        tasks.get_mut("build").unwrap().kind = BgTaskKind::Subagent;
        assert_eq!(
            compute_post_turn_watchdog_deadline(&tasks, t0, t0),
            Some((t0 + POST_TURN_BG_STALL_TIMEOUT, BgTaskKind::Subagent))
        );

        // Daemon alone after a successful turn is a clean, non-fatal cleanup.
        tasks.remove("build");
        let outcome =
            resolve_post_turn_watchdog_outcome(true, BgTaskKind::Daemon("npm run dev"), &tasks);
        assert!(matches!(outcome.exit_result, ExecutorExitResult::Success));
        assert!(!outcome.is_fatal_error);
    }

    #[test]
    fn resolves_bg_bash_timeout_with_clamping() {
        assert_eq!(
            resolve_bg_bash_timeout(Some(&serde_json::json!({ "timeout": 240_000 }))),
            Duration::from_secs(240)
        );
        assert_eq!(
            resolve_bg_bash_timeout(Some(&serde_json::json!({ "timeout": 30_000 }))),
            POST_TURN_BG_BASH_MIN_TIMEOUT
        );
        assert_eq!(
            resolve_bg_bash_timeout(Some(&serde_json::json!({ "timeout": 1_200_000 }))),
            POST_TURN_BG_BASH_MAX_TIMEOUT
        );
    }

    #[test]
    fn splits_bash_and_subagent_post_turn_deadlines() {
        let t0 = Instant::now();
        let mut tasks = HashMap::new();
        tasks.insert(
            "bash_1".to_string(),
            BgTaskInfo {
                kind: BgTaskKind::Bash,
                timeout: Duration::from_secs(600),
                task_id: None,
            },
        );

        let (deadline, kind) = compute_post_turn_watchdog_deadline(&tasks, t0, t0).unwrap();
        assert_eq!(kind, BgTaskKind::Bash);
        assert_eq!(deadline, t0 + Duration::from_secs(600));

        // Adding a stalled subagent tightens the earliest deadline to 2m for the subagent.
        tasks.insert(
            "task_1".to_string(),
            BgTaskInfo {
                kind: BgTaskKind::Subagent,
                timeout: Duration::from_secs(300),
                task_id: None,
            },
        );
        let (sub_deadline, sub_kind) = compute_post_turn_watchdog_deadline(&tasks, t0, t0).unwrap();
        assert_eq!(sub_kind, BgTaskKind::Subagent);
        assert_eq!(sub_deadline, t0 + POST_TURN_BG_STALL_TIMEOUT);
    }

    #[test]
    fn prunes_terminal_task_updated_and_preserves_unstarted_tasks_on_list_change() {
        let mut tasks = HashMap::new();
        tasks.insert(
            "call_unstarted".to_string(),
            BgTaskInfo {
                kind: BgTaskKind::Subagent,
                timeout: Duration::from_secs(300),
                task_id: None,
            },
        );
        tasks.insert(
            "call_running".to_string(),
            BgTaskInfo {
                kind: BgTaskKind::Subagent,
                timeout: Duration::from_secs(300),
                task_id: Some("a262".to_string()),
            },
        );

        // Exact C0 race: background_tasks_changed arrives with tasks=[] before call_unstarted gets task_started,
        // while call_running (already started with task_id "a262") vanished from the active list.
        let vanished =
            prune_bg_tasks_on_list_changed(&mut tasks, &serde_json::json!({ "tasks": [] }));
        assert_eq!(vanished, vec!["call_running".to_string()]);
        assert!(tasks.contains_key("call_unstarted"));

        // Assign task_id and verify "completed" waits for task_notification, whereas "failed" prunes immediately.
        tasks.get_mut("call_unstarted").unwrap().task_id = Some("a999".to_string());
        let completed = prune_bg_tasks_on_task_updated(
            &mut tasks,
            &serde_json::json!({ "task_id": "a999", "patch": { "status": "completed" } }),
        );
        assert!(completed.is_empty());
        assert!(tasks.contains_key("call_unstarted"));

        let failed = prune_bg_tasks_on_task_updated(
            &mut tasks,
            &serde_json::json!({ "task_id": "a999", "patch": { "status": "failed" } }),
        );
        assert_eq!(
            failed,
            vec![("call_unstarted".to_string(), "failed".to_string())]
        );
        assert!(tasks.is_empty());
    }

    #[test]
    fn post_turn_watchdog_succeeds_for_orphan_subagent_after_successful_main_turn() {
        let mut tasks = HashMap::new();
        tasks.insert(
            "call_sub_2".to_string(),
            BgTaskInfo {
                kind: BgTaskKind::Subagent,
                timeout: Duration::from_secs(300),
                task_id: Some("a2627720608358a2e".to_string()),
            },
        );

        let ok_outcome = resolve_post_turn_watchdog_outcome(true, BgTaskKind::Subagent, &tasks);
        assert!(matches!(
            ok_outcome.exit_result,
            ExecutorExitResult::Success
        ));
        assert!(!ok_outcome.is_fatal_error);
        assert_eq!(
            ok_outcome.stopped_tool_use_ids,
            vec!["call_sub_2".to_string()]
        );

        // If main turn errored or a Bash task timed out, still report failure.
        let err_main_outcome =
            resolve_post_turn_watchdog_outcome(false, BgTaskKind::Subagent, &tasks);
        assert!(matches!(
            err_main_outcome.exit_result,
            ExecutorExitResult::Failure
        ));
        assert!(err_main_outcome.is_fatal_error);

        tasks.insert(
            "call_bash".to_string(),
            BgTaskInfo {
                kind: BgTaskKind::Bash,
                timeout: Duration::from_secs(600),
                task_id: None,
            },
        );
        let bash_outcome = resolve_post_turn_watchdog_outcome(true, BgTaskKind::Bash, &tasks);
        assert!(matches!(
            bash_outcome.exit_result,
            ExecutorExitResult::Failure
        ));
        assert!(bash_outcome.is_fatal_error);

        assert!(result_message_succeeded(
            &serde_json::json!({ "type": "result", "subtype": "success", "is_error": false })
        ));
        assert!(!result_message_succeeded(
            &serde_json::json!({ "type": "result", "subtype": "error_during_execution", "is_error": false })
        ));
    }
}
