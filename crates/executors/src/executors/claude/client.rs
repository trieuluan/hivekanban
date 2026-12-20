use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;
use workspace_utils::approvals::{ApprovalStatus, QuestionStatus};

use super::types::{
    PermissionMode, PermissionRuleValue, PermissionUpdate, PermissionUpdateDestination,
    PermissionUpdateType,
};
use crate::{
    approvals::{ExecutorApprovalError, ExecutorApprovalService},
    env::RepoContext,
    executors::{ExecutorError, claude::ClaudeJson, codex::client::LogWriter},
};

const EXIT_PLAN_MODE_NAME: &str = "ExitPlanMode";
const ASK_USER_QUESTION_NAME: &str = "AskUserQuestion";
pub const STOP_GIT_CHECK_CALLBACK_ID: &str = "STOP_GIT_CHECK_CALLBACK_ID";
pub const BASH_GUARD_CALLBACK_ID: &str = "BASH_GUARD_CALLBACK_ID";
// Prefix for denial messages from the user, mirrors claude code CLI behavior
const TOOL_DENY_PREFIX: &str = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to proceed, the user said: ";

/// Claude Agent client with control protocol support
pub struct ClaudeAgentClient {
    log_writer: LogWriter,
    approvals: Option<Arc<dyn ExecutorApprovalService>>,
    auto_approve: bool,
    bash_requires_approval: bool,
    plan_mode: bool,
    exited_plan_mode: AtomicBool,
    artifacts_dir: Option<PathBuf>,
    last_claude_plan_file: Mutex<Option<PathBuf>>,
    approved_tools: Mutex<HashSet<String>>,
    crew_reads: std::sync::OnceLock<Vec<String>>,
    repo_context: RepoContext,
    commit_reminder_prompt: String,
    cancel: CancellationToken,
}

