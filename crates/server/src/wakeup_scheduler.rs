use std::{str::FromStr, sync::OnceLock, time::Duration};

use chrono::{DateTime, Utc};
use db::models::{
    execution_process::{
        ExecutionProcess, ExecutionProcessError, ExecutionProcessRunReason, ExecutionProcessStatus,
    },
    session::Session,
    session_wakeup::{
        MAX_CHAINED_WAKEUPS, SCHEDULED_WAKEUP_MARKER, SessionWakeup, SessionWakeupError,
    },
    workspace::{Workspace, WorkspaceKind},
};
use deployment::Deployment;
use executors::{actions::ExecutorActionType, executors::BaseCodingAgent, profile::ExecutorConfig};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::{DeploymentImpl, error::ApiError, routes::sessions::run_follow_up};

const POLL_INTERVAL: Duration = Duration::from_secs(5);
const POST_COMPLETION_DEBOUNCE_SECS: i64 = 5;
const LATE_NOTICE_THRESHOLD_SECS: i64 = 30;

static WAKEUP_NOTIFY: OnceLock<Notify> = OnceLock::new();

fn scheduler_notify() -> &'static Notify {
    WAKEUP_NOTIFY.get_or_init(Notify::new)
}

/// Wakes the background scheduler immediately after a wake-up is scheduled,
/// modified, or requested to fire early.
pub fn notify() {
    scheduler_notify().notify_one();
}

/// Spawns the backend session wake-up scheduler loop.
pub fn spawn(deployment: DeploymentImpl, shutdown: CancellationToken) {
    tokio::spawn(async move {
        if let Err(e) = SessionWakeup::recover_interrupted_firing(&deployment.db().pool).await {
            tracing::warn!("Failed to recover interrupted firing wakeups: {e}");
        }

        loop {
            if let Err(e) = process_due_wakeups(&deployment).await {
                tracing::warn!("Wakeup scheduler tick error: {e}");
            }

            tokio::select! {
                _ = shutdown.cancelled() => {
                    tracing::debug!("Session wakeup scheduler shutting down");
                    break;
                }
                _ = scheduler_notify().notified() => {}
                _ = tokio::time::sleep(POLL_INTERVAL) => {}
            }
        }
    });
}

pub fn format_wakeup_prompt(wakeup: &SessionWakeup, now: DateTime<Utc>) -> String {
    let delay_over = (now - wakeup.wake_at).num_seconds();
    let late_suffix = if delay_over > LATE_NOTICE_THRESHOLD_SECS {
        format!(" (delayed by {delay_over}s)")
    } else {
        String::new()
    };
    format!(
        "{SCHEDULED_WAKEUP_MARKER}\n[Scheduled Wake-up · {}/{} · {}]{late_suffix}\nReason: {}",
        wakeup.chained_hop,
        MAX_CHAINED_WAKEUPS,
        wakeup.wake_at.to_rfc3339(),
        wakeup.reason
    )
}

pub(crate) async fn resolve_session_executor_config(
    pool: &sqlx::SqlitePool,
    session: &Session,
    workspace: &Workspace,
) -> Result<ExecutorConfig, sqlx::Error> {
    let processes = ExecutionProcess::find_by_session_id(pool, session.id, false).await?;
    let latest_coding = processes
        .into_iter()
        .rev()
        .find(|ep| ep.run_reason == ExecutionProcessRunReason::CodingAgent);

    let mut config = if let Some(ep) = latest_coding
        && let Ok(action) = ep.executor_action()
    {
        match &action.typ {
            ExecutorActionType::CodingAgentInitialRequest(req) => Some(req.executor_config.clone()),
            ExecutorActionType::CodingAgentFollowUpRequest(req) => {
                Some(req.executor_config.clone())
            }
            ExecutorActionType::ReviewRequest(req) => Some(req.executor_config.clone()),
            _ => None,
        }
    } else {
        None
    }
    .unwrap_or_else(|| {
        let executor = session
            .executor
            .as_deref()
            .and_then(|s| BaseCodingAgent::from_str(s).ok())
            .unwrap_or(BaseCodingAgent::ClaudeCode);
        ExecutorConfig::new(executor)
    });

    if workspace.kind == Some(WorkspaceKind::Orchestrator) {
        let is_claude = matches!(
            config.executor,
            BaseCodingAgent::ClaudeCode | BaseCodingAgent::ClaudeCodeHeaded
        );
        if is_claude && config.agent_id.is_none() {
            config.agent_id = Some(services::services::captain::AGENT_ID.to_string());
        }
    }

    Ok(config)
}

async fn is_session_busy_or_debouncing(
    pool: &sqlx::SqlitePool,
    session_id: Uuid,
    now: DateTime<Utc>,
) -> Result<bool, sqlx::Error> {
    let processes = ExecutionProcess::find_by_session_id(pool, session_id, false).await?;
    let Some(latest) = processes
        .into_iter()
        .rev()
        .find(|ep| ep.run_reason == ExecutionProcessRunReason::CodingAgent)
    else {
        return Ok(false);
    };

    if latest.status == ExecutionProcessStatus::Running {
        return Ok(true);
    }

    let finished_at = latest.completed_at.unwrap_or(latest.started_at);
    Ok((now - finished_at).num_seconds() < POST_COMPLETION_DEBOUNCE_SECS)
}

