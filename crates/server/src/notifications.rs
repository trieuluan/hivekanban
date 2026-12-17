//! One notification producer per backend. The socket mirrors currently valid
//! notices, so renderer reloads never create a second producer.
use crate::{
    DeploymentImpl, middleware::signed_ws::SignedWsUpgrade, routes::local_kanban::attention_in,
};
use axum::{
    extract::ws::Message,
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
};
use deployment::Deployment;
use futures_util::StreamExt;
use serde::Serialize;
use services::services::{
    config::{NotificationConfig, SoundFile, UiLanguage},
    events, notification, project_config,
};
use sqlx::SqlitePool;
use std::{
    collections::{BTreeMap, HashMap},
    sync::LazyLock,
    time::{Duration, Instant},
};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Decision,
    Plan,
    Git,
    Question,
    Failure,
    Review,
    Done,
    Accepted,
    Suggestion,
}

impl Kind {
    fn enabled(self, p: &NotificationConfig) -> bool {
        !p.quiet
            && match self {
                Self::Decision | Self::Plan | Self::Git | Self::Question => p.decisions,
                Self::Failure => p.failures,
                Self::Review => p.reviews,
                Self::Done => p.completions,
                Self::Accepted => p.accepted,
                Self::Suggestion => p.suggestions,
            }
    }
    fn label(self, vi: bool) -> &'static str {
        let (en, vn) = match self {
            Self::Decision => ("Decision needed", "Cần bạn quyết định"),
            Self::Git => ("Confirm Git action", "Chờ xác nhận Git"),
            Self::Question => ("Question for you", "Cần bạn trả lời"),
            Self::Plan => ("Plan ready for review", "Kế hoạch chờ duyệt"),
            Self::Failure => ("Execution failed", "Lượt chạy thất bại"),
            Self::Review => ("Ready for review", "Chờ nghiệm thu"),
            Self::Done => ("Completed", "Đã hoàn thành"),
            Self::Accepted => ("Accepted by Captain", "Captain đã nghiệm thu"),
            Self::Suggestion => ("Suggestion", "Đề xuất"),
        };
        if vi { vn } else { en }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
struct Notice {
    id: String,
    kind: Kind,
    title: String,
    body: String,
    project: Option<Uuid>,
    issue: Option<Uuid>,
    workspace: Option<Uuid>,
    session: Option<Uuid>,
}
type Snapshot = BTreeMap<String, Notice>;
static SETTINGS: tokio::sync::Notify = tokio::sync::Notify::const_new();
pub(crate) fn settings_changed() {
    SETTINGS.notify_one();
}

#[derive(Serialize)]
struct SoundCue {
    id: Uuid,
    file: &'static str,
    sound: SoundFile,
    // None means sound-only. Never play an extra sound for a visible banner.
    notice: Option<String>,
}

#[derive(Default)]
struct DesktopFrame {
    visible: Snapshot,
    cue: Option<SoundCue>,
}

impl DesktopFrame {
    fn encode(&self, initial: bool) -> serde_json::Result<String> {
        #[derive(Serialize)]
        struct Wire<'a> {
            notices: Vec<&'a Notice>,
            cue: Option<&'a SoundCue>,
        }
        serde_json::to_string(&Wire {
            notices: self.visible.values().collect(),
            cue: if initial { None } else { self.cue.as_ref() },
        })
    }
}

static LIVE: LazyLock<watch::Sender<DesktopFrame>> =
    LazyLock::new(|| watch::channel(DesktopFrame::default()).0);

fn secret() -> Option<String> {
    std::env::var("HIVEKANBAN_ELECTRON_SECRET")
        .ok()
        .filter(|v| !v.is_empty())
}

