use std::{
    collections::BTreeMap,
    path::{Component, Path, PathBuf},
};

use axum::{
    Json, Router,
    body::Body,
    extract::{Path as AxumPath, Query, Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
};
use chrono::{DateTime, Utc};
use db::models::issue_workspace::IssueWorkspace;
use deployment::Deployment;
use serde::{Deserialize, Serialize};
use tower::ServiceExt;
use tower_http::services::ServeFile;
use utils::response::ApiResponse;
use uuid::Uuid;

#[derive(Serialize)]
struct Artifact {
    path: String,
    name: String,
    mime: String,
    size: u64,
    execution_id: Uuid,
    created_at: DateTime<Utc>,
}

#[derive(Deserialize)]
struct ArtifactQuery {
    path: Option<String>,
}

type Error = (StatusCode, String);

fn io_error(error: std::io::Error) -> Error {
    let status = if error.kind() == std::io::ErrorKind::NotFound {
        StatusCode::NOT_FOUND
    } else {
        StatusCode::INTERNAL_SERVER_ERROR
    };
    (status, error.to_string())
}

fn resolve(issue_dir: &Path, path: &str) -> Result<PathBuf, Error> {
    let relative = Path::new(path);
    if relative.as_os_str().is_empty()
        || !relative
            .components()
            .all(|component| matches!(component, Component::Normal(_)))
    {
        return Err((StatusCode::BAD_REQUEST, "Invalid artifact path".into()));
    }
    if !issue_dir
        .symlink_metadata()
        .map_err(io_error)?
        .file_type()
        .is_dir()
    {
        return Err((StatusCode::BAD_REQUEST, "Invalid issue directory".into()));
    }
    let root = issue_dir.canonicalize().map_err(io_error)?;
    let mut current = root.clone();
    for component in relative.components() {
        current.push(component);
        if current
            .symlink_metadata()
            .map_err(io_error)?
            .file_type()
            .is_symlink()
        {
            return Err((StatusCode::BAD_REQUEST, "Invalid artifact path".into()));
        }
    }
    let target = root.join(relative).canonicalize().map_err(io_error)?;
    if !target.starts_with(&root) || !target.is_file() {
        return Err((StatusCode::BAD_REQUEST, "Invalid artifact path".into()));
    }
    Ok(target)
}

// Only skip runtime trees. A file named Preferences, a .log report or a
// directory named chrome may itself be a valid deliverable.
fn should_skip_artifact_dir(dir: &Path) -> bool {
    matches!(
        dir.file_name().and_then(|n| n.to_str()),
        Some(
            "node_modules"
                | "target"
                | "main-target"
                | ".git"
                | ".next"
                | "dist"
                | ".turbo"
                | ".cache"
                | "__pycache__"
                | ".pytest_cache"
                | ".venv"
        )
    ) || (dir.join("Local State").is_file()
        && (dir.join("Default").is_dir()
            || dir.join("Last Version").is_file()
            || dir.join("Variations").is_file()))
        || (dir.join("Preferences").is_file()
            && (dir.join("Secure Preferences").is_file() || dir.join("GPUCache").is_dir()))
}

fn skip_transient_file(path: &Path) -> bool {
    matches!(
        path.file_name().and_then(|n| n.to_str()),
        Some(
            ".DS_Store"
                | "Thumbs.db"
                | "SingletonCookie"
                | "SingletonLock"
                | "SingletonSocket"
                | "DevToolsActivePort"
        )
    ) || matches!(
        path.extension().and_then(|e| e.to_str()),
        Some("crdownload" | "tmp" | "pyc")
    )
}

fn collect(
    issue_dir: &Path,
    dir: &Path,
    execution_id: Uuid,
    files: &mut Vec<Artifact>,
) -> Result<(), Error> {
    for entry in std::fs::read_dir(dir).map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        let kind = entry.file_type().map_err(io_error)?;
        if kind.is_dir() {
            if should_skip_artifact_dir(&entry.path()) {
                continue;
            }
            collect(issue_dir, &entry.path(), execution_id, files)?;
        } else if kind.is_file() {
            let path = entry.path();
            if skip_transient_file(&path) {
                continue;
            }
            let metadata = match entry.metadata() {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                result => result.map_err(io_error)?,
            };
            let relative = path
                .strip_prefix(issue_dir)
                .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
            files.push(Artifact {
                path: relative.to_string_lossy().into_owned(),
                name: entry.file_name().to_string_lossy().into_owned(),
                mime: mime_guess::from_path(&path)
                    .first_or_octet_stream()
                    .to_string(),
                size: metadata.len(),
                execution_id,
                created_at: metadata
                    .modified()
                    .or_else(|_| metadata.created())
                    .map(DateTime::<Utc>::from)
                    .map_err(io_error)?,
            });
        }
    }
    Ok(())
}