async fn try_fire_wakeup(
    deployment: &DeploymentImpl,
    wakeup: &SessionWakeup,
    skip_debounce: bool,
) -> Result<(), ApiError> {
    let pool = &deployment.db().pool;
    let now = Utc::now();

    let Some(workspace) = Workspace::find_by_id(pool, wakeup.workspace_id).await? else {
        let _ = SessionWakeup::cancel_by_id(pool, wakeup.id).await;
        return Ok(());
    };
    if workspace.archived {
        let _ = SessionWakeup::cancel_by_id(pool, wakeup.id).await;
        return Ok(());
    }
    let Some(session) = Session::find_by_id(pool, wakeup.session_id).await? else {
        let _ = SessionWakeup::cancel_by_id(pool, wakeup.id).await;
        return Ok(());
    };

    if deployment
        .queued_message_service()
        .is_interrupt_steering(session.id)
        || deployment.queued_message_service().has_queued(session.id)
    {
        return Ok(());
    }

    if skip_debounce {
        if ExecutionProcess::has_running_coding_agent_for_session(pool, session.id).await? {
            return Ok(());
        }
    } else if is_session_busy_or_debouncing(pool, session.id, now).await? {
        return Ok(());
    }

    if !SessionWakeup::claim_for_firing(pool, wakeup.id).await? {
        return Ok(());
    }

    let executor_config = resolve_session_executor_config(pool, &session, &workspace).await?;
    let prompt = format_wakeup_prompt(wakeup, now);

    let session_id = session.id;
    let res = run_follow_up(
        deployment,
        session,
        workspace,
        prompt,
        executor_config,
        None,
        None,
        None,
    )
    .await;
    crate::captain_loop::clear_owner_chat_prompt(session_id);
    match res {
        Ok(_) => {
            SessionWakeup::mark_fired(pool, wakeup.id, Utc::now()).await?;
            tracing::info!(
                "Fired scheduled wakeup {} for session {} (hop {}/{})",
                wakeup.id,
                wakeup.session_id,
                wakeup.chained_hop,
                MAX_CHAINED_WAKEUPS
            );
        }
        Err(ApiError::ExecutionProcess(ExecutionProcessError::AlreadyRunningCodingAgent {
            ..
        })) => {
            SessionWakeup::requeue_pending(pool, wakeup.id).await?;
        }
        Err(err) => {
            let msg = err.to_string();
            tracing::warn!("Failed to fire scheduled wakeup {}: {}", wakeup.id, msg);
            SessionWakeup::mark_failed(pool, wakeup.id, &msg).await?;
        }
    }

    Ok(())
}

async fn process_due_wakeups(deployment: &DeploymentImpl) -> Result<(), ApiError> {
    let pool = &deployment.db().pool;
    let due = SessionWakeup::list_due_pending(pool, Utc::now()).await?;
    for wakeup in due {
        if let Err(err) = try_fire_wakeup(deployment, &wakeup, false).await {
            tracing::warn!("Error firing wakeup {}: {}", wakeup.id, err);
        }
    }
    Ok(())
}

/// Immediately sets a pending wake-up's target time to now and triggers it
/// synchronously when the session is idle (or lets the scheduler fire as soon as
/// an active turn finishes).
pub async fn fire_wakeup_now(
    deployment: &DeploymentImpl,
    wakeup_id: Uuid,
) -> Result<SessionWakeup, ApiError> {
    let pool = &deployment.db().pool;
    let now = Utc::now();
    let updated = SessionWakeup::set_wake_at_now(pool, wakeup_id, now).await?;
    try_fire_wakeup(deployment, &updated, true).await?;
    notify();

    SessionWakeup::find_by_id(pool, wakeup_id)
        .await?
        .ok_or_else(|| ApiError::SessionWakeup(SessionWakeupError::NotFound))
}

#[cfg(test)]
mod tests {
    use chrono::Duration;
    use db::models::session_wakeup::{
        MAX_CHAINED_WAKEUPS, SCHEDULED_WAKEUP_MARKER, SessionWakeup, SessionWakeupStatus,
    };
    use uuid::Uuid;

    use super::format_wakeup_prompt;

    #[test]
    fn wakeup_prompt_formats_marker_hop_and_late_notice() {
        let base = chrono::Utc::now();
        let wakeup = SessionWakeup {
            id: Uuid::new_v4(),
            workspace_id: Uuid::new_v4(),
            session_id: Uuid::new_v4(),
            scheduled_at: base - Duration::minutes(15),
            wake_at: base - Duration::seconds(45),
            delay_seconds: 855,
            reason: "Measure 07:30 candle cursor".to_string(),
            status: SessionWakeupStatus::Pending,
            chained_hop: 2,
            created_at: base,
            fired_at: None,
            cancelled_at: None,
            error: None,
        };

        let late = format_wakeup_prompt(&wakeup, base);
        assert!(late.starts_with(SCHEDULED_WAKEUP_MARKER));
        assert!(late.contains(&format!("2/{MAX_CHAINED_WAKEUPS}")));
        assert!(late.contains("(delayed by 45s)"));
        assert!(late.contains("Reason: Measure 07:30 candle cursor"));

        let on_time = format_wakeup_prompt(&wakeup, wakeup.wake_at + Duration::seconds(3));
        assert!(!on_time.contains("delayed by"));
    }
}
