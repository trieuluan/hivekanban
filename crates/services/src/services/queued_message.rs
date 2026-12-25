use std::{collections::VecDeque, sync::Arc};

use chrono::{DateTime, Utc};
use dashmap::{DashMap, DashSet};
use db::models::scratch::DraftFollowUpData;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

/// Represents a queued follow-up message for a session.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct QueuedMessage {
    /// Unique identifier for this queued item.
    pub id: Uuid,
    /// The session this message is queued for.
    pub session_id: Uuid,
    /// The follow-up data (message + executor config).
    pub data: DraftFollowUpData,
    /// Timestamp when the message was queued.
    pub queued_at: DateTime<Utc>,
}

/// Status of the queue for a session (for frontend display).
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum QueueStatus {
    /// No messages queued.
    Empty,
    /// One or more messages are queued FIFO waiting for execution or manual steering.
    Queued { messages: Vec<QueuedMessage> },
}

/// In-memory service for managing FIFO queued follow-up messages per session.
#[derive(Clone)]
pub struct QueuedMessageService {
    queue: Arc<DashMap<Uuid, VecDeque<QueuedMessage>>>,
    interrupt_steering: Arc<DashSet<Uuid>>,
}

/// Temporarily remove exactly the FIFO items confirmed by the Owner. New arrivals
/// remain queued. Any early return or cancelled dispatch restores the original order.
pub struct QueueReservation {
    service: QueuedMessageService,
    items: Vec<QueuedMessage>,
}
impl Drop for QueueReservation {
    fn drop(&mut self) {
        for item in self.items.drain(..).rev() {
            self.service.requeue_front(item.session_id, item);
        }
    }
}
impl QueueReservation {
    pub fn commit(mut self) {
        self.items.clear();
    }
}

impl QueuedMessageService {
    pub fn reserve_confirmed(&self, session: Uuid, ids: &[Uuid]) -> Option<QueueReservation> {
        let mut entry = self.queue.entry(session).or_default();
        if !entry.iter().map(|m| m.id).eq(ids.iter().copied()) {
            return None;
        }
        Some(QueueReservation {
            service: self.clone(),
            items: entry.drain(..).collect(),
        })
    }

    pub fn new() -> Self {
        Self {
            queue: Arc::new(DashMap::new()),
            interrupt_steering: Arc::new(DashSet::new()),
        }
    }

    /// Enqueue a message at the back of the session's FIFO queue.
    pub fn enqueue_message(&self, session_id: Uuid, data: DraftFollowUpData) -> QueuedMessage {
        let queued = QueuedMessage {
            id: Uuid::new_v4(),
            session_id,
            data,
            queued_at: Utc::now(),
        };
        let mut entry = self.queue.entry(session_id).or_default();
        entry.push_back(queued.clone());
        queued
    }

    /// Backward-compatible alias for [`Self::enqueue_message`].
    pub fn queue_message(&self, session_id: Uuid, data: DraftFollowUpData) -> QueuedMessage {
        self.enqueue_message(session_id, data)
    }

    /// Re-insert a popped queued item at the front of the session's FIFO queue
    /// (for example when steering or follow-up dispatch fails after dequeue).
    pub fn requeue_front(&self, session_id: Uuid, item: QueuedMessage) {
        let mut entry = self.queue.entry(session_id).or_default();
        entry.push_front(item);
    }

    /// Remove and return the oldest queued message (FIFO) for a session.
    pub fn pop_front(&self, session_id: Uuid) -> Option<QueuedMessage> {
        let mut entry = self.queue.get_mut(&session_id)?;
        let item = entry.pop_front();
        if entry.is_empty() {
            drop(entry);
            self.queue.remove_if(&session_id, |_, q| q.is_empty());
        }
        item
    }

    /// Backward-compatible alias for [`Self::pop_front`].
    pub fn take_queued(&self, session_id: Uuid) -> Option<QueuedMessage> {
        self.pop_front(session_id)
    }

