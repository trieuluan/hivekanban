use super::*;

pub(super) fn transient(detail: &str) -> bool {
    matches!(
        detail,
        "Background capacity unavailable."
            | "Codex session interrupted. Check the CLI image, scope and Responses support."
            | "HiveRouter Responses unavailable."
            | "Interrupted Responses stream."
            | "Replay model unreachable or timed out."
    ) || ["429", "502", "503", "504"]
        .iter()
        .any(|code| detail.starts_with(&format!("HiveRouter Responses returned {code} ")))
}

// Find the exact recorded issue and reference again. Never substitute a new
// card, test or grant for a previously paid reservation.
pub(super) async fn claim(
    pool: &SqlitePool,
    job: &Job,
) -> Result<Option<(Uuid, Card, String)>, ApiError> {
    let Some((id, issue, reference, test)) = sqlx::query_as::<_, (Uuid, Uuid, String, String)>(
        "SELECT id,issue,reference,test_path FROM hive_auto_trials
         WHERE grant_id=? AND change_id=? AND project=? AND outcome='interrupted'
         AND budgeted=1 AND replay IS NULL AND test_path IS NOT NULL AND recoveries<2
         AND started>unixepoch()-86400 AND requests>0 AND requests<?
         AND (touched IS NULL OR touched<=unixepoch()-15)
         ORDER BY started LIMIT 1",
    )
    .bind(job.grant_id)
    .bind(job.id)
    .bind(job.project)
    .bind(if job.route == "codex" { 80 } else { 10 })
    .fetch_optional(pool)
    .await?
    else {
        return Ok(None);
    };
    let mut cards=sqlx::query_as::<_,Card>(
        "SELECT s.repo,s.execution,s.issue,s.baseline,s.result,r.path FROM hive_replay_sources s JOIN repos r ON r.id=s.repo
         WHERE s.project=? AND s.issue=? AND s.result=? LIMIT 2")
        .bind(job.project).bind(issue).bind(reference).fetch_all(pool).await?;
    if cards.len() != 1 {
        sqlx::query("UPDATE hive_auto_trials SET outcome='skipped',stage='Source missing or ambiguous' WHERE id=? AND outcome='interrupted'").bind(id).execute(pool).await?;
        return Ok(None);
    }
    let res=sqlx::query("UPDATE hive_auto_trials SET outcome='running', recoveries=recoveries+1,
        touched=unixepoch(), stage='Recovering', diagnostic=trim(diagnostic || ' | Recovery ' || (recoveries+1) || ' after ' || requests || ' requests',' |')
        WHERE id=? AND outcome='interrupted' AND recoveries<2 AND budgeted=1 AND replay IS NULL
        AND started>unixepoch()-86400 AND EXISTS(SELECT 1 FROM hive_auto WHERE grant_id=hive_auto_trials.grant_id)")
        .bind(id).execute(pool).await?;
    Ok((res.rows_affected() == 1).then(|| (id, cards.remove(0), test)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_retry_transport_failures() {
        assert!(transient("Interrupted Responses stream."));
        assert!(transient(
            "HiveRouter Responses returned 503 Service Unavailable."
        ));
        for reason in [
            "HiveRouter switched model.",
            "No reproducible failure.",
            "Invalid edit",
            "Replay stopped or budget exhausted.",
            "HiveRouter Responses returned 401 Unauthorized.",
        ] {
            assert!(!transient(reason));
        }
    }
}
