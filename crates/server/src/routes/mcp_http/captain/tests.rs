use super::*;
use crate::routes::{
    kanban::{to_api_issue, to_api_status},
    local_kanban::{create_project_record, update_issue_record},
};
use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::{Path, State},
    http::Request,
    routing::get,
};
use db::models::{
    issue::{Issue, NewIssue},
    project_status::ProjectStatus,
};

async fn pool() -> SqlitePool {
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
    pool
}

async fn board(pool: &SqlitePool, key: &str) -> (Issue, Vec<ProjectStatus>) {
    let pid = Uuid::new_v4();
    create_project_record(pool, pid, key, "#123456", None)
        .await
        .unwrap();
    let columns = ProjectStatus::list_by_project(pool, pid).await.unwrap();
    let issue = Issue::create(
        pool,
        NewIssue {
            id: Uuid::new_v4(),
            project_id: pid,
            status_id: columns[1].id,
            title: "Status test",
            description: None,
            priority: None,
            start_date: None,
            target_date: None,
            completed_at: None,
            sort_order: 0.,
            parent_issue_id: None,
            parent_issue_sort_order: None,
            extension_metadata: "{}",
            key,
        },
    )
    .await
    .unwrap();
    (issue, columns)
}

// Use real MCP HTTP, status resolution and database writes. Replace only
// deployment side effects such as cleaning worktrees after a terminal move.
async fn api(pool: &SqlitePool, project: Uuid) -> (u16, tokio::task::JoinHandle<()>) {
    let app = Router::new()
        .route(
            "/api/issues/{id}",
            get(
                |State(pool): State<SqlitePool>, Path(id): Path<Uuid>| async move {
                    let issue = Issue::find_by_id(&pool, id).await.unwrap().unwrap();
                    Json(json!({"success":true,"data":to_api_issue(issue)}))
                },
            )
            .patch(
                |State(pool): State<SqlitePool>,
                 Path(id): Path<Uuid>,
                 Json(req): Json<api_types::UpdateIssueRequest>| async move {
                    let issue = update_issue_record(&pool, id, req).await.unwrap().unwrap();
                    Json(json!({"success":true,"data":{"data":to_api_issue(issue),"txid":1}}))
                },
            ),
        )
        .route(
            "/api/project-statuses",
            get(move |State(pool): State<SqlitePool>| async move {
                let statuses = ProjectStatus::list_by_project(&pool, project)
                    .await
                    .unwrap()
                    .into_iter()
                    .map(to_api_status)
                    .collect::<Vec<_>>();
                Json(json!({"success":true,"data":{"project_statuses":statuses}}))
            }),
        )
        .with_state(pool.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    (
        port,
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() }),
    )
}

async fn call(scope: &Scope<'_>, port: u16, name: &str, mut args: Value) -> Value {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let response = match scope.validate(name, &mut args).await {
        Err(reason) => failure(&json!(42), name, &reason),
        Ok(inventory) => {
            let body = json!({"jsonrpc":"2.0","id":42,"method":"tools/call","params":{"name":name,"arguments":args}});
            let req = Request::post("/mcp/captain/test")
                .header("Content-Type", "application/json")
                .header("Accept", "application/json, text/event-stream")
                .body(Body::from(body.to_string()))
                .unwrap();
            super::super::forward_captain(port, Uuid::new_v4(), scope.plan, inventory, req).await
        }
    };
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    assert_eq!(status, 200, "{bytes:?}");
    let msg: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(msg["id"], 42, "{msg}");
    assert!(msg["result"]["content"][0]["text"].is_string(), "{msg}");
    msg["result"].clone()
}

#[tokio::test]
async fn captain_moves_cards_by_uuid_and_name_and_reopens_them() {
    let pool = pool().await;
    let (issue, cols) = board(&pool, "Alpha").await;
    let (other, foreign) = board(&pool, "Beta").await;
    let scope = Scope {
        pool: &pool,
        project: issue.project_id,
        plan: false,
    };
    let (port, server) = api(&pool, scope.project).await;
    let tool = "update_issue_status";
    for idx in [2, 3, 0, 4, 1, 1] {
        let mut args = json!({"issue_id":issue.id,"status_id":cols[idx].id});
        if idx == 0 {
            args = json!({"issue_id":issue.id,"status_name":"todo"})
        }
        let result = call(&scope, port, tool, args).await;
        assert_ne!(result["isError"], true, "{result}");
        let stored = Issue::find_by_id(&pool, issue.id).await.unwrap().unwrap();
        assert_eq!(stored.status_id, cols[idx].id);
    }
    let custom = ProjectStatus::create(
        &pool,
        Uuid::new_v4(),
        scope.project,
        "Verification",
        "#123456",
        7,
        false,
        false,
    )
    .await
    .unwrap();
    let result = call(
        &scope,
        port,
        tool,
        json!({"issue_id":issue.id,"status_name":custom.name}),
    )
    .await;
    assert_ne!(result["isError"], true, "{result}");
    for args in [
        json!({"issue_id":issue.id,"status_id":foreign[3].id}),
        json!({"issue_id":other.id,"status_name":"Done"}),
        json!({"issue_id":issue.id,"status_name":"missing"}),
        json!({"issue_id":issue.id}),
    ] {
        let result = call(&scope, port, tool, args).await;
        assert_eq!(result["isError"], true, "{result}");
    }
    assert_eq!(
        Issue::find_by_id(&pool, issue.id)
            .await
            .unwrap()
            .unwrap()
            .status_id,
        custom.id
    );
    assert_eq!(
        Issue::find_by_id(&pool, other.id)
            .await
            .unwrap()
            .unwrap()
            .status_id,
        other.status_id
    );
    server.abort();
}

