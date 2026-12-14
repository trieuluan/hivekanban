use super::*;

fn covers(approved: &Recipe, request: &Recipe) -> bool {
    match (approved, request) {
        (
            Recipe::Catalog {
                container: a,
                database_container: b,
                tables: allowed,
            },
            Recipe::Catalog {
                container: c,
                database_container: d,
                tables: requested,
            },
        ) => a == c && b == d && requested.iter().all(|name| allowed.contains(name)),
        _ => false,
    }
}

pub(super) async fn remember(
    conn: &mut SqliteConnection,
    t: &Target,
    scope: &str,
    id: Uuid,
    r: &Recipe,
) -> Result<()> {
    sqlx::query("INSERT OR REPLACE INTO captain_resource_grants
        (id,project,scope,target,code,decision,resource,source,approved_version,after_row,expires)
        VALUES(randomblob(16),?,?,?,?,?,?,?,?,(SELECT max(rowid) FROM remediation_decisions),unixepoch()+86400)")
        .bind(t.project).bind(scope).bind(id).bind(&t.code).bind(&t.decision)
        .bind(serde_json::to_string(r)?).bind(t.decision_id).bind(t.version).execute(conn).await?;
    Ok(())
}

pub(super) async fn evaluate(
    conn: &mut SqliteConnection,
    t: &Target,
    r: &Recipe,
    p: &Value,
) -> Result<authority::Authority> {
    use authority::Authority::*;
    if local_metadata(r, p) {
        return Ok(Automatic);
    }
    let Recipe::Catalog {
        container,
        database_container,
        ..
    } = r
    else {
        return Ok(Owner);
    };
    ensure!(
        p["container"] == *container
            && p["database"]["database_container"] == *database_container
            && discovery::metadata_target(p, database_container).is_some(),
        "TARGET_UNRESOLVED: wait for a unique verified local pair"
    );
    if delegation::catalog(conn, t.issue, t.project, p).await? {
        return Ok(Automatic);
    }
    let grants:Vec<(Uuid,String,String)>=sqlx::query_as("SELECT id,scope,resource FROM captain_resource_grants WHERE project=? AND effect='catalog' AND expires>unixepoch()
        AND target=CASE scope WHEN 'session' THEN ? WHEN 'issue' THEN ? WHEN 'decision' THEN ? ELSE project END ORDER BY scope='decision' DESC")
        .bind(t.project).bind(t.session).bind(t.issue).bind(t.decision_id).fetch_all(&mut *conn).await?;
    for (id, scope, raw) in grants {
        let mut resource: Value = serde_json::from_str(&raw)?;
        let pin = scope == "decision"
            && resource.get("container").is_none()
            && resource.get("database_container").is_none();
        if pin {
            resource["container"] = json!(container);
            resource["database_container"] = json!(database_container);
        }
        let approved: Recipe = serde_json::from_value(resource)?;
        approved.validate()?;
        if covers(&approved, r) {
            if pin {
                // Bind once, in the same transaction as the inspection claim.
                sqlx::query("UPDATE captain_resource_grants SET resource=? WHERE id=?")
                    .bind(serde_json::to_string(&approved)?)
                    .bind(id)
                    .execute(&mut *conn)
                    .await?;
            }
            return Ok(Automatic);
        }
    }
    Ok(Owner)
}
