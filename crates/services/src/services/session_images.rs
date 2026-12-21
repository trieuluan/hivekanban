//! Session snapshots for transient images. Only successful normalized tool events
//! populate the cache. Client-supplied paths can look up a snapshot, never create one.
use futures::{StreamExt, stream::BoxStream};
use json_patch::PatchOperation;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
};
use utils::{execution_logs::process_logs_session_dir, log_msg::LogMsg};
use uuid::Uuid;

const MAX_BYTES: u64 = 16 * 1024 * 1024;
const SESSION_BYTES: u64 = 256 * 1024 * 1024;

fn image(path: &str) -> bool {
    let p = Path::new(path);
    p.is_absolute()
        && path.len() <= 4096
        && !path.chars().any(char::is_control)
        && !p.components().any(|c| matches!(c, Component::ParentDir))
        && matches!(
            mime_guess::from_path(p).first_raw(),
            Some(
                "image/jpeg"
                    | "image/png"
                    | "image/gif"
                    | "image/webp"
                    | "image/avif"
                    | "image/bmp"
                    | "image/x-icon"
                    | "image/vnd.microsoft.icon"
                    | "image/tiff"
            )
        )
}

fn collect(value: &Value, paths: &mut Vec<String>, depth: u8, budget: &mut usize) {
    if depth > 7 || *budget == 0 || paths.len() >= 8 {
        return;
    }
    *budget -= 1;
    match value {
        Value::String(s) if s.len() <= 65536 => {
            let s = s.trim();
            if image(s) {
                paths.push(s.to_owned())
            } else if s.starts_with(['{', '['])
                && let Ok(v) = serde_json::from_str(s)
            {
                collect(&v, paths, depth + 1, budget)
            }
        }
        Value::Array(a) => {
            for v in a.iter().take(24) {
                collect(v, paths, depth + 1, budget)
            }
        }
        Value::Object(o) => {
            for key in [
                "path",
                "image_path",
                "imagePath",
                "output_path",
                "savedPath",
                "screenshots",
                "cases",
                "png",
                "structuredContent",
                "content",
                "text",
                "result",
            ] {
                if let Some(v) = o.get(key) {
                    collect(v, paths, depth + 1, budget)
                }
            }
        }
        _ => {}
    }
}

pub(super) fn candidates(msg: &LogMsg) -> Vec<String> {
    let mut paths = Vec::new();
    let LogMsg::JsonPatch(patch) = msg else {
        return paths;
    };
    for op in &patch.0 {
        let v = match op {
            PatchOperation::Add(a) => &a.value,
            PatchOperation::Replace(r) => &r.value,
            _ => continue,
        };
        let entry = &v["content"]["entry_type"];
        if v["type"] != "NORMALIZED_ENTRY"
            || entry["type"] != "tool_use"
            || entry["status"]["status"] != "success"
        {
            continue;
        }
        let a = &entry["action_type"];
        match a["action"].as_str() {
            Some("file_edit")
                if !a["changes"]
                    .as_array()
                    .and_then(|list| list.last())
                    .is_some_and(|last| last["action"] == "write") =>
            {
                continue;
            }
            Some("file_read" | "file_edit") => {
                if let Some(path) = a["path"].as_str().filter(|s| image(s)) {
                    paths.push(path.to_owned())
                }
            }
            Some("tool") => {
                let name = a["tool_name"]
                    .as_str()
                    .unwrap_or_default()
                    .rsplit([':', '.', '/'])
                    .next()
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                if [
                    "screenshot",
                    "preview_qa",
                    "generate_image",
                    "image_generation",
                    "imagegen",
                ]
                .iter()
                .any(|key| name == *key || name.ends_with(&format!("_{key}")))
                {
                    collect(&a["result"]["value"], &mut paths, 0, &mut 96);
                }
            }
            _ => {}
        }
    }
    paths
}

fn cache_dir(session: Uuid) -> PathBuf {
    process_logs_session_dir(session).join("image-previews")
}