async fn crew(pool: &SqlitePool, issue: &Issue) -> (Uuid, Uuid, Uuid, Uuid) {
    let w = Uuid::new_v4();
    let s = Uuid::new_v4();
    let e = Uuid::new_v4();
    let r = Uuid::new_v4();
    sqlx::query("INSERT INTO workspaces(id,branch) VALUES(?,?)")
        .bind(w)
        .bind(w.to_string())
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO issue_workspaces(id,issue_id,workspace_id) VALUES(?,?,?)")
        .bind(Uuid::new_v4())
        .bind(issue.id)
        .bind(w)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO sessions(id,workspace_id) VALUES(?,?)")
        .bind(s)
        .bind(w)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO execution_processes(id,session_id) VALUES(?,?)")
        .bind(e)
        .bind(s)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO repos(id,path,name,display_name) VALUES(?,?,?,?)")
        .bind(r)
        .bind(r.to_string())
        .bind("app")
        .bind("App")
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO project_repos(project_id,repo_id) VALUES(?,?)")
        .bind(issue.project_id)
        .bind(r)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO workspace_repos(workspace_id,repo_id,target_branch) VALUES(?,?,'main')",
    )
    .bind(w)
    .bind(r)
    .execute(pool)
    .await
    .unwrap();
    (w, s, e, r)
}

#[tokio::test]
async fn project_membership_for_crew_handoffs_and_inventories() {
    let pool = pool().await;
    let (issue, _) = board(&pool, "Alpha").await;
    let (other, _) = board(&pool, "Beta").await;
    let scope = Scope {
        pool: &pool,
        project: issue.project_id,
        plan: false,
    };
    let (w, s, e, r) = crew(&pool, &issue).await;
    let (ow, os, oe, or) = crew(&pool, &other).await;
    for (name, id) in [
        ("list_projects", issue.project_id),
        ("list_repos", r),
        ("list_workspaces", w),
    ] {
        assert_eq!(
            scope.validate(name, &mut json!({})).await.unwrap(),
            HashSet::from([id])
        );
    }
    for (name, mut args) in [
        (
            "create_issue",
            json!({"handoff":{"goal":"review"},"task_origin":{"source_issue_id":issue.id,"source_workspace_id":w,"repo_id":r}}),
        ),
        (
            "start_workspace",
            json!({"issue_id":issue.id,"executor":"CODEX","repositories":[{"repo_id":r}]}),
        ),
        (
            "handoff_workspace",
            json!({"issue_id":issue.id,"session_id":s,"source_execution_id":e}),
        ),
        (
            "read_artifact",
            json!({"issue_id":issue.id,"path":format!("{w}/qa/report.md")}),
        ),
        ("get_execution", json!({"execution_id":e})),
    ] {
        scope.validate(name, &mut args).await.unwrap();
    }
    let mut list = json!({});
    scope.validate("list_issues", &mut list).await.unwrap();
    assert_eq!(list["project_id"], json!(scope.project));
    for (name, mut args, key) in [
        (
            "list_issues",
            json!({"project_id":other.project_id}),
            "project_id",
        ),
        (
            "create_issue",
            json!({"parent_issue_id":other.id}),
            "parent_issue_id",
        ),
        (
            "create_issue",
            json!({"task_origin":{"source_issue_id":issue.id,"source_workspace_id":ow,"repo_id":r}}),
            "source_workspace_id",
        ),
        (
            "start_workspace",
            json!({"issue_id":issue.id,"executor":"CODEX","repositories":[{"repo_id":or}]}),
            "repo_id",
        ),
        (
            "merge_issue",
            json!({"issue_id":issue.id,"workspace_ids":[w,ow]}),
            "workspace_ids",
        ),
        ("get_execution", json!({"execution_id":oe}), "execution_id"),
        (
            "handoff_workspace",
            json!({"session_id":s,"source_execution_id":oe}),
            "source_execution_id",
        ),
        ("run_session_prompt", json!({"session_id":os}), "session_id"),
        (
            "stop_execution",
            json!({"execution_id":"broken"}),
            "execution_id",
        ),
        (
            "create_issue_relationship",
            json!({"issue_id":issue.id,"related_issue_id":other.id}),
            "related_issue_id",
        ),
        (
            "list_pending_approvals",
            json!({"execution_process_id":oe}),
            "execution_process_id",
        ),
        (
            "update_workspace",
            json!({"workspace_id":ow}),
            "workspace_id",
        ),
        ("get_repo", json!({"repo_id":or}), "repo_id"),
        (
            "delete_memory",
            json!({"memory_id":Uuid::new_v4()}),
            "memory_id",
        ),
        (
            "delete_issue_relationship",
            json!({"relationship_id":Uuid::new_v4()}),
            "relationship_id",
        ),
        ("add_issue_tag", json!({"tag_id":Uuid::new_v4()}), "tag_id"),
        (
            "remove_issue_tag",
            json!({"issue_tag_id":Uuid::new_v4()}),
            "issue_tag_id",
        ),
        (
            "cancel_wakeup",
            json!({"wakeup_id":Uuid::new_v4()}),
            "wakeup_id",
        ),
    ] {
        let err = scope.validate(name, &mut args).await.unwrap_err();
        assert!(err.contains(key), "{name}: {err}");
    }
    let plan = Scope {
        plan: true,
        ..scope
    };
    let denial = call(
        &plan,
        0,
        "update_issue_status",
        json!({"issue_id":issue.id,"status_name":"Done"}),
    )
    .await;
    assert_eq!(denial["isError"], true);
    assert!(
        denial["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("read-only")
    );
    assert!(
        plan.validate("get_issue", &mut json!({"issue_id":issue.id}))
            .await
            .is_ok()
    );
}
