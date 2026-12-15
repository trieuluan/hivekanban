//! The SQLite hook runs before commit and its readers can finish out of order.
//! Treat notifications as invalidations, never as authoritative process state.
use std::{collections::HashMap, io, time::Duration};

use db::models::execution_process::{ExecutionProcess, ExecutionProcessStatus};
use futures::{StreamExt, stream::BoxStream};
use json_patch::Patch;
use serde_json::json;
use sqlx::SqlitePool;
use tokio::sync::broadcast::{Receiver, error::RecvError};
use utils::log_msg::LogMsg;
use uuid::Uuid;

use crate::services::events::{
    EventService, execution_process_patch as patches, types::EventError,
};

#[derive(PartialEq, sqlx::FromRow)]
struct Stamp {
    id: Uuid,
    status: ExecutionProcessStatus,
    dropped: bool,
    updated_at: String,
    completed_at: Option<String>,
    exit_code: Option<i64>,
}

#[derive(Default)]
struct Snapshot(HashMap<Uuid, Stamp>);

enum Signal {
    Heartbeat,
    Change,
}

impl Snapshot {
    // Scan only metadata on idle checks. Load the prompt/action payload only for
    // changed rows, from the same committed snapshot, before yielding to the socket.
    async fn refresh(
        &mut self,
        pool: &SqlitePool,
        session: Uuid,
        all: bool,
        initial: bool,
    ) -> Result<Patch, EventError> {
        let mut tx = pool.begin().await?;
        let rows: Vec<Stamp> = sqlx::query_as(
            "SELECT id,status,dropped,updated_at,completed_at,exit_code
           FROM execution_processes WHERE session_id=? AND (? OR dropped=0)",
        )
        .bind(session)
        .bind(all)
        .fetch_all(&mut *tx)
        .await?;
        let mut next = HashMap::with_capacity(rows.len());
        let mut ops = Vec::new();
        if initial {
            let processes: Vec<ExecutionProcess> = sqlx::query_as(
                "SELECT * FROM execution_processes WHERE session_id=? AND (? OR dropped=0)",
            )
            .bind(session)
            .bind(all)
            .fetch_all(&mut *tx)
            .await?;
            let map: HashMap<_, _> = processes.into_iter().map(|p| (p.id, p)).collect();
            ops.push(serde_json::from_value(
                json!({"op":"replace","path":"/execution_processes","value":map}),
            )?);
        }
        for row in rows {
            if !initial && self.0.get(&row.id) != Some(&row) {
                let p: ExecutionProcess =
                    sqlx::query_as("SELECT * FROM execution_processes WHERE id=? AND session_id=?")
                        .bind(row.id)
                        .bind(session)
                        .fetch_one(&mut *tx)
                        .await?;
                ops.extend(
                    if self.0.contains_key(&row.id) {
                        patches::replace(&p)
                    } else {
                        patches::add(&p)
                    }
                    .0,
                );
            }
            next.insert(row.id, row);
        }
        tx.commit().await?;
        for id in self.0.keys().filter(|id| !next.contains_key(id)) {
            ops.extend(patches::remove(*id).0);
        }
        self.0 = next;
        Ok(Patch(ops))
    }

    async fn wait_for_change(&self, rx: &mut Receiver<LogMsg>, session: Uuid) -> Option<Signal> {
        let active = self
            .0
            .values()
            .any(|p| !p.dropped && p.status == ExecutionProcessStatus::Running);
        let delay = Duration::from_secs(if active { 5 } else { 25 });
        let deadline = tokio::time::Instant::now() + delay;
        loop {
            match tokio::time::timeout_at(deadline, rx.recv()).await {
                Err(_) => return Some(Signal::Heartbeat),
                Ok(Err(RecvError::Closed)) => return None,
                Ok(Err(RecvError::Lagged(_))) => return Some(Signal::Change),
                Ok(Ok(msg)) => {
                    if self.affected(msg, session) {
                        return Some(Signal::Change);
                    }
                }
            }
        }
    }

    fn affected(&self, msg: LogMsg, session: Uuid) -> bool {
        let LogMsg::JsonPatch(patch) = msg else {
            return false;
        };
        patch.0.iter().any(|op| {
            if !op.path().starts_with("/execution_processes/") {
                return false;
            }
            let value = match op {
                json_patch::PatchOperation::Add(op) => &op.value,
                json_patch::PatchOperation::Replace(op) => &op.value,
                _ => {
                    return op
                        .path()
                        .rsplit('/')
                        .next()
                        .and_then(|s| s.parse::<Uuid>().ok())
                        .is_some_and(|id| self.0.contains_key(&id));
                }
            };
            value["session_id"].as_str().and_then(|s| s.parse().ok()) == Some(session)
        })
    }
}

impl EventService {
    pub async fn stream_execution_processes_for_session_raw(
        &self,
        session: Uuid,
        all: bool,
    ) -> Result<BoxStream<'static, io::Result<LogMsg>>, EventError> {
        // Subscribe before reading, including while the initial frame is in flight.
        stream(
            self.db.pool.clone(),
            self.msg_store.get_receiver(),
            session,
            all,
        )
        .await
    }
}