fn list(issue_dir: &Path) -> Result<Vec<Artifact>, Error> {
    let mut files = Vec::new();
    match issue_dir.symlink_metadata() {
        Ok(metadata) if !metadata.file_type().is_dir() => {
            return Err((StatusCode::BAD_REQUEST, "Invalid issue directory".into()));
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(files),
        Err(error) => return Err(io_error(error)),
        _ => {}
    }
    let entries = match std::fs::read_dir(issue_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(files),
        Err(error) => return Err(io_error(error)),
    };
    for entry in entries {
        let entry = entry.map_err(io_error)?;
        if entry.file_type().map_err(io_error)?.is_dir()
            && let Ok(execution_id) = entry.file_name().to_string_lossy().parse()
        {
            collect(issue_dir, &entry.path(), execution_id, &mut files)?;
        }
    }
    files.sort_by(|left, right| {
        right
            .created_at
            .cmp(&left.created_at)
            .then_with(|| left.path.cmp(&right.path))
    });
    Ok(files)
}

async fn issue_list(
    AxumPath(issue_id): AxumPath<Uuid>,
) -> Result<Json<ApiResponse<Vec<Artifact>>>, Error> {
    let dir = utils::path::artifacts_dir()
        .map_err(io_error)?
        .join(issue_id.to_string());
    // Search, group counts and selection need the complete sorted metadata.
    // The UI pages the rendered files within each execution.
    let files = tokio::task::spawn_blocking(move || list(&dir))
        .await
        .map_err(|e| io_error(std::io::Error::other(e)))??;
    Ok(Json(ApiResponse::success(files)))
}

async fn global_list() -> Result<Json<ApiResponse<BTreeMap<Uuid, Vec<Artifact>>>>, Error> {
    tokio::task::spawn_blocking(global_list_blocking)
        .await
        .map_err(|e| io_error(std::io::Error::other(e)))?
}

fn global_list_blocking() -> Result<Json<ApiResponse<BTreeMap<Uuid, Vec<Artifact>>>>, Error> {
    let root = utils::path::artifacts_dir().map_err(io_error)?;
    let mut issues = BTreeMap::new();
    match std::fs::read_dir(&root) {
        Ok(entries) => {
            for entry in entries {
                let entry = entry.map_err(io_error)?;
                if entry.file_type().map_err(io_error)?.is_dir()
                    && let Ok(issue_id) = entry.file_name().to_string_lossy().parse()
                {
                    let files = list(&entry.path())?;
                    if !files.is_empty() {
                        issues.insert(issue_id, files);
                    }
                }
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(io_error(error)),
    }
    Ok(Json(ApiResponse::success(issues)))
}

async fn file(
    AxumPath(issue_id): AxumPath<Uuid>,
    Query(query): Query<ArtifactQuery>,
    request: Request,
) -> Result<Response, Error> {
    let path = query
        .path
        .ok_or((StatusCode::BAD_REQUEST, "Missing path".into()))?;
    let issue_dir = utils::path::artifacts_dir()
        .map_err(io_error)?
        .join(issue_id.to_string());
    let target = resolve(&issue_dir, &path)?;
    let response = ServeFile::new(&target)
        .oneshot(request.map(Body::new))
        .await
        .unwrap_or_else(|error| match error {});
    Ok(secure_artifact_response(
        response.into_response(),
        Some(&target),
    ))
}

fn is_inline_text_extension(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "txt"
            | "log"
            | "md"
            | "markdown"
            | "json"
            | "jsonl"
            | "ndjson"
            | "csv"
            | "tsv"
            | "xml"
            | "toml"
            | "yaml"
            | "yml"
            | "ts"
            | "tsx"
            | "js"
            | "jsx"
            | "mjs"
            | "cjs"
            | "rs"
            | "py"
            | "swift"
            | "kt"
            | "kts"
            | "dart"
            | "go"
            | "rb"
            | "php"
            | "java"
            | "c"
            | "cpp"
            | "h"
            | "hpp"
            | "cs"
            | "vue"
            | "svelte"
            | "astro"
            | "proto"
            | "graphql"
            | "gql"
            | "css"
            | "scss"
            | "less"
            | "sh"
            | "zsh"
            | "bash"
            | "sql"
            | "srt"
            | "vtt"
            | "ass"
            | "ini"
            | "conf"
            | "env"
    )
}

fn secure_artifact_response(mut response: Response, target: Option<&Path>) -> Response {
    let ext = target
        .and_then(|p| p.extension())
        .and_then(|e| e.to_str())
        .unwrap_or("");
    let current_ct = response
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);

    let needs_text_override = is_inline_text_extension(ext)
        && matches!(
            current_ct
                .as_deref()
                .map(str::to_ascii_lowercase)
                .as_deref(),
            None | Some("application/octet-stream") | Some("video/mp2t")
        );

    if needs_text_override {
        let mime = match ext.to_ascii_lowercase().as_str() {
            "md" | "markdown" => "text/markdown; charset=utf-8",
            "json" => "application/json; charset=utf-8",
            _ => "text/plain; charset=utf-8",
        };
        if let Ok(val) = mime.parse() {
            response
                .headers_mut()
                .insert(axum::http::header::CONTENT_TYPE, val);
        }
    } else if let Some(ct_str) = current_ct {
        let lower = ct_str.to_ascii_lowercase();
        let needs_utf8 = (lower.starts_with("text/")
            || lower.starts_with("application/json")
            || lower.starts_with("application/javascript"))
            && !lower.contains("charset=");
        if needs_utf8 && let Ok(updated) = format!("{ct_str}; charset=utf-8").parse() {
            response
                .headers_mut()
                .insert(axum::http::header::CONTENT_TYPE, updated);
        }
    }

    if !response
        .headers()
        .contains_key(axum::http::header::CONTENT_DISPOSITION)
        && let Some(file_name) = target.and_then(|p| p.file_name()).and_then(|n| n.to_str())
    {
        let sanitized: String = file_name
            .chars()
            .filter(|c| !matches!(c, '"' | '\r' | '\n' | '\\'))
            .collect();
        if !sanitized.is_empty()
            && let Ok(val) = format!("inline; filename=\"{sanitized}\"").parse()
        {
            response
                .headers_mut()
                .insert(axum::http::header::CONTENT_DISPOSITION, val);
        }
    }

    response.headers_mut().insert(
        axum::http::header::CONTENT_SECURITY_POLICY,
        "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src data:"
            .parse()
            .unwrap(),
    );
    response.headers_mut().insert(
        axum::http::header::X_CONTENT_TYPE_OPTIONS,
        "nosniff".parse().unwrap(),
    );
    response
}

async fn delete(
    AxumPath(issue_id): AxumPath<Uuid>,
    Query(query): Query<ArtifactQuery>,
) -> Result<Json<ApiResponse<()>>, Error> {
    let issue_dir = utils::path::artifacts_dir()
        .map_err(io_error)?
        .join(issue_id.to_string());
    if let Some(path) = query.path {
        std::fs::remove_file(resolve(&issue_dir, &path)?).map_err(io_error)?;
    } else if issue_dir
        .symlink_metadata()
        .map_err(io_error)?
        .file_type()
        .is_dir()
    {
        std::fs::remove_dir_all(issue_dir).map_err(io_error)?;
    } else {
        return Err((StatusCode::BAD_REQUEST, "Invalid issue directory".into()));
    }
    Ok(Json(ApiResponse::success(())))
}

pub fn router<S: Clone + Send + Sync + 'static>() -> Router<S> {
    Router::new()
        .route("/artifacts", get(global_list))
        .route(
            "/issues/{issue_id}/artifacts",
            get(issue_list).delete(delete),
        )
        .route("/issues/{issue_id}/artifacts/file", get(file))
}

