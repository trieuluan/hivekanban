use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock},
    time::Duration,
};

use agent_client_protocol::{self as acp, SessionNotification};
use futures::StreamExt;
use regex::Regex;
use serde::Deserialize;
use workspace_utils::{approvals::ApprovalStatus, msg_store::MsgStore};

pub use super::AcpAgentHarness;
use super::AcpEvent;
use crate::{
    approvals::ToolCallMetadata,
    logs::{
        ActionType, FileChange, NormalizedEntry, NormalizedEntryError, NormalizedEntryType,
        TodoItem, ToolResult, ToolResultValueType, ToolStatus as LogToolStatus,
        plain_text_processor::PlainTextLogProcessor,
        stderr_processor::normalize_stderr_logs,
        utils::{
            ConversationPatch, EntryIndexProvider, HeartbeatTracker, is_heartbeat_json,
            shell_command_parsing::CommandCategory,
        },
    },
};

pub fn normalize_logs(
    msg_store: Arc<MsgStore>,
    worktree_path: &Path,
) -> Vec<tokio::task::JoinHandle<()>> {
    normalize_logs_with_suppressed_stderr_patterns(msg_store, worktree_path, &[])
}

pub fn normalize_logs_with_suppressed_stderr_patterns(
    msg_store: Arc<MsgStore>,
    worktree_path: &Path,
    suppressed_stderr_patterns: &[&str],
) -> Vec<tokio::task::JoinHandle<()>> {
    normalize_stream(msg_store, worktree_path, suppressed_stderr_patterns, false)
}