    /// Remove and return a specific queued message by item id, preserving FIFO order
    /// of remaining items.
    pub fn take_by_id(&self, session_id: Uuid, item_id: Uuid) -> Option<QueuedMessage> {
        let mut entry = self.queue.get_mut(&session_id)?;
        let pos = entry.iter().position(|item| item.id == item_id)?;
        let removed = entry.remove(pos);
        if entry.is_empty() {
            drop(entry);
            self.queue.remove_if(&session_id, |_, q| q.is_empty());
        }
        removed
    }

    /// Remove and return all queued messages for a session.
    pub fn clear_session(&self, session_id: Uuid) -> Vec<QueuedMessage> {
        self.queue
            .remove(&session_id)
            .map(|(_, q)| q.into_iter().collect())
            .unwrap_or_default()
    }

    /// Backward-compatible alias for [`Self::clear_session`].
    pub fn cancel_queued(&self, session_id: Uuid) -> Option<QueuedMessage> {
        self.clear_session(session_id).into_iter().next()
    }

    /// List all queued messages for a session in FIFO order.
    pub fn list_messages(&self, session_id: Uuid) -> Vec<QueuedMessage> {
        self.queue
            .get(&session_id)
            .map(|q| q.iter().cloned().collect())
            .unwrap_or_default()
    }

    /// Get the front queued message without removing it.
    pub fn get_queued(&self, session_id: Uuid) -> Option<QueuedMessage> {
        self.queue.get(&session_id).and_then(|q| q.front().cloned())
    }

    /// Check if a session has at least one queued message.
    pub fn has_queued(&self, session_id: Uuid) -> bool {
        self.queue.get(&session_id).is_some_and(|q| !q.is_empty())
    }

    /// Get queue status for frontend display.
    pub fn get_status(&self, session_id: Uuid) -> QueueStatus {
        let messages = self.list_messages(session_id);
        if messages.is_empty() {
            QueueStatus::Empty
        } else {
            QueueStatus::Queued { messages }
        }
    }

    /// Mark a session as performing an active soft-interrupt steer transition so
    /// completion finalizers and captain/wakeup loops do not treat the killed run
    /// as an owner stop or race to drain/tick.
    pub fn mark_interrupt_steering(&self, session_id: Uuid) {
        self.interrupt_steering.insert(session_id);
    }

    /// Clear the soft-interrupt steer transition guard for a session.
    pub fn clear_interrupt_steering(&self, session_id: Uuid) {
        self.interrupt_steering.remove(&session_id);
    }

    /// Whether a session is currently transitioning via soft-interrupt steer.
    pub fn is_interrupt_steering(&self, session_id: Uuid) -> bool {
        self.interrupt_steering.contains(&session_id)
    }
}

impl Default for QueuedMessageService {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use executors::{executors::BaseCodingAgent, profile::ExecutorConfig};

    use super::*;

    fn sample_data(msg: &str) -> DraftFollowUpData {
        DraftFollowUpData {
            discuss_plan: None,
            message: msg.to_string(),
            executor_config: ExecutorConfig::new(BaseCodingAgent::ClaudeCode),
        }
    }

    #[test]
    fn confirmed_queue_survives_conflicts_and_failed_dispatch() {
        let svc = QueuedMessageService::new();
        let session = Uuid::new_v4();
        let a = svc.enqueue_message(session, sample_data("A")).id;
        let b = svc.enqueue_message(session, sample_data("B")).id;
        assert!(svc.reserve_confirmed(session, &[a]).is_none());
        let reservation = svc.reserve_confirmed(session, &[a, b]).unwrap();
        let c = svc.enqueue_message(session, sample_data("C")).id;
        drop(reservation);
        let reservation = svc.reserve_confirmed(session, &[a, b, c]).unwrap();
        let d = svc.enqueue_message(session, sample_data("D")).id;
        reservation.commit();
        assert_eq!(svc.pop_front(session).unwrap().id, d);
        assert!(!svc.has_queued(session));
    }