fn sandboxed_preview_response(mut response: Response, target: &Path) -> Response {
    let ext = target
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let current_ct = response
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);

    if (ext == "html" || ext == "htm")
        && current_ct
            .as_deref()
            .is_none_or(|ct| !ct.to_ascii_lowercase().starts_with("text/html"))
    {
        if let Ok(val) = "text/html; charset=utf-8".parse() {
            response
                .headers_mut()
                .insert(axum::http::header::CONTENT_TYPE, val);
        }
    } else if let Some(ct_str) = current_ct {
        let lower = ct_str.to_ascii_lowercase();
        let needs_utf8 = (lower.starts_with("text/")
            || lower.starts_with("application/json")
            || lower.starts_with("application/javascript"))
            && !lower.contains("charset=");
        if needs_utf8 && let Ok(updated) = format!("{ct_str}; charset=utf-8").parse() {
            response
                .headers_mut()
                .insert(axum::http::header::CONTENT_TYPE, updated);
        }
    }

    if !response
        .headers()
        .contains_key(axum::http::header::CONTENT_DISPOSITION)
        && let Some(file_name) = target.file_name().and_then(|n| n.to_str())
    {
        let sanitized: String = file_name
            .chars()
            .filter(|c| !matches!(c, '"' | '\r' | '\n' | '\\'))
            .collect();
        if !sanitized.is_empty()
            && let Ok(val) = format!("inline; filename=\"{sanitized}\"").parse()
        {
            response
                .headers_mut()
                .insert(axum::http::header::CONTENT_DISPOSITION, val);
        }
    }

    response.headers_mut().insert(
        axum::http::header::CONTENT_SECURITY_POLICY,
        "sandbox allow-scripts allow-forms allow-modals; default-src 'self' https: http: data: blob: 'unsafe-inline' 'unsafe-eval'; img-src * data: blob:; font-src * data:; style-src * 'unsafe-inline'; media-src * data: blob:; connect-src 'none'"
            .parse()
            .unwrap(),
    );
    response.headers_mut().insert(
        axum::http::header::X_CONTENT_TYPE_OPTIONS,
        "nosniff".parse().unwrap(),
    );
    response
}