impl ClaudeAgentClient {
    /// Create a new client with optional approval service
    #[expect(
        clippy::too_many_arguments,
        reason = "Keep the existing constructor for Claude approval and execution contexts"
    )]
    pub fn new(
        log_writer: LogWriter,
        approvals: Option<Arc<dyn ExecutorApprovalService>>,
        bash_requires_approval: bool,
        plan_mode: bool,
        artifacts_dir: Option<PathBuf>,
        repo_context: RepoContext,
        commit_reminder_prompt: String,
        cancel: CancellationToken,
    ) -> Arc<Self> {
        // Auto still has a service for questions, policy checks and plan decisions.
        let auto_approve = !plan_mode && !bash_requires_approval;
        Arc::new(Self {
            log_writer,
            approvals,
            auto_approve,
            bash_requires_approval: !auto_approve && bash_requires_approval,
            plan_mode,
            exited_plan_mode: AtomicBool::new(false),
            artifacts_dir,
            last_claude_plan_file: Mutex::new(None),
            approved_tools: Mutex::new(HashSet::new()),
            crew_reads: Default::default(),
            repo_context,
            commit_reminder_prompt,
            cancel,
        })
    }

    pub(super) fn bind_read_only_crew(&self, reads: Vec<String>) {
        let _ = self.crew_reads.set(reads);
    }

    fn is_plan_mode_active(&self) -> bool {
        self.plan_mode && !self.exited_plan_mode.load(Ordering::Acquire)
    }

    async fn handle_approval(
        &self,
        tool_use_id: String,
        tool_name: String,
        tool_input: serde_json::Value,
        permission_suggestions: Option<Vec<PermissionUpdate>>,
        plan_content: Option<String>,
    ) -> Result<PermissionResult, ExecutorError> {
        let approval_service = self
            .approvals
            .as_ref()
            .ok_or(ExecutorApprovalError::ServiceUnavailable)?;

        let approval_id = match if tool_name == EXIT_PLAN_MODE_NAME {
            approval_service
                .create_plan_approval(&tool_name, plan_content)
                .await
        } else {
            approval_service.create_tool_approval(&tool_name).await
        } {
            Ok(id) => id,
            Err(err) => {
                self.handle_approval_error(&tool_name, &tool_use_id, &err)
                    .await?;
                return Err(err.into());
            }
        };

        let _ = self
            .log_writer
            .log_raw(&serde_json::to_string(&ClaudeJson::ApprovalRequested {
                tool_call_id: tool_use_id.clone(),
                tool_name: tool_name.clone(),
                approval_id: approval_id.clone(),
            })?)
            .await;

        let status = match approval_service
            .wait_tool_approval(&approval_id, self.cancel.clone())
            .await
        {
            Ok(s) => s,
            Err(err) => {
                self.handle_approval_error(&tool_name, &tool_use_id, &err)
                    .await?;
                return Err(err.into());
            }
        };

        self.log_writer
            .log_raw(&serde_json::to_string(&ClaudeJson::ApprovalResponse {
                tool_call_id: tool_use_id.clone(),
                tool_name: tool_name.clone(),
                approval_status: status.clone(),
            })?)
            .await?;

        match status {
            ApprovalStatus::Approved {
                remember_for_session,
            } => {
                if tool_name == EXIT_PLAN_MODE_NAME {
                    self.exited_plan_mode.store(true, Ordering::Release);
                    Ok(PermissionResult::Allow {
                        updated_input: tool_input,
                        updated_permissions: Some(vec![PermissionUpdate {
                            update_type: PermissionUpdateType::SetMode,
                            mode: Some(PermissionMode::Default),
                            destination: Some(PermissionUpdateDestination::Session),
                            rules: None,
                            behavior: None,
                            directories: None,
                        }]),
                    })
                } else {
                    let remember = (remember_for_session.unwrap_or(false)
                        || self.is_plan_mode_active())
                        && !tool_name.starts_with("mcp__")
                        && tool_name != "Bash";
                    let updated_permissions = if remember {
                        self.approved_tools.lock().await.insert(tool_name.clone());
                        session_scoped_updates(permission_suggestions, &tool_name)
                    } else {
                        None
                    };
                    Ok(PermissionResult::Allow {
                        updated_input: tool_input,
                        updated_permissions,
                    })
                }
            }
            ApprovalStatus::Denied { reason } => Ok(PermissionResult::Deny {
                message: format!("{}{}", TOOL_DENY_PREFIX, reason.unwrap_or_default()),
                interrupt: Some(false),
            }),
            ApprovalStatus::TimedOut => Ok(PermissionResult::Deny {
                message: "Approval request timed out".to_string(),
                interrupt: Some(true),
            }),
            ApprovalStatus::Pending => Ok(PermissionResult::Deny {
                message: "Approval still pending (unexpected)".to_string(),
                interrupt: Some(false),
            }),
        }
    }

    async fn handle_question(
        &self,
        tool_use_id: String,
        tool_name: String,
        tool_input: serde_json::Value,
    ) -> Result<PermissionResult, ExecutorError> {
        let approval_service = self
            .approvals
            .as_ref()
            .ok_or(ExecutorApprovalError::ServiceUnavailable)?;

        let question_count = tool_input
            .get("questions")
            .and_then(|q| q.as_array())
            .map(|a| a.len())
            .unwrap_or(1);

        let approval_id = match approval_service
            .create_question_approval(&tool_name, question_count)
            .await
        {
            Ok(id) => id,
            Err(err) => {
                self.handle_question_error(&tool_use_id, &tool_name, &err)
                    .await?;
                return Err(err.into());
            }
        };

        let _ = self
            .log_writer
            .log_raw(&serde_json::to_string(&ClaudeJson::ApprovalRequested {
                tool_call_id: tool_use_id.clone(),
                tool_name: tool_name.clone(),
                approval_id: approval_id.clone(),
            })?)
            .await;

        let status = match approval_service
            .wait_question_answer(&approval_id, self.cancel.clone())
            .await
        {
            Ok(s) => s,
            Err(err) => {
                self.handle_question_error(&tool_use_id, &tool_name, &err)
                    .await?;
                return Err(err.into());
            }
        };

        self.log_writer
            .log_raw(&serde_json::to_string(&ClaudeJson::QuestionResponse {
                tool_call_id: tool_use_id.clone(),
                tool_name: tool_name.clone(),
                question_status: status.clone(),
            })?)
            .await?;

        match status {
            QuestionStatus::Answered { answers } => {
                let answers_map: serde_json::Map<String, serde_json::Value> = answers
                    .iter()
                    .map(|qa| {
                        (
                            qa.question.clone(),
                            serde_json::Value::String(qa.answer.join(", ")),
                        )
                    })
                    .collect();
                let mut updated = tool_input.clone();
                if let Some(obj) = updated.as_object_mut() {
                    obj.insert(
                        "answers".to_string(),
                        serde_json::Value::Object(answers_map),
                    );
                }
                Ok(PermissionResult::Allow {
                    updated_input: updated,
                    updated_permissions: None,
                })
            }
            QuestionStatus::TimedOut => Ok(PermissionResult::Deny {
                message: "Question request timed out".to_string(),
                interrupt: Some(true),
            }),
        }
    }

    async fn handle_approval_error(
        &self,
        tool_name: &str,
        tool_use_id: &str,
        err: &ExecutorApprovalError,
    ) -> Result<(), ExecutorError> {
        if matches!(err, ExecutorApprovalError::Cancelled) && tool_name == EXIT_PLAN_MODE_NAME {
            return Ok(());
        }
        if !matches!(err, ExecutorApprovalError::Cancelled) {
            tracing::error!(
                "Claude approval failed for tool={} call_id={}: {err}",
                tool_name,
                tool_use_id
            );
        }
        let _ = self
            .log_writer
            .log_raw(&serde_json::to_string(&ClaudeJson::ApprovalResponse {
                tool_call_id: tool_use_id.to_string(),
                tool_name: tool_name.to_string(),
                approval_status: ApprovalStatus::Denied {
                    reason: Some(format!("Approval service error: {err}")),
                },
            })?)
            .await;
        Ok(())
    }

    async fn handle_question_error(
        &self,
        tool_use_id: &str,
        tool_name: &str,
        err: &ExecutorApprovalError,
    ) -> Result<(), ExecutorError> {
        if !matches!(err, ExecutorApprovalError::Cancelled) {
            tracing::error!("Claude question failed {err}",);
        }
        let _ = self
            .log_writer
            .log_raw(&serde_json::to_string(&ClaudeJson::QuestionResponse {
                tool_call_id: tool_use_id.to_string(),
                tool_name: tool_name.to_string(),
                question_status: QuestionStatus::TimedOut,
            })?)
            .await;
        Ok(())
    }

    pub async fn on_can_use_tool(
        &self,
        tool_name: String,
        input: serde_json::Value,
        permission_suggestions: Option<Vec<PermissionUpdate>>,
        tool_use_id: Option<String>,
    ) -> Result<PermissionResult, ExecutorError> {
        if let Some(reads) = self.crew_reads.get()
            && tool_name != EXIT_PLAN_MODE_NAME
            && tool_name != ASK_USER_QUESTION_NAME
        {
            if reads.contains(&tool_name)
                || matches!(
                    tool_name.as_str(),
                    "Read" | "Glob" | "Grep" | "NotebookRead" | "ToolSearch"
                )
            {
                return Ok(PermissionResult::Allow {
                    updated_input: input,
                    updated_permissions: None,
                });
            }
            return Ok(PermissionResult::Deny {message:"Plan-First allows only native reads and verified MCP tools. Return the plan inline.".into(),interrupt:Some(false)});
        }
        if tool_name.eq_ignore_ascii_case("bash") {
            let cmd = input
                .get("command")
                .or_else(|| input.get("cmd"))
                .and_then(|v| v.as_str());
            if let Some(reason) = cmd.and_then(|cmd| {
                crate::command_guard::check_dangerous_hang_command(cmd)
                    .or_else(|| self.approvals.as_ref()?.crew_policy()?.denial(cmd))
            }) {
                tracing::warn!("Blocked dangerous Bash command in Claude can_use_tool: {reason}");
                return Ok(PermissionResult::Deny {
                    message: reason,
                    interrupt: Some(false),
                });
            }
        }
        if tool_name == ASK_USER_QUESTION_NAME {
            if !self.is_plan_mode_active() && is_always_safe_read_only_tool(&tool_name) {
                return Ok(PermissionResult::Allow {
                    updated_input: input,
                    updated_permissions: session_scoped_updates(permission_suggestions, &tool_name),
                });
            }
            if let Some(latest_tool_use_id) = tool_use_id {
                return self
                    .handle_question(latest_tool_use_id, tool_name, input)
                    .await;
            } else {
                tracing::warn!("AskUserQuestion without tool_use_id, cannot route to approval");
                return Ok(PermissionResult::Deny {
                    message:
                        "AskUserQuestion requires user interaction but no tool_use_id was provided"
                            .to_string(),
                    interrupt: Some(false),
                });
            }
        }
        let mut resolved_plan_content: Option<String> = None;
        if tool_name == EXIT_PLAN_MODE_NAME {
            let hint = self.last_claude_plan_file.lock().await.clone();
            resolved_plan_content = crate::logs::resolve_and_mirror_exit_plan(
                self.artifacts_dir.as_deref(),
                &input,
                hint.as_deref(),
            );
        }
        if self.auto_approve && tool_name != EXIT_PLAN_MODE_NAME {
            return Ok(PermissionResult::Allow {
                updated_input: input,
                updated_permissions: None,
            });
        }
        if tool_name != EXIT_PLAN_MODE_NAME && self.approved_tools.lock().await.contains(&tool_name)
        {
            return Ok(PermissionResult::Allow {
                updated_input: input,
                updated_permissions: session_scoped_updates(permission_suggestions, &tool_name),
            });
        }
        if self.is_plan_mode_active() && tool_name != EXIT_PLAN_MODE_NAME {
            if is_plan_write_tool(&tool_name) {
                let target_path = input
                    .get("file_path")
                    .or_else(|| input.get("notebook_path"))
                    .or_else(|| input.get("path"))
                    .and_then(|v| v.as_str());
                if let Some(p) = target_path
                    && is_path_inside_plan_outputs(p, self.artifacts_dir.as_deref())
                {
                    if crate::logs::is_claude_plans_markdown_path(p) {
                        *self.last_claude_plan_file.lock().await = Some(PathBuf::from(p.trim()));
                        if tool_name == "Write"
                            && let Some(content) = input.get("content").and_then(|v| v.as_str())
                        {
                            crate::logs::mirror_plan_to_artifacts_dir(
                                self.artifacts_dir.as_deref(),
                                content,
                            );
                        }
                    }
                    return Ok(PermissionResult::Allow {
                        updated_input: input,
                        updated_permissions: None,
                    });
                }
                return Ok(PermissionResult::Deny {
                        message: "Plan mode is read-only for repository files. Write your plan or HTML mockup inside $HIVEKANBAN_ARTIFACTS_DIR (or .claude/plans/), or call ExitPlanMode when ready for review.".to_string(),
                        interrupt: Some(false),
                    });
            }
            if tool_name.eq_ignore_ascii_case("bash") {
                let cmd = input
                    .get("command")
                    .or_else(|| input.get("cmd"))
                    .and_then(|v| v.as_str());
                if cmd.is_some_and(is_plan_safe_bash_command) {
                    return Ok(PermissionResult::Allow {
                        updated_input: input,
                        updated_permissions: None,
                    });
                }
            } else if tool_name.starts_with("mcp__") {
                if is_mutating_mcp_tool(&tool_name) {
                    return Ok(PermissionResult::Deny {
                        message: "MCP tool is outside the read-only Plan scope".into(),
                        interrupt: Some(false),
                    });
                } else {
                    self.approved_tools.lock().await.insert(tool_name.clone());
                    return Ok(PermissionResult::Allow {
                        updated_input: input,
                        updated_permissions: session_scoped_updates(
                            permission_suggestions,
                            &tool_name,
                        ),
                    });
                }
            } else if is_plan_read_only_tool(&tool_name) {
                return Ok(PermissionResult::Allow {
                    updated_input: input,
                    updated_permissions: session_scoped_updates(permission_suggestions, &tool_name),
                });
            }
        }
        if !self.is_plan_mode_active() && is_always_safe_read_only_tool(&tool_name) {
            return Ok(PermissionResult::Allow {
                updated_input: input,
                updated_permissions: session_scoped_updates(permission_suggestions, &tool_name),
            });
        }
        if let Some(latest_tool_use_id) = tool_use_id {
            self.handle_approval(
                latest_tool_use_id,
                tool_name,
                input,
                permission_suggestions,
                resolved_plan_content,
            )
            .await
        } else {
            Ok(PermissionResult::Deny {
                message: "Missing approval request ID".into(),
                interrupt: Some(false),
            })
        }
    }

    pub async fn on_hook_callback(
        &self,
        callback_id: String,
        input: serde_json::Value,
        _tool_use_id: Option<String>,
    ) -> Result<serde_json::Value, ExecutorError> {
        if matches!(callback_id.as_str(), "crew_path" | "crew_format") {
            let path = input
                .pointer("/tool_input/file_path")
                .or_else(|| input.pointer("/tool_input/notebook_path"))
                .and_then(|v| v.as_str());
            if let (Some(path), Some(service)) = (path, self.approvals.as_ref()) {
                if callback_id == "crew_format" {
                    if let Some(error) = service.after_edit(path).await {
                        return Ok(
                            serde_json::json!({"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":format!("PostToolUse: {error}")}}),
                        );
                    }
                } else if let Some(reason) = service
                    .crew_policy()
                    .and_then(|policy| policy.path_denial(path))
                {
                    return Ok(
                        serde_json::json!({"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":reason}}),
                    );
                }
            }
            return Ok(serde_json::json!({}));
        }
        // Stop hook git check - uses `decision` (approve/block) and `reason` fields
        if callback_id == STOP_GIT_CHECK_CALLBACK_ID {
            if input
                .get("stop_hook_active")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
            {
                return Ok(serde_json::json!({"decision": "approve"}));
            }
            let status = self.repo_context.check_uncommitted_changes().await;
            return Ok(if status.is_empty() {
                serde_json::json!({"decision": "approve"})
            } else {
                serde_json::json!({
                    "decision": "block",
                    "reason": format!("{}\n{}", self.commit_reminder_prompt, status)
                })
            });
        }

        if callback_id == BASH_GUARD_CALLBACK_ID {
            let cmd = input
                .pointer("/tool_input/command")
                .or_else(|| input.pointer("/tool_input/cmd"))
                .or_else(|| input.get("command"))
                .or_else(|| input.get("cmd"))
                .and_then(|v| v.as_str());
            if let Some(reason) = cmd.and_then(|cmd| {
                crate::command_guard::check_dangerous_hang_command(cmd)
                    .or_else(|| self.approvals.as_ref()?.crew_policy()?.denial(cmd))
            }) {
                tracing::warn!("Blocked dangerous Bash command via PreToolUse hook: {reason}");
                return Ok(serde_json::json!({
                    "hookSpecificOutput": {
                        "hookEventName": "PreToolUse",
                        "permissionDecision": "deny",
                        "permissionDecisionReason": reason
                    }
                }));
            }
            if self.is_plan_mode_active() && !cmd.is_some_and(is_plan_safe_bash_command) {
                return Ok(
                    serde_json::json!({"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Command outside Plan scope"}}),
                );
            }
            return Ok(if !self.auto_approve && self.bash_requires_approval {
                serde_json::json!({
                    "hookSpecificOutput": {
                        "hookEventName": "PreToolUse",
                        "permissionDecision": "ask",
                        "permissionDecisionReason": "Forwarding to canusetool service"
                    }
                })
            } else {
                serde_json::json!({
                    "hookSpecificOutput": {
                        "hookEventName": "PreToolUse",
                        "permissionDecision": "allow",
                        "permissionDecisionReason": "Approved by SDK"
                    }
                })
            });
        }

        if self.auto_approve
            && !matches!(
                input["tool_name"].as_str(),
                Some(ASK_USER_QUESTION_NAME | EXIT_PLAN_MODE_NAME)
            )
        {
            Ok(serde_json::json!({
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "allow",
                    "permissionDecisionReason": "Auto-approved by SDK"
                }
            }))
        } else {
            // Forward supervised permissions and genuine user input to can_use_tool.
            Ok(serde_json::json!({
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "ask",
                    "permissionDecisionReason": "Forwarding to canusetool service"
                }
            }))
        }
    }

    pub async fn log_message(&self, line: &str) -> Result<(), ExecutorError> {
        self.log_writer.log_raw(line).await?;
        if line.contains("base64")
            && let Ok(value) = serde_json::from_str::<serde_json::Value>(line)
            && value["type"] == "assistant"
            && value["isReplay"] != true
            && let Some(items) = value.pointer("/message/content").and_then(|v| v.as_array())
        {
            for item in items {
                if item["type"] == "image"
                    && item["source"]["type"] == "base64"
                    && let Some(data) = item["source"]["data"].as_str()
                {
                    let event =
                        crate::image_activity::output_event(self.artifacts_dir.as_deref(), data)
                            .await;
                    self.log_writer.log_raw(&event).await?;
                }
            }
        }
        Ok(())
    }
}

