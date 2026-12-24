//! The DB owns historical payloads. Only the current revision has a CLI mirror.
use super::*;
use sqlx::SqliteConnection;

pub(super) async fn save(
    conn: &mut SqliteConnection,
    issue: Uuid,
    snap: &mut Snapshot,
    body: &str,
    preview: Option<[&str; 2]>,
    new_round: bool,
) -> Result<bool> {
    let latest: Option<(i64, String)> = sqlx::query_as(
        "SELECT version,snapshot FROM plan_versions WHERE issue=? ORDER BY version DESC LIMIT 1",
    )
    .bind(issue)
    .fetch_optional(&mut *conn)
    .await?;
    if let Some((n, raw)) = &latest {
        let prev: Snapshot = serde_json::from_str(raw)?;
        if !new_round
            && prev.execution == snap.execution
            && prev.revision == snap.revision
            && prev.bases == snap.bases
        {
            // Replayed patches must not reset Captain endorsement or replace a decision.
            return Ok(false);
        }
        snap.version = Some(n + 1);
    } else {
        snap.version = Some(1);
    }
    sqlx::query("INSERT INTO plan_versions(issue,version,snapshot,markdown,mockup,notes) VALUES(?,?,?,?,?,?)")
    .bind(issue).bind(snap.version).bind(serde_json::to_string(snap)?).bind(body)
    .bind(preview.map(|v|v[0])).bind(preview.map(|v|v[1])).execute(conn).await?;
    Ok(true)
}

pub async fn list(pool: &SqlitePool, issue: Uuid) -> Result<Vec<Value>> {
    let rows:Vec<(i64,String,String)>=sqlx::query_as(
        "SELECT version,snapshot,published_at FROM plan_versions WHERE issue=? ORDER BY version DESC"
    ).bind(issue).fetch_all(pool).await?;
    rows.into_iter()
        .map(|(version, raw, published_at)| {
            let snapshot: Snapshot = serde_json::from_str(&raw)?;
            Ok(json!({ "version":version, "snapshot":snapshot, "published_at":published_at }))
        })
        .collect()
}

pub async fn get(pool: &SqlitePool, issue: Uuid, version: i64) -> Result<Value> {
    let raw:String=sqlx::query_scalar("SELECT json_object('snapshot',json(snapshot),'markdown',markdown,
        'mockup',mockup,'notes',notes,'captain_note',captain_note,'decision',json(decision),'published_at',published_at)
        FROM plan_versions WHERE issue=? AND version=?")
        .bind(issue).bind(version).fetch_one(pool).await?;
    let value: Value = serde_json::from_str(&raw)?;
    let snapshot: Snapshot = serde_json::from_value(value["snapshot"].clone())?;
    let text = value["markdown"]
        .as_str()
        .context("Missing archived plan")?;
    ensure!(
        snapshot.version == Some(version) && digest(text) == snapshot.revision,
        "Archive mismatch"
    );
    if let Some((_, manifest)) = text.rsplit_once(PREVIEW_MARK) {
        let html = value["mockup"].as_str().context("Missing mockup")?;
        let notes = value["notes"].as_str().context("Missing mockup notes")?;
        ensure!(
            manifest == format!("{}:{} -->", digest(html), digest(notes)),
            "Archive preview mismatch"
        );
    } else {
        ensure!(
            value["mockup"].is_null() && value["notes"].is_null(),
            "Unexpected preview"
        );
    }
    Ok(value)
}