async fn preview_file(
    AxumPath((workspace_id, rel_path)): AxumPath<(Uuid, String)>,
    State(deployment): State<crate::DeploymentImpl>,
    request: Request,
) -> Result<Response, Error> {
    let trimmed_rel = rel_path.trim_start_matches(['/', '\\']);
    let root = utils::path::artifacts_dir().map_err(io_error)?;

    let issue_id =
        IssueWorkspace::find_issue_and_project_by_workspace(&deployment.db().pool, workspace_id)
            .await
            .ok()
            .flatten()
            .map(|(iid, _)| iid);

    let mut candidates = Vec::new();
    if let Some(iid) = issue_id {
        candidates.push(root.join(iid.to_string()).join(workspace_id.to_string()));
        candidates.push(root.join(iid.to_string()));
    }
    candidates.push(
        root.join(workspace_id.to_string())
            .join(workspace_id.to_string()),
    );
    candidates.push(root.join(workspace_id.to_string()));

    let mut target: Option<PathBuf> = None;
    for dir in candidates {
        if !dir.is_dir() {
            continue;
        }
        match resolve(&dir, trimmed_rel) {
            Ok(resolved) => {
                target = Some(resolved);
                break;
            }
            Err((StatusCode::BAD_REQUEST, msg)) => {
                return Err((StatusCode::BAD_REQUEST, msg));
            }
            Err(_) => continue,
        }
    }

    let Some(target) = target else {
        return Err((StatusCode::NOT_FOUND, "Artifact not found".into()));
    };

    let response = ServeFile::new(&target)
        .oneshot(request.map(Body::new))
        .await
        .unwrap_or_else(|error| match error {});
    Ok(sandboxed_preview_response(
        response.into_response(),
        &target,
    ))
}