async fn stream(
    pool: SqlitePool,
    mut rx: Receiver<LogMsg>,
    session: Uuid,
    all: bool,
) -> Result<BoxStream<'static, io::Result<LogMsg>>, EventError> {
    let mut snapshot = Snapshot::default();
    let first = snapshot.refresh(&pool, session, all, true).await?;
    Ok(async_stream::try_stream! {
        yield LogMsg::JsonPatch(first);
        yield LogMsg::Ready;
        loop {
            let Some(signal) = snapshot.wait_for_change(&mut rx, session).await else { return; };
            let patch = snapshot.refresh(&pool, session, all, false).await.map_err(io::Error::other)?;
            // Empty patches are liveness signals. Clients skip store updates.
            if matches!(signal, Signal::Heartbeat) || !patch.0.is_empty() {
                yield LogMsg::JsonPatch(patch);
            }
        }
    }
    .boxed())
}

#[cfg(test)]
mod tests {
    use super::*;
    async fn fixture() -> (SqlitePool, Uuid) {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        let id = Uuid::new_v4();
        for query in [
            "INSERT INTO workspaces(id,branch) VALUES(?,'demo')",
            "INSERT INTO sessions(id,workspace_id) VALUES(?1,?1)",
            "INSERT INTO execution_processes(id,session_id,run_reason) VALUES(?1,?1,'codingagent')",
        ] {
            sqlx::query(query).bind(id).execute(&pool).await.unwrap();
        }
        (pool, id)
    }
    async fn next(s: &mut BoxStream<'static, io::Result<LogMsg>>) -> serde_json::Value {
        let LogMsg::JsonPatch(p) = tokio::time::timeout(Duration::from_secs(8), s.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap()
        else {
            panic!("expected patch")
        };
        serde_json::to_value(p).unwrap()
    }
    #[tokio::test]
    async fn completion_during_snapshot_delivery_and_reordered_events() {
        let (pool, id) = fixture().await;
        let (tx, rx) = tokio::sync::broadcast::channel(8);
        let mut stream = stream(pool.clone(), rx, id, true).await.unwrap();
        let old = ExecutionProcess::find_by_id(&pool, id)
            .await
            .unwrap()
            .unwrap();
        let mut unrelated = old.clone();
        unrelated.session_id = Uuid::new_v4();
        assert!(!Snapshot::default().affected(LogMsg::JsonPatch(patches::add(&unrelated)), id));
        sqlx::query("UPDATE execution_processes SET status='failed',exit_code=1")
            .execute(&pool)
            .await
            .unwrap();
        tx.send(LogMsg::JsonPatch(patches::replace(&old))).unwrap();
        assert_eq!(
            next(&mut stream).await[0]["value"][id.to_string()]["status"],
            "running"
        );
        assert!(matches!(stream.next().await, Some(Ok(LogMsg::Ready))));
        assert_eq!(next(&mut stream).await[0]["value"]["status"], "failed");
        tx.send(LogMsg::JsonPatch(patches::add(&old))).unwrap();
        drop(tx);
        assert!(stream.next().await.is_none());
    }

    #[tokio::test]
    async fn lost_terminal_event_is_repaired_without_another_turn() {
        let (p, id) = fixture().await;
        let (_tx, rx) = tokio::sync::broadcast::channel(1);
        let mut s = stream(p.clone(), rx, id, false).await.unwrap();
        assert_eq!(
            next(&mut s).await[0]["value"][id.to_string()]["status"],
            "running"
        );
        assert!(matches!(s.next().await, Some(Ok(LogMsg::Ready))));
        sqlx::query("UPDATE execution_processes SET status='completed',exit_code=0")
            .execute(&p)
            .await
            .unwrap();
        assert_eq!(next(&mut s).await[0]["value"]["status"], "completed");
    }
    #[tokio::test]
    async fn lag_and_delayed_running_events_use_current_rows() {
        let (p, id) = fixture().await;
        let (tx, rx) = tokio::sync::broadcast::channel(1);
        let mut s = stream(p.clone(), rx, id, false).await.unwrap();
        let old = ExecutionProcess::find_by_id(&p, id).await.unwrap().unwrap();
        sqlx::query("UPDATE execution_processes SET status='killed'")
            .execute(&p)
            .await
            .unwrap();
        for _ in 0..3 {
            tx.send(LogMsg::Ready).unwrap();
        }
        next(&mut s).await;
        s.next().await.unwrap().unwrap();
        assert_eq!(next(&mut s).await[0]["value"]["status"], "killed");
        sqlx::query("UPDATE execution_processes SET dropped=1")
            .execute(&p)
            .await
            .unwrap();
        tx.send(LogMsg::JsonPatch(patches::add(&old))).unwrap();
        assert_eq!(next(&mut s).await[0]["op"], "remove");
        let mut all = Snapshot::default();
        let patch = all.refresh(&p, id, true, true).await.unwrap();
        assert_eq!(
            serde_json::to_value(patch).unwrap()[0]["value"][id.to_string()]["dropped"],
            true
        );
        sqlx::query("DELETE FROM execution_processes")
            .execute(&p)
            .await
            .unwrap();
        assert_eq!(all.refresh(&p, id, true, false).await.unwrap().0.len(), 1);
    }
}
