use axum::{
    Json, Router,
    extract::{Path, Query, State},
    response::Json as ResponseJson,
    routing::{delete, get, post},
};
use chrono::{DateTime, Duration, Local, NaiveTime, TimeZone, Utc};
use db::models::{
    session::Session,
    session_wakeup::{
        MAX_WAKEUP_DELAY_SECS, MIN_WAKEUP_DELAY_SECS, ScheduleWakeupInput, SessionWakeup,
        SessionWakeupError,
    },
    workspace::{Workspace, WorkspaceError},
};
use deployment::Deployment;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use utils::response::ApiResponse;
use uuid::Uuid;

use crate::{DeploymentImpl, error::ApiError, wakeup_scheduler};

#[derive(Debug, Deserialize, Serialize, TS)]
pub struct ScheduleWakeupRequest {
    #[serde(default)]
    pub delay_seconds: Option<u64>,
    #[serde(default)]
    pub wake_at: Option<String>,
    pub reason: String,
    #[serde(default)]
    pub replace_existing: Option<bool>,
}

#[derive(Debug, Deserialize, Default)]
pub struct ListWakeupsQuery {
    #[serde(default)]
    pub include_history: bool,
}

#[derive(Debug, Serialize, Deserialize, TS)]
pub struct SessionWakeupsResponse {
    pub pending: Option<SessionWakeup>,
    pub history: Vec<SessionWakeup>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
pub struct CancelWakeupsResponse {
    pub cancelled_count: u64,
}

async fn report_progress(
    State(deployment): State<DeploymentImpl>,
    Path(workspace): Path<Uuid>,
    Json(report): Json<services::services::task_progress::Report>,
) -> Result<Json<ApiResponse<bool>>, ApiError> {
    if !services::services::task_progress::record(&deployment.db().pool, workspace, report).await? {
        return Err(ApiError::BadRequest(
            "Invalid progress or superseded Crew execution".into(),
        ));
    }
    Ok(Json(ApiResponse::success(true)))
}

pub fn router() -> Router<DeploymentImpl> {
    Router::new()
        .route(
            "/workspaces/{workspace_id}/task-progress",
            post(report_progress),
        )
        .route(
            "/sessions/{session_id}/wakeups",
            get(list_session_wakeups)
                .post(schedule_session_wakeup)
                .delete(cancel_session_wakeups),
        )
        .route(
            "/workspaces/{workspace_id}/wakeups",
            get(list_workspace_wakeups)
                .post(schedule_workspace_wakeup)
                .delete(cancel_workspace_wakeups),
        )
        .route("/wakeups/{wakeup_id}/fire-now", post(fire_wakeup_now))
        .route("/wakeups/{wakeup_id}", delete(cancel_wakeup_by_id))
}

fn parse_naive_hms(raw: &str) -> Option<NaiveTime> {
    NaiveTime::parse_from_str(raw, "%H:%M:%S")
        .or_else(|_| NaiveTime::parse_from_str(raw, "%H:%M"))
        .ok()
}

pub fn resolve_wakeup_timing(
    delay_seconds: Option<u64>,
    wake_at: Option<&str>,
    now: DateTime<Utc>,
) -> Result<(DateTime<Utc>, i64), String> {
    if let Some(secs) = delay_seconds {
        let secs_i64 =
            i64::try_from(secs).map_err(|_| "delay_seconds is too large.".to_string())?;
        if !(MIN_WAKEUP_DELAY_SECS..=MAX_WAKEUP_DELAY_SECS).contains(&secs_i64) {
            return Err(format!(
                "delay_seconds must be between {MIN_WAKEUP_DELAY_SECS} and {MAX_WAKEUP_DELAY_SECS}."
            ));
        }
        return Ok((now + Duration::seconds(secs_i64), secs_i64));
    }

    let raw = wake_at
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Either delay_seconds or wake_at must be provided.".to_string())?;

    let target = if let Ok(dt) = DateTime::parse_from_rfc3339(raw) {
        dt.with_timezone(&Utc)
    } else if let Some(utc_time_str) = raw
        .strip_suffix('Z')
        .or_else(|| raw.strip_suffix("UTC"))
        .or_else(|| raw.strip_suffix("utc"))
        .map(str::trim)
        && let Some(time) = parse_naive_hms(utc_time_str)
    {
        let today = now.date_naive();
        let candidate = today.and_time(time).and_utc();
        if candidate <= now {
            (today + Duration::days(1)).and_time(time).and_utc()
        } else {
            candidate
        }
    } else if let Some(time) = parse_naive_hms(raw) {
        let local_now = now.with_timezone(&Local);
        let today = local_now.date_naive();
        let candidate_local = Local
            .from_local_datetime(&today.and_time(time))
            .earliest()
            .ok_or_else(|| "Could not resolve local wake_at time.".to_string())?;
        let candidate_utc = candidate_local.with_timezone(&Utc);
        if candidate_utc <= now {
            let tomorrow = today + Duration::days(1);
            Local
                .from_local_datetime(&tomorrow.and_time(time))
                .earliest()
                .ok_or_else(|| "Could not resolve next-day local wake_at time.".to_string())?
                .with_timezone(&Utc)
        } else {
            candidate_utc
        }
    } else {
        return Err(format!(
            "Invalid wake_at '{raw}'. Use RFC3339 (e.g. '2026-12-08T07:32:00Z') or 'HH:MM[:SS]'."
        ));
    };

    let delay = (target - now).num_seconds();
    if !(MIN_WAKEUP_DELAY_SECS..=MAX_WAKEUP_DELAY_SECS).contains(&delay) {
        return Err(format!(
            "Target wake_at must be between {MIN_WAKEUP_DELAY_SECS}s and {MAX_WAKEUP_DELAY_SECS}s in the future (resolved {delay}s)."
        ));
    }

    Ok((target, delay))
}

async fn list_session_wakeups(
    State(deployment): State<DeploymentImpl>,
    Path(session_id): Path<Uuid>,
    Query(query): Query<ListWakeupsQuery>,
) -> Result<ResponseJson<ApiResponse<SessionWakeupsResponse>>, ApiError> {
    let pool = &deployment.db().pool;
    let _session = Session::find_by_id(pool, session_id)
        .await?
        .ok_or(ApiError::NotFound(format!(
            "Session {session_id} not found"
        )))?;
    let (pending, history) =
        SessionWakeup::list_for_session(pool, session_id, query.include_history).await?;
    Ok(ResponseJson(ApiResponse::success(SessionWakeupsResponse {
        pending,
        history,
    })))
}

async fn schedule_session_wakeup(
    State(deployment): State<DeploymentImpl>,
    Path(session_id): Path<Uuid>,
    Json(req): Json<ScheduleWakeupRequest>,
) -> Result<ResponseJson<ApiResponse<SessionWakeup>>, ApiError> {
    let pool = &deployment.db().pool;
    let session = Session::find_by_id(pool, session_id)
        .await?
        .ok_or(ApiError::NotFound(format!(
            "Session {session_id} not found"
        )))?;
    let workspace = Workspace::find_by_id(pool, session.workspace_id)
        .await?
        .ok_or(ApiError::Workspace(WorkspaceError::WorkspaceNotFound))?;
    if workspace.archived {
        return Err(ApiError::Conflict(
            "Cannot schedule wake-up for an archived workspace.".to_string(),
        ));
    }

    let now = Utc::now();
    let (wake_at, delay_seconds) =
        resolve_wakeup_timing(req.delay_seconds, req.wake_at.as_deref(), now)
            .map_err(|msg| ApiError::SessionWakeup(SessionWakeupError::Validation(msg)))?;

    let wakeup = SessionWakeup::schedule(
        pool,
        ScheduleWakeupInput {
            workspace_id: workspace.id,
            session_id: session.id,
            scheduled_at: now,
            wake_at,
            delay_seconds,
            reason: req.reason,
            replace_existing: req.replace_existing.unwrap_or(true),
        },
    )
    .await?;

    wakeup_scheduler::notify();
    Ok(ResponseJson(ApiResponse::success(wakeup)))
}

async fn cancel_session_wakeups(
    State(deployment): State<DeploymentImpl>,
    Path(session_id): Path<Uuid>,
) -> Result<ResponseJson<ApiResponse<CancelWakeupsResponse>>, ApiError> {
    let pool = &deployment.db().pool;
    let _session = Session::find_by_id(pool, session_id)
        .await?
        .ok_or(ApiError::NotFound(format!(
            "Session {session_id} not found"
        )))?;
    let cancelled_count = SessionWakeup::cancel_all_pending_for_session(pool, session_id).await?;
    Ok(ResponseJson(ApiResponse::success(CancelWakeupsResponse {
        cancelled_count,
    })))
}

async fn list_workspace_wakeups(
    State(deployment): State<DeploymentImpl>,
    Path(workspace_id): Path<Uuid>,
    Query(query): Query<ListWakeupsQuery>,
) -> Result<ResponseJson<ApiResponse<SessionWakeupsResponse>>, ApiError> {
    let pool = &deployment.db().pool;
    let _workspace = Workspace::find_by_id(pool, workspace_id)
        .await?
        .ok_or(ApiError::Workspace(WorkspaceError::WorkspaceNotFound))?;

    let Some(session) = Session::find_latest_by_workspace_id(pool, workspace_id).await? else {
        return Ok(ResponseJson(ApiResponse::success(SessionWakeupsResponse {
            pending: None,
            history: Vec::new(),
        })));
    };

    let (pending, history) =
        SessionWakeup::list_for_session(pool, session.id, query.include_history).await?;
    Ok(ResponseJson(ApiResponse::success(SessionWakeupsResponse {
        pending,
        history,
    })))
}

async fn schedule_workspace_wakeup(
    State(deployment): State<DeploymentImpl>,
    Path(workspace_id): Path<Uuid>,
    Json(req): Json<ScheduleWakeupRequest>,
) -> Result<ResponseJson<ApiResponse<SessionWakeup>>, ApiError> {
    let pool = &deployment.db().pool;
    let workspace = Workspace::find_by_id(pool, workspace_id)
        .await?
        .ok_or(ApiError::Workspace(WorkspaceError::WorkspaceNotFound))?;
    if workspace.archived {
        return Err(ApiError::Conflict(
            "Cannot schedule wake-up for an archived workspace.".to_string(),
        ));
    }

    let session = Session::find_latest_by_workspace_id(pool, workspace_id)
        .await?
        .ok_or_else(|| {
            ApiError::NotFound(format!("No session found for workspace {workspace_id}."))
        })?;

    let now = Utc::now();
    let (wake_at, delay_seconds) =
        resolve_wakeup_timing(req.delay_seconds, req.wake_at.as_deref(), now)
            .map_err(|msg| ApiError::SessionWakeup(SessionWakeupError::Validation(msg)))?;

    let wakeup = SessionWakeup::schedule(
        pool,
        ScheduleWakeupInput {
            workspace_id: workspace.id,
            session_id: session.id,
            scheduled_at: now,
            wake_at,
            delay_seconds,
            reason: req.reason,
            replace_existing: req.replace_existing.unwrap_or(true),
        },
    )
    .await?;

    wakeup_scheduler::notify();
    Ok(ResponseJson(ApiResponse::success(wakeup)))
}

async fn cancel_workspace_wakeups(
    State(deployment): State<DeploymentImpl>,
    Path(workspace_id): Path<Uuid>,
) -> Result<ResponseJson<ApiResponse<CancelWakeupsResponse>>, ApiError> {
    let pool = &deployment.db().pool;
    let _workspace = Workspace::find_by_id(pool, workspace_id)
        .await?
        .ok_or(ApiError::Workspace(WorkspaceError::WorkspaceNotFound))?;
    let cancelled_count =
        SessionWakeup::cancel_all_pending_for_workspace(pool, workspace_id).await?;
    Ok(ResponseJson(ApiResponse::success(CancelWakeupsResponse {
        cancelled_count,
    })))
}

async fn fire_wakeup_now(
    State(deployment): State<DeploymentImpl>,
    Path(wakeup_id): Path<Uuid>,
) -> Result<ResponseJson<ApiResponse<SessionWakeup>>, ApiError> {
    let wakeup = wakeup_scheduler::fire_wakeup_now(&deployment, wakeup_id).await?;
    Ok(ResponseJson(ApiResponse::success(wakeup)))
}

async fn cancel_wakeup_by_id(
    State(deployment): State<DeploymentImpl>,
    Path(wakeup_id): Path<Uuid>,
) -> Result<ResponseJson<ApiResponse<SessionWakeup>>, ApiError> {
    let pool = &deployment.db().pool;
    let cancelled = SessionWakeup::cancel_by_id(pool, wakeup_id).await?;
    Ok(ResponseJson(ApiResponse::success(cancelled)))
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::resolve_wakeup_timing;

    #[test]
    fn resolves_delay_seconds_and_rejects_out_of_bounds() {
        let now = chrono::Utc.with_ymd_and_hms(2026, 12, 8, 7, 15, 0).unwrap();
        let (target, delay) = resolve_wakeup_timing(Some(900), None, now).unwrap();
        assert_eq!(delay, 900);
        assert_eq!(target, now + chrono::Duration::seconds(900));

        assert!(resolve_wakeup_timing(Some(5), None, now).is_err());
        assert!(resolve_wakeup_timing(Some(90_000), None, now).is_err());
    }

    #[test]
    fn resolves_rfc3339_and_utc_clock_strings() {
        let now = chrono::Utc.with_ymd_and_hms(2026, 12, 8, 7, 15, 0).unwrap();

        let (target, delay) =
            resolve_wakeup_timing(None, Some("2026-12-08T07:32:00Z"), now).unwrap();
        assert_eq!(delay, 17 * 60);
        assert_eq!(
            target,
            chrono::Utc.with_ymd_and_hms(2026, 12, 8, 7, 32, 0).unwrap()
        );

        let (clock_target, clock_delay) =
            resolve_wakeup_timing(None, Some("07:32:00Z"), now).unwrap();
        assert_eq!(clock_delay, 17 * 60);
        assert_eq!(clock_target, target);

        // Next day rollover when HH:MMZ is earlier than now.
        let (next_day_target, next_day_delay) =
            resolve_wakeup_timing(None, Some("07:10Z"), now).unwrap();
        assert_eq!(next_day_delay, 24 * 3600 - 300);
        assert_eq!(
            next_day_target,
            chrono::Utc.with_ymd_and_hms(2026, 12, 9, 7, 10, 0).unwrap()
        );
    }
}