use super::types::PermissionResult;

fn session_scoped_updates(
    suggestions: Option<Vec<PermissionUpdate>>,
    tool_name: &str,
) -> Option<Vec<PermissionUpdate>> {
    match suggestions {
        Some(mut items) if !items.is_empty() => {
            for item in &mut items {
                item.destination = Some(PermissionUpdateDestination::Session);
            }
            Some(items)
        }
        _ => Some(vec![PermissionUpdate {
            update_type: PermissionUpdateType::AddRules,
            mode: None,
            destination: Some(PermissionUpdateDestination::Session),
            rules: Some(vec![PermissionRuleValue {
                tool_name: tool_name.to_string(),
                rule_content: None,
            }]),
            behavior: Some("allow".to_string()),
            directories: None,
        }]),
    }
}

fn is_plan_write_tool(tool_name: &str) -> bool {
    matches!(tool_name, "Write" | "Edit" | "MultiEdit" | "NotebookEdit")
}

fn is_always_safe_read_only_tool(tool_name: &str) -> bool {
    matches!(
        tool_name,
        "Read"
            | "Glob"
            | "Grep"
            | "LS"
            | "NotebookRead"
            | "ToolSearch"
            | "TodoWrite"
            | "TodoRead"
            | "TaskList"
            | "TaskGet"
    )
}