pub fn preview_router(deployment: &crate::DeploymentImpl) -> Router {
    Router::new()
        .route("/{workspace_id}/{*rel_path}", get(preview_file))
        .layer(axum::middleware::from_fn(
            crate::middleware::log_server_errors,
        ))
        .with_state(deployment.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::to_bytes,
        http::{Request, header},
    };

    #[test]
    fn artifacts_filter_profiles_without_losing_deliverables_after_500() {
        let temp = tempfile::tempdir().unwrap();
        let run = temp.path().join(Uuid::new_v4().to_string());
        let profile = run.join("any-name");
        std::fs::create_dir_all(profile.join("Default")).unwrap();
        std::fs::write(profile.join("Local State"), b"{}").unwrap();
        let chrome = run.join("chrome");
        std::fs::create_dir_all(&chrome).unwrap();
        std::fs::write(chrome.join("Preferences"), b"example").unwrap();
        std::fs::write(run.join("pending.crdownload"), b"").unwrap();
        for i in 0..501 {
            std::fs::write(run.join(format!("{i}.png")), b"").unwrap();
        }
        let report = run.join("qa.md");
        std::fs::File::create(&report)
            .unwrap()
            .set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(10))
            .unwrap();
        let before = list(temp.path()).unwrap();
        assert_eq!(before.len(), 503);
        assert_eq!(before[0].name, "qa.md");
        assert!(before.iter().any(|a| a.name == "Preferences"));
        std::fs::write(profile.join("Default/Preferences"), b"{}").unwrap();
        let after = list(temp.path()).unwrap();
        assert_eq!(
            serde_json::to_value(before).unwrap(),
            serde_json::to_value(after).unwrap()
        );
        assert!(profile.join("Default/Preferences").is_file());
    }

    #[test]
    fn artifact_responses_are_sandboxed_and_not_sniffed() {
        let mut raw = Response::new(Body::empty());
        raw.headers_mut()
            .insert(header::CONTENT_TYPE, "text/markdown".parse().unwrap());
        let response = secure_artifact_response(raw, Some(Path::new("/tmp/audit.md")));
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            "text/markdown; charset=utf-8"
        );
        assert_eq!(
            response.headers()[header::CONTENT_DISPOSITION],
            "inline; filename=\"audit.md\""
        );
        assert!(
            response.headers()[header::CONTENT_SECURITY_POLICY]
                .to_str()
                .unwrap()
                .contains("sandbox")
        );
        assert_eq!(
            response.headers()[header::X_CONTENT_TYPE_OPTIONS],
            "nosniff"
        );

        let mut swift_raw = Response::new(Body::empty());
        swift_raw.headers_mut().insert(
            header::CONTENT_TYPE,
            "application/octet-stream".parse().unwrap(),
        );
        let swift_resp = secure_artifact_response(swift_raw, Some(Path::new("/tmp/vision.swift")));
        assert_eq!(
            swift_resp.headers()[header::CONTENT_TYPE],
            "text/plain; charset=utf-8"
        );
        assert_eq!(
            swift_resp.headers()[header::CONTENT_DISPOSITION],
            "inline; filename=\"vision.swift\""
        );
    }

    #[tokio::test]
    async fn lists_validates_serves_and_removes_artifacts() {
        let temp = tempfile::tempdir().unwrap();
        let issue = temp.path().join(Uuid::new_v4().to_string());
        let execution = Uuid::new_v4();
        let dir = issue.join(execution.to_string());
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("movie.mp4"), b"0123456789").unwrap();
        let files = list(&issue).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].execution_id, execution);
        assert_eq!(files[0].mime, "video/mp4");
        assert_eq!(files[0].size, 10);
        assert_eq!(
            resolve(&issue, "../movie.mp4").unwrap_err().0,
            StatusCode::BAD_REQUEST
        );
        let target = resolve(&issue, &files[0].path).unwrap();
        let response = ServeFile::new(&target)
            .oneshot(
                Request::builder()
                    .header(header::RANGE, "bytes=0-3")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.headers()[header::CONTENT_TYPE], "video/mp4");
        std::fs::remove_file(target).unwrap();
        assert!(list(&issue).unwrap().is_empty());
    }

    #[tokio::test]
    async fn api_preserves_artifacts_after_workspace_cleanup_and_deletes_only_requested_files() {
        let issue_id = Uuid::new_v4();
        let execution_id = Uuid::new_v4();
        let issue_dir = utils::path::artifacts_dir()
            .unwrap()
            .join(issue_id.to_string());
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(issue_dir.clone());
        let dir = issue_dir.join(execution_id.to_string());
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("movie.mp4"), b"0123456789").unwrap();
        std::fs::write(dir.join("report.txt"), b"report").unwrap();
        let app = router::<()>();
        let base = format!("/issues/{issue_id}/artifacts");
        let relative = format!("{execution_id}/movie.mp4");

        let response = app
            .clone()
            .oneshot(Request::builder().uri(&base).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let json: serde_json::Value =
            serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        let items = json["data"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        assert!(
            items[0]["created_at"].as_str().unwrap() >= items[1]["created_at"].as_str().unwrap()
        );
        let movie = items.iter().find(|item| item["path"] == relative).unwrap();
        assert_eq!(movie["name"], "movie.mp4");
        assert_eq!(movie["mime"], "video/mp4");
        assert_eq!(movie["size"], 10);
        assert_eq!(movie["execution_id"], execution_id.to_string());
        assert!(movie["created_at"].is_string());

        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("{base}/file?path={relative}"))
                    .header(header::RANGE, "bytes=2-5")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            &to_bytes(response.into_body(), usize::MAX).await.unwrap()[..],
            b"2345"
        );
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("{base}/file?path=..%2Fsecret"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);

        let workspace = tempfile::tempdir().unwrap();
        std::fs::write(workspace.path().join("worktree-file"), b"temporary").unwrap();
        workspace_manager::WorkspaceManager::cleanup_workspace(workspace.path(), &[])
            .await
            .unwrap();
        assert!(!workspace.path().exists());
        assert_eq!(std::fs::read(dir.join("movie.mp4")).unwrap(), b"0123456789");

        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri(format!("{base}?path={relative}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert!(!dir.join("movie.mp4").exists());
        assert!(dir.join("report.txt").exists());
        let response = app
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri(&base)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert!(!issue_dir.exists());
    }

    #[test]
    fn sandboxed_preview_allows_scripts_with_null_origin_and_blocks_connect() {
        let raw = Response::new(Body::empty());
        let response = sandboxed_preview_response(raw, Path::new("/tmp/mockup.html"));
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            "text/html; charset=utf-8"
        );
        let csp = response.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        assert!(csp.contains("sandbox allow-scripts"));
        assert!(!csp.contains("allow-same-origin"));
        assert!(csp.contains("connect-src 'none'"));
        assert_eq!(
            response.headers()[header::X_CONTENT_TYPE_OPTIONS],
            "nosniff"
        );
    }
}
