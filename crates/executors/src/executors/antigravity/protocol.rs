//! AGY extends the ACP schema bundled with HiveDeck. Decode the JSON-RPC
//! envelope here and pass standard content and permissions to the shared ACP client.
use super::Antigravity;
use crate::{
    command::CommandParts,
    env::ExecutionEnv,
    executors::{
        ExecutorError, ExecutorExitResult, SpawnedChild,
        acp::{AcpClient, AcpEvent},
    },
};
use agent_client_protocol as acp;
use serde_json::{Value, json};
use std::{io, path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{ChildStdin, ChildStdout, Command},
    sync::{mpsc, oneshot},
};
use tokio_util::sync::CancellationToken;
use workspace_utils::command_ext::GroupSpawnNoWindowExt;

fn servers(env: &ExecutionEnv) -> Vec<Value> {
    let pairs = |vars: &std::collections::BTreeMap<String, String>, headers: bool| {
        vars.iter()
            .map(|(name, key)| {
                let raw = env
                    .get(key)
                    .cloned()
                    .unwrap_or_else(|| format!("${{{key}}}"));
                let value = if headers
                    && name.eq_ignore_ascii_case("authorization")
                    && !raw.to_ascii_lowercase().starts_with("bearer ")
                {
                    format!("Bearer {raw}")
                } else {
                    raw
                };
                json!({"name":name,"value":value})
            })
            .collect::<Vec<_>>()
    };
    env.mcp_servers
        .iter()
        .map(|s| {
            if s.transport == "http" {
                json!({"name":s.name,"type":"http","url":s.url,"headers":pairs(&s.headers,true)})
            } else {
                json!({"name":s.name,"command":s.command,"args":s.args,"env":pairs(&s.env,false)})
            }
        })
        .collect()
}

pub(super) async fn spawn(
    agent: &Antigravity,
    cmd: CommandParts,
    cwd: &Path,
    prompt: String,
    session: Option<&str>,
    env: &ExecutionEnv,
) -> Result<SpawnedChild, ExecutorError> {
    let (program, args) = cmd.into_resolved().await?;
    let (sandbox, skip) = agent.launch_permissions(env);
    for (flag, enabled) in [
        ("--sandbox", sandbox),
        ("--dangerously-skip-permissions", skip),
    ] {
        let mut flags = args.iter().filter(|a| a.starts_with(flag));
        if flags.next().map(String::as_str) != enabled.then_some(flag) || flags.next().is_some() {
            return Err(io::Error::other("Configure AGY permissions through the profile").into());
        }
    }
    let mut command = Command::new(program);
    command
        .args(args)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .current_dir(cwd);
    let env = env.clone().with_profile(&agent.cmd);
    env.apply_to_command(&mut command);
    let mut child = command.group_spawn_no_window()?;
    let input = child
        .inner()
        .stdin
        .take()
        .ok_or_else(|| io::Error::other("Missing AGY stdin"))?;
    let output = child
        .inner()
        .stdout
        .take()
        .ok_or_else(|| io::Error::other("Missing AGY stdout"))?;
    let mut writer = crate::stdout_dup::create_stdout_pipe_writer(&mut child)?;
    let (tx, mut rx) = mpsc::unbounded_channel();
    let (exit, done) = oneshot::channel();
    let cancel = CancellationToken::new();
    let stop = cancel.clone();
    let mode = agent.mode(&env);
    let mut conn = Connection {
        input,
        lines: BufReader::new(output).lines(),
        has_approvals: agent.approvals.is_some(),
        client: AcpClient::new(tx.clone(), agent.approvals.clone(), cancel.clone()),
        tx: tx.clone(),
        id: 0,
        session: session.map(str::to_owned),
        mode,
        model: agent.model.clone(),
        effort: agent.effort.clone(),
        captain: env.agy_captain_mcp,
        usage: TurnUsage::default(),
    };
    let cwd = cwd.to_owned();
    tokio::spawn(async move {
        let forward = tokio::spawn(async move {
            while let Some(event) = rx.recv().await {
                let line = format!("{event}\n");
                if writer
                    .write_all(
                        crate::agent_input::redact_images(&line)
                            .trim_end()
                            .as_bytes(),
                    )
                    .await
                    .is_err()
                    || writer.write_all(b"\n").await.is_err()
                {
                    break;
                }
            }
            let _ = writer.flush().await;
        });
        let result = tokio::select! {
            _=stop.cancelled()=>Err(io::Error::other("AGY cancelled")),
            result=conn.run(&cwd,&env,prompt)=>result,
        };
        let status = match result {
            Ok(()) => ExecutorExitResult::Success,
            Err(err) => {
                let _ = tx.send(AcpEvent::Error(err.to_string()));
                ExecutorExitResult::Failure
            }
        };
        drop(tx);
        // Keep stdin open until the buffered events and logical exit status
        // are delivered. EOF can otherwise race an RPC failure with exit(0).
        drop(conn.client);
        drop(conn.tx);
        let _ = forward.await;
        let _ = exit.send(status);
        drop(conn.input);
    });
    Ok(SpawnedChild {
        child,
        exit_signal: Some(done),
        cancel: Some(cancel),
        steer: None,
    })
}