pub(crate) fn normalize_stream(
    msg_store: Arc<MsgStore>,
    worktree_path: &Path,
    suppressed_stderr_patterns: &[&str],
    agy: bool,
) -> Vec<tokio::task::JoinHandle<()>> {
    // stderr normalization
    let entry_index = EntryIndexProvider::start_from(&msg_store);
    let h1 = if agy {
        super::super::antigravity::normalize_agy_stderr_logs(msg_store.clone(), entry_index.clone())
    } else if suppressed_stderr_patterns.is_empty() {
        normalize_stderr_logs(msg_store.clone(), entry_index.clone())
    } else {
        normalize_acp_stderr_logs(
            msg_store.clone(),
            entry_index.clone(),
            suppressed_stderr_patterns
                .iter()
                .map(|pattern| pattern.to_string())
                .collect(),
        )
    };

    // stdout normalization (main loop)
    let worktree_path = worktree_path.to_path_buf();
    let msg_store_stdout = msg_store.clone();
    // Type aliases to simplify complex state types and appease clippy
    let h2 = tokio::spawn(async move {
        let msg_store = msg_store_stdout;
        type ToolStates = std::collections::HashMap<String, PartialToolCallData>;

        let mut stored_session_id = false;
        let mut streaming: StreamingState = StreamingState::default();
        let mut tool_states: ToolStates = HashMap::new();
        let mut heartbeat = HeartbeatTracker::default();

        let mut legacy = agy.then(super::super::antigravity::AgyLogState::default);
        let mut stdout_lines = msg_store.stdout_lines_stream();
        while let Some(Ok(line)) = stdout_lines.next().await {
            // Pre-ACP executions store AGY's native --print events. Match by
            // schema, independent of whitespace or JSON property order.
            let parsed = if let Some(state) = legacy.as_mut() {
                let Ok(event) = serde_json::from_str::<AcpEvent>(line.trim()) else {
                    state.process_line(
                        &line,
                        &msg_store,
                        &entry_index,
                        &worktree_path.to_string_lossy(),
                    );
                    continue;
                };
                Some(event)
            } else {
                AcpEventParser::parse_line(&line)
            };
            if let Some(parsed) = parsed {
                tracing::trace!("Parsed ACP line: {:?}", parsed);
                match parsed {
                    AcpEvent::SessionStart(id) => {
                        if !stored_session_id {
                            msg_store.push_session_id(id);
                            stored_session_id = true;
                        }
                    }
                    AcpEvent::Error(msg) => {
                        let idx = entry_index.next();
                        let entry = NormalizedEntry {
                            timestamp: None,
                            entry_type: NormalizedEntryType::ErrorMessage {
                                error_type: NormalizedEntryError::Other,
                            },
                            content: msg,
                            metadata: None,
                        };
                        msg_store.push_patch(ConversationPatch::add_normalized_entry(idx, entry));
                    }
                    AcpEvent::Done(_) => {
                        streaming.assistant_text = None;
                        streaming.thinking_text = None;
                    }
                    AcpEvent::Message(content) => {
                        streaming.thinking_text = None;
                        if let agent_client_protocol::ContentBlock::Text(text) = content {
                            let is_new = streaming.assistant_text.is_none();
                            if is_new {
                                if text.text == "\n" {
                                    continue;
                                }
                                let idx = entry_index.next();
                                streaming.assistant_text = Some(StreamingText {
                                    index: idx,
                                    content: String::new(),
                                });
                            }
                            if let Some(ref mut s) = streaming.assistant_text {
                                s.content.push_str(&text.text);
                                let entry = NormalizedEntry {
                                    timestamp: None,
                                    entry_type: NormalizedEntryType::AssistantMessage,
                                    content: s.content.clone(),
                                    metadata: None,
                                };
                                let patch = if is_new {
                                    ConversationPatch::add_normalized_entry(s.index, entry)
                                } else {
                                    ConversationPatch::replace(s.index, entry)
                                };
                                msg_store.push_patch(patch);
                            }
                        }
                    }
                    AcpEvent::Thought(content) => {
                        streaming.assistant_text = None;
                        if let agent_client_protocol::ContentBlock::Text(text) = content {
                            let is_new = streaming.thinking_text.is_none();
                            if is_new {
                                let idx = entry_index.next();
                                streaming.thinking_text = Some(StreamingText {
                                    index: idx,
                                    content: String::new(),
                                });
                            }
                            if let Some(ref mut s) = streaming.thinking_text {
                                s.content.push_str(&text.text);
                                let entry = NormalizedEntry {
                                    timestamp: None,
                                    entry_type: NormalizedEntryType::Thinking,
                                    content: s.content.clone(),
                                    metadata: None,
                                };
                                let patch = if is_new {
                                    ConversationPatch::add_normalized_entry(s.index, entry)
                                } else {
                                    ConversationPatch::replace(s.index, entry)
                                };
                                msg_store.push_patch(patch);
                            }
                        }
                    }
                    AcpEvent::Plan(plan) => {
                        streaming.assistant_text = None;
                        streaming.thinking_text = None;
                        let todos: Vec<TodoItem> = plan
                            .entries
                            .iter()
                            .map(|e| {
                                let raw_status = serde_json::to_value(&e.status)
                                    .ok()
                                    .and_then(|v| v.as_str().map(|s| s.to_string()))
                                    .unwrap_or_else(|| "pending".to_string());
                                TodoItem {
                                    content: e.content.clone(),
                                    status: crate::logs::normalize_todo_status_str(&raw_status),
                                    priority: serde_json::to_value(&e.priority)
                                        .ok()
                                        .and_then(|v| v.as_str().map(|s| s.to_string())),
                                }
                            })
                            .collect();

                        let idx = entry_index.next();
                        let entry = NormalizedEntry {
                            timestamp: None,
                            entry_type: NormalizedEntryType::ToolUse {
                                tool_name: "plan".to_string(),
                                action_type: ActionType::TodoManagement {
                                    todos,
                                    operation: "update".to_string(),
                                },
                                status: LogToolStatus::Success,
                            },
                            content: "Plan updated".to_string(),
                            metadata: None,
                        };
                        msg_store.push_patch(ConversationPatch::add_normalized_entry(idx, entry));
                    }
                    AcpEvent::AvailableCommands(cmds) => {
                        let mut body = String::from("Available commands:\n");
                        for c in &cmds {
                            body.push_str(&format!("- {}\n", c.name));
                        }
                        let idx = entry_index.next();
                        let entry = NormalizedEntry {
                            timestamp: None,
                            entry_type: NormalizedEntryType::SystemMessage,
                            content: body,
                            metadata: None,
                        };
                        msg_store.push_patch(ConversationPatch::add_normalized_entry(idx, entry));
                    }
                    AcpEvent::CurrentMode(mode_id) => {
                        let idx = entry_index.next();
                        let entry = NormalizedEntry {
                            timestamp: None,
                            entry_type: NormalizedEntryType::SystemMessage,
                            content: format!("Current mode: {}", mode_id.0),
                            metadata: None,
                        };
                        msg_store.push_patch(ConversationPatch::add_normalized_entry(idx, entry));
                    }
                    AcpEvent::RequestPermission(perm) => {
                        if let Ok(tc) = agent_client_protocol::ToolCall::try_from(perm.tool_call) {
                            handle_tool_call(
                                &tc,
                                &worktree_path,
                                &mut streaming,
                                &mut tool_states,
                                &entry_index,
                                &msg_store,
                            );
                        }
                    }
                    AcpEvent::ToolCall(tc) => handle_tool_call(
                        &tc,
                        &worktree_path,
                        &mut streaming,
                        &mut tool_states,
                        &entry_index,
                        &msg_store,
                    ),
                    AcpEvent::ToolUpdate(update) => {
                        let mut update = update;
                        if update.fields.title.is_none() {
                            update.fields.title = tool_states
                                .get(&update.tool_call_id.0.to_string())
                                .map(|s| s.title.clone())
                                .or_else(|| Some("".to_string()));
                        }
                        tracing::trace!("Got tool call update: {:?}", update);
                        if let Ok(tc) = agent_client_protocol::ToolCall::try_from(update.clone()) {
                            handle_tool_call(
                                &tc,
                                &worktree_path,
                                &mut streaming,
                                &mut tool_states,
                                &entry_index,
                                &msg_store,
                            );
                        } else {
                            tracing::debug!("Failed to convert tool call update to ToolCall");
                        }
                    }
                    AcpEvent::ApprovalRequested {
                        tool_call_id,
                        approval_id,
                    } => {
                        if let Some(tool_data) = tool_states.get(&tool_call_id) {
                            let action = map_to_action_type(tool_data);
                            let entry = NormalizedEntry {
                                timestamp: None,
                                entry_type: NormalizedEntryType::ToolUse {
                                    tool_name: tool_data.title.clone(),
                                    action_type: action,
                                    status: LogToolStatus::PendingApproval { approval_id },
                                },
                                content: get_tool_content(tool_data),
                                metadata: None,
                            };
                            msg_store
                                .push_patch(ConversationPatch::replace(tool_data.index, entry));
                        }
                    }
                    AcpEvent::ApprovalResponse(resp) => {
                        tracing::trace!("Received approval response: {:?}", resp);

                        if let Some(tool_data) = tool_states.get(&resp.tool_call_id) {
                            let new_status = LogToolStatus::from_approval_status(&resp.status);
                            if let Some(status) = new_status {
                                let action = map_to_action_type(tool_data);
                                let entry = NormalizedEntry {
                                    timestamp: None,
                                    entry_type: NormalizedEntryType::ToolUse {
                                        tool_name: tool_data.title.clone(),
                                        action_type: action,
                                        status,
                                    },
                                    content: get_tool_content(tool_data),
                                    metadata: serde_json::to_value(ToolCallMetadata {
                                        tool_call_id: tool_data.id.0.to_string(),
                                    })
                                    .ok(),
                                };
                                msg_store
                                    .push_patch(ConversationPatch::replace(tool_data.index, entry));
                            }
                        }

                        if let ApprovalStatus::Denied { reason } = resp.status {
                            let tool_name = tool_states
                                .get(&resp.tool_call_id)
                                .map(|t| {
                                    extract_tool_name_from_id(t.id.0.as_ref())
                                        .unwrap_or_else(|| t.title.clone())
                                })
                                .unwrap_or_default();
                            let idx = entry_index.next();
                            let entry = NormalizedEntry {
                                timestamp: None,
                                entry_type: NormalizedEntryType::UserFeedback {
                                    denied_tool: tool_name,
                                },
                                content: reason
                                    .clone()
                                    .unwrap_or_else(|| {
                                        "User denied this tool use request".to_string()
                                    })
                                    .trim()
                                    .to_string(),
                                metadata: None,
                            };
                            msg_store
                                .push_patch(ConversationPatch::add_normalized_entry(idx, entry));
                        }
                    }
                    AcpEvent::Usage(info) => {
                        let content = format!(
                            "Tokens used: {} / Context window: {}",
                            info.total_tokens, info.model_context_window
                        );
                        msg_store.push_patch(ConversationPatch::add_normalized_entry(
                            entry_index.next(),
                            NormalizedEntry {
                                timestamp: None,
                                entry_type: NormalizedEntryType::TokenUsageInfo(info),
                                content,
                                metadata: None,
                            },
                        ));
                    }
                    AcpEvent::User(_) => (),
                    AcpEvent::Other(_) => {
                        heartbeat.emit(&msg_store, &entry_index);
                    }
                }
            } else if serde_json::from_str::<serde_json::Value>(line.trim())
                .ok()
                .is_some_and(|v| is_heartbeat_json(&v))
            {
                heartbeat.emit(&msg_store, &entry_index);
            }
        }

        fn handle_tool_call(
            tc: &agent_client_protocol::ToolCall,
            worktree_path: &Path,
            streaming: &mut StreamingState,
            tool_states: &mut ToolStates,
            entry_index: &EntryIndexProvider,
            msg_store: &Arc<MsgStore>,
        ) {
            streaming.assistant_text = None;
            streaming.thinking_text = None;
            let id = tc.tool_call_id.0.to_string();
            let is_new = !tool_states.contains_key(&id);
            let tool_data = tool_states.entry(id).or_default();
            tool_data.extend(tc, worktree_path);
            if is_new {
                tool_data.index = entry_index.next();
            }
            let action = map_to_action_type(tool_data);
            let content = match &action {
                ActionType::Other { description }
                    if description.starts_with("Focus: ")
                        || description.starts_with("Enter plan mode") =>
                {
                    description.clone()
                }
                _ => get_tool_content(tool_data),
            };
            let entry = NormalizedEntry {
                timestamp: None,
                entry_type: NormalizedEntryType::ToolUse {
                    tool_name: tool_data.title.clone(),
                    action_type: action,
                    status: convert_tool_status(&tool_data.status),
                },
                content,
                metadata: serde_json::to_value(ToolCallMetadata {
                    tool_call_id: tool_data.id.0.to_string(),
                })
                .ok(),
            };
            let patch = if is_new {
                ConversationPatch::add_normalized_entry(tool_data.index, entry)
            } else {
                ConversationPatch::replace(tool_data.index, entry)
            };
            msg_store.push_patch(patch);
        }

        fn map_to_action_type(tc: &PartialToolCallData) -> ActionType {
            // AGY identifies MCP calls as Execute. Retain the server, tool,
            // arguments and result instead of rendering a terminal command.
            if tc.title.starts_with("MCP Tool ")
                && let Some(args) = tc.raw_input.as_ref()
                && args["ServerName"].is_string()
                && args["ToolName"].is_string()
            {
                return super::super::antigravity::build_agy_tool_action(
                    "call_mcp_tool",
                    Some(args.clone()),
                    collect_text_content(&tc.content),
                    "",
                )
                .0;
            }
            match tc.kind {
                agent_client_protocol::ToolKind::Read => {
                    // Special-case: read_many_files style titles parsed via helper
                    if tc.id.0.starts_with("read_many_files") {
                        let result = collect_text_content(&tc.content).map(|text| ToolResult {
                            r#type: ToolResultValueType::Markdown,
                            value: serde_json::Value::String(text),
                        });
                        return ActionType::Tool {
                            tool_name: "read_many_files".to_string(),
                            arguments: Some(serde_json::Value::String(tc.title.clone())),
                            result,
                        };
                    }
                    ActionType::FileRead {
                        path: tc
                            .path
                            .clone()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .to_string(),
                    }
                }
                agent_client_protocol::ToolKind::Edit => {
                    let changes = extract_file_changes(tc);
                    ActionType::FileEdit {
                        path: tc
                            .path
                            .clone()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .to_string(),
                        changes,
                    }
                }
                agent_client_protocol::ToolKind::Execute => {
                    let command = AcpEventParser::parse_execute_command(tc);
                    // Prefer structured raw_output, else fallback to aggregated text content
                    let completed =
                        matches!(tc.status, agent_client_protocol::ToolCallStatus::Completed);
                    tracing::trace!(
                        "Mapping execute tool call, completed: {}, command: {}",
                        completed,
                        command
                    );
                    let tc_exit_status = match tc.status {
                        agent_client_protocol::ToolCallStatus::Completed => {
                            Some(crate::logs::CommandExitStatus::Success { success: true })
                        }
                        agent_client_protocol::ToolCallStatus::Failed => {
                            Some(crate::logs::CommandExitStatus::Success { success: false })
                        }
                        _ => None,
                    };

                    let result = if let Some(text) = collect_text_content(&tc.content) {
                        Some(crate::logs::CommandRunResult {
                            exit_status: tc_exit_status,
                            output: Some(text),
                        })
                    } else {
                        Some(crate::logs::CommandRunResult {
                            exit_status: tc_exit_status,
                            output: None,
                        })
                    };
                    ActionType::CommandRun {
                        command: command.clone(),
                        result,
                        category: CommandCategory::from_command(&command),
                    }
                }
                agent_client_protocol::ToolKind::Delete => ActionType::FileEdit {
                    path: tc
                        .path
                        .clone()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_string(),
                    changes: vec![FileChange::Delete],
                },
                agent_client_protocol::ToolKind::Search => {
                    let query = tc
                        .raw_input
                        .as_ref()
                        .and_then(|v| serde_json::from_value::<SearchArgs>(v.clone()).ok())
                        .map(|a| a.query)
                        .unwrap_or_else(|| tc.title.clone());
                    ActionType::Search { query }
                }
                agent_client_protocol::ToolKind::Fetch => {
                    let mut url = tc
                        .raw_input
                        .as_ref()
                        .and_then(|v| serde_json::from_value::<FetchArgs>(v.clone()).ok())
                        .map(|a| a.url)
                        .unwrap_or_default();
                    if url.is_empty() {
                        // Fallback: try to extract first URL from the title
                        if let Some(extracted) = extract_url_from_text(&tc.title) {
                            url = extracted;
                        }
                    }
                    ActionType::WebFetch { url }
                }
                agent_client_protocol::ToolKind::Think => {
                    let tool_name = extract_tool_name_from_id(tc.id.0.as_ref())
                        .unwrap_or_else(|| tc.title.clone());
                    // For think/save_memory or plan tools sent with Think kind, preserve raw_input if present
                    let text = collect_text_content(&tc.content);
                    let arguments = Some(if let Some(raw) = &tc.raw_input {
                        raw.clone()
                    } else {
                        match &text {
                            Some(t) => serde_json::json!({ "title": tc.title, "content": t }),
                            None => serde_json::json!({ "title": tc.title }),
                        }
                    });
                    let result = if let Some(output) = &tc.raw_output {
                        Some(ToolResult {
                            r#type: ToolResultValueType::Json,
                            value: output.clone(),
                        })
                    } else {
                        collect_text_content(&tc.content).map(|text| ToolResult {
                            r#type: ToolResultValueType::Markdown,
                            value: serde_json::Value::String(text),
                        })
                    };
                    let result_text = tc
                        .raw_output
                        .as_ref()
                        .and_then(|v| {
                            v.as_str().map(str::to_string).or_else(|| {
                                ["plan", "markdown", "output", "content"]
                                    .iter()
                                    .find_map(|k| v.get(*k).and_then(|s| s.as_str()))
                                    .map(str::to_string)
                            })
                        })
                        .or_else(|| collect_text_content(&tc.content));
                    if let Some(task_action) = crate::logs::try_subagent_action_from_tool(
                        &tool_name,
                        arguments.as_ref(),
                        result.clone(),
                    ) {
                        task_action
                    } else if let Some((plan_action, _)) = crate::logs::try_plan_action_from_tool(
                        &tool_name,
                        arguments.as_ref(),
                        result_text.as_deref(),
                    ) {
                        plan_action
                    } else if let Some((todo_action, _)) =
                        crate::logs::try_todo_action_from_tool(&tool_name, arguments.as_ref())
                    {
                        todo_action
                    } else if let Some((mode_action, _)) = {
                        let focus_tool_name =
                            effective_acp_tool_name(&tool_name, arguments.as_ref());
                        crate::logs::try_mode_or_focus_action_from_tool(
                            &focus_tool_name,
                            arguments.as_ref(),
                        )
                    } {
                        mode_action
                    } else if let Some((bg_action, _)) =
                        crate::logs::try_background_task_action_from_tool(
                            &tool_name,
                            arguments.as_ref(),
                            result.clone(),
                        )
                    {
                        bg_action
                    } else {
                        ActionType::Tool {
                            tool_name,
                            arguments,
                            result,
                        }
                    }
                }
                agent_client_protocol::ToolKind::SwitchMode => ActionType::Other {
                    description: "switch_mode".to_string(),
                },
                agent_client_protocol::ToolKind::Other
                | agent_client_protocol::ToolKind::Move
                | _ => {
                    // Derive a friendlier tool name from the id if it looks like name-<digits>
                    let tool_name = extract_tool_name_from_id(tc.id.0.as_ref())
                        .unwrap_or_else(|| tc.title.clone());

                    // Some tools embed JSON args into the title instead of raw_input
                    let arguments = if let Some(raw) = &tc.raw_input {
                        Some(raw.clone())
                    } else if tc.title.trim_start().starts_with('{') {
                        // Title contains JSON arguments for the tool
                        serde_json::from_str::<serde_json::Value>(&tc.title).ok()
                    } else {
                        None
                    };
                    // Extract result: prefer raw_output (structured), else text content as Markdown
                    let result = if let Some(output) = &tc.raw_output {
                        Some(ToolResult {
                            r#type: ToolResultValueType::Json,
                            value: output.clone(),
                        })
                    } else {
                        collect_text_content(&tc.content).map(|text| ToolResult {
                            r#type: ToolResultValueType::Markdown,
                            value: serde_json::Value::String(text),
                        })
                    };
                    let result_text = tc
                        .raw_output
                        .as_ref()
                        .and_then(|v| {
                            v.as_str().map(str::to_string).or_else(|| {
                                ["plan", "markdown", "output", "content"]
                                    .iter()
                                    .find_map(|k| v.get(*k).and_then(|s| s.as_str()))
                                    .map(str::to_string)
                            })
                        })
                        .or_else(|| collect_text_content(&tc.content));
                    if let Some(task_action) = crate::logs::try_subagent_action_from_tool(
                        &tool_name,
                        arguments.as_ref(),
                        result.clone(),
                    ) {
                        task_action
                    } else if let Some((plan_action, _)) = crate::logs::try_plan_action_from_tool(
                        &tool_name,
                        arguments.as_ref(),
                        result_text.as_deref(),
                    ) {
                        plan_action
                    } else if let Some((todo_action, _)) =
                        crate::logs::try_todo_action_from_tool(&tool_name, arguments.as_ref())
                    {
                        todo_action
                    } else if let Some((mode_action, _)) = {
                        let focus_tool_name =
                            effective_acp_tool_name(&tool_name, arguments.as_ref());
                        crate::logs::try_mode_or_focus_action_from_tool(
                            &focus_tool_name,
                            arguments.as_ref(),
                        )
                    } {
                        mode_action
                    } else if let Some((bg_action, _)) =
                        crate::logs::try_background_task_action_from_tool(
                            &tool_name,
                            arguments.as_ref(),
                            result.clone(),
                        )
                    {
                        bg_action
                    } else {
                        ActionType::Tool {
                            tool_name,
                            arguments,
                            result,
                        }
                    }
                }
            }
        }

        fn extract_file_changes(tc: &PartialToolCallData) -> Vec<FileChange> {
            let mut changes = Vec::new();
            for c in &tc.content {
                if let agent_client_protocol::ToolCallContent::Diff(diff) = c {
                    let path = diff.path.to_string_lossy().to_string();
                    let rel = if !path.is_empty() {
                        path
                    } else {
                        tc.path
                            .clone()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .to_string()
                    };
                    let old_text = diff.old_text.as_deref().unwrap_or("");
                    if old_text.is_empty() {
                        changes.push(FileChange::Write {
                            content: diff.new_text.clone(),
                        });
                    } else {
                        let unified = workspace_utils::diff::create_unified_diff(
                            &rel,
                            old_text,
                            &diff.new_text,
                        );
                        changes.push(FileChange::Edit {
                            unified_diff: unified,
                            has_line_numbers: false,
                        });
                    }
                }
            }
            if changes.is_empty()
                && let Some(raw) = &tc.raw_input
                && let Ok(edit_input) = serde_json::from_value::<EditInput>(raw.clone())
            {
                if let Some(diff) = edit_input.diff {
                    changes.push(FileChange::Edit {
                        unified_diff: workspace_utils::diff::normalize_unified_diff(
                            &edit_input.file_path,
                            &diff,
                        ),
                        has_line_numbers: true,
                    });
                } else if let Some(old) = edit_input.old_string
                    && let Some(new) = edit_input.new_string
                {
                    changes.push(FileChange::Edit {
                        unified_diff: workspace_utils::diff::create_unified_diff(
                            &edit_input.file_path,
                            &old,
                            &new,
                        ),
                        has_line_numbers: false,
                    });
                }
            }
            changes
        }

        fn get_tool_content(tc: &PartialToolCallData) -> String {
            match tc.kind {
                agent_client_protocol::ToolKind::Execute => {
                    AcpEventParser::parse_execute_command(tc)
                }
                agent_client_protocol::ToolKind::Think => "Saving memory".to_string(),
                agent_client_protocol::ToolKind::Other => {
                    let tool_name = extract_tool_name_from_id(tc.id.0.as_ref())
                        .unwrap_or_else(|| "tool".to_string());
                    if tc.title.is_empty() {
                        tool_name
                    } else {
                        format!("{}: {}", tool_name, tc.title)
                    }
                }
                agent_client_protocol::ToolKind::Read => {
                    if tc.id.0.starts_with("read_many_files") {
                        "Read files".to_string()
                    } else {
                        tc.path
                            .as_ref()
                            .map(|p| p.display().to_string())
                            .unwrap_or_else(|| tc.title.clone())
                    }
                }
                _ => tc.title.clone(),
            }
        }

        fn effective_acp_tool_name(
            tool_name: &str,
            arguments: Option<&serde_json::Value>,
        ) -> String {
            if let Some(obj) = arguments.and_then(|v| v.as_object())
                && obj
                    .get("intent")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .is_some_and(|s| !s.is_empty())
            {
                return "report_intent".to_string();
            }
            tool_name.to_string()
        }

        fn extract_tool_name_from_id(id: &str) -> Option<String> {
            if let Some(idx) = id.rfind('-') {
                let (head, tail) = id.split_at(idx);
                if tail
                    .trim_start_matches('-')
                    .chars()
                    .all(|c| c.is_ascii_digit())
                {
                    return Some(head.to_string());
                }
            }
            None
        }

        fn extract_url_from_text(text: &str) -> Option<String> {
            // Simple URL extractor
            static URL_RE: LazyLock<Regex> =
                LazyLock::new(|| Regex::new(r#"https?://[^\s"')]+"#).expect("valid regex"));
            URL_RE.find(text).map(|m| m.as_str().to_string())
        }

        fn collect_text_content(
            content: &[agent_client_protocol::ToolCallContent],
        ) -> Option<String> {
            let mut out = String::new();
            for c in content {
                if let agent_client_protocol::ToolCallContent::Content(inner) = c
                    && let agent_client_protocol::ContentBlock::Text(t) = &inner.content
                {
                    out.push_str(&t.text);
                    if !out.ends_with('\n') {
                        out.push('\n');
                    }
                }
            }
            if out.is_empty() { None } else { Some(out) }
        }

        fn convert_tool_status(status: &agent_client_protocol::ToolCallStatus) -> LogToolStatus {
            match status {
                agent_client_protocol::ToolCallStatus::Pending
                | agent_client_protocol::ToolCallStatus::InProgress => LogToolStatus::Created,
                agent_client_protocol::ToolCallStatus::Completed => LogToolStatus::Success,
                agent_client_protocol::ToolCallStatus::Failed => LogToolStatus::Failed,
                _ => {
                    tracing::debug!("Unknown tool call status: {:?}", status);
                    LogToolStatus::Created
                }
            }
        }
    });

    crate::logs::wrap_normalizer_handles(msg_store, vec![h1, h2])
}

fn normalize_acp_stderr_logs(
    msg_store: Arc<MsgStore>,
    entry_index_provider: EntryIndexProvider,
    suppressed_patterns: Vec<String>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut stderr = msg_store.stderr_chunked_stream();

        let mut processor = PlainTextLogProcessor::builder()
            .normalized_entry_producer(Box::new(|content: String| NormalizedEntry {
                timestamp: None,
                entry_type: NormalizedEntryType::ErrorMessage {
                    error_type: NormalizedEntryError::Other,
                },
                content: strip_ansi_escapes::strip_str(&content),
                metadata: None,
            }))
            .time_gap(Duration::from_secs(2))
            .index_provider(entry_index_provider)
            .transform_lines(Box::new(move |lines: &mut Vec<String>| {
                lines.retain(|line| {
                    !suppressed_patterns
                        .iter()
                        .any(|pattern| line.contains(pattern))
                });
            }))
            .build();

        while let Some(Ok(chunk)) = stderr.next().await {
            for patch in processor.process(chunk) {
                msg_store.push_patch(patch);
            }
        }
    })
}

