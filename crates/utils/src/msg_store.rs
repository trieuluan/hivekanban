use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, RwLock},
    time::Duration,
};

use futures::{StreamExt, future};
use json_patch::PatchOperation;
use tokio::{
    sync::{broadcast, watch},
    task::JoinHandle,
};
use tokio_stream::wrappers::{BroadcastStream, errors::BroadcastStreamRecvError};

use crate::{log_msg::LogMsg, stream_lines::LinesStreamExt};

// 100 MB Limit
const HISTORY_BYTES: usize = 100000 * 1024;

#[derive(Clone)]
struct StoredMsg {
    msg: LogMsg,
    bytes: usize,
    revision: u64,
}

struct Inner {
    // Keep each normalized entry at its original position in replay order.
    history: BTreeMap<u64, StoredMsg>,
    slots: HashMap<usize, u64>,
    active_tools: crate::tool_activity::ActiveTools,
    revision: u64,
    finished: bool,
    total_bytes: usize,
}

pub struct MsgStore {
    inner: RwLock<Inner>,
    sender: broadcast::Sender<LogMsg>,
    changed: watch::Sender<()>,
}

fn normalized_index(patch: &json_patch::Patch) -> Option<usize> {
    let (path, value) = match patch.0.as_slice() {
        [PatchOperation::Add(op)] => (&op.path, &op.value),
        [PatchOperation::Replace(op)] => (&op.path, &op.value),
        _ => return None,
    };
    if value.get("type")?.as_str()? != "NORMALIZED_ENTRY" {
        return None;
    }
    path.strip_prefix("/entries/")?.parse().ok()
}

impl Default for MsgStore {
    fn default() -> Self {
        Self::new()
    }
}

impl MsgStore {
    pub fn new() -> Self {
        let (sender, _) = broadcast::channel(100000);
        Self {
            inner: RwLock::new(Inner {
                history: BTreeMap::new(),
                slots: HashMap::new(),
                active_tools: Default::default(),
                revision: 0,
                finished: false,
                total_bytes: 0,
            }),
            sender,
            changed: watch::channel(()).0,
        }
    }

    pub fn push(&self, mut msg: LogMsg) {
        let mut inner = self.inner.write().unwrap();
        // Serialize publication with subscribe + snapshot. Raw consumers still
        // receive every original operation, including intermediate tool states.
        if self.sender.receiver_count() > 0 {
            let _ = self.sender.send(msg.clone());
        }
        inner.revision += 1;
        let revision = inner.revision;
        let mut position = revision;
        let changed = matches!(msg, LogMsg::JsonPatch(_) | LogMsg::Finished);
        if matches!(msg, LogMsg::Finished) {
            inner.finished = true;
        }
        if let LogMsg::JsonPatch(patch) = &mut msg {
            if let Some(index) = normalized_index(patch) {
                if let Some(&slot) = inner.slots.get(&index) {
                    position = slot;
                }
                if let [PatchOperation::Replace(op)] = patch.0.as_mut_slice() {
                    // A reconnect needs a complete entry, even if the initial
                    // add fell out of the byte budget.
                    patch.0[0] = PatchOperation::Add(json_patch::AddOperation {
                        path: op.path.clone(),
                        value: op.value.take(),
                    });
                }
                if let [PatchOperation::Add(op)] = patch.0.as_slice() {
                    inner.active_tools.update(index, &op.value["content"]);
                }
                inner.slots.insert(index, position);
            } else if let [PatchOperation::Remove(op)] = patch.0.as_slice()
                && let Some(id) = op
                    .path
                    .strip_prefix("/entries/")
                    .and_then(|s| s.parse::<usize>().ok())
            {
                // Normalized IDs are monotonic. Removing a stale tool entry
                // does not invalidate a response streaming under another ID.
                inner.slots.remove(&id);
                inner.active_tools.remove(id);
            } else {
                // A structural patch can re-index the array. Do not merge across it.
                inner.slots.clear();
                inner.active_tools = Default::default();
            }
        }
        let bytes = msg.approx_bytes();
        if let Some(old) = inner.history.insert(
            position,
            StoredMsg {
                msg,
                bytes,
                revision,
            },
        ) {
            inner.total_bytes -= old.bytes;
        }
        inner.total_bytes += bytes;
        while inner.total_bytes > HISTORY_BYTES && inner.history.len() > 1 {
            let Some((key, item)) = inner.history.pop_first() else {
                break;
            };
            inner.total_bytes -= item.bytes;
            if let LogMsg::JsonPatch(p) = item.msg
                && let Some(index) = normalized_index(&p)
                && inner.slots.get(&index) == Some(&key)
            {
                inner.slots.remove(&index);
                inner.active_tools.remove(index);
            }
        }
        drop(inner);
        if changed {
            self.changed.send_replace(());
        }
    }