struct Connection {
    input: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    client: AcpClient,
    has_approvals: bool,
    tx: mpsc::UnboundedSender<AcpEvent>,
    id: u64,
    session: Option<String>,
    mode: &'static str,
    model: Option<String>,
    effort: Option<String>,
    captain: bool,
    usage: TurnUsage,
}

// AGY 1.6.1 reports cumulative counters for this prompt, including in
// intermediate notifications. The used context is a separate gauge.
#[derive(Default)]
struct TurnUsage {
    used: u32,
    size: u32,
    input: Option<u32>,
    output: Option<u32>,
    read: Option<u32>,
    write: Option<u32>,
}

impl TurnUsage {
    fn update(
        &mut self,
        update: &Value,
        final_usage: &Value,
        model: Option<String>,
    ) -> crate::logs::TokenUsageInfo {
        let count = |v: &Value| v.as_u64().and_then(|n| u32::try_from(n).ok());
        self.used = count(&update["used"]).unwrap_or(self.used);
        self.size = count(&update["size"]).unwrap_or(self.size);
        let counters = update
            .pointer("/_meta/antigravity/turnUsage")
            .unwrap_or(final_usage);
        self.input = count(&counters["inputTokens"]).or(self.input);
        self.output = count(&counters["outputTokens"]).or(self.output);
        self.read = count(&counters["cachedReadTokens"]).or(self.read);
        self.write = count(&counters["cachedWriteTokens"]).or(self.write);

        // inputTokens excludes cache reads and writes. thoughtTokens is
        // already part of outputTokens. Never add totalTokens to either.
        let fallback = [self.input, self.read, self.write, self.output]
            .into_iter()
            .flatten()
            .fold(0, u32::saturating_add);
        crate::logs::TokenUsageInfo {
            total_tokens: if self.used == 0 && final_usage.is_object() {
                fallback
            } else {
                self.used
            },
            model_context_window: if self.size > 0 { self.size } else { 1_000_000 },
            input_tokens: self.input,
            output_tokens: self.output,
            cache_read_tokens: self.read,
            cache_creation_tokens: self.write,
            model,
        }
    }
}

fn internal_permission(call: &Value, plan: bool) -> bool {
    let args = &call["args"];
    call["name"] == "call_mcp_tool"
        && args["ServerName"] == "hivekanban"
        && args["ToolName"]
            .as_str()
            .is_some_and(|name| crate::permissions::captain_tools(plan).any(|t| t == name))
}

impl Connection {
    async fn run(&mut self, cwd: &Path, env: &ExecutionEnv, prompt: String) -> io::Result<()> {
        let session = tokio::time::timeout(Duration::from_secs(60), self.open(cwd, env))
            .await
            .map_err(|_| io::Error::other("AGY ACP session setup timed out"))??;
        let mut blocks = vec![json!({"type":"text","text":prompt})];
        blocks.extend(env.images.iter().map(|i| i.acp_block()));
        let result = self
            .request(
                "session/prompt",
                json!({"sessionId":session,"prompt":blocks}),
            )
            .await?;
        if result["usage"].is_object() {
            let info = self
                .usage
                .update(&Value::Null, &result["usage"], self.model.clone());
            self.emit(AcpEvent::Usage(info));
        }
        match result["stopReason"].as_str() {
            Some("end_turn") => Ok(()),
            other => Err(io::Error::other(format!(
                "AGY ACP stopped: {}",
                other.unwrap_or("unknown")
            ))),
        }
    }