fn cache_path(session: Uuid, execution: Uuid, path: &str) -> PathBuf {
    cache_dir(session).join(format!("{:x}-{execution}", Sha256::digest(path.as_bytes())))
}

pub async fn cached(session: Uuid, execution: Option<Uuid>, path: &str) -> Option<tokio::fs::File> {
    if !image(path) {
        return None;
    }
    let dir = cache_dir(session);
    if !tokio::fs::symlink_metadata(&dir).await.ok()?.is_dir() {
        return None;
    }
    let key = if let Some(id) = execution {
        cache_path(session, id, path)
    } else {
        // Older links and standalone Workbench tabs have no execution ID.
        // Do not guess when two runs used the same temporary file name.
        let prefix = format!("{:x}-", Sha256::digest(path.as_bytes()));
        let mut files = tokio::fs::read_dir(dir).await.ok()?;
        let mut found = None;
        while let Some(file) = files.next_entry().await.ok()? {
            if file.file_name().to_string_lossy().starts_with(&prefix) {
                if found.is_some() {
                    return None;
                }
                found = Some(file.path())
            }
        }
        found?
    };
    let meta = tokio::fs::symlink_metadata(&key).await.ok()?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return None;
    }
    tokio::fs::File::open(key).await.ok()
}

const NATIVE_ROOTS: &[(&str, &str)] = &[
    (".gemini/antigravity-cli/brain", "scratch"),
    (".gemini/antigravity/brain", "scratch"),
    (".codex/generated_images", ""),
    (".claude/image-cache", ""),
    (".gemini/tmp", ""),
    (".qwen/tmp", ""),
];

pub fn private_scratch(path: &Path) -> bool {
    let home = utils::path::expand_tilde("~");
    NATIVE_ROOTS
        .iter()
        .any(|(root, _)| path.starts_with(home.join(root)))
}

// Use exact session components. Never accept an executor's entire home, or
// follow a symlink under a scratch directory into another session.
fn allowed(path: &Path, home: &Path, native: Option<&str>) -> bool {
    if let Some(id) = native.filter(|s| {
        !s.is_empty()
            && s.len() <= 128
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    }) {
        for &(parent, sub) in NATIVE_ROOTS {
            if path.starts_with(home.join(parent).join(id).join(sub)) {
                return no_links(home, path);
            }
        }
    }
    if NATIVE_ROOTS
        .iter()
        .any(|(root, _)| path.starts_with(home.join(root)))
    {
        return false;
    }
    [std::env::temp_dir(), PathBuf::from("/tmp")]
        .iter()
        .any(|dir| {
            if !dir.is_absolute() {
                return false;
            }
            let Ok(root) = dir.canonicalize() else {
                return false;
            };
            let Ok(rest) = path.strip_prefix(dir).or_else(|_| path.strip_prefix(&root)) else {
                return false;
            };
            no_links(&root, &root.join(rest))
        })
}
fn no_links(root: &Path, path: &Path) -> bool {
    let Ok(rest) = path.strip_prefix(root) else {
        return false;
    };
    let mut cursor = root.to_owned();
    for component in rest.components() {
        if !matches!(component, Component::Normal(_)) {
            return false;
        }
        cursor.push(component);
        if !cursor.symlink_metadata().is_ok_and(|m| !m.is_symlink()) {
            return false;
        }
    }
    true
}

fn snapshot(path: &Path, key: &Path, home: &Path, native: Option<&str>) -> io::Result<()> {
    if key.exists() || !allowed(path, home, native) {
        return Ok(());
    }
    // The log writer and the WebSocket can observe the same completion.
    // Serialize the quota check and atomic publication on the blocking pool.
    static WRITER: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = WRITER.lock().unwrap_or_else(|err| err.into_inner());
    if key.exists() {
        return Ok(());
    }
    let meta = path.metadata()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_BYTES {
        return Ok(());
    }
    let dir = key.parent().unwrap();
    std::fs::create_dir_all(dir)?;
    if dir.symlink_metadata()?.is_symlink() {
        return Ok(());
    }
    let mut total = meta.len();
    for (index, file) in dir.read_dir()?.enumerate() {
        if index >= 1024 {
            return Ok(());
        }
        total = total.saturating_add(file?.metadata()?.len());
        if total > SESSION_BYTES {
            return Ok(());
        }
    }
    let mut file = std::fs::File::open(path)?.take(MAX_BYTES + 1);
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    let n = io::copy(&mut file, &mut tmp)?;
    if n == meta.len() && n <= MAX_BYTES {
        tmp.flush()?;
        tmp.persist_noclobber(key).map_err(|e| e.error)?;
    }
    Ok(())
}