pub(crate) async fn stream(ws: SignedWsUpgrade, headers: HeaderMap) -> impl IntoResponse {
    let supplied = headers
        .get("x-hivekanban-electron-secret")
        .and_then(|s| s.to_str().ok());
    // A standalone debug server reused by electron:dev may have started
    // before Electron. Only allow that mode on a loopback-only listener.
    let allowed = match secret() {
        Some(s) => supplied == Some(s.as_str()),
        None => {
            cfg!(debug_assertions)
                && supplied.is_some_and(|s| s.len() >= 32)
                && std::env::var("HOST")
                    .unwrap_or_else(|_| "127.0.0.1".into())
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|a| a.is_loopback())
        }
    };
    if headers.contains_key("origin") || !allowed {
        return StatusCode::FORBIDDEN.into_response();
    }
    static HOST: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let Ok(lease) = HOST.try_lock() else {
        return StatusCode::CONFLICT.into_response();
    };
    ws.on_upgrade(|mut socket| async move {
        let _lease = lease;
        let mut rx = LIVE.subscribe();
        // Reconnect restores the current banners without replaying audio.
        let Ok(initial) = rx.borrow_and_update().encode(true) else {
            return;
        };
        if socket.send(Message::Text(initial.into())).await.is_err() {
            return;
        }
        loop {
            tokio::select! {
                result = rx.changed() => {
                    if result.is_err() { break }
                    let Ok(body) = rx.borrow_and_update().encode(false) else { break };
                    if socket.send(Message::Text(body.into())).await.is_err() { break }
                }
                incoming = socket.next() => match incoming {
                    Some(Ok(Message::Ping(p))) => {
                        if socket.send(Message::Pong(p)).await.is_err() { break }
                    }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    _ => {}
                }
            }
        }
    })
    .into_response()
}

fn uuid(v: &serde_json::Value) -> Option<Uuid> {
    v.as_str()?.parse().ok()
}
fn text(v: &serde_json::Value) -> &str {
    v.as_str().unwrap_or_default()
}