struct PartialToolCallData {
    index: usize,
    id: agent_client_protocol::ToolCallId,
    kind: agent_client_protocol::ToolKind,
    title: String,
    status: agent_client_protocol::ToolCallStatus,
    path: Option<PathBuf>,
    content: Vec<agent_client_protocol::ToolCallContent>,
    raw_input: Option<serde_json::Value>,
    raw_output: Option<serde_json::Value>,
}

impl PartialToolCallData {
    fn extend(&mut self, tc: &agent_client_protocol::ToolCall, worktree_path: &Path) {
        self.id = tc.tool_call_id.clone();
        if tc.kind != Default::default() {
            self.kind = tc.kind;
        }
        if !tc.title.is_empty() {
            self.title = tc.title.clone();
        }
        if tc.status != Default::default() {
            self.status = tc.status;
        }
        if !tc.locations.is_empty() {
            self.path = tc.locations.first().map(|l| {
                PathBuf::from(workspace_utils::path::make_path_relative(
                    &l.path.to_string_lossy(),
                    &worktree_path.to_string_lossy(),
                ))
            });
        }
        if !tc.content.is_empty() {
            self.content = tc.content.clone();
        }
        if tc.raw_input.is_some() {
            self.raw_input = tc.raw_input.clone();
        }
        if tc.raw_output.is_some() {
            self.raw_output = tc.raw_output.clone();
        }
    }
}