    async fn open(&mut self, cwd: &Path, env: &ExecutionEnv) -> io::Result<String> {
        self.request(
            "initialize",
            json!({"protocolVersion":1,"clientCapabilities":{}}),
        )
        .await?;
        let mut params = json!({"cwd":cwd,"mcpServers":servers(env)});
        let session = if let Some(id) = self.session.clone() {
            params["sessionId"] = json!(id);
            self.request("session/load", params).await?;
            id
        } else {
            self.request("session/new", params).await?["sessionId"]
                .as_str()
                .ok_or_else(|| io::Error::other("AGY returned no session ID"))?
                .to_owned()
        };
        self.session = Some(session.clone());
        self.emit(AcpEvent::SessionStart(session.clone()));
        if let Some(model) = self.model.clone().filter(|m| !m.is_empty()) {
            self.request(
                "session/set_model",
                json!({"sessionId":session,"modelId":model}),
            )
            .await?;
        }
        if let Some(effort) = self.effort.clone().filter(|e| !e.is_empty()) {
            self.request(
                "session/set_config_option",
                json!({"sessionId":session,"configId":"thought_level","value":effort}),
            )
            .await?;
        }
        self.request(
            "session/set_mode",
            json!({"sessionId":session,"modeId":self.mode}),
        )
        .await?;
        Ok(session)
    }

    fn emit(&self, event: AcpEvent) {
        let _ = self.tx.send(event);
    }

    async fn send(&mut self, msg: Value) -> io::Result<()> {
        let mut data = serde_json::to_vec(&msg)?;
        data.push(b'\n');
        self.input.write_all(&data).await
    }

    async fn request(&mut self, method: &str, params: Value) -> io::Result<Value> {
        self.id += 1;
        self.send(json!({"jsonrpc":"2.0","method":method,"params":params,"id":self.id}))
            .await?;
        while let Some(line) = self.lines.next_line().await? {
            let mut msg: Value = serde_json::from_str(&line)?;
            let id = msg["id"].clone();
            let params = msg["params"].take();
            let current = self
                .session
                .as_deref()
                .is_some_and(|sid| params["sessionId"] == sid);
            match msg["method"].as_str() {
                // HiveDeck already has the previous turns. AGY replays them
                // synchronously before acknowledging session/load.
                Some("session/update") if current && method != "session/load" => {
                    self.update(params)?;
                }
                Some("session/request_permission")
                    if current && method == "session/prompt" && !id.is_null() =>
                {
                    let answer = self.permission(params).await?;
                    self.send(json!({"jsonrpc":"2.0","id":id,"result":answer}))
                        .await?;
                }
                Some(_) if !id.is_null() => {
                    let error = json!({"code":-32601,"message":"Unsupported client request"});
                    self.send(json!({"jsonrpc":"2.0","id":id,"error":error}))
                        .await?;
                }
                None if id == self.id => {
                    if let Some(error) = msg.get("error") {
                        let reason = error["message"].as_str().unwrap_or("RPC failed");
                        return Err(io::Error::other(format!("AGY {method}: {reason}")));
                    }
                    return Ok(msg["result"].take());
                }
                _ => {}
            }
        }
        Err(io::Error::other(format!(
            "AGY disconnected during {method}"
        )))
    }

    async fn permission(&self, mut params: Value) -> io::Result<Value> {
        let call = &params["toolCall"];
        if self.captain
            && internal_permission(call, self.mode == "plan")
            && let Some(choice) = params["options"]
                .as_array()
                .and_then(|opts| opts.iter().find(|o| o["kind"] == "allow_once"))
        {
            return Ok(json!({"outcome":{"outcome":"selected","optionId":choice["optionId"]}}));
        }
        if !self.has_approvals {
            return Ok(json!({"outcome":{"outcome":"cancelled"}}));
        }
        let call = &mut params["toolCall"];
        if call["rawInput"].is_null() {
            call["rawInput"] = call["args"].clone();
        }
        let req = serde_json::from_value(params)?;
        let result = self
            .client
            .resolve_permission(req)
            .await
            .map_err(|e| io::Error::other(e.to_string()))?;
        Ok(serde_json::to_value(result)?)
    }

