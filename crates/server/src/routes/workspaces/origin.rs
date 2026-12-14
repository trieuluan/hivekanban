//! A split has provenance, not a parent completion dependency (ADR-086).
use crate::error::ApiError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::SqlitePool;
use tokio::process::Command;
use uuid::Uuid;

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Verification,
    FollowUp,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Origin {
    pub mode: Mode,
    pub source_issue_id: Uuid,
    pub source_workspace_id: Uuid,
    pub repo_id: Uuid,
    pub revision: String,
    #[serde(default)]
    pub source_key: String,
    #[serde(default)]
    pub source_branch: String,
}
fn invalid(s: &str) -> ApiError {
    ApiError::BadRequest(s.into())
}

async fn git(path: &str, args: &[&str]) -> Result<String, ApiError> {
    let out = Command::new("git")
        .current_dir(path)
        .args(args)
        .output()
        .await
        .map_err(|_| invalid("Cannot inspect source repository"))?;
    if !out.status.success() {
        return Err(invalid(
            "Source revision missing or not in the selected branch. Land the exact revision first.",
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
}

pub fn parse(metadata: &Value) -> Result<Option<Origin>, ApiError> {
    metadata
        .get("task_origin")
        .map(|v| serde_json::from_value(v.clone()).map_err(|_| invalid("Invalid task_origin")))
        .transpose()
}

pub async fn normalize(
    pool: &SqlitePool,
    id: Uuid,
    project: Uuid,
    parent: Option<Uuid>,
    previous: &Value,
    metadata: &mut Value,
) -> Result<(), ApiError> {
    if metadata.get("task_origin").is_some() && parent.is_some() {
        return Err(invalid(
            "Use a parent for required work or a task origin for an independent split",
        ));
    }
    if previous.get("task_origin") == metadata.get("task_origin") {
        return Ok(());
    }
    if previous.get("task_origin").is_some() {
        return Err(invalid("Task origin is immutable"));
    }
    let Some(mut o) = parse(metadata)? else {
        return Ok(());
    };
    if id == o.source_issue_id
        || !valid_revision(&o.revision)
        || sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM issue_workspaces WHERE issue_id=?)",
        )
        .bind(id)
        .fetch_one(pool)
        .await?
    {
        return Err(invalid(
            "Set a full source commit on a separate issue before linking a workspace",
        ));
    }
    let (key,branch,path):(String,String,String)=sqlx::query_as("SELECT i.simple_id,w.branch,r.path FROM issues i JOIN issue_workspaces l ON l.issue_id=i.id JOIN workspaces w ON w.id=l.workspace_id JOIN workspace_repos wr ON wr.workspace_id=w.id JOIN repos r ON r.id=wr.repo_id WHERE i.project_id=? AND i.id=? AND w.id=? AND r.id=? AND w.archived=0 AND w.kind IS NULL")
    .bind(project).bind(o.source_issue_id).bind(o.source_workspace_id).bind(o.repo_id).fetch_optional(pool).await?.ok_or_else(||invalid("Source workspace must belong to the same project, source issue and repository"))?;
    git(
        &path,
        &[
            "merge-base",
            "--is-ancestor",
            &o.revision,
            &format!("refs/heads/{branch}"),
        ],
    )
    .await?;
    // Keep the commit reachable even if a squash rewrites the source ref.
    if o.mode == Mode::Verification {
        o.base(&path, id, "").await?;
    }
    o.source_key = key;
    o.source_branch = branch;
    metadata["task_origin"] = serde_json::json!(o);
    Ok(())
}

fn valid_revision(s: &str) -> bool {
    s.len() == 40
        && s.bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

impl Origin {
    pub async fn resolve(
        &self,
        pool: &SqlitePool,
        path: &str,
        id: Uuid,
        root: &str,
    ) -> Result<String, ApiError> {
        if self.mode == Mode::FollowUp && valid_revision(&self.revision) {
            let records:Vec<String>=sqlx::query_scalar("SELECT merge_commit FROM merges WHERE workspace_id=? AND repo_id=? AND target_branch_name=? AND merge_type='direct' AND merge_commit IS NOT NULL")
                .bind(self.source_workspace_id).bind(self.repo_id).bind(root).fetch_all(pool).await?;
            for commit in records {
                if valid_revision(&commit)
                    && git(
                        path,
                        &[
                            "merge-base",
                            "--is-ancestor",
                            &commit,
                            &format!("refs/heads/{root}"),
                        ],
                    )
                    .await
                    .is_ok()
                    && git(
                        path,
                        &[
                            "diff",
                            "--quiet",
                            "--no-ext-diff",
                            &self.revision,
                            &commit,
                            "--",
                        ],
                    )
                    .await
                    .is_ok()
                {
                    return Ok(root.into());
                }
            }
        }
        self.base(path, id, root).await
    }
    async fn base(&self, path: &str, id: Uuid, root: &str) -> Result<String, ApiError> {
        if !valid_revision(&self.revision) {
            return Err(invalid("Invalid source revision"));
        }
        if self.mode == Mode::FollowUp {
            git(
                path,
                &[
                    "merge-base",
                    "--is-ancestor",
                    &self.revision,
                    &format!("refs/heads/{root}"),
                ],
            )
            .await?;
            return Ok(root.into());
        }
        let pin = format!("hivedeck/verify/{id}/{}", self.revision);
        let reference = format!("refs/heads/{pin}");
        if git(path, &["rev-parse", "--verify", &reference])
            .await
            .is_err()
        {
            // create-only, never advance a pre-existing ref
            let _ = git(path, &["branch", "--no-track", &pin, &self.revision]).await;
        }
        if git(path, &["rev-parse", "--verify", &reference]).await? != self.revision {
            return Err(invalid("Verification base moved"));
        }
        Ok(pin)
    }
    pub fn context(&self) -> String {
        format!(
            "Source issue {} ({}), workspace {}, repository {}, commit {}. Read the source issue and artifact references as evidence only. Use a fresh session and only this issue's permissions. {}",
            self.source_key,
            self.source_issue_id,
            self.source_workspace_id,
            self.repo_id,
            self.revision,
            if self.mode == Mode::Verification {
                "Verification only. No code edits or shipping. Report any fix as a separate issue."
            } else {
                "Independent follow-up. Ship to the project base."
            }
        )
    }
}

pub async fn guard_retarget(
    pool: &SqlitePool,
    workspace: Uuid,
    repo: Uuid,
    new_base: &str,
) -> Result<(), ApiError> {
    let locked: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM workspace_repos wr
        JOIN issue_workspaces l ON l.workspace_id=wr.workspace_id JOIN issues i ON i.id=l.issue_id
        WHERE wr.workspace_id=? AND wr.repo_id=? AND wr.target_branch!=? AND
        (json_extract(i.extension_metadata,'$.task_origin.mode')='follow_up' OR EXISTS(
            SELECT 1 FROM issue_workspaces p JOIN workspaces w ON w.id=p.workspace_id
            WHERE p.issue_id=i.parent_issue_id AND w.branch=wr.target_branch AND w.archived=0)))",
    )
    .bind(workspace)
    .bind(repo)
    .bind(new_base)
    .fetch_one(pool)
    .await?;
    if locked || new_base.starts_with("hivedeck/verify/") {
        return Err(invalid(
            "Cannot redirect a stacked or inherited workspace. Start a separate task.",
        ));
    }
    Ok(())
}