impl Default for PartialToolCallData {
    fn default() -> Self {
        Self {
            id: agent_client_protocol::ToolCallId::new(""),
            index: 0,
            kind: agent_client_protocol::ToolKind::default(),
            title: String::new(),
            status: Default::default(),
            path: None,
            content: Vec::new(),
            raw_input: None,
            raw_output: None,
        }
    }
}

struct AcpEventParser;

impl AcpEventParser {
    /// Parse a line that may contain an ACP event
    fn parse_line(line: &str) -> Option<AcpEvent> {
        let trimmed = line.trim();

        if let Ok(acp_event) = serde_json::from_str::<AcpEvent>(trimmed) {
            return Some(acp_event);
        }

        tracing::debug!("Failed to parse ACP raw log {trimmed}");

        None
    }

    /// Parse command from tool title (for execute tools)
    fn parse_execute_command(tc: &PartialToolCallData) -> String {
        if let Some(command) = tc.raw_input.as_ref().and_then(|value| {
            value.as_object().and_then(|o| {
                o.get("command")
                    .or_else(|| o.get("CommandLine"))
                    .and_then(|v| v.as_str())
            })
        }) {
            return command.to_string();
        }
        let title = &tc.title;
        if let Some(command) = title.split(" [current working directory ").next() {
            command.trim().to_string()
        } else if let Some(command) = title.split(" (").next() {
            command.trim().to_string()
        } else {
            title.trim().to_string()
        }
    }
}