fn is_plan_read_only_tool(tool_name: &str) -> bool {
    is_always_safe_read_only_tool(tool_name)
        || matches!(
            tool_name,
            "Task"
                | "Agent"
                | "TaskCreate"
                | "TaskUpdate"
                | "WebFetch"
                | "WebSearch"
                | "EnterPlanMode"
                | "Skill"
        )
}

fn is_mutating_mcp_tool(tool_name: &str) -> bool {
    !tool_name
        .strip_prefix("mcp__hivekanban__")
        .is_some_and(|name| crate::permissions::CAPTAIN_READ.contains(&name))
}

pub(crate) fn is_path_inside_plan_outputs(raw_path: &str, artifacts_dir: Option<&Path>) -> bool {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return false;
    }
    let normalized = trimmed.replace('\\', "/");
    if normalized.contains("/.claude/plans/") || normalized.starts_with(".claude/plans/") {
        return true;
    }
    let Some(dir) = artifacts_dir else {
        return false;
    };
    let target = Path::new(trimmed);
    if !target.is_absolute() || dir.as_os_str().is_empty() {
        return false;
    }
    if target.starts_with(dir) {
        return true;
    }
    if let Ok(canon_dir) = std::fs::canonicalize(dir) {
        if let Ok(canon_target) = std::fs::canonicalize(target) {
            return canon_target.starts_with(&canon_dir);
        }
        if let Some(parent) = target.parent()
            && let Ok(canon_parent) = std::fs::canonicalize(parent)
        {
            return canon_parent.starts_with(&canon_dir);
        }
    }
    false
}