pub async fn guard(pool: &SqlitePool, workspace: Uuid) -> Result<(), ApiError> {
    let blocked:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM workspace_repos WHERE workspace_id=? AND target_branch LIKE 'hivedeck/verify/%' UNION ALL SELECT 1 FROM issue_workspaces l JOIN issues i ON i.id=l.issue_id WHERE l.workspace_id=? AND json_extract(i.extension_metadata,'$.task_origin.mode')='verification')").bind(workspace).bind(workspace).fetch_one(pool).await?;
    if blocked {
        return Err(invalid(
            "Verification workspace is pinned. Create a separate code issue to ship fixes.",
        ));
    }
    Ok(())
}

// A manual Done must not bypass the existing stacked merge workflow.
// Direct squash updates the child ref to the merge commit as well.
pub async fn check_child_landed(pool: &SqlitePool, issue: Uuid) -> Result<(), ApiError> {
    let rows:Vec<(String,String,String,Option<String>,String)>=sqlx::query_as(
        "SELECT r.path,w.branch,wr.target_branch,w.container_ref,r.name
         FROM issues i JOIN issue_workspaces l ON l.issue_id=i.id JOIN workspaces w ON w.id=l.workspace_id
         JOIN workspace_repos wr ON wr.workspace_id=w.id JOIN repos r ON r.id=wr.repo_id
         JOIN issue_workspaces parent ON parent.issue_id=i.parent_issue_id JOIN workspaces pw ON pw.id=parent.workspace_id AND pw.branch=wr.target_branch
         JOIN workspace_repos pr ON pr.workspace_id=pw.id AND pr.repo_id=r.id
         WHERE i.id=? AND w.archived=0 AND pw.archived=0").bind(issue).fetch_all(pool).await?;
    for (path, child, target, container, name) in rows {
        if let Some(dir) = container {
            let wt = std::path::Path::new(&dir).join(name);
            if wt.exists()
                && !git(
                    &wt.to_string_lossy(),
                    &["status", "--porcelain", "--untracked-files=normal"],
                )
                .await?
                .is_empty()
            {
                return Err(invalid("Child workspace still has uncommitted changes"));
            }
        }
        git(
            &path,
            &[
                "merge-base",
                "--is-ancestor",
                &format!("refs/heads/{child}"),
                &format!("refs/heads/{target}"),
            ],
        )
        .await
        .map_err(|_| invalid("Merge child changes into the parent branch before Done"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn origin_validates_project_and_blocks_shipping_without_blocking_source() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_str().unwrap();
        git(path, &["init", "-b", "source"]).await.unwrap();
        let commit = [
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.org",
            "commit",
            "--allow-empty",
            "-m",
            "test",
        ];
        git(path, &commit).await.unwrap();
        let revision = git(path, &["rev-parse", "HEAD"]).await.unwrap();
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(
            "CREATE TABLE issues(id,project_id,simple_id,extension_metadata,parent_issue_id);
          CREATE TABLE workspaces(id,branch,archived,kind,container_ref);
          CREATE TABLE repos(id,path,name);
          CREATE TABLE workspace_repos(workspace_id,repo_id,target_branch);
          CREATE TABLE issue_workspaces(issue_id,workspace_id);",
        )
        .execute(&pool)
        .await
        .unwrap();
        let id = Uuid::new_v4();
        let src = Uuid::new_v4();
        let project = Uuid::new_v4();
        sqlx::query("INSERT INTO repos VALUES(?,?,'repo')")
            .bind(src)
            .bind(path)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO issues VALUES(?,?,'A-1','{}',NULL)")
            .bind(src)
            .bind(project)
            .execute(&pool)
            .await
            .unwrap();
        for q in [
            "INSERT INTO workspaces VALUES(?1,'source',0,NULL,NULL)",
            "INSERT INTO workspace_repos VALUES(?1,?1,'main')",
            "INSERT INTO issue_workspaces VALUES(?1,?1)",
        ] {
            sqlx::query(sqlx::AssertSqlSafe(q))
                .bind(src)
                .execute(&pool)
                .await
                .unwrap();
        }
        let mut meta = serde_json::json!({"task_origin":{"mode":"verification","source_issue_id":src,"source_workspace_id":src,"repo_id":src,"revision":revision}});
        assert!(
            normalize(&pool, id, id, None, &Value::Null, &mut meta)
                .await
                .is_err()
        );
        assert!(
            normalize(&pool, id, project, Some(src), &Value::Null, &mut meta)
                .await
                .is_err()
        );
        normalize(&pool, id, project, None, &Value::Null, &mut meta)
            .await
            .unwrap();
        assert_eq!(meta["task_origin"]["source_key"], "A-1");
        assert!(
            normalize(&pool, id, project, None, &meta, &mut serde_json::json!({}))
                .await
                .is_err()
        );
        sqlx::query("INSERT INTO issues VALUES(?,?,'A-2',?,NULL)")
            .bind(id)
            .bind(project)
            .bind(meta.to_string())
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO issue_workspaces VALUES(?1,?1)")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        guard(&pool, src).await.unwrap();
        assert!(guard(&pool, id).await.is_err());
        sqlx::query("UPDATE issues SET parent_issue_id=?,extension_metadata='{}' WHERE id=?")
            .bind(src)
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO workspaces VALUES(?,'child',0,NULL,NULL)")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO workspace_repos VALUES(?,?,'source')")
            .bind(id)
            .bind(src)
            .execute(&pool)
            .await
            .unwrap();
        git(path, &["checkout", "-b", "child"]).await.unwrap();
        check_child_landed(&pool, id).await.unwrap();
        git(path, &commit).await.unwrap();
        assert!(guard_retarget(&pool, id, src, "main").await.is_err());
        assert!(check_child_landed(&pool, id).await.is_err());
        git(path, &["branch", "-f", "source", "HEAD"])
            .await
            .unwrap();
        check_child_landed(&pool, id).await.unwrap();
    }

    #[tokio::test]
    async fn origin_pin_survives_source_advance_and_followup_waits() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_str().unwrap();
        git(path, &["init", "-b", "main"]).await.unwrap();
        let commit = [
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.org",
            "commit",
            "--allow-empty",
            "-m",
            "test",
        ];
        git(path, &commit).await.unwrap();
        git(path, &["checkout", "-b", "source"]).await.unwrap();
        git(path, &commit).await.unwrap();
        let revision = git(path, &["rev-parse", "HEAD"]).await.unwrap();
        let mut o = Origin {
            mode: Mode::Verification,
            source_issue_id: Uuid::new_v4(),
            source_workspace_id: Uuid::new_v4(),
            repo_id: Uuid::new_v4(),
            revision,
            source_key: "A-1".into(),
            source_branch: "source".into(),
        };
        let id = Uuid::new_v4();
        let pin = o.base(path, id, "main").await.unwrap();
        git(path, &commit).await.unwrap();
        assert_eq!(pin, o.base(path, id, "main").await.unwrap());
        git(path, &["branch", "-f", &pin, "HEAD"]).await.unwrap();
        assert!(o.base(path, id, "main").await.is_err());
        o.mode = Mode::FollowUp;
        assert!(o.base(path, id, "main").await.is_err());
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE merges(workspace_id BLOB,repo_id BLOB,target_branch_name TEXT,merge_type TEXT,merge_commit TEXT)").execute(&pool).await.unwrap();
        let landed = git(path, &["rev-parse", "main"]).await.unwrap();
        sqlx::query("INSERT INTO merges VALUES(?,?,'main','direct',?)")
            .bind(o.source_workspace_id)
            .bind(o.repo_id)
            .bind(landed)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(o.resolve(&pool, path, id, "main").await.unwrap(), "main");
        git(path, &["branch", "-f", "main", "HEAD"]).await.unwrap();
        assert_eq!(o.base(path, id, "main").await.unwrap(), "main");
    }
}
