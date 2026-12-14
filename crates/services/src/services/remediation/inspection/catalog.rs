use super::*;

async fn query(
    docker: &offline::Docker,
    database_container: &str,
    role: &str,
    database: &str,
    sql: &str,
) -> Result<String> {
    docker
        .call(
            &[
                "exec",
                "--user",
                "postgres",
                database_container,
                "/usr/bin/env",
                "-i",
                "HOME=/nonexistent",
                "PGCONNECT_TIMEOUT=2",
                "PGPASSFILE=/dev/null",
                "/usr/local/bin/psql",
                "-X",
                "-w",
                "-qAt",
                "-v",
                "ON_ERROR_STOP=1",
                "-h",
                "/var/run/postgresql",
                "-p",
                "5432",
                "-U",
                role,
                "-d",
                database,
                "-c",
                sql,
            ],
            6,
        )
        .await
        .context("read_only_unavailable")
}

// Docker renders only these two non-secret identifiers. Never return them to the agent.
async fn identity(d: &offline::Docker, id: &str) -> Result<(String, String)> {
    let raw=d.call(&["container","inspect","--format",r#"{{range .Config.Env}}{{if or (eq (index (split . "=") 0) "POSTGRES_DB") (eq (index (split . "=") 0) "POSTGRES_USER")}}{{println .}}{{end}}{{end}}"#,id],4).await?;
    let get = |key: &str| -> Result<String> {
        let values: Vec<_> = raw.lines().filter_map(|l| l.strip_prefix(key)).collect();
        let [v] = values.as_slice() else {
            anyhow::bail!("identity_unavailable")
        };
        ensure!(identifier(v), "identity_unavailable");
        Ok(v.to_string())
    };
    Ok((get("POSTGRES_DB=")?, get("POSTGRES_USER=")?))
}

const BEGIN: &str = "BEGIN READ ONLY; SET LOCAL search_path=pg_catalog; SET LOCAL statement_timeout='2s'; SET LOCAL lock_timeout='300ms'; SET LOCAL idle_in_transaction_session_timeout='3s';";

pub(super) async fn read(d: &offline::Docker, recipe: &Recipe, ip: Ipv4Addr) -> Result<Value> {
    recipe.validate()?;
    let (id, database, role, tables) = match recipe {
        Recipe::Postgres {
            database_container,
            database,
            role,
            ..
        } => (database_container, database.clone(), role.clone(), None),
        Recipe::Catalog {
            database_container,
            tables,
            ..
        } => {
            let (database, role) = identity(d, database_container)
                .await
                .context("identity_unavailable")?;
            (database_container, database, role, Some(tables))
        }
        _ => anyhow::bail!("unsupported_resource"),
    };
    let matches = format!(
        "FROM pg_stat_activity WHERE client_addr='{ip}'::inet AND backend_type='client backend' HAVING count(*)>0 AND bool_and(datname=current_database() AND usename=current_user) AND current_setting('transaction_read_only')='on'"
    );
    let sql = format!("{BEGIN} SELECT count(*) {matches}; ROLLBACK;");
    let count = query(d, id, &role, &database, &sql)
        .await?
        .parse::<u32>()
        .context("connection_not_observed")?;
    ensure!(count > 0, "connection_not_observed");
    let mut facts = json!({"matching_connections":count,"read_only":true,"rolled_back":true});
    if let Some(tables) = tables {
        // Only validated lowercase identifiers enter the literal list. No relation
        // supplied by the caller is ever used as a FROM target.
        let names = tables.join("','");
        let sql = format!(
            r#"{BEGIN}
        WITH verified AS MATERIALIZED (SELECT count(*) {matches})
        SELECT json_build_object(
          'tables',(SELECT json_object_agg(c.relname,json_build_object(
            'columns',(SELECT json_agg(json_build_array(a.attname,a.attnotnull) ORDER BY a.attnum)
              FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped),
            'constraints',(SELECT json_agg(json_build_array(k.contype,k.conkey)) FROM pg_constraint k WHERE k.conrelid=c.oid),
            'indexes',(SELECT json_agg(json_build_array(i.indisprimary,i.indisunique,i.indkey::text)) FROM pg_index i WHERE i.indrelid=c.oid)))
          FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') AND c.relname IN ('{names}')),
          'alembic',EXISTS(SELECT FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid WHERE c.relnamespace='public'::regnamespace AND c.relname='alembic_version' AND c.relkind='r' AND a.attname='version_num' AND a.atttypid IN ('varchar'::regtype,'text'::regtype)))
        FROM verified; ROLLBACK;"#
        );
        let raw = query(d, id, &role, &database, &sql).await?;
        ensure!(!raw.is_empty(), "connection_not_observed");
        ensure!(raw.len() <= 8192, "catalog_too_large");
        let mut catalog: Value = serde_json::from_str(&raw)?;
        if catalog["alembic"] == true {
            let sql = format!(
                "{BEGIN} SELECT version_num FROM ONLY public.alembic_version WHERE EXISTS(SELECT count(*) {matches}) LIMIT 2; ROLLBACK;"
            );
            let revision = query(d, id, &role, &database, &sql).await?;
            ensure!(identifier(&revision), "migration_ambiguous");
            catalog["revision"] = json!(revision);
        }
        facts["catalog"] = catalog;
    }
    Ok(facts)
}