impl TryFrom<SessionNotification> for AcpEvent {
    type Error = ();

    fn try_from(notification: SessionNotification) -> Result<Self, ()> {
        let event = match notification.update {
            acp::SessionUpdate::AgentMessageChunk(chunk) => AcpEvent::Message(chunk.content),
            acp::SessionUpdate::AgentThoughtChunk(chunk) => AcpEvent::Thought(chunk.content),
            acp::SessionUpdate::ToolCall(tc) => AcpEvent::ToolCall(tc),
            acp::SessionUpdate::ToolCallUpdate(update) => AcpEvent::ToolUpdate(update),
            acp::SessionUpdate::Plan(plan) => AcpEvent::Plan(plan),
            acp::SessionUpdate::AvailableCommandsUpdate(update) => {
                AcpEvent::AvailableCommands(update.available_commands)
            }
            acp::SessionUpdate::CurrentModeUpdate(update) => {
                AcpEvent::CurrentMode(update.current_mode_id)
            }
            _ => return Err(()),
        };
        Ok(event)
    }
}

#[derive(Debug, Clone, Deserialize)]
struct SearchArgs {
    query: String,
}

#[derive(Debug, Clone, Deserialize)]
struct FetchArgs {
    url: String,
}

#[derive(Debug, Clone, Default)]
struct StreamingState {
    assistant_text: Option<StreamingText>,
    thinking_text: Option<StreamingText>,
}