    fn update(&mut self, params: Value) -> io::Result<()> {
        let u = &params["update"];
        match u["sessionUpdate"].as_str() {
            Some("usage_update") => {
                let info = self.usage.update(u, &Value::Null, self.model.clone());
                self.emit(AcpEvent::Usage(info));
            }
            Some("config_option_update") => {
                if let Some(opts) = u["configOptions"].as_array() {
                    let value = |k: &str| {
                        opts.iter()
                            .find(|x| x["id"] == k)?
                            .get("currentValue")?
                            .as_str()
                    };
                    if let Some(m) = value("model") {
                        self.model = Some(match value("thought_level") {
                            Some(e) => format!("{m}-{e}"),
                            None => m.to_owned(),
                        });
                    }
                }
            }
            // Titles belong to AGY. HiveDeck maintains the workspace title.
            Some("session_info_update") => {}
            Some(
                "agent_message_chunk"
                | "agent_thought_chunk"
                | "tool_call"
                | "tool_call_update"
                | "plan",
            ) => {
                let n: acp::SessionNotification = serde_json::from_value(params)?;
                if let Ok(event) = AcpEvent::try_from(n) {
                    self.emit(event)
                }
            }
            _ => {}
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::executors::StandardCodingAgentExecutor;
    use std::sync::Arc;
    use workspace_utils::{log_msg::LogMsg, msg_store::MsgStore};

    #[test]
    fn live_usage_replaces_cumulative_snapshots_and_survives_replay() {
        let mut state = TurnUsage::default();
        let context = json!({"used":21277,"size":1048576});
        let initial = state.update(&context, &Value::Null, None);
        assert_eq!(initial.cache_read_tokens, None);
        let first = json!({"used":21277,"_meta":{"antigravity":{"turnUsage":{"inputTokens":13293,"outputTokens":7984,"cachedReadTokens":0}}}});
        assert_eq!(
            state.update(&first, &Value::Null, None).cache_read_tokens,
            Some(0)
        );
        let counters = json!({"inputTokens":35929,"outputTokens":11467,"cachedReadTokens":13294,"cachedWriteTokens":0,"thoughtTokens":11283,"totalTokens":60690});
        let live = json!({"used":39413,"_meta":{"antigravity":{"turnUsage":counters}}});
        for info in [
            state.update(&live, &Value::Null, None),
            state.update(&live, &Value::Null, None),
            state.update(&json!({"used":39413}), &Value::Null, None),
            state.update(&Value::Null, &counters, None),
            state.update(&Value::Null, &json!({}), None),
        ] {
            assert_eq!(info.total_tokens, 39413);
            assert_eq!(info.model_context_window, 1048576);
            assert_eq!(info.input_tokens, Some(35929));
            assert_eq!(info.output_tokens, Some(11467));
            assert_eq!(info.cache_read_tokens, Some(13294));
            assert_eq!(info.cache_creation_tokens, Some(0));
        }
        let final_only = TurnUsage::default().update(
            &Value::Null,
            &json!({"inputTokens":12,"outputTokens":3,"cachedReadTokens":80,"cachedWriteTokens":5}),
            None,
        );
        assert_eq!(final_only.total_tokens, 100);
    }

    #[test]
    fn captain_only_grants_verified_internal_operations() {
        let mut call = json!({"name":"call_mcp_tool","args":{"ServerName":"hivekanban","ToolName":"list_issues"}});
        assert!(internal_permission(&call, true));
        call["args"]["ToolName"] = json!("start_workspace");
        assert!(!internal_permission(&call, true));
        assert!(internal_permission(&call, false));
        call["args"]["ServerName"] = json!("external");
        assert!(!internal_permission(&call, false));
        call["args"]["ServerName"] = json!("hivekanban");
        call["args"]["ToolName"] = json!("respond_to_approval");
        assert!(!internal_permission(&call, false));
    }

    #[tokio::test]
    async fn replay_legacy_and_acp_history_without_duplicate_answers() {
        let agent: Antigravity = serde_json::from_str("{}").unwrap();
        let chunk = "Nội dung 🐝\n".repeat(128);
        let answer = chunk.repeat(100);
        for legacy in [true, false] {
            let store = Arc::new(MsgStore::new());
            if legacy {
                store.push_stdout("{\"conversation_id\":\"saved\", \"event\":\"init\"}\n");
                store.push_stdout(format!("{}\n",json!({"event":"result","result":{"conversation_id":"saved","status":"SUCCESS","response":answer}})));
            } else {
                store.push_stdout(format!("{}\n", AcpEvent::SessionStart("saved".into())));
                for _ in 0..100 {
                    store.push_stdout(format!(
                        "{}\n",
                        json!({"Message":{"type":"text","text":chunk}})
                    ));
                }
            }
            store.push_finished();
            for h in agent.normalize_logs(store.clone(), Path::new("/repo")) {
                h.await.unwrap();
            }
            let history = store.get_history();
            assert!(
                history
                    .iter()
                    .any(|m| matches!(m,LogMsg::SessionId(id) if id=="saved"))
            );
            let mut replies = vec![];
            for msg in history {
                if let LogMsg::JsonPatch(p) = msg
                    && let Some((_, entry)) =
                        crate::logs::utils::patch::extract_normalized_entry_from_patch(&p)
                    && matches!(
                        entry.entry_type,
                        crate::logs::NormalizedEntryType::AssistantMessage
                    )
                {
                    replies.push(entry.content);
                }
            }
            assert_eq!(replies.len(), 1, "legacy={legacy}");
            assert!(replies[0] == answer);
        }
    }
}