    /// Subscribers read the latest revisions rather than queuing every
    /// intermediate full-text frame on a slow socket. A final wake always
    /// flushes outstanding updates before Finished.
    pub fn normalized_stream(
        self: &Arc<Self>,
    ) -> futures::stream::BoxStream<'static, std::io::Result<LogMsg>> {
        let state = (self.clone(), self.changed.subscribe(), 0u64, false, None);
        futures::stream::unfold(state, |(store, mut rx, after, done, deadline)| async move {
            if done {
                return None;
            }
            if let Some(deadline) = deadline {
                rx.changed().await.ok()?;
                if !store.inner.read().unwrap().finished {
                    tokio::time::sleep_until(deadline).await;
                }
            }
            rx.borrow_and_update();
            let (rev, finished, large, mut batch) = {
                let inner = store.inner.read().unwrap();
                let mut large = false;
                let mut batch = Vec::new();
                for (&slot, item) in &inner.history {
                    if item.revision <= after {
                        continue;
                    }
                    if let LogMsg::JsonPatch(p) = &item.msg {
                        let mut patch = p.clone();
                        if slot <= after
                            && let [PatchOperation::Add(op)] = patch.0.as_mut_slice()
                        {
                            patch.0[0] = PatchOperation::Replace(json_patch::ReplaceOperation {
                                path: op.path.clone(),
                                value: op.value.take(),
                            });
                        }
                        large |= item.bytes >= 16 * 1024;
                        batch.push(Ok(LogMsg::JsonPatch(patch)));
                    }
                }
                (inner.revision, inner.finished, large, batch)
            };
            if finished {
                batch.push(Ok(LogMsg::Finished));
            }
            // Sample large Markdown/HTML responses more slowly. The first
            // snapshot and a completed stream are never delayed.
            let pause = Duration::from_millis(if large { 400 } else { 75 });
            let next = (
                store,
                rx,
                rev,
                finished,
                Some(tokio::time::Instant::now() + pause),
            );
            Some((futures::stream::iter(batch), next))
        })
        .flatten()
        .fuse()
        .boxed()
    }

    // Convenience
    pub fn push_stdout<S: Into<String>>(&self, s: S) {
        self.push(LogMsg::Stdout(s.into()));
    }

    pub fn push_patch(&self, patch: json_patch::Patch) {
        self.push(LogMsg::JsonPatch(patch));
    }

    pub fn push_session_id(&self, session_id: String) {
        self.push(LogMsg::SessionId(session_id));
    }

    pub fn push_message_id(&self, id: String) {
        self.push(LogMsg::MessageId(id));
    }

    pub fn push_finished(&self) {
        self.push(LogMsg::Finished);
    }

    pub fn get_receiver(&self) -> broadcast::Receiver<LogMsg> {
        self.sender.subscribe()
    }

    /// Read the end of each pipe independently, without cloning the full
    /// history of tool outputs and normalized patches on process exit.
    pub fn stdio_tail(&self, limit: usize) -> (String, String) {
        let inner = self.inner.read().unwrap();
        let mut stdout = String::new();
        let mut stderr = String::new();
        let (mut out_left, mut err_left) = (limit, limit);
        for item in inner.history.values().rev() {
            let (buf, left, chunk) = match &item.msg {
                LogMsg::Stderr(s) if err_left > 0 => (&mut stderr, &mut err_left, s),
                LogMsg::Stdout(s) if out_left > 0 => (&mut stdout, &mut out_left, s),
                _ => continue,
            };
            let start = chunk.ceil_char_boundary(chunk.len().saturating_sub(*left));
            buf.insert_str(0, &chunk[start..]);
            *left = left.saturating_sub(chunk.len());
            if err_left == 0 && out_left == 0 {
                break;
            }
        }
        (stdout, stderr)
    }

    /// Inspect only the newest meaningful normalized entry, without copying the history.
    pub fn latest_activity(&self) -> Option<serde_json::Value> {
        self.latest_normalized(|entry| match entry["entry_type"]["type"].as_str() {
            Some("token_usage_info" | "heartbeat" | "loading") => None,
            _ => Some(entry.clone()),
        })
    }

    /// Inspect normalized entries in reverse without cloning the log history.
    pub fn latest_normalized<T>(
        &self,
        select: impl Fn(&serde_json::Value) -> Option<T>,
    ) -> Option<T> {
        let inner = self.inner.read().ok()?;
        for item in inner.history.values().rev() {
            let LogMsg::JsonPatch(patch) = &item.msg else {
                continue;
            };
            for op in patch.0.iter().rev() {
                let value = match op {
                    PatchOperation::Add(op) => &op.value,
                    PatchOperation::Replace(op) => &op.value,
                    _ => continue,
                };
                if value["type"] != "NORMALIZED_ENTRY" {
                    continue;
                }
                if let Some(result) = select(&value["content"]) {
                    return Some(result);
                }
            }
        }
        None
    }

    pub fn active_tool(&self) -> Option<crate::tool_activity::ToolActivity> {
        let inner = self.inner.read().ok()?;
        if inner.finished {
            return None;
        }
        inner.active_tools.current()
    }

    pub fn get_history(&self) -> Vec<LogMsg> {
        self.inner
            .read()
            .unwrap()
            .history
            .values()
            .map(|s| s.msg.clone())
            .collect()
    }

    /// History then live, as `LogMsg`.
    pub fn history_plus_stream(
        &self,
    ) -> futures::stream::BoxStream<'static, Result<LogMsg, std::io::Error>> {
        let (history, rx) = {
            let inner = self.inner.read().unwrap();
            (
                inner
                    .history
                    .values()
                    .map(|item| item.msg.clone())
                    .collect::<Vec<_>>(),
                self.get_receiver(),
            )
        };

        let hist = futures::stream::iter(history.into_iter().map(Ok::<_, std::io::Error>));
        let live = BroadcastStream::new(rx).filter_map(|res| async move {
            match res {
                Ok(msg) => Some(Ok(msg)),
                Err(BroadcastStreamRecvError::Lagged(n)) => {
                    tracing::error!(
                        skipped = n,
                        "MsgStore broadcast lagged. {n} messages dropped for this subscriber"
                    );
                    None
                }
            }
        });

        Box::pin(hist.chain(live))
    }

    pub fn stdout_chunked_stream(
        &self,
    ) -> futures::stream::BoxStream<'static, Result<String, std::io::Error>> {
        self.history_plus_stream()
            .take_while(|res| future::ready(!matches!(res, Ok(LogMsg::Finished))))
            .filter_map(|res| async move {
                match res {
                    Ok(LogMsg::Stdout(s)) => Some(Ok(s)),
                    _ => None,
                }
            })
            .boxed()
    }

    pub fn stdout_lines_stream(
        &self,
    ) -> futures::stream::BoxStream<'static, std::io::Result<String>> {
        self.stdout_chunked_stream().lines()
    }

    pub fn stderr_chunked_stream(
        &self,
    ) -> futures::stream::BoxStream<'static, Result<String, std::io::Error>> {
        self.history_plus_stream()
            .take_while(|res| future::ready(!matches!(res, Ok(LogMsg::Finished))))
            .filter_map(|res| async move {
                match res {
                    Ok(LogMsg::Stderr(s)) => Some(Ok(s)),
                    _ => None,
                }
            })
            .boxed()
    }

    /// Forward a stream of typed log messages into this store.
    pub fn spawn_forwarder<S, E>(self: Arc<Self>, stream: S) -> JoinHandle<()>
    where
        S: futures::Stream<Item = Result<LogMsg, E>> + Send + 'static,
        E: std::fmt::Display + Send + 'static,
    {
        tokio::spawn(async move {
            tokio::pin!(stream);

            while let Some(next) = stream.next().await {
                match next {
                    Ok(msg) => self.push(msg),
                    Err(e) => self.push(LogMsg::Stderr(format!("stream error: {e}"))),
                }
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(op: &str, id: usize, text: &str) -> LogMsg {
        LogMsg::JsonPatch(serde_json::from_value(serde_json::json!([{"op":op,"path":format!("/entries/{id}"),"value":{"type":"NORMALIZED_ENTRY","content":text}}])).unwrap())
    }

    #[tokio::test]
    async fn normalized_snapshot_and_live_updates_keep_identity() {
        let store = Arc::new(MsgStore::new());
        store.push(entry("add", 0, "a"));
        let mut live = store.normalized_stream();
        let mut raw = store.history_plus_stream();
        let _ = raw.next().await;
        assert!(matches!(live.next().await, Some(Ok(LogMsg::JsonPatch(_)))));
        store.push_stdout("unchanged");
        store.push(entry("add", 1, "tool"));
        for _ in 0..100 {
            store.push(entry("replace", 0, "longer"));
        }
        store.push(entry("replace", 0, "last"));
        store.push_finished();
        assert_eq!(
            raw.take_while(|m| future::ready(!matches!(m, Ok(LogMsg::Finished))))
                .count()
                .await,
            103
        );
        let mut replay = store.normalized_stream();
        for (stream, first) in [(&mut live, "replace"), (&mut replay, "add")] {
            for expected in [
                entry(first, 0, "last"),
                entry("add", 1, "tool"),
                LogMsg::Finished,
            ] {
                let got = stream.next().await.unwrap().unwrap();
                assert_eq!(
                    serde_json::to_value(got).unwrap(),
                    serde_json::to_value(expected).unwrap()
                );
            }
            assert!(stream.next().await.is_none());
            assert!(stream.next().await.is_none());
        }
        assert_eq!(store.get_history().len(), 4);
        assert_eq!(store.stdio_tail(32).0, "unchanged");
        let inner = store.inner.read().unwrap();
        assert_eq!(
            inner.total_bytes,
            inner
                .history
                .values()
                .map(|s| s.msg.approx_bytes())
                .sum::<usize>()
        );
    }

    #[tokio::test]
    async fn slow_reader_gets_latest_text_while_response_is_still_streaming() {
        use tokio::time::timeout;
        let store = Arc::new(MsgStore::new());
        let text = "x".repeat(20_000);
        store.push(entry("add", 61, &text));
        let mut live = store.normalized_stream();
        assert!(matches!(live.next().await, Some(Ok(LogMsg::JsonPatch(_)))));
        for n in 1..=100 {
            store.push(entry("replace", 61, &format!("{text}{n}")));
        }
        let got = timeout(Duration::from_secs(3), live.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let expected = entry("replace", 61, &format!("{text}100"));
        assert_eq!(
            serde_json::to_value(got).unwrap(),
            serde_json::to_value(expected).unwrap()
        );
        store.push_finished();
        assert!(matches!(live.next().await, Some(Ok(LogMsg::Finished))));
    }

    #[test]
    fn normalized_compaction_respects_removes_and_unrelated_patches() {
        let store = MsgStore::new();
        store.push(entry("add", 0, "old"));
        store.push_patch(serde_json::from_str(r#"[{"op":"remove","path":"/entries/0"}]"#).unwrap());
        store.push(entry("add", 0, "new"));
        store.push(entry("add", 0, "duplicate"));
        store.push(entry("replace", 0, "done"));
        for _ in 0..2 {
            store.push_patch(
                serde_json::from_str(r#"[{"op":"replace","path":"/options","value":1}]"#).unwrap(),
            );
        }
        assert_eq!(store.get_history().len(), 5);
    }

    #[test]
    fn board_activity_follows_patches_and_finish() {
        let store = MsgStore::new();
        let patch = |op: &str, status: &str| {
            serde_json::from_value(serde_json::json!([{
                "op":op,"path":"/entries/3","value":{"type":"NORMALIZED_ENTRY","content":{
                    "entry_type":{"type":"tool_use","status":{"status":status},
                    "action_type":{"action":"command_run","command":"cargo test"}}
                }}
            }]))
            .unwrap()
        };
        store.push_patch(patch("add", "created"));
        let first = store.active_tool().unwrap();
        store.push_patch(patch("replace", "created"));
        assert_eq!(first.since, store.active_tool().unwrap().since);
        store.push_patch(patch("replace", "success"));
        assert!(store.active_tool().is_none());
        store.push_patch(patch("add", "created"));
        store.push_patch(serde_json::from_str(r#"[{"op":"remove","path":"/entries/3"}]"#).unwrap());
        assert!(store.active_tool().is_none());
        store.push_patch(patch("add", "created"));
        store.push_finished();
        assert!(store.active_tool().is_none());
    }

    #[test]
    fn stdio_tail_keeps_pipes_separate_and_utf8_intact() {
        let store = MsgStore::new();
        store.push_stdout("earlier");
        store.push(LogMsg::Stderr("one".into()));
        store.push_stdout("đabc");
        store.push(LogMsg::Stderr("two".into()));
        assert_eq!(store.stdio_tail(4), ("abc".into(), "etwo".into()));
    }
}