#[derive(Debug, Clone)]
struct StreamingText {
    index: usize,
    content: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EditInput {
    file_path: String,
    #[serde(default)]
    diff: Option<String>,
    #[serde(default)]
    old_string: Option<String>,
    #[serde(default)]
    new_string: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::logs::utils::patch::extract_normalized_entry_from_patch;

    #[tokio::test]
    async fn test_acp_tool_call_maps_write_todos_and_exit_plan_mode() {
        let msg_store = Arc::new(MsgStore::new());
        let handles = normalize_logs(msg_store.clone(), Path::new("/repo"));

        let todos_tc = acp::ToolCall::new("write_todos-1", "write_todos")
            .kind(acp::ToolKind::Other)
            .raw_input(serde_json::json!({
                "todos": [
                    { "description": "Read config", "status": "done" },
                    { "description": "Update route", "status": "in_progress" }
                ]
            }));
        let plan_tc = acp::ToolCall::new("ExitPlanMode-2", "ExitPlanMode")
            .kind(acp::ToolKind::Think)
            .raw_input(serde_json::json!({
                "plan": "## Qwen/ACP Plan\n- Step A"
            }));

        msg_store.push_stdout(format!(
            "{}\n{}\n",
            serde_json::to_string(&AcpEvent::ToolCall(todos_tc)).unwrap(),
            serde_json::to_string(&AcpEvent::ToolCall(plan_tc)).unwrap()
        ));
        msg_store.push_finished();
        for h in handles {
            let _ = h.await;
        }

        let mut entries_map: std::collections::BTreeMap<usize, NormalizedEntry> =
            std::collections::BTreeMap::new();
        for msg in msg_store.get_history() {
            if let workspace_utils::log_msg::LogMsg::JsonPatch(p) = msg
                && let Some((idx, e)) = extract_normalized_entry_from_patch(&p)
            {
                entries_map.insert(idx, e);
            }
        }
        let entries: Vec<NormalizedEntry> = entries_map.into_values().collect();
        assert_eq!(entries.len(), 2);
        assert!(matches!(
            entries[0].entry_type,
            NormalizedEntryType::ToolUse {
                action_type: ActionType::TodoManagement { ref todos, .. },
                ..
            } if todos.len() == 2 && todos[0].status == "completed" && todos[1].status == "in_progress"
        ));
        assert!(matches!(
            entries[1].entry_type,
            NormalizedEntryType::ToolUse {
                action_type: ActionType::PlanPresentation { ref plan },
                ..
            } if plan.contains("Qwen/ACP Plan")
        ));
    }

    #[tokio::test]
    async fn test_acp_copilot_report_intent_normalizes_to_focus() {
        let msg_store = Arc::new(MsgStore::new());
        let handles = normalize_logs(msg_store.clone(), Path::new("/repo"));

        let intent_id_tc = acp::ToolCall::new("report_intent-1", "report_intent")
            .kind(acp::ToolKind::Think)
            .raw_input(serde_json::json!({
                "intent": "Auditing ACP normalizer"
            }));
        let intent_generic_tc = acp::ToolCall::new("call_abc123", "Reporting intent")
            .kind(acp::ToolKind::Other)
            .raw_input(serde_json::json!({
                "intent": "Tracing token refresh"
            }));

        msg_store.push_stdout(format!(
            "{}\n{}\n",
            serde_json::to_string(&AcpEvent::ToolCall(intent_id_tc)).unwrap(),
            serde_json::to_string(&AcpEvent::ToolCall(intent_generic_tc)).unwrap()
        ));
        msg_store.push_finished();
        for h in handles {
            let _ = h.await;
        }

        let mut entries_map: std::collections::BTreeMap<usize, NormalizedEntry> =
            std::collections::BTreeMap::new();
        for msg in msg_store.get_history() {
            if let workspace_utils::log_msg::LogMsg::JsonPatch(p) = msg
                && let Some((idx, e)) = extract_normalized_entry_from_patch(&p)
            {
                entries_map.insert(idx, e);
            }
        }
        let entries: Vec<NormalizedEntry> = entries_map.into_values().collect();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].content, "Focus: Auditing ACP normalizer");
        assert!(matches!(
            entries[0].entry_type,
            NormalizedEntryType::ToolUse {
                action_type: ActionType::Other { ref description },
                ..
            } if description == "Focus: Auditing ACP normalizer"
        ));
        assert_eq!(entries[1].content, "Focus: Tracing token refresh");
        assert!(matches!(
            entries[1].entry_type,
            NormalizedEntryType::ToolUse {
                action_type: ActionType::Other { ref description },
                ..
            } if description == "Focus: Tracing token refresh"
        ));
    }
}
