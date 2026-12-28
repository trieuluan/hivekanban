//! Compare actionable card versions independently from Crew and approvals.
//! A later Captain write must never consume an earlier external change.
use std::collections::{BTreeMap, BTreeSet};

use sqlx::SqlitePool;
use uuid::Uuid;

#[derive(sqlx::FromRow, Debug, Default, serde::Serialize, serde::Deserialize)]
struct Card {
    id: Uuid,
    revision: Uuid,
    turn: Option<Uuid>,
    base: Option<Uuid>,
    status: Uuid,
    hidden: bool,
    terminal: bool,
    review: bool,
    #[sqlx(skip)]
    running: bool,
    #[sqlx(skip)]
    finished: BTreeMap<Uuid, (String, Option<String>)>,
    #[sqlx(skip)]
    waiting: BTreeSet<(Uuid, String)>,
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct BoardState(BTreeMap<Uuid, Card>);

#[derive(Default, Debug)]
pub(super) struct Changes {
    pub events: BTreeMap<Uuid, BTreeSet<&'static str>>,
    pub echoes: usize,
}

impl BoardState {
    pub(super) async fn read(
        pool: &SqlitePool,
        project: Option<Uuid>,
        pending: Vec<(String, Uuid, bool)>,
    ) -> Result<Self, sqlx::Error> {
        // Read cards and executions from one SQLite snapshot. This also avoids
        // a partial observation of a Crew completion and its status update.
        let mut tx = pool.begin().await?;
        let rows = sqlx::query_as::<_, Card>(
            "SELECT i.id,v.revision,v.turn,v.base,i.status_id status,
            ps.hidden,ps.is_terminal terminal,lower(ps.name)='in review' review
            FROM issues i JOIN project_statuses ps ON ps.id=i.status_id
            JOIN captain_card_versions v ON v.issue=i.id
            WHERE ?1 IS NULL OR i.project_id=?1",
        )
        .bind(project)
        .fetch_all(&mut *tx)
        .await?;
        let mut cards: BTreeMap<_, _> = rows.into_iter().map(|c| (c.id, c)).collect();
        let runs=sqlx::query_as::<_,(Uuid,Uuid,String,Option<String>,bool)>(
            "SELECT iw.issue_id, ep.id, ep.status, ep.completed_at,
                ep.status='completed' AND EXISTS (
                    SELECT 1 FROM session_wakeups sw WHERE sw.session_id=ep.session_id AND sw.status='pending'
                ) AND ep.id=(SELECT ep2.id FROM execution_processes ep2
                    WHERE ep2.session_id=ep.session_id AND ep2.run_reason='codingagent' AND ep2.dropped=0
                    ORDER BY ep2.created_at DESC,ep2.rowid DESC LIMIT 1)
             FROM issues i JOIN issue_workspaces iw ON iw.issue_id=i.id
             JOIN sessions s ON s.workspace_id=iw.workspace_id
             JOIN execution_processes ep ON ep.session_id=s.id
             WHERE (?1 IS NULL OR i.project_id=?1) AND ep.run_reason='codingagent' AND ep.dropped=0")
            .bind(project).fetch_all(&mut *tx).await?;
        tx.commit().await?;
        for (issue, id, status, time, sleeping) in runs {
            let Some(card) = cards.get_mut(&issue) else {
                continue;
            };
            if status == "running" || sleeping {
                card.running = true;
                for (key, execution, _) in &pending {
                    if *execution == id {
                        card.waiting.insert((id, key.clone()));
                    }
                }
            } else {
                card.finished.insert(id, (status, time));
            }
        }
        Ok(Self(cards))
    }

    pub(super) fn delta(&self, old: &Self, completed: Option<Uuid>) -> Changes {
        let mut changes = Changes::default();
        for id in old.0.keys().filter(|id| !self.0.contains_key(id)) {
            changes
                .events
                .entry(*id)
                .or_default()
                .insert("card_removed");
        }
        for (id, card) in &self.0 {
            let prior = old.0.get(id);
            let mut reasons = BTreeSet::new();
            let own = completed.is_some()
                && card.turn == completed
                && card.base == prior.map(|c| c.revision);
            let moved = prior.is_none_or(|c| c.status != card.status);
            // Do not hide new unassigned work or a return to the queue.
            let handled = card.running || card.terminal || card.review || !moved;
            if prior.is_none_or(|c| c.revision != card.revision) {
                if own && handled {
                    changes.echoes += 1;
                } else {
                    reasons.insert(if prior.is_none() {
                        "card_created"
                    } else if moved {
                        "status_changed"
                    } else {
                        "card_edited"
                    });
                }
            }
            if prior.is_some_and(|c| {
                c.status == card.status && (c.hidden, c.terminal) != (card.hidden, card.terminal)
            }) {
                reasons.insert("status_policy_changed");
            }
            if prior.map_or(!card.waiting.is_empty(), |c| c.waiting != card.waiting) {
                reasons.insert(if card.waiting.is_empty() {
                    "approval_resolved"
                } else {
                    "approval_pending"
                });
            }
            for (run, result) in &card.finished {
                if prior.and_then(|c| c.finished.get(run)) != Some(result) {
                    reasons.insert(match result.0.as_str() {
                        "completed" => "crew_completed",
                        "failed" => "crew_failed",
                        "killed" => "crew_stopped",
                        _ => "crew_changed",
                    });
                }
            }
            if prior.is_some_and(|c| c.finished.keys().any(|r| !card.finished.contains_key(r))) {
                reasons.insert("crew_state_changed");
            }
            if !reasons.is_empty() {
                changes.events.insert(*id, reasons);
            }
        }
        changes
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::local_kanban::merge_and_update_issue_from;
    use executors::executors::BaseCodingAgent;

    async fn fixture() -> (SqlitePool, Uuid, Uuid) {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        let p = Uuid::new_v4();
        let captain = Uuid::new_v4();
        for sql in [
            "INSERT INTO projects(id,name,key) VALUES(?1,'Test','TST')",
            "INSERT INTO project_statuses(id,project_id,name,color) VALUES(?1,?1,'Todo','#888888'),(?2,?1,'In Review','#aaaaaa')",
            "INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title) VALUES(?1,?1,1,'TST-1',?1,'Task')",
            "INSERT INTO workspaces(id,branch,kind,captain_project_id) VALUES(?2,'watch','orchestrator',?1)",
            "INSERT INTO workspaces(id,branch) VALUES(?1,'crew')",
            "INSERT INTO issue_workspaces(id,issue_id,workspace_id) VALUES(?1,?1,?1)",
            "INSERT INTO sessions(id,workspace_id) VALUES(?1,?1),(?2,?2)",
            "INSERT INTO execution_processes(id,session_id,status,run_reason) VALUES(?1,?1,'running','codingagent'),(?2,?2,'running','codingagent')",
        ] {
            sqlx::query(sql)
                .bind(p)
                .bind(captain)
                .execute(&pool)
                .await
                .unwrap();
        }
        (pool, p, captain)
    }

    #[tokio::test]
    async fn failed_delivery_survives_restart_and_only_success_advances_checkpoint() {
        use super::super::checkpoint;
        let (pool, p, c) = fixture().await;
        let initial = snapshot(&pool, p).await;
        sqlx::query("INSERT INTO captain_loop_intent(workspace,project,generation,executor,body,checkpoint) VALUES(?1,?2,?1,'test','test',?3)").bind(c).bind(p).bind(serde_json::to_string(&initial).unwrap()).execute(&pool).await.unwrap();
        edit(&pool, p, None, "new task").await;
        let board = snapshot(&pool, p).await;
        let mut last = Some(initial);
        for status in ["failed", "completed"] {
            checkpoint::stage(&pool, c, c, &board, &[]).await.unwrap();
            if status == "failed" {
                assert!(!checkpoint::settle(&pool, c, &mut last).await.unwrap());
            }
            sqlx::query("UPDATE execution_processes SET status=? WHERE id=?")
                .bind(status)
                .bind(c)
                .execute(&pool)
                .await
                .unwrap();
            assert!(checkpoint::settle(&pool, c, &mut last).await.unwrap());
            let saved: String = sqlx::query_scalar("SELECT checkpoint FROM captain_loop_intent")
                .fetch_one(&pool)
                .await
                .unwrap();
            let restored = serde_json::from_str(&saved).unwrap();
            assert_eq!(
                board.delta(&restored, None).events.is_empty(),
                status == "completed"
            );
        }
    }
    async fn snapshot(pool: &SqlitePool, p: Uuid) -> BoardState {
        BoardState::read(pool, Some(p), vec![]).await.unwrap()
    }
    async fn edit(pool: &SqlitePool, p: Uuid, actor: Option<Uuid>, title: &str) {
        let req = serde_json::from_value(serde_json::json!({"title":title})).unwrap();
        merge_and_update_issue_from(pool, p, req, actor)
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn only_the_successful_writer_can_skip_its_own_uninterrupted_chain() {
        let (pool, p, c) = fixture().await;
        let before = snapshot(&pool, p).await;
        edit(&pool, p, Some(c), "first").await;
        edit(&pool, p, Some(c), "second").await;
        let after = snapshot(&pool, p).await;
        assert!(after.delta(&before, Some(c)).events.is_empty());
        assert_eq!(after.delta(&before, Some(c)).echoes, 1);
        for other in [None, Some(Uuid::new_v4())] {
            assert!(after.delta(&before, other).events[&p].contains("card_edited"));
        }
        for actor in [None, Some(p)] {
            let old = snapshot(&pool, p).await;
            edit(&pool, p, actor, "external").await;
            edit(&pool, p, Some(c), "captain").await;
            let changes = snapshot(&pool, p).await.delta(&old, Some(c));
            assert!(changes.events[&p].contains("card_edited"));
        }
    }

    #[tokio::test]
    async fn cosmetic_updates_are_quiet_but_comments_moves_and_removals_wake() {
        let (pool, p, c) = fixture().await;
        let old = snapshot(&pool, p).await;
        sqlx::query("UPDATE issues SET updated_at='2030-01-01 00:00:00', sort_order=22")
            .execute(&pool)
            .await
            .unwrap();
        assert!(snapshot(&pool, p).await.delta(&old, None).events.is_empty());
        sqlx::query("INSERT INTO issue_comments(id,issue_id,message) VALUES(?1,?1,'owner')")
            .bind(p)
            .execute(&pool)
            .await
            .unwrap();
        edit(&pool, p, Some(c), "captain").await;
        let next = snapshot(&pool, p).await;
        assert!(next.delta(&old, Some(c)).events[&p].contains("card_edited"));
        sqlx::query("UPDATE issues SET status_id=?")
            .bind(c)
            .execute(&pool)
            .await
            .unwrap();
        let moved = snapshot(&pool, p).await;
        assert!(moved.delta(&next, Some(c)).events[&p].contains("status_changed"));
        sqlx::query("DELETE FROM issues")
            .execute(&pool)
            .await
            .unwrap();
        assert!(snapshot(&pool, p).await.delta(&moved, None).events[&p].contains("card_removed"));
    }

    #[tokio::test]
    async fn all_crew_executors_wake_even_alongside_captain_edits() {
        let (pool, p, c) = fixture().await;
        for agent in BaseCodingAgent::all() {
            sqlx::query("UPDATE sessions SET executor=? WHERE id=?")
                .bind(agent.to_string())
                .bind(p)
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query("UPDATE execution_processes SET status='running' WHERE id=?")
                .bind(p)
                .execute(&pool)
                .await
                .unwrap();
            let old = snapshot(&pool, p).await;
            let waiting = BoardState::read(&pool, None, vec![("one".into(), p, true)])
                .await
                .unwrap();
            let second = BoardState::read(&pool, None, vec![("two".into(), p, false)])
                .await
                .unwrap();
            assert!(waiting.delta(&old, Some(c)).events[&p].contains("approval_pending"));
            assert!(second.delta(&waiting, Some(c)).events[&p].contains("approval_pending"));
            edit(&pool, p, Some(c), &agent.to_string()).await;
            for (state, event) in [
                ("completed", "crew_completed"),
                ("failed", "crew_failed"),
                ("killed", "crew_stopped"),
            ] {
                sqlx::query("UPDATE execution_processes SET status=? WHERE id=?")
                    .bind(state)
                    .bind(p)
                    .execute(&pool)
                    .await
                    .unwrap();
                let board = snapshot(&pool, p).await;
                assert!(
                    board.delta(&old, Some(c)).events[&p].contains(event),
                    "{agent}"
                );
                assert!(board.delta(&board, Some(c)).events.is_empty());
            }
        }
    }

    #[tokio::test]
    async fn sleeping_crew_waits_until_cancellation() {
        let (pool, p, c) = fixture().await;
        let old = snapshot(&pool, p).await;
        sqlx::query("INSERT INTO session_wakeups(id,workspace_id,session_id,scheduled_at,wake_at,delay_seconds,reason) VALUES(?1,?1,?1,datetime('now'),datetime('now','+1 hour'),3600,'test')").bind(p).execute(&pool).await.unwrap();
        sqlx::query("UPDATE execution_processes SET status='completed' WHERE id=?")
            .bind(p)
            .execute(&pool)
            .await
            .unwrap();
        let sleeping = snapshot(&pool, p).await;
        assert!(sleeping.delta(&old, Some(c)).events.is_empty());
        sqlx::query("UPDATE session_wakeups SET status='cancelled'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(
            snapshot(&pool, p).await.delta(&sleeping, Some(c)).events[&p]
                .contains("crew_completed")
        );
    }
}