// Owner display only. A legacy mirror is unverified and must never supply
// a decision snapshot, checkout, or choices for the new planning turn.
pub async fn load_previous_mirror(
    pool: &SqlitePool,
    issue: Uuid,
    review: &mut Review,
    root: Option<&std::path::Path>,
) {
    if review.status != "planning"
        || !review.snapshot.revision.is_empty()
        || review.prior["decision_id"].as_str().is_none()
        || review.snapshot.workspace.is_nil()
        || !matches!(
            sqlx::query_scalar::<_, i64>(
                "SELECT EXISTS(SELECT 1 FROM plan_versions WHERE issue=?)"
            )
            .bind(issue)
            .fetch_one(pool)
            .await,
            Ok(0)
        )
    {
        return;
    }
    if let Some(dir) = resolve_workspace_artifacts_dir(pool, review.snapshot.workspace, root).await
        && let Ok(meta) = tokio::fs::symlink_metadata(dir.join("plan.md")).await
        && meta.is_file()
        && meta.len() <= 1024 * 1024
        && let Ok(body) = tokio::fs::read_to_string(dir.join("plan.md")).await
        && complete_plan(&body)
    {
        review.markdown = body.trim().to_owned();
    }
}

// Pre-migration snapshots may still have a verified standalone mockup.
pub async fn legacy_preview(pool: &SqlitePool, review: &Review) -> Result<Option<String>> {
    let Some((_, hashes)) = review.markdown.rsplit_once(PREVIEW_MARK) else {
        return Ok(None);
    };
    let dir = resolve_workspace_artifacts_dir(pool, review.snapshot.workspace, None)
        .await
        .context("Missing artifacts")?;
    read_evidence(&dir, hashes).await?;
    let html = tokio::fs::read_to_string(dir.join(PREVIEW_FILES[0])).await?;
    ensure!(hashes.trim().starts_with(&digest(&html)), "Preview changed");
    Ok(Some(html))
}

pub(super) async fn record(
    conn: &mut SqliteConnection,
    issue: Uuid,
    r: &Review,
    note: Option<&str>,
    decision: Option<Value>,
) -> Result<()> {
    if let Some(version) = r.snapshot.version {
        let result=sqlx::query("UPDATE plan_versions SET captain_note=coalesce(?,captain_note),decision=coalesce(?,decision) WHERE issue=? AND version=?")
            .bind(note).bind(decision.map(|v|v.to_string())).bind(issue).bind(version).execute(conn).await?;
        ensure!(result.rows_affected() == 1, "Missing archived plan");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn history_survives_replacement_and_duplicate_delivery() -> Result<()> {
        let (pool, id) = super::super::super::remediation::tests::fixture().await;
        let tmp = tempfile::tempdir()?;
        sqlx::query("UPDATE issues SET extension_metadata=?")
            .bind(json!({"plan_workflow":{"enabled":true,"status":"planning"}}).to_string())
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO execution_processes(id,session_id,run_reason,status) VALUES(?1,?1,'codingagent','running')").bind(id).execute(&pool).await?;
        let raw = "# First\n```hive-mockup\n<html>one</html>\n```\n```hive-notes\nOne\n```";
        for body in [raw, raw, "# Second"] {
            publish(&pool, id, id, body, Some(tmp.path())).await?;
        }
        assert_eq!(list(&pool, id).await?.len(), 2);
        let current = review_with_root(&pool, id, Some(tmp.path())).await?;
        assert!(matches_submission(&current, "# Second"));
        assert!(!matches_submission(&current, raw));
        let _claim = claim_stop(&pool, id, &current).await?;
        assert!(claim_stop(&pool, id, &current).await.is_err());
        assert!(
            publish(&pool, id, id, "# Busy", Some(tmp.path()))
                .await
                .is_err()
        );
        assert_eq!(get(&pool, id, 1).await?["mockup"], "<html>one</html>");
        assert_eq!(get(&pool, id, 1).await?["notes"], "One");
        assert!(get(&pool, id, 2).await?["mockup"].is_null());
        assert!(get(&pool, Uuid::new_v4(), 1).await.is_err());
        sqlx::query("UPDATE plan_versions SET mockup='changed' WHERE version=1")
            .execute(&pool)
            .await?;
        assert!(get(&pool, id, 1).await.is_err());
        Ok(())
    }
}
