//! Project-scoped delivery. Retain the last successful board across restarts.
//! Only receipt IDs are persisted, never prompt text or Git commands.
use super::*;
use sqlx::SqlitePool;

pub(super) async fn stage(
    pool: &SqlitePool,
    generation: Uuid,
    turn: Uuid,
    board: &BoardState,
    git: &[auto_steer::Notice],
) -> anyhow::Result<()> {
    let ids: Vec<_> = git.iter().map(|n| n.notice_id).collect();
    sqlx::query("UPDATE captain_loop_intent SET dispatched=?,candidate=?,notices=? WHERE generation=? AND dispatched IS NULL")
 .bind(turn).bind(serde_json::to_string(board)?).bind(serde_json::to_string(&ids)?).bind(generation).execute(pool).await?;
    Ok(())
}

pub(super) async fn settle(
    pool: &SqlitePool,
    generation: Uuid,
    last: &mut Option<BoardState>,
) -> anyhow::Result<bool> {
    let row: Option<(Option<String>, String, String, Uuid, Uuid)> = sqlx::query_as(
        "SELECT e.status,l.candidate,l.notices,l.workspace,l.dispatched FROM captain_loop_intent l
 LEFT JOIN execution_processes e ON e.id=l.dispatched AND e.dropped=0
 WHERE l.generation=? AND l.dispatched IS NOT NULL",
    )
    .bind(generation)
    .fetch_optional(pool)
    .await?;
    let Some((status, candidate, notices, workspace, turn)) = row else {
        return Ok(true);
    };
    if status.as_deref() == Some("running") {
        return Ok(false);
    }
    let done = status.as_deref() == Some("completed");
    let mut tx = pool.begin().await?;
    let updated=sqlx::query("UPDATE captain_loop_intent SET checkpoint=CASE WHEN ? THEN candidate ELSE checkpoint END,dispatched=NULL,candidate=NULL,notices=NULL WHERE generation=? AND dispatched=?")
 .bind(done).bind(generation).bind(turn).execute(&mut *tx).await?;
    if updated.rows_affected() == 0 {
        return Ok(false);
    }
    if done {
        let board = serde_json::from_str(&candidate)?;
        for receipt in serde_json::from_str::<Vec<Uuid>>(&notices)? {
            sqlx::query("UPDATE pending_git_confirmations SET notice=NULL,notice_id=NULL WHERE captain_workspace_id=? AND notice_id=?").bind(workspace).bind(receipt).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        *last = Some(board);
    } else {
        tx.commit().await?;
    }
    Ok(true)
}
