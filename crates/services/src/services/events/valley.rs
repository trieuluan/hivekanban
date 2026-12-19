//! Short-lived visual signals only. Never store prompt, path or tool contents.
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    sync::Mutex,
    time::{Duration, Instant, SystemTime},
};
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq)]
pub enum Facility {
    Library,
    Qa,
    Archive,
}
impl Facility {
    fn key(self) -> &'static str {
        match self {
            Self::Library => "library",
            Self::Qa => "qa",
            Self::Archive => "archive",
        }
    }
}
struct Visit {
    project: Uuid,
    issue: Uuid,
    workspace: Uuid,
    facility: Facility,
    id: Uuid,
    at: Instant,
}
static VISITS: Mutex<VecDeque<Visit>> = Mutex::new(VecDeque::new());

pub fn visit(project: Uuid, issue: Uuid, workspace: Uuid, facility: Facility) {
    let mut visits = VISITS.lock().unwrap_or_else(|p| p.into_inner());
    if visits
        .iter()
        .rev()
        .take_while(|v| v.at.elapsed() < Duration::from_secs(5))
        .any(|v| v.workspace == workspace && v.facility == facility && v.issue == issue)
    {
        return;
    }
    if visits.len() >= 96 {
        visits.pop_front();
    }
    visits.push_back(Visit {
        project,
        issue,
        workspace,
        facility,
        id: Uuid::new_v4(),
        at: Instant::now(),
    });
}
pub fn attach(project: Uuid, cards: &mut Value) {
    let Some(cards) = cards.as_object_mut() else {
        return;
    };
    let visits = VISITS.lock().unwrap_or_else(|p| p.into_inner());
    for v in visits
        .iter()
        .filter(|v| v.project == project && v.at.elapsed() < Duration::from_secs(30))
    {
        if let Some(card) = cards
            .entry(v.issue.to_string())
            .or_insert_with(|| json!({}))
            .as_object_mut()
            && let Some(rows) = card
                .entry("visits")
                .or_insert_with(|| json!([]))
                .as_array_mut()
        {
            rows.push(json!({"id":v.id,"workspace":v.workspace,"facility":v.facility.key()}));
        }
    }
}

// A single bounded check after a turn. No recursive scans or per-frame I/O.
pub fn artifacts_changed(dir: &std::path::Path, since: SystemTime) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false;
    };
    entries.take(128).flatten().any(|e| {
        e.file_type().is_ok_and(|t| t.is_file())
            && e.metadata()
                .and_then(|m| m.modified())
                .is_ok_and(|t| t >= since)
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn isolated_and_coalesced() {
        let p = Uuid::new_v4();
        let w = Uuid::new_v4();
        let i = Uuid::new_v4();
        for _ in 0..3 {
            visit(p, i, w, Facility::Library);
        }
        let mut cards = json!({});
        attach(Uuid::new_v4(), &mut cards);
        assert_eq!(cards, json!({}));
        attach(p, &mut cards);
        assert_eq!(cards[i.to_string()]["visits"].as_array().unwrap().len(), 1);
    }
}