// Gate both live delivery and historical replay on capture so a lazy <img>
// cannot race the background log writer. Ordinary patches never touch SQLite.
pub(super) fn preview_stream(
    stream: BoxStream<'static, io::Result<LogMsg>>,
    pool: sqlx::SqlitePool,
    execution: Uuid,
) -> BoxStream<'static, io::Result<LogMsg>> {
    stream
        .then(move |item| {
            let pool = pool.clone();
            async move {
                if let Ok(msg) = &item {
                    let paths = candidates(msg);
                    if !paths.is_empty() {
                        let owner = sqlx::query_as::<_, (Uuid, Option<String>)>(
                            "SELECT e.session_id,t.agent_session_id FROM execution_processes e
                         LEFT JOIN coding_agent_turns t ON t.execution_process_id=e.id
                         WHERE e.id=? AND NOT e.dropped",
                        )
                        .bind(execution)
                        .fetch_optional(&pool)
                        .await;
                        if let Ok(Some((session, native))) = owner {
                            capture(session, execution, native, paths).await;
                        }
                    }
                }
                item
            }
        })
        .boxed()
}

// Capture successful tool results even with no UI subscribed. Keep disk I/O
// off the raw-log critical path; a full queue is recovered on history replay.
pub(super) fn background(
    session: Uuid,
    execution: Uuid,
) -> tokio::sync::mpsc::Sender<(Option<String>, Vec<String>)> {
    let (tx, mut rx) = tokio::sync::mpsc::channel(128);
    tokio::spawn(async move {
        while let Some((native, paths)) = rx.recv().await {
            capture(session, execution, native, paths).await;
        }
    });
    tx
}
async fn capture(session: Uuid, execution: Uuid, native: Option<String>, paths: Vec<String>) {
    let _ = tokio::task::spawn_blocking(move || {
        let home = utils::path::expand_tilde("~");
        for path in paths {
            if let Err(err) = snapshot(
                Path::new(&path),
                &cache_path(session, execution, &path),
                &home,
                native.as_deref(),
            ) {
                tracing::debug!(%session,%err,"Could not snapshot session image");
            }
        }
    })
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use executors::logs::{
        ActionType, NormalizedEntry, NormalizedEntryType, ToolStatus,
        utils::patch::ConversationPatch,
    };
    fn read(path: &Path, status: ToolStatus) -> LogMsg {
        let entry = NormalizedEntry {
            timestamp: None,
            metadata: None,
            content: String::new(),
            entry_type: NormalizedEntryType::ToolUse {
                tool_name: "Read".into(),
                status,
                action_type: ActionType::FileRead {
                    path: path.to_string_lossy().into_owned(),
                },
            },
        };
        LogMsg::JsonPatch(ConversationPatch::add_normalized_entry(1, entry))
    }
    #[test]
    fn rejects_untrusted_paths_and_failed_tools() {
        let home = tempfile::tempdir().unwrap();
        let frames = home
            .path()
            .join(".gemini/antigravity-cli/brain/session/scratch/frames");
        std::fs::create_dir_all(&frames).unwrap();
        let path = frames.join("f_1309.5.jpg");
        std::fs::write(&path, b"test").unwrap();
        assert_eq!(candidates(&read(&path, ToolStatus::Success)).len(), 1);
        assert!(candidates(&read(&path, ToolStatus::Failed)).is_empty());
        assert!(candidates(&read(&path.with_extension("svg"), ToolStatus::Success)).is_empty());
        assert!(!image(frames.join("../secret.jpg").to_str().unwrap()));
        assert!(!allowed(&path, home.path(), Some("other")));
        assert!(!allowed(&path, home.path(), None));
        assert!(allowed(&path, home.path(), Some("session")));
        #[cfg(unix)]
        {
            let link = frames.join("link.jpg");
            std::os::unix::fs::symlink(&path, &link).unwrap();
            assert!(!allowed(&link, home.path(), Some("session")));
        }
    }
    #[test]
    fn snapshot_survives_deletion_and_replay() {
        let home = tempfile::tempdir().unwrap();
        let dir = home
            .path()
            .join(".gemini/antigravity-cli/brain/test/scratch");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.jpg");
        let key = home.path().join("cache/key");
        std::fs::write(&path, b"initial").unwrap();
        snapshot(&path, &key, home.path(), Some("test")).unwrap();
        std::fs::remove_file(&path).unwrap();
        snapshot(&path, &key, home.path(), Some("test")).unwrap();
        assert_eq!(std::fs::read(key).unwrap(), b"initial");
    }
    #[tokio::test]
    async fn shared_stream_captures_only_for_owning_session() -> anyhow::Result<()> {
        use executors::executors::BaseCodingAgent;
        let db = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await?;
        sqlx::migrate!("../db/migrations").run(&db).await?;
        let temp = tempfile::tempdir()?;
        for agent in BaseCodingAgent::all() {
            for role in ["captain", "crew"] {
                let session = Uuid::new_v4();
                let id = Uuid::new_v4();
                sqlx::query("INSERT INTO workspaces(id,branch,kind) VALUES(?,'demo',?)")
                    .bind(session)
                    .bind((role == "captain").then_some("orchestrator"))
                    .execute(&db)
                    .await?;
                sqlx::query("INSERT INTO sessions(id,workspace_id,executor) VALUES(?1,?1,?2)")
                    .bind(session)
                    .bind(agent.to_string())
                    .execute(&db)
                    .await?;
                sqlx::query(
                    "INSERT INTO execution_processes(id,session_id,status) VALUES(?,?,'completed')",
                )
                .bind(id)
                .bind(session)
                .execute(&db)
                .await?;
                let path = temp.path().join(format!("{agent:?}-{role}.png"));
                std::fs::write(&path, b"payload")?;
                let patch = read(&path, ToolStatus::Success);
                // Background capture must work even with no websocket subscriber.
                let store = std::sync::Arc::new(utils::msg_store::MsgStore::new());
                store.push(patch.clone());
                store.push_finished();
                let stores = std::collections::HashMap::from([(id, store)]);
                super::super::execution_process::spawn_stream_raw_logs_to_storage(
                    std::sync::Arc::new(tokio::sync::RwLock::new(stores)),
                    db::DBService { pool: db.clone() },
                    id,
                    session,
                )
                .await?;
                tokio::time::timeout(std::time::Duration::from_secs(3), async {
                    while cached(session, Some(id), path.to_str().unwrap())
                        .await
                        .is_none()
                    {
                        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
                    }
                })
                .await?;
                std::fs::remove_file(&path)?;
                let stream = futures::stream::iter([Ok(patch), Ok(LogMsg::Finished)]).boxed();
                let mut stream = preview_stream(stream, db.clone(), id);
                assert!(matches!(
                    stream.next().await,
                    Some(Ok(LogMsg::JsonPatch(_)))
                ));
                let path = path.to_str().unwrap();
                assert!(cached(session, Some(id), path).await.is_some());
                assert!(cached(session, None, path).await.is_some());
                let other = Uuid::new_v4();
                assert!(cached(session, Some(other), path).await.is_none());
                std::fs::write(cache_path(session, other, path), b"other")?;
                assert!(cached(session, None, path).await.is_none());
                assert_eq!(std::fs::read(cache_path(session, id, path))?, b"payload");
                assert!(cached(Uuid::new_v4(), Some(id), path).await.is_none());
                super::super::execution_process::remove_session_process_logs(session).await?;
                assert!(cached(session, Some(id), path).await.is_none());
            }
        }
        Ok(())
    }
}