async fn board(pool: &SqlitePool, vi: bool) -> Result<Snapshot, sqlx::Error> {
    if let Err(err) =
        services::services::plan_first::promote_expired_captain_reviews(pool, None).await
    {
        tracing::warn!(error = %err, "Failed Captain plan review watchdog check in notification board");
    }
    let mut tx = pool.begin().await?;
    let cards = attention_in(&mut tx, None).await?;
    let mut out = Snapshot::new();
    for item in cards.as_object().into_iter().flat_map(|m| m.values()) {
        let c = &item["attention"];
        let Some(issue) = uuid(&c["id"]) else {
            continue;
        };
        let reason = text(&c["reason"]);
        let kind = match (text(&c["group"]), reason) {
            ("decision", "git") => continue, // exact Captain session below
            ("decision", "plan") => Kind::Plan,
            ("decision", "turn_failed") => Kind::Failure,
            ("decision", _) => Kind::Decision,
            ("review", _) => Kind::Review,
            ("suggestion", _) => Kind::Suggestion,
            _ => continue,
        };
        out.insert(
            issue.to_string(),
            Notice {
                id: format!("{issue}:{kind:?}"),
                kind,
                title: format!("{} · {}", text(&c["project_name"]), text(&c["simple_id"])),
                body: format!("{} — {}", kind.label(vi), text(&c["title"])),
                project: uuid(&c["project"]),
                issue: Some(issue),
                workspace: uuid(&c["workspace"]),
                session: None,
            },
        );
    }
    let git:Vec<(Uuid,Option<Uuid>,Uuid,Option<Uuid>,Option<Uuid>,String)>=sqlx::query_as("SELECT g.id,coalesce(g.project_id,w.captain_project_id),w.id,g.captain_session_id,g.issue_id,coalesce(p.name,w.name,'Captain')
        FROM pending_git_confirmations g JOIN workspaces w ON w.id=g.captain_workspace_id
        LEFT JOIN projects p ON p.id=coalesce(g.project_id,w.captain_project_id)
        WHERE g.status='pending' AND w.archived=0 ORDER BY g.created_at DESC,g.rowid DESC").fetch_all(&mut *tx).await?;
    for (id, project, workspace, session, issue, title) in git {
        out.insert(
            issue.unwrap_or(workspace).to_string(),
            Notice {
                id: id.to_string(),
                kind: Kind::Git,
                title,
                body: Kind::Git.label(vi).into(),
                project,
                issue,
                workspace: Some(workspace),
                session,
            },
        );
    }
    // Observe terminal transitions, not historical executions or Done edits.
    let done:Vec<(Uuid,Uuid,String,String,String,bool)>=sqlx::query_as("SELECT i.id,i.project_id,s.name,p.name,i.simple_id,
        EXISTS(SELECT 1 FROM captain_acceptances a WHERE a.issue=i.id AND a.accepted_at=unixepoch(i.completed_at))
        FROM issues i JOIN project_statuses s ON s.id=i.status_id JOIN projects p ON p.id=i.project_id
        WHERE s.is_terminal AND NOT s.hidden").fetch_all(&mut *tx).await?;
    for (issue, project, status, name, card, accepted) in done {
        if !project_config::is_done_status_name(&status) {
            continue;
        }
        let kind = if accepted { Kind::Accepted } else { Kind::Done };
        out.entry(issue.to_string()).or_insert_with(|| Notice {
            id: format!("done:{issue}"),
            kind,
            title: format!("{name} · {card}"),
            body: kind.label(vi).into(),
            project: Some(project),
            issue: Some(issue),
            workspace: None,
            session: None,
        });
    }
    tx.commit().await?;
    Ok(out)
}

#[derive(sqlx::FromRow)]
struct Execution {
    workspace: Uuid,
    session: Uuid,
    project: Option<Uuid>,
    issue: Option<Uuid>,
    title: String,
    watcher: Option<Uuid>,
    terminal: bool,
    captain: bool,
    status: String,
}
async fn execution(pool: &SqlitePool, id: Uuid) -> Result<Option<Execution>, sqlx::Error> {
    sqlx::query_as("SELECT w.id workspace,s.id session,coalesce(w.captain_project_id,i.project_id) project,i.id issue,
        (SELECT id FROM workspaces WHERE captain_project_id=i.project_id AND NOT archived AND kind='orchestrator' LIMIT 1) watcher,
        EXISTS(SELECT 1 FROM project_statuses WHERE id=i.status_id AND (is_terminal OR hidden))
        OR EXISTS(SELECT 1 FROM execution_holds WHERE issue=i.id) terminal,
        coalesce(i.simple_id,w.name,w.branch) title,coalesce(w.kind='orchestrator',0) captain,e.status
        FROM execution_processes e JOIN sessions s ON s.id=e.session_id JOIN workspaces w ON w.id=s.workspace_id
        LEFT JOIN issue_workspaces l ON l.workspace_id=w.id LEFT JOIN issues i ON i.id=l.issue_id
        WHERE e.id=? AND NOT e.dropped AND NOT w.archived
        AND (e.run_reason IN ('codingagent','cleanupscript') OR (e.run_reason='setupscript' AND e.status='failed'))
        AND NOT EXISTS(SELECT 1 FROM session_wakeups u WHERE u.session_id=s.id AND u.status='pending')
        AND NOT EXISTS(SELECT 1 FROM execution_processes x WHERE x.session_id=s.id AND x.run_reason IN ('codingagent','cleanupscript') AND NOT x.dropped AND x.rowid>e.rowid)")
        .bind(id).fetch_optional(pool).await
}

async fn snapshot(
    dep: &DeploymentImpl,
    finished: &mut Vec<Uuid>,
    vi: bool,
) -> Result<Snapshot, sqlx::Error> {
    let pool = &dep.db().pool;
    let mut out = board(pool, vi).await?;
    let mut keep = Vec::new();
    for &id in finished.iter() {
        let Some(e) = execution(pool, id).await? else {
            continue;
        };
        // Linked work is handled by the board after retry/review. A Captain
        // tick ending successfully is never a completion.
        if e.issue.is_some()
            && (e.status != "failed"
                || e.terminal
                || e.watcher.and_then(crate::captain_loop::active).is_some())
        {
            continue;
        }
        let kind = match e.status.as_str() {
            "completed" if !e.captain => Kind::Done,
            "failed" => Kind::Failure,
            _ => continue,
        };
        keep.push(id);
        out.entry(e.issue.unwrap_or(e.workspace).to_string())
            .or_insert_with(|| Notice {
                id: if kind == Kind::Failure {
                    format!("failure:{}", e.workspace)
                } else {
                    id.to_string()
                },
                kind,
                title: e.title,
                body: kind.label(vi).into(),
                project: e.project,
                issue: e.issue,
                workspace: Some(e.workspace),
                session: Some(e.session),
            });
    }
    *finished = keep;
    // Oldest request wins per target, consistent with the pending queue.
    for (approval_id, process, question) in dep.approvals().pending_targets() {
        let Some(e) = execution(pool, process).await? else {
            continue;
        };
        if e.status != "running" || e.terminal {
            continue;
        }
        let kind = if question {
            Kind::Question
        } else {
            Kind::Decision
        };
        out.insert(
            e.issue.unwrap_or(e.workspace).to_string(),
            Notice {
                id: approval_id,
                kind,
                title: e.title,
                body: kind.label(vi).into(),
                project: e.project,
                issue: e.issue,
                workspace: Some(e.workspace),
                session: Some(e.session),
            },
        );
    }
    Ok(out)
}

#[derive(Default)]
struct Delivery {
    previous: Option<Snapshot>,
    visible: Snapshot,
    last: HashMap<String, Instant>,
    sound_at: Option<Instant>,
    burst: Vec<Instant>,
}
impl Delivery {
    fn sound(
        &mut self,
        fresh: &[Notice],
        p: &NotificationConfig,
        now: Instant,
    ) -> Option<SoundCue> {
        let first = fresh.first()?;
        if !p.sound_enabled
            || p.quiet
            || self
                .sound_at
                .is_some_and(|t| now.duration_since(t) < Duration::from_secs(3))
        {
            return None;
        }
        self.sound_at = Some(now);
        Some(SoundCue {
            id: Uuid::new_v4(),
            file: p.sound_file.to_filename(),
            sound: p.sound_file.clone(),
            notice: p.push_enabled.then(|| first.id.clone()),
        })
    }

    fn reconcile(
        &mut self,
        current: Snapshot,
        p: &NotificationConfig,
        now: Instant,
    ) -> Vec<Notice> {
        self.last
            .retain(|_, t| now.duration_since(*t) < Duration::from_secs(60));
        self.visible.retain(|key, n| {
            p.push_enabled
                && n.kind.enabled(p)
                && current.get(key).is_some_and(|c| c.id == n.id)
                && self.last.contains_key(&n.id)
        });
        let mut fresh = vec![];
        if let Some(old) = &self.previous {
            for (key, n) in &current {
                if old.get(key).is_some_and(|o| o.id == n.id)
                    || !n.kind.enabled(p)
                    || self.last.contains_key(&n.id)
                {
                    continue;
                }
                self.last.insert(n.id.clone(), now);

                fresh.push(n.clone());
            }
        }
        // Reserve capacity for owner decisions even during bulk edits.
        self.burst
            .retain(|t| now.duration_since(*t) < Duration::from_secs(5));
        fresh.sort_by_key(|n| match n.kind {
            Kind::Done | Kind::Accepted | Kind::Suggestion => 2,
            Kind::Review => 1,
            _ => 0,
        });
        fresh.retain(|n| {
            let limit = if matches!(n.kind, Kind::Done | Kind::Accepted | Kind::Suggestion) {
                2
            } else {
                3
            };
            if self.burst.len() >= limit {
                return false;
            }
            self.burst.push(now);
            true
        });
        if p.push_enabled && !fresh.is_empty() {
            for (key, n) in &current {
                if fresh.contains(n) {
                    self.visible.insert(key.clone(), n.clone());
                }
            }
        }
        self.previous = Some(current);
        fresh
    }
}

pub fn spawn(dep: DeploymentImpl, shutdown: CancellationToken) {
    tokio::spawn(async move {
        let mut changes = events::attention_changes();
        let mut approvals = dep.approvals().patch_stream();
        let mut completed = notification::completions();
        let mut finished = vec![];
        let mut state = Delivery::default();
        loop {
            let (p, vi) = {
                let cfg = dep.config().read().await;
                (
                    cfg.notifications.clone(),
                    matches!(cfg.language, UiLanguage::Vi),
                )
            };
            match snapshot(&dep, &mut finished, vi).await {
                Ok(current) => {
                    let now = Instant::now();
                    let fresh = state.reconcile(current, &p, now);
                    let fallback = secret().is_none() && LIVE.receiver_count() == 0;
                    if fallback {
                        state.visible.clear();
                    }
                    let cue = state.sound(&fresh, &p, now);
                    if fallback && cue.is_some() {
                        notification::play_sound_notification(&p.sound_file).await;
                    }
                    LIVE.send_if_modified(|frame| {
                        let desktop_cue = cue.filter(|_| !fallback);
                        if frame.visible == state.visible && desktop_cue.is_none() {
                            return false;
                        }
                        frame.visible.clone_from(&state.visible);
                        frame.cue = desktop_cue;
                        true
                    });
                    if p.push_enabled && fallback {
                        for n in &fresh {
                            notification::fallback(&n.title, &n.body).await;
                        }
                    }
                }
                Err(e) => tracing::warn!(%e,"Notification reconciliation failed"),
            }
            tokio::select! {
                _=shutdown.cancelled()=>break,
                _=changes.changed()=>{},
                _=SETTINGS.notified()=>{},
                _=approvals.next()=>{},
                r=completed.recv()=>if let Ok(id)=r{finished.push(id)},
                _=tokio::time::sleep(Duration::from_secs(15))=>{},
            }
            tokio::time::sleep(Duration::from_millis(450)).await;
            changes.borrow_and_update();
            while let Ok(id) = completed.try_recv() {
                finished.push(id)
            }
            if finished.len() > 32 {
                finished.drain(..finished.len() - 32);
            }
        }
    });
}

#[cfg(test)]
pub(crate) async fn verify_review_snapshot(pool: &SqlitePool, review: Uuid, plan: Uuid) {
    let notices = board(pool, true).await.unwrap();
    assert_eq!(notices[&review.to_string()].kind, Kind::Done);
    let target = &notices[&plan.to_string()];
    assert_eq!(target.kind, Kind::Plan);
    assert!(target.workspace.is_some());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn board_matches_attention_and_routes_git_to_captain() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        let issue = Uuid::new_v4();
        let captain = Uuid::new_v4();
        for sql in [
            "INSERT INTO projects(id,name,key) VALUES(?1,'Test','TST')",
            "INSERT INTO project_statuses(id,project_id,name,color,is_terminal) VALUES(?1,?1,'In Review','#888888',0),(?2,?1,'Done','#aaaaaa',1)",
            "INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title) VALUES(?1,?1,1,'TST-1',?1,'Task')",
            "INSERT INTO workspaces(id,branch,kind,captain_project_id) VALUES(?2,'watch','orchestrator',?1)",
            "INSERT INTO workspaces(id,branch) VALUES(?1,'crew')",
            "INSERT INTO issue_workspaces(id,issue_id,workspace_id) VALUES(?1,?1,?1)",
            "INSERT INTO sessions(id,workspace_id) VALUES(?1,?1),(?2,?2)",
            "INSERT INTO execution_processes(id,session_id,status,run_reason) VALUES(?1,?1,'running','codingagent')",
        ] {
            sqlx::query(sql)
                .bind(issue)
                .bind(captain)
                .execute(&pool)
                .await
                .unwrap();
        }
        assert!(board(&pool, true).await.unwrap().is_empty());
        let e = execution(&pool, issue).await.unwrap().unwrap();
        assert_eq!(e.watcher, Some(captain));
        sqlx::query("UPDATE execution_processes SET status='completed'")
            .execute(&pool)
            .await
            .unwrap();
        let key = issue.to_string();
        assert_eq!(board(&pool, true).await.unwrap()[&key].kind, Kind::Review);
        // Two-stage Plan-First: while an active project Captain is running,
        // `captain_review` is silent to Owner desktop notifications (even in In-Review).
        sqlx::query("INSERT INTO captain_loop_intent(workspace,project,generation,executor,body) VALUES(?1,?2,randomblob(16),'test','watch')")
            .bind(captain)
            .bind(issue)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE issues SET extension_metadata=json_object('plan_workflow',json_object('enabled',1,'status','captain_review','captain_review_started_at',strftime('%Y-%m-%dT%H:%M:%SZ','now')))").execute(&pool).await.unwrap();
        assert!(board(&pool, true).await.unwrap().is_empty());
        // If Captain turns off while in `captain_review`, watchdog promotes to
        // `awaiting_approval` and surfaces a single `Kind::Plan` notice.
        sqlx::query("DELETE FROM captain_loop_intent")
            .execute(&pool)
            .await
            .unwrap();
        let watchdog_plan = board(&pool, true).await.unwrap();
        assert_eq!(
            (watchdog_plan[&key].kind, watchdog_plan[&key].workspace),
            (Kind::Plan, Some(issue))
        );
        // Watchdog expiry or Captain endorsement promotes to `awaiting_approval`
        // and surfaces a single `Kind::Plan` notice.
        sqlx::query("UPDATE issues SET extension_metadata=json_object('plan_workflow',json_object('enabled',1,'status','awaiting_approval'))").execute(&pool).await.unwrap();
        let plan = board(&pool, true).await.unwrap();
        assert_eq!(
            (plan[&key].kind, plan[&key].workspace),
            (Kind::Plan, Some(issue))
        );
        sqlx::query("INSERT INTO pending_git_confirmations(id,project_id,captain_workspace_id,captain_session_id,issue_id,action_kind,request_payload_json,summary_json) VALUES(?1,?1,?2,?2,?1,'push_issue','{}','{}')").bind(issue).bind(captain).execute(&pool).await.unwrap();
        let git = board(&pool, false).await.unwrap();
        assert_eq!(git.len(), 1);
        assert_eq!(
            (git[&key].kind, git[&key].session),
            (Kind::Git, Some(captain))
        );
        sqlx::query("DELETE FROM pending_git_confirmations")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE issues SET status_id=?,completed_at=datetime('now')")
            .bind(captain)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(board(&pool, true).await.unwrap()[&key].kind, Kind::Done);
        sqlx::query("INSERT INTO captain_acceptances VALUES(?1,?1,?1,?1,?1,'ok',(SELECT unixepoch(completed_at) FROM issues))").bind(issue).execute(&pool).await.unwrap();
        assert_eq!(board(&pool, true).await.unwrap()[&key].kind, Kind::Accepted);
    }

    fn notices(kinds: &[Kind]) -> Snapshot {
        kinds
            .iter()
            .enumerate()
            .map(|(i, &kind)| {
                (
                    i.to_string(),
                    Notice {
                        id: format!("{i}-{kind:?}"),
                        kind,
                        title: String::new(),
                        body: String::new(),
                        project: None,
                        issue: None,
                        workspace: Some(Uuid::nil()),
                        session: None,
                    },
                )
            })
            .collect()
    }
    #[test]
    fn audio_is_a_single_live_event_even_when_banners_are_disabled() {
        let mut d = Delivery::default();
        let mut p = NotificationConfig {
            sound_file: SoundFile::AbstractSound4,
            ..Default::default()
        };
        let t = Instant::now();
        d.reconcile(Snapshot::new(), &p, t);
        let batch = d.reconcile(notices(&[Kind::Done, Kind::Question]), &p, t);
        let cue = d.sound(&batch, &p, t).unwrap();
        assert_eq!(cue.notice.as_ref(), Some(&batch[0].id));
        assert_eq!(batch[0].kind, Kind::Question);
        let frame = DesktopFrame {
            visible: d.visible.clone(),
            cue: Some(cue),
        };
        let wire = |initial| {
            serde_json::from_str::<serde_json::Value>(&frame.encode(initial).unwrap()).unwrap()
        };
        assert!(wire(true)["cue"].is_null());
        assert_eq!(wire(false)["cue"]["file"], "abstract-sound4.wav");
        assert_eq!(wire(false)["cue"]["sound"], "ABSTRACT_SOUND4");
        assert!(d.sound(&batch, &p, t + Duration::from_secs(2)).is_none());
        let later = t + Duration::from_secs(6);
        p.sound_enabled = false;
        assert!(d.sound(&batch, &p, later).is_none());
        p.sound_enabled = true;
        p.quiet = true;
        assert!(d.sound(&batch, &p, later).is_none());
        p.quiet = false;
        p.push_enabled = false;
        let next = d.reconcile(notices(&[Kind::Plan]), &p, later);
        assert!(d.visible.is_empty());
        assert!(d.sound(&next, &p, later).unwrap().notice.is_none());
    }

    #[test]
    fn baseline_quiet_resolution_and_reconnect_are_silent() {
        let mut d = Delivery::default();
        let mut p = NotificationConfig::default();
        let t = Instant::now();
        assert!(d.reconcile(notices(&[Kind::Done]), &p, t).is_empty());
        let plan = notices(&[Kind::Plan]);
        assert_eq!(d.reconcile(plan.clone(), &p, t).len(), 1);
        assert!(d.reconcile(plan.clone(), &p, t).is_empty());
        assert_eq!(d.visible.len(), 1);
        d.reconcile(Snapshot::new(), &p, t);
        assert!(d.visible.is_empty());
        assert!(d.reconcile(plan, &p, t).is_empty());
        p.quiet = true;
        assert!(d.reconcile(notices(&[Kind::Git]), &p, t).is_empty());
        p.quiet = false;
        assert!(d.reconcile(notices(&[Kind::Git]), &p, t).is_empty());
        assert!(
            d.reconcile(notices(&[Kind::Accepted, Kind::Suggestion]), &p, t)
                .is_empty()
        );
    }
    #[test]
    fn bulk_edits_leave_room_for_decisions_and_expire() {
        let mut d = Delivery::default();
        let p = NotificationConfig::default();
        let t = Instant::now();
        d.reconcile(Snapshot::new(), &p, t);
        assert_eq!(d.reconcile(notices(&[Kind::Done; 10]), &p, t).len(), 2);
        let decision = notices(&[Kind::Question]);
        assert_eq!(d.reconcile(decision.clone(), &p, t).len(), 1);
        assert!(
            d.reconcile(decision, &p, t + Duration::from_secs(61))
                .is_empty()
        );
        assert!(d.visible.is_empty());
    }
}