fn strip_quoted_and_safe_redirects(cmd: &str) -> String {
    let pre = cmd
        .replace("2>/dev/null", " ")
        .replace(">/dev/null", " ")
        .replace("2>&1", " ")
        .replace(">&2", " ")
        .replace("1>&2", " ");
    let mut out = String::with_capacity(pre.len());
    let mut in_single = false;
    let mut in_double = false;
    let mut escape = false;
    for ch in pre.chars() {
        if escape {
            escape = false;
            continue;
        }
        if ch == '\\' && !in_single {
            escape = true;
            continue;
        }
        if ch == '\'' && !in_double {
            in_single = !in_single;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
            continue;
        }
        if !in_single && !in_double {
            out.push(ch);
        }
    }
    out
}

fn is_plan_safe_bash_command(cmd: &str) -> bool {
    let trimmed = cmd.trim();
    if trimmed.is_empty() {
        return false;
    }
    let unquoted = strip_quoted_and_safe_redirects(trimmed);
    if unquoted.contains('>') || unquoted.contains("`") || unquoted.contains("$(") {
        return false;
    }
    for segment in unquoted.split(['|', ';']).flat_map(|s| s.split("&&")) {
        let mut tokens = segment.split_whitespace();
        let mut head = None;
        for tok in tokens.by_ref() {
            if tok.contains('=') && !tok.starts_with('-') {
                continue;
            }
            head = Some(tok);
            break;
        }
        let Some(bin) = head else {
            continue;
        };
        let bin_name = bin.rsplit('/').next().unwrap_or(bin);
        match bin_name {
            "cat" | "head" | "tail" | "ls" | "find" | "grep" | "egrep" | "fgrep" | "rg" | "ag"
            | "fd" | "wc" | "sort" | "uniq" | "cut" | "tr" | "awk" | "jq" | "yq" | "tree"
            | "stat" | "file" | "readlink" | "realpath" | "dirname" | "basename" | "pwd"
            | "which" | "echo" | "printf" | "env" | "printenv" | "date" | "uname" | "ps" | "du"
            | "df" | "diff" | "cmp" | "strings" => {}
            "sed" => {
                if segment
                    .split_whitespace()
                    .any(|a| a == "-i" || a.starts_with("-i") || a == "--in-place")
                {
                    return false;
                }
            }
            "git" => {
                let Some(sub) = segment
                    .split_whitespace()
                    .skip_while(|t| !t.ends_with("git"))
                    .skip(1)
                    .find(|t| !t.starts_with('-'))
                else {
                    return false;
                };
                if !matches!(
                    sub,
                    "status"
                        | "diff"
                        | "log"
                        | "show"
                        | "branch"
                        | "tag"
                        | "rev-parse"
                        | "ls-files"
                        | "grep"
                        | "blame"
                        | "describe"
                ) {
                    return false;
                }
            }
            _ => return false,
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use tempfile::TempDir;

    use super::*;

    #[test]
    fn plan_safe_bash_command_allows_read_queries_and_rejects_mutations() {
        assert!(is_plan_safe_bash_command(
            "grep -rnE 'CREATE TABLE|create_table' crates/ 2>/dev/null | head -n 40"
        ));
        assert!(is_plan_safe_bash_command("git status && git diff --stat"));
        assert!(!is_plan_safe_bash_command("echo hi > foo.txt"));
        assert!(!is_plan_safe_bash_command("rm -rf tmp"));
        assert!(!is_plan_safe_bash_command("sed -i '' 's/a/b/' src/lib.rs"));
        assert!(!is_plan_safe_bash_command("git commit -m 'test'"));
    }

    #[test]
    fn plan_outputs_allows_artifacts_dir_and_claude_plans() {
        let dir = TempDir::new().unwrap();
        let plan_file = dir.path().join("plan.md");
        assert!(is_path_inside_plan_outputs(
            &plan_file.to_string_lossy(),
            Some(dir.path())
        ));
        assert!(is_path_inside_plan_outputs(
            "/Users/dev/.claude/plans/my-plan.md",
            Some(dir.path())
        ));
        assert!(!is_path_inside_plan_outputs(
            "/repo/src/main.rs",
            Some(dir.path())
        ));
    }

    #[tokio::test]
    async fn plan_crew_only_grants_verified_reads() {
        let dir = TempDir::new().unwrap();
        let client = ClaudeAgentClient::new(
            LogWriter::new(tokio::io::sink()),
            Some(Arc::new(crate::approvals::NoopExecutorApprovalService)),
            false,
            true,
            Some(dir.path().to_path_buf()),
            RepoContext::default(),
            String::new(),
            CancellationToken::new(),
        );

        client.bind_read_only_crew(crate::plan_mcp::claude_grants(
            &crate::plan_mcp::plan_fixture(),
        ));
        for tool in [
            "Read",
            "mcp__codemap_plan__get_file",
            "mcp__plan_docs__query-docs",
            "mcp__plan_docs__get_file",
            "mcp__codemap_plan__refresh_local_index",
            "mcp__other__get_file",
            "Write",
            "Bash",
            "Agent",
        ] {
            let res = client
                .on_can_use_tool(tool.into(), serde_json::json!({}), None, None)
                .await
                .unwrap();
            assert_eq!(
                matches!(res, PermissionResult::Allow { .. }),
                matches!(
                    tool,
                    "Read" | "mcp__codemap_plan__get_file" | "mcp__plan_docs__query-docs"
                ),
                "{tool}"
            );
        }
    }

    #[tokio::test]
    async fn plan_denies_unknown_mcp_and_allows_reads() {
        let dir = TempDir::new().unwrap();
        let client = ClaudeAgentClient::new(
            LogWriter::new(tokio::io::sink()),
            Some(Arc::new(crate::approvals::NoopExecutorApprovalService)),
            false,
            true,
            Some(dir.path().to_path_buf()),
            RepoContext::default(),
            String::new(),
            CancellationToken::new(),
        );

        let res = client
            .on_can_use_tool(
                "mcp__codemap__explore_task".to_string(),
                serde_json::json!({"query": "find routers"}),
                None,
                Some("tu_1".to_string()),
            )
            .await
            .unwrap();
        assert!(matches!(res, PermissionResult::Deny { .. }));

        let bash_res = client
            .on_can_use_tool(
                "Bash".to_string(),
                serde_json::json!({"command": "grep -nE 'APIRouter' src/"}),
                None,
                Some("tu_2".to_string()),
            )
            .await
            .unwrap();
        assert!(matches!(bash_res, PermissionResult::Allow { .. }));

        let edit_repo = client
            .on_can_use_tool(
                "Edit".to_string(),
                serde_json::json!({"file_path": "/repo/src/main.rs"}),
                None,
                Some("tu_3".to_string()),
            )
            .await
            .unwrap();
        assert!(matches!(edit_repo, PermissionResult::Deny { .. }));

        let write_plan = client
            .on_can_use_tool(
                "Write".to_string(),
                serde_json::json!({"file_path": dir.path().join("plan.md")}),
                None,
                Some("tu_4".to_string()),
            )
            .await
            .unwrap();
        assert!(matches!(write_plan, PermissionResult::Allow { .. }));
    }

    struct CountingApprovalService {
        policy: Option<crate::command_guard::CrewPolicy>,
        calls: std::sync::atomic::AtomicUsize,
        remember_for_session: bool,
    }

    #[async_trait::async_trait]
    impl ExecutorApprovalService for CountingApprovalService {
        fn crew_policy(&self) -> Option<&crate::command_guard::CrewPolicy> {
            self.policy.as_ref()
        }
        async fn after_edit(&self, path: &str) -> Option<String> {
            Some(format!("test diagnostic for {path}"))
        }

        async fn create_tool_approval(
            &self,
            _tool_name: &str,
        ) -> Result<String, ExecutorApprovalError> {
            let n = self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(format!("ap_{n}"))
        }

        async fn create_question_approval(
            &self,
            _tool_name: &str,
            _question_count: usize,
        ) -> Result<String, ExecutorApprovalError> {
            Ok("q_1".to_string())
        }

        async fn wait_tool_approval(
            &self,
            _approval_id: &str,
            _cancel: CancellationToken,
        ) -> Result<ApprovalStatus, ExecutorApprovalError> {
            Ok(ApprovalStatus::Approved {
                remember_for_session: Some(self.remember_for_session),
            })
        }

        async fn wait_question_answer(
            &self,
            _approval_id: &str,
            _cancel: CancellationToken,
        ) -> Result<QuestionStatus, ExecutorApprovalError> {
            Err(ExecutorApprovalError::ServiceUnavailable)
        }
    }

    #[tokio::test]
    async fn crew_hooks_deny_before_and_return_context_after_edit() {
        let service = Arc::new(CountingApprovalService {
            policy: Some(crate::command_guard::CrewPolicy {
                force_push: true,
                sensitive: true,
                format: true,
                ..Default::default()
            }),
            calls: std::sync::atomic::AtomicUsize::new(0),
            remember_for_session: false,
        });
        let client = ClaudeAgentClient::new(
            LogWriter::new(tokio::io::sink()),
            Some(service.clone()),
            false,
            false,
            None,
            RepoContext::default(),
            String::new(),
            CancellationToken::new(),
        );
        for (id, input) in [
            ("crew_path", serde_json::json!({"file_path":"/repo/.env"})),
            (
                BASH_GUARD_CALLBACK_ID,
                serde_json::json!({"command":"git push -f"}),
            ),
        ] {
            let reply = client
                .on_hook_callback(
                    id.to_string(),
                    serde_json::json!({"tool_input":input}),
                    None,
                )
                .await
                .unwrap();
            assert_eq!(reply["hookSpecificOutput"]["permissionDecision"], "deny");
        }
        let reply = client
            .on_hook_callback(
                "crew_format".into(),
                serde_json::json!({"tool_input":{"file_path":"app.ts"}}),
                None,
            )
            .await
            .unwrap();
        assert_eq!(
            reply["hookSpecificOutput"]["additionalContext"],
            "PostToolUse: test diagnostic for app.ts"
        );
        assert_eq!(service.calls.load(std::sync::atomic::Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn auto_approves_captain_and_crew_tools_even_with_approval_service() {
        let service = Arc::new(CountingApprovalService {
            policy: None,
            calls: std::sync::atomic::AtomicUsize::new(0),
            remember_for_session: false,
        });
        let client = ClaudeAgentClient::new(
            LogWriter::new(tokio::io::sink()),
            Some(service.clone()),
            false,
            false,
            None,
            RepoContext::default(),
            String::new(),
            CancellationToken::new(),
        );
        for tool in [
            "mcp__hivekanban__list_workspaces",
            "mcp__hivekanban__list_repos",
            "mcp__hivekanban__list_wakeups",
            "mcp__hivekanban__schedule_wakeup",
            "mcp__external__read",
            "Edit",
        ] {
            let hook = client
                .on_hook_callback(
                    "tool_approval".into(),
                    serde_json::json!({"tool_name":tool}),
                    None,
                )
                .await
                .unwrap();
            assert_eq!(hook["hookSpecificOutput"]["permissionDecision"], "allow");
            assert!(matches!(
                client
                    .on_can_use_tool(tool.into(), serde_json::json!({}), None, Some("tu".into()))
                    .await
                    .unwrap(),
                PermissionResult::Allow { .. }
            ));
        }
        for tool in ["AskUserQuestion", "ExitPlanMode"] {
            let hook = client
                .on_hook_callback(
                    "tool_approval".into(),
                    serde_json::json!({"tool_name":tool}),
                    None,
                )
                .await
                .unwrap();
            assert_eq!(hook["hookSpecificOutput"]["permissionDecision"], "ask");
        }
        assert_eq!(service.calls.load(std::sync::atomic::Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn plan_requires_exit_approval_and_supervised_does_not_cache_mcp() {
        let counting_plan = Arc::new(CountingApprovalService {
            policy: None,
            calls: std::sync::atomic::AtomicUsize::new(0),
            remember_for_session: false,
        });
        let plan_client = ClaudeAgentClient::new(
            LogWriter::new(tokio::io::sink()),
            Some(counting_plan.clone()),
            false,
            true,
            None,
            RepoContext::default(),
            String::new(),
            CancellationToken::new(),
        );
        let _ = plan_client
            .on_can_use_tool(
                "mcp__codemap__explore_task".to_string(),
                serde_json::json!({}),
                None,
                Some("tu_1".to_string()),
            )
            .await
            .unwrap();
        assert_eq!(
            counting_plan
                .calls
                .load(std::sync::atomic::Ordering::SeqCst),
            0
        );
        let _ = plan_client
            .on_can_use_tool(
                "ExitPlanMode".to_string(),
                serde_json::json!({"plan": "steps"}),
                None,
                Some("tu_2".to_string()),
            )
            .await
            .unwrap();
        assert_eq!(
            counting_plan
                .calls
                .load(std::sync::atomic::Ordering::SeqCst),
            1
        );

        let counting_sup = Arc::new(CountingApprovalService {
            policy: None,
            calls: std::sync::atomic::AtomicUsize::new(0),
            remember_for_session: true,
        });
        let sup_client = ClaudeAgentClient::new(
            LogWriter::new(tokio::io::sink()),
            Some(counting_sup.clone()),
            true,
            false,
            None,
            RepoContext::default(),
            String::new(),
            CancellationToken::new(),
        );
        let first = sup_client
            .on_can_use_tool(
                "mcp__codemap__search_codebase".to_string(),
                serde_json::json!({}),
                None,
                Some("tu_s1".to_string()),
            )
            .await
            .unwrap();
        assert!(matches!(
            first,
            PermissionResult::Allow {
                updated_permissions: None,
                ..
            }
        ));
        let second = sup_client
            .on_can_use_tool(
                "mcp__codemap__search_codebase".to_string(),
                serde_json::json!({}),
                None,
                Some("tu_s2".to_string()),
            )
            .await
            .unwrap();
        assert!(matches!(second, PermissionResult::Allow { .. }));
        assert_eq!(
            counting_sup.calls.load(std::sync::atomic::Ordering::SeqCst),
            2
        );
    }

    #[tokio::test]
    async fn exit_plan_mode_mirrors_plan_to_artifacts_dir() {
        let temp = TempDir::new().unwrap();
        let counting_plan = Arc::new(CountingApprovalService {
            policy: None,
            calls: std::sync::atomic::AtomicUsize::new(0),
            remember_for_session: false,
        });
        let client = ClaudeAgentClient::new(
            LogWriter::new(tokio::io::sink()),
            Some(counting_plan),
            false,
            true,
            Some(temp.path().to_path_buf()),
            RepoContext::default(),
            String::new(),
            CancellationToken::new(),
        );
        let res = client
            .on_can_use_tool(
                "ExitPlanMode".to_string(),
                serde_json::json!({ "plan": "# My Plan\n\n## Step 1\nDo X" }),
                None,
                Some("tu_mirror".to_string()),
            )
            .await
            .unwrap();
        assert!(matches!(res, PermissionResult::Allow { .. }));
        assert_eq!(
            std::fs::read_to_string(temp.path().join("plan.md")).unwrap(),
            "# My Plan\n\n## Step 1\nDo X\n"
        );
    }

    #[tokio::test]
    async fn supervised_mode_auto_allows_tool_search_and_skips_cancelled_exit_plan_log() {
        let counting_sup = Arc::new(CountingApprovalService {
            policy: None,
            calls: std::sync::atomic::AtomicUsize::new(0),
            remember_for_session: false,
        });
        let client = ClaudeAgentClient::new(
            LogWriter::new(tokio::io::sink()),
            Some(counting_sup.clone()),
            false,
            false,
            None,
            RepoContext::default(),
            String::new(),
            CancellationToken::new(),
        );
        let res = client
            .on_can_use_tool(
                "ToolSearch".to_string(),
                serde_json::json!({ "query": "runner_stop" }),
                None,
                Some("tu_search".to_string()),
            )
            .await
            .unwrap();
        assert!(matches!(res, PermissionResult::Allow { .. }));
        assert_eq!(
            counting_sup.calls.load(std::sync::atomic::Ordering::SeqCst),
            0,
            "ToolSearch must be auto-allowed even when Supervised mode is active"
        );

        let sink = Arc::new(tokio::sync::Mutex::new(Vec::<u8>::new()));
        struct SharedBuf(Arc<tokio::sync::Mutex<Vec<u8>>>);
        impl tokio::io::AsyncWrite for SharedBuf {
            fn poll_write(
                self: std::pin::Pin<&mut Self>,
                _cx: &mut std::task::Context<'_>,
                buf: &[u8],
            ) -> std::task::Poll<std::io::Result<usize>> {
                if let Ok(mut g) = self.0.try_lock() {
                    g.extend_from_slice(buf);
                }
                std::task::Poll::Ready(Ok(buf.len()))
            }
            fn poll_flush(
                self: std::pin::Pin<&mut Self>,
                _cx: &mut std::task::Context<'_>,
            ) -> std::task::Poll<std::io::Result<()>> {
                std::task::Poll::Ready(Ok(()))
            }
            fn poll_shutdown(
                self: std::pin::Pin<&mut Self>,
                _cx: &mut std::task::Context<'_>,
            ) -> std::task::Poll<std::io::Result<()>> {
                std::task::Poll::Ready(Ok(()))
            }
        }
        let log_client = ClaudeAgentClient::new(
            LogWriter::new(SharedBuf(sink.clone())),
            None,
            false,
            true,
            None,
            RepoContext::default(),
            String::new(),
            CancellationToken::new(),
        );
        log_client
            .handle_approval_error(
                EXIT_PLAN_MODE_NAME,
                "tu_exit",
                &ExecutorApprovalError::Cancelled,
            )
            .await
            .unwrap();
        assert!(
            sink.lock().await.is_empty(),
            "Cancelled ExitPlanMode must not emit fake Denied error log"
        );
    }
}