    #[test]
    fn phase_survives_queue_without_pinning_a_model() {
        let svc = QueuedMessageService::new();
        let session = Uuid::new_v4();
        for phase in [Some("review"), Some("implementation"), None] {
            let mut draft = sample_data("check");
            draft.executor_config.crew_phase = phase.map(str::to_owned);
            let wire = serde_json::to_value(draft).unwrap();
            svc.enqueue_message(session, serde_json::from_value(wire).unwrap());
        }
        for expected in [Some("review"), Some("implementation"), None] {
            let cfg = svc.pop_front(session).unwrap().data.executor_config;
            assert_eq!(cfg.crew_phase.as_deref(), expected);
            assert!(cfg.model_id.is_none());
        }
    }

    #[test]
    fn fifo_enqueue_and_pop_front_preserve_order() {
        let svc = QueuedMessageService::new();
        let sid = Uuid::new_v4();

        let m1 = svc.enqueue_message(sid, sample_data("first"));
        let m2 = svc.enqueue_message(sid, sample_data("second"));
        let m3 = svc.enqueue_message(sid, sample_data("third"));

        assert!(svc.has_queued(sid));
        match svc.get_status(sid) {
            QueueStatus::Queued { messages } => {
                assert_eq!(messages.len(), 3);
                assert_eq!(messages[0].id, m1.id);
                assert_eq!(messages[1].id, m2.id);
                assert_eq!(messages[2].id, m3.id);
            }
            QueueStatus::Empty => panic!("expected queued status"),
        }

        assert_eq!(svc.pop_front(sid).unwrap().data.message, "first");
        assert_eq!(svc.pop_front(sid).unwrap().data.message, "second");
        assert_eq!(svc.pop_front(sid).unwrap().data.message, "third");
        assert!(svc.pop_front(sid).is_none());
        assert!(!svc.has_queued(sid));
        assert!(matches!(svc.get_status(sid), QueueStatus::Empty));
    }

    #[test]
    fn take_by_id_removes_middle_item_and_preserves_remaining_order() {
        let svc = QueuedMessageService::new();
        let sid = Uuid::new_v4();

        let m1 = svc.enqueue_message(sid, sample_data("one"));
        let m2 = svc.enqueue_message(sid, sample_data("two"));
        let m3 = svc.enqueue_message(sid, sample_data("three"));

        let taken = svc.take_by_id(sid, m2.id).unwrap();
        assert_eq!(taken.data.message, "two");
        assert!(svc.take_by_id(sid, m2.id).is_none());

        let remaining = svc.list_messages(sid);
        assert_eq!(remaining.len(), 2);
        assert_eq!(remaining[0].id, m1.id);
        assert_eq!(remaining[1].id, m3.id);

        assert_eq!(svc.clear_session(sid).len(), 2);
        assert!(!svc.has_queued(sid));
    }

    #[test]
    fn requeue_front_restores_item_to_head_of_queue() {
        let svc = QueuedMessageService::new();
        let sid = Uuid::new_v4();
        let first = svc.enqueue_message(sid, sample_data("first"));
        let second = svc.enqueue_message(sid, sample_data("second"));

        let popped = svc.pop_front(sid).unwrap();
        assert_eq!(popped.id, first.id);
        svc.requeue_front(sid, popped);

        let ordered = svc.list_messages(sid);
        assert_eq!(ordered.len(), 2);
        assert_eq!(ordered[0].id, first.id);
        assert_eq!(ordered[1].id, second.id);
    }

    #[test]
    fn interrupt_steering_flag_lifecycle() {
        let svc = QueuedMessageService::new();
        let sid = Uuid::new_v4();
        assert!(!svc.is_interrupt_steering(sid));
        svc.mark_interrupt_steering(sid);
        assert!(svc.is_interrupt_steering(sid));
        svc.clear_interrupt_steering(sid);
        assert!(!svc.is_interrupt_steering(sid));
    }
}
