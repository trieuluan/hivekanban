use serde::{Deserialize, Serialize};
use ts_rs::TS;
use workspace_utils::approvals::{ApprovalStatus, QuestionStatus};

use crate::logs::utils::shell_command_parsing::CommandCategory;

pub mod plain_text_processor;
pub mod stderr_processor;
pub mod utils;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ToolResultValueType {
    Markdown,
    Json,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ToolResult {
    pub r#type: ToolResultValueType,
    /// For Markdown, this will be a JSON string; for JSON, a structured value
    pub value: serde_json::Value,
}

impl ToolResult {
    pub fn markdown<S: Into<String>>(markdown: S) -> Self {
        Self {
            r#type: ToolResultValueType::Markdown,
            value: serde_json::Value::String(markdown.into()),
        }
    }

    pub fn json(value: serde_json::Value) -> Self {
        Self {
            r#type: ToolResultValueType::Json,
            value,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum CommandExitStatus {
    ExitCode { code: i32 },
    Success { success: bool },
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct CommandRunResult {
    pub exit_status: Option<CommandExitStatus>,
    pub output: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct NormalizedConversation {
    pub entries: Vec<NormalizedEntry>,
    pub session_id: Option<String>,
    pub executor_type: String,
    pub prompt: Option<String>,
    pub summary: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum NormalizedEntryError {
    SetupRequired,
    Other,
}

#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum NormalizedEntryType {
    UserMessage,
    UserFeedback {
        denied_tool: String,
    },
    AssistantMessage,
    ToolUse {
        tool_name: String,
        action_type: ActionType,
        status: ToolStatus,
    },
    SystemMessage,
    ErrorMessage {
        error_type: NormalizedEntryError,
    },
    Thinking,
    Loading,
    /// Non-visible marker emitted when an assistant message ends a conversational
    /// turn (`stop_reason == "end_turn"`). Used by interactive (headed) sessions,
    /// which stay `running` across turns, to drive the per-turn "working" spinner
    /// from the transcript instead of the process status. Filtered out of the
    /// rendered timeline; never shown to the user.
    TurnComplete,
    /// Non-visible stream heartbeat / keep-alive counter updated in-place at a
    /// single entry slot per process run. Refreshes UI `lastActivityAt` and
    /// pulses the status-bar beacon without rendering in the chat timeline.
    Heartbeat {
        count: u32,
    },
    NextAction {
        failed: bool,
        execution_processes: usize,
        needs_setup: bool,
    },
    TokenUsageInfo(TokenUsageInfo),
    UserAnsweredQuestions {
        answers: Vec<AnsweredQuestion>,
    },
}

/// A question–answer pair from a completed AskUserQuestion interaction.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct AnsweredQuestion {
    pub question: String,
    pub answer: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[ts(export)]
pub struct ContextCategoryMetric {
    pub key: String,
    pub tokens: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[ts(export)]
pub struct AuxiliaryUsage {
    pub requested_model: String,
    pub model: Option<String>,
    pub requests: u32,
    #[serde(default)]
    pub missing_usage: u32,
    pub input_tokens: u32,
    pub output_tokens: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[ts(export)]
pub struct ContextBreakdown {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auxiliary: Option<AuxiliaryUsage>,
    /// Distinguishes overlapping proxy responses. Never expose request IDs.
    #[serde(skip)]
    #[ts(skip)]
    pub proxy_request: Option<String>,
    // Original routing expression, separate from the resolved provider/model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requested_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_combo: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_model: Option<String>,
    pub source: String,
    pub categories: Vec<ContextCategoryMetric>,
    pub payload_tokens: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_read_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_creation_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_context_window: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct TokenUsageInfo {
    pub total_tokens: u32,
    pub model_context_window: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_read_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_creation_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct NormalizedEntry {
    pub timestamp: Option<String>,
    pub entry_type: NormalizedEntryType,
    pub content: String,
    #[ts(skip)]
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, Default)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ToolStatus {
    #[default]
    Created,
    Success,
    Failed,
    Denied {
        reason: Option<String>,
    },
    PendingApproval {
        approval_id: String,
    },
    TimedOut,
}

impl ToolStatus {
    pub fn from_approval_status(status: &ApprovalStatus) -> Option<Self> {
        match status {
            ApprovalStatus::Approved { .. } => Some(ToolStatus::Created),
            ApprovalStatus::Denied { reason } => Some(ToolStatus::Denied {
                reason: reason.clone(),
            }),
            ApprovalStatus::TimedOut => Some(ToolStatus::TimedOut),
            ApprovalStatus::Pending => None,
        }
    }

    pub fn from_question_status(status: &QuestionStatus) -> Self {
        match status {
            QuestionStatus::Answered { .. } => ToolStatus::Success,
            QuestionStatus::TimedOut => ToolStatus::TimedOut,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct TodoItem {
    pub content: String,
    pub status: String,
    #[serde(default)]
    pub priority: Option<String>,
}

/// Types of tool actions that can be performed
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum ActionType {
    FileRead {
        path: String,
    },
    FileEdit {
        path: String,
        changes: Vec<FileChange>,
    },
    CommandRun {
        command: String,
        #[serde(default)]
        result: Option<CommandRunResult>,
        #[serde(default)]
        category: CommandCategory,
    },
    Search {
        query: String,
    },
    WebFetch {
        url: String,
    },
    /// Generic tool with optional arguments and result for rich rendering
    Tool {
        tool_name: String,
        #[serde(default)]
        arguments: Option<serde_json::Value>,
        #[serde(default)]
        result: Option<ToolResult>,
    },
    TaskCreate {
        description: String,
        #[serde(default)]
        subagent_type: Option<String>,
        #[serde(default)]
        result: Option<ToolResult>,
        #[serde(default)]
        #[ts(optional)]
        steps: Option<Vec<SubagentStep>>,
    },
    PlanPresentation {
        plan: String,
    },
    TodoManagement {
        todos: Vec<TodoItem>,
        operation: String,
    },
    AskUserQuestion {
        questions: Vec<AskUserQuestionItem>,
    },
    Other {
        description: String,
    },
}

/// A single child activity step executed inside a subagent.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct SubagentStep {
    pub id: String,
    pub kind: String,
    pub label: String,
    #[serde(default)]
    pub target: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
}

/// Normalize varied CLI todo/step status strings into canonical HiveKanban statuses:
/// `"completed"`, `"in_progress"`, `"cancelled"`, `"failed"`, or `"pending"`.
pub fn normalize_todo_status_str(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('"').to_ascii_lowercase();
    match trimmed.as_str() {
        "done" | "completed" | "complete" | "finished" | "todo_status_completed" => {
            "completed".to_string()
        }
        "in_progress"
        | "in-progress"
        | "active"
        | "running"
        | "working"
        | "todo_status_in_progress" => "in_progress".to_string(),
        "skipped"
        | "cancelled"
        | "canceled"
        | "deleted"
        | "todo_status_cancelled"
        | "todo_status_canceled" => "cancelled".to_string(),
        "failed" | "error" | "todo_status_failed" => "failed".to_string(),
        _ => "pending".to_string(),
    }
}

fn canonical_tool_leaf(tool_name: &str) -> String {
    let trimmed = tool_name.trim();
    let after_colon = trimmed.rsplit(':').next().unwrap_or(trimmed);
    let leaf = after_colon.rsplit("__").next().unwrap_or(after_colon);
    leaf.to_ascii_lowercase()
}

fn collect_arg_objects(
    arguments: Option<&serde_json::Value>,
) -> Vec<&serde_json::Map<String, serde_json::Value>> {
    let mut objects = Vec::new();
    let Some(val) = arguments else {
        return objects;
    };
    let Some(outer) = val.as_object() else {
        return objects;
    };
    objects.push(outer);
    for key in ["args", "input", "parameters", "arguments"] {
        if let Some(inner) = outer.get(key).and_then(|v| v.as_object()) {
            objects.push(inner);
        }
    }
    objects
}

fn extract_str_from_objects(
    objects: &[&serde_json::Map<String, serde_json::Value>],
    keys: &[&str],
) -> Option<String> {
    for obj in objects {
        for key in keys {
            if let Some(val) = obj.get(*key).and_then(|v| v.as_str()) {
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
    }
    None
}

/// Maps generic tool calls representing subagent delegation across CLIs into `ActionType::TaskCreate`.
pub fn try_subagent_action_from_tool(
    tool_name: &str,
    arguments: Option<&serde_json::Value>,
    result: Option<ToolResult>,
) -> Option<ActionType> {
    let normalized = tool_name.trim().to_ascii_lowercase();
    let is_subagent = matches!(
        normalized.as_str(),
        "task"
            | "subagent"
            | "invoke_subagent"
            | "spawn_agent"
            | "delegate"
            | "run_subagent"
            | "agent"
    ) || normalized.ends_with("_subagent");
    if !is_subagent {
        return None;
    }

    let extract_str = |keys: &[&str]| -> Option<String> {
        let obj = arguments?.as_object()?;
        for key in keys {
            if let Some(val) = obj.get(*key).and_then(|v| v.as_str()) {
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
        None
    };

    let description = extract_str(&["description", "prompt", "task", "instruction", "title"])
        .unwrap_or_else(|| "Subagent task".to_string());
    let subagent_type = extract_str(&[
        "subagent_type",
        "agent_type",
        "type",
        "role",
        "agent",
        "subagent",
    ]);

    Some(ActionType::TaskCreate {
        description,
        subagent_type,
        result,
        steps: None,
    })
}

/// Maps plan handoff / plan presentation / rich review-checkpoint tools across CLIs into `ActionType::PlanPresentation`.
pub fn try_plan_action_from_tool(
    tool_name: &str,
    arguments: Option<&serde_json::Value>,
    result_text: Option<&str>,
) -> Option<(ActionType, String)> {
    let leaf = canonical_tool_leaf(tool_name);
    let compact = leaf.replace(['_', '-'], "");
    let is_exit_plan_tool = matches!(
        compact.as_str(),
        "exitplanmode"
            | "exitplanmodetoolcall"
            | "exitspecmode"
            | "exitspecmodetoolcall"
            | "planexit"
            | "presentplan"
            | "createplan"
            | "createplantoolcall"
            | "saveplan"
    );
    let is_enter_plan_tool = matches!(
        compact.as_str(),
        "enterplanmode" | "enterplanmodetoolcall" | "planenter" | "enterspecmode"
    );
    if !is_exit_plan_tool && !is_enter_plan_tool {
        return None;
    }

    let objects = collect_arg_objects(arguments);
    if is_enter_plan_tool {
        let report = extract_str_from_objects(
            &objects,
            &[
                "reason", "report", "status", "summary", "plan", "markdown", "content", "body",
            ],
        )
        .or_else(|| {
            result_text
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })?;
        if report.contains('\n') || report.chars().count() >= 80 {
            return Some((
                ActionType::PlanPresentation { plan: report },
                "Plan checkpoint".to_string(),
            ));
        }
        return None;
    }

    let mut plan = extract_str_from_objects(
        &objects,
        &[
            "plan",
            "spec",
            "markdown",
            "planMarkdown",
            "plan_markdown",
            "content",
            "body",
            "summary",
        ],
    );

    if plan.is_none() {
        for obj in &objects {
            if let Some(steps) = obj.get("steps").and_then(|v| v.as_array()) {
                let mut lines = Vec::new();
                if let Some(title) = obj
                    .get("title")
                    .or_else(|| obj.get("name"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    lines.push(format!("# {title}"));
                    lines.push(String::new());
                }
                for step in steps {
                    if let Some(s) = step.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                        lines.push(format!("- {s}"));
                    } else if let Some(step_obj) = step.as_object() {
                        let text = ["title", "content", "step", "description"]
                            .iter()
                            .find_map(|k| step_obj.get(*k).and_then(|v| v.as_str()))
                            .map(str::trim)
                            .filter(|s| !s.is_empty());
                        if let Some(text) = text {
                            lines.push(format!("- {text}"));
                        }
                    }
                }
                if !lines.is_empty() {
                    plan = Some(lines.join("\n"));
                    break;
                }
            }
        }
    }

    if plan.is_none() {
        plan = extract_str_from_objects(&objects, &["reason"]);
    }
    if plan.is_none() {
        plan = result_text
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
    }

    let plan_body = plan.unwrap_or_default();
    Some((
        ActionType::PlanPresentation { plan: plan_body },
        "Plan".to_string(),
    ))
}

/// Returns `true` when `tool_name` represents entering / pausing in plan mode
/// (e.g. `EnterPlanMode`, `enter_plan_mode`, `enter_spec_mode`) rather than
/// presenting a finished plan.
pub fn is_enter_plan_tool_name(tool_name: &str) -> bool {
    let leaf = canonical_tool_leaf(tool_name);
    let compact = leaf.replace(['_', '-'], "");
    matches!(
        compact.as_str(),
        "enterplanmode" | "enterplanmodetoolcall" | "planenter" | "enterspecmode"
    )
}

/// Returns `true` when `markdown` is a short post-approval resume confirmation
/// snippet rather than a full technical plan.
pub fn is_plan_resume_snippet(markdown: &str) -> bool {
    let trimmed = markdown.trim();
    if trimmed.is_empty() || trimmed.lines().count() > 8 || trimmed.len() >= 400 {
        return false;
    }
    let first_line = trimmed
        .lines()
        .find(|line| !line.trim().is_empty())
        .map(|line| line.trim_start_matches(['#', ' ', '\t']).trim())
        .unwrap_or("");
    let lower = first_line.to_ascii_lowercase();
    lower.starts_with("remaining plan")
        || lower.starts_with("execution is on track")
        || lower.starts_with("on track")
        || lower.starts_with("continue execution")
        || lower.starts_with("tiếp tục thực thi")
}

/// Mirrors a plan markdown string into `<artifacts_dir>/plan.md` atomically,
/// avoiding redundant writes and protecting freshly written detailed `plan.md`
/// files from being overwritten by short pointer summaries.
pub fn mirror_plan_to_artifacts_dir(
    artifacts_dir: Option<&std::path::Path>,
    plan_markdown: &str,
) -> bool {
    let Some(dir) = artifacts_dir else {
        return false;
    };
    let trimmed = plan_markdown.trim();
    if trimmed.is_empty() || is_plan_resume_snippet(trimmed) {
        return false;
    }
    if std::fs::create_dir_all(dir).is_err() {
        return false;
    }
    let target = dir.join("plan.md");
    if target.is_file() {
        let existing_raw = std::fs::read_to_string(&target).unwrap_or_default();
        let existing = existing_raw.trim();
        if existing == trimmed {
            return false;
        }
        if trimmed.len() < 400 && existing.len() > trimmed.len().saturating_mul(2) {
            let is_fresh = std::fs::metadata(&target)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|elapsed| elapsed < std::time::Duration::from_secs(60));
            if is_fresh {
                return false;
            }
        }
    }
    let tmp = dir.join(format!(".plan.md.tmp.{}", uuid::Uuid::new_v4()));
    let content = format!("{trimmed}\n");
    if std::fs::write(&tmp, content).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return false;
    }
    if std::fs::rename(&tmp, &target).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return false;
    }
    true
}

/// Returns `true` when `raw_path` points to a Claude Code internal plan file
/// (`~/.claude/plans/*.md`).
pub fn is_claude_plans_markdown_path(raw_path: &str) -> bool {
    let normalized = raw_path.trim().replace('\\', "/");
    (normalized.contains("/.claude/plans/") || normalized.starts_with(".claude/plans/"))
        && normalized.ends_with(".md")
}

/// Scans `~/.claude/plans/*.md` for the most recently modified non-empty plan
/// file within `max_age`. Used as a fallback when Claude Code v2.1+ invokes
/// `ExitPlanMode` with an empty `{}` input payload.
pub fn read_recent_claude_plan_file(
    max_age: std::time::Duration,
) -> Option<(std::path::PathBuf, String)> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
    let plans_dir = std::path::PathBuf::from(home).join(".claude").join("plans");
    read_recent_claude_plan_file_in_dir(&plans_dir, max_age)
}

fn read_recent_claude_plan_file_in_dir(
    plans_dir: &std::path::Path,
    max_age: std::time::Duration,
) -> Option<(std::path::PathBuf, String)> {
    let entries = std::fs::read_dir(plans_dir).ok()?;
    let mut newest: Option<(std::time::SystemTime, std::path::PathBuf)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let Ok(modified) = meta.modified() else {
            continue;
        };
        if let Ok(elapsed) = modified.elapsed()
            && elapsed > max_age
        {
            continue;
        }
        if newest
            .as_ref()
            .is_none_or(|(prev_time, _)| modified > *prev_time)
        {
            newest = Some((modified, path));
        }
    }
    let (_, path) = newest?;
    let contents = std::fs::read_to_string(&path).ok()?;
    if contents.trim().is_empty() {
        return None;
    }
    Some((path, contents))
}

/// Resolves plan markdown for an `ExitPlanMode` request and mirrors it into
/// `<artifacts_dir>/plan.md` when missing or updated.
pub fn resolve_and_mirror_exit_plan(
    artifacts_dir: Option<&std::path::Path>,
    input: &serde_json::Value,
    hint_plan_file: Option<&std::path::Path>,
) -> Option<String> {
    if let Some((ActionType::PlanPresentation { plan }, _)) =
        try_plan_action_from_tool("ExitPlanMode", Some(input), None)
        && !plan.trim().is_empty()
    {
        mirror_plan_to_artifacts_dir(artifacts_dir, &plan);
        return Some(plan);
    }

    let objects = collect_arg_objects(Some(input));
    if let Some(raw_path) = extract_str_from_objects(
        &objects,
        &["planFilePath", "plan_file_path", "file_path", "path"],
    ) && is_claude_plans_markdown_path(&raw_path)
        && let Ok(contents) = std::fs::read_to_string(&raw_path)
        && !contents.trim().is_empty()
    {
        mirror_plan_to_artifacts_dir(artifacts_dir, &contents);
        return Some(contents);
    }

    if let Some(hint) = hint_plan_file
        && let Ok(contents) = std::fs::read_to_string(hint)
        && !contents.trim().is_empty()
    {
        mirror_plan_to_artifacts_dir(artifacts_dir, &contents);
        return Some(contents);
    }

    if let Some((_, contents)) = read_recent_claude_plan_file(std::time::Duration::from_secs(1800))
    {
        mirror_plan_to_artifacts_dir(artifacts_dir, &contents);
        return Some(contents);
    }

    if let Some(dir) = artifacts_dir
        && let Ok(existing) = std::fs::read_to_string(dir.join("plan.md"))
        && !existing.trim().is_empty()
    {
        return Some(existing);
    }

    None
}

/// Extracts plan markdown (or `.claude/plans/*.md` file contents) from an
/// `ExitPlanMode`-style tool input payload and mirrors it into
/// `<artifacts_dir>/plan.md`.
pub fn mirror_plan_from_tool_input(
    artifacts_dir: Option<&std::path::Path>,
    input: &serde_json::Value,
) -> bool {
    resolve_and_mirror_exit_plan(artifacts_dir, input, None).is_some()
}

/// Maps checklist / todo update tools across CLIs into `ActionType::TodoManagement`.
pub fn try_todo_action_from_tool(
    tool_name: &str,
    arguments: Option<&serde_json::Value>,
) -> Option<(ActionType, String)> {
    let leaf = canonical_tool_leaf(tool_name);
    let compact = leaf.replace(['_', '-'], "");
    let is_todo_tool = matches!(
        compact.as_str(),
        "updatesteps"
            | "todowrite"
            | "writetodos"
            | "updatetodos"
            | "updatetodostoolcall"
            | "todotoolcall"
            | "updateplan"
            | "managetodolist"
    );
    if !is_todo_tool {
        return None;
    }

    let array_items: Option<&Vec<serde_json::Value>> =
        arguments.and_then(|v| v.as_array()).or_else(|| {
            let objects = collect_arg_objects(arguments);
            for obj in objects {
                for key in ["steps", "todos", "items", "tasks", "plan"] {
                    if let Some(arr) = obj.get(key).and_then(|v| v.as_array()) {
                        return Some(arr);
                    }
                }
            }
            None
        });

    let mut todos = Vec::new();
    let mut active_focus: Option<String> = None;
    if let Some(items) = array_items {
        for item in items {
            let Some(obj) = item.as_object() else {
                continue;
            };
            let content = [
                "title",
                "content",
                "step",
                "description",
                "subject",
                "label",
                "text",
            ]
            .iter()
            .find_map(|k| obj.get(*k).and_then(|v| v.as_str()))
            .map(str::trim)
            .filter(|s| !s.is_empty());

            let Some(content) = content else {
                continue;
            };

            let status = if let Some(s) = obj
                .get("status")
                .or_else(|| obj.get("state"))
                .and_then(|v| v.as_str())
            {
                normalize_todo_status_str(s)
            } else if let Some(done) = obj
                .get("completed")
                .or_else(|| obj.get("done"))
                .and_then(|v| v.as_bool())
            {
                if done {
                    "completed".to_string()
                } else {
                    "pending".to_string()
                }
            } else {
                "pending".to_string()
            };

            if status == "in_progress" && active_focus.is_none() {
                active_focus = obj
                    .get("activeForm")
                    .or_else(|| obj.get("active_form"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
            }

            let priority = obj
                .get("priority")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);

            todos.push(TodoItem {
                content: content.to_string(),
                status,
                priority,
            });
        }
    }

    if active_focus.is_none() {
        let objects = collect_arg_objects(arguments);
        active_focus = extract_str_from_objects(&objects, &["explanation"]);
    }

    let summary = if let Some(focus) = active_focus {
        format!("Focus: {focus}")
    } else if todos.is_empty() {
        "TODO list updated".to_string()
    } else {
        let done = todos.iter().filter(|t| t.status == "completed").count();
        format!("TODO list updated ({done}/{})", todos.len())
    };

    Some((
        ActionType::TodoManagement {
            todos,
            operation: "update".to_string(),
        },
        summary,
    ))
}

/// Maps focus and plan-mode entry tools across CLIs into concise `ActionType::Other` summaries.
pub fn try_mode_or_focus_action_from_tool(
    tool_name: &str,
    arguments: Option<&serde_json::Value>,
) -> Option<(ActionType, String)> {
    let leaf = canonical_tool_leaf(tool_name);
    let compact = leaf.replace(['_', '-'], "");
    let objects = collect_arg_objects(arguments);

    match compact.as_str() {
        "updatefocus" | "reportintent" | "setfocus" | "setstatus" | "updatestatus" => {
            let focus = extract_focus_str_from_objects(&objects);
            let desc = match focus {
                Some(f) => format!("Focus: {f}"),
                None => "Update focus".to_string(),
            };
            Some((
                ActionType::Other {
                    description: desc.clone(),
                },
                desc,
            ))
        }
        "enterplanmode" | "planenter" | "enterspecmode" => {
            let reason = extract_str_from_objects(&objects, &["reason", "summary"]);
            let desc = match reason {
                Some(r) => format!("Enter plan mode: {r}"),
                None => "Enter plan mode".to_string(),
            };
            Some((
                ActionType::Other {
                    description: desc.clone(),
                },
                desc,
            ))
        }
        _ => None,
    }
}

fn extract_focus_str_from_objects(
    objects: &[&serde_json::Map<String, serde_json::Value>],
) -> Option<String> {
    const KEYS: [&str; 6] = ["focus", "intent", "summary", "status", "message", "title"];
    for obj in objects {
        for key in KEYS {
            if let Some(s) = obj.get(key).and_then(|v| v.as_str()) {
                let trimmed = s.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let lower = trimmed.to_ascii_lowercase();
                if matches!(
                    lower.as_str(),
                    "update_focus"
                        | "update focus"
                        | "report_intent"
                        | "reporting intent"
                        | "report intent"
                        | "set_focus"
                        | "set_status"
                        | "update_status"
                ) {
                    continue;
                }
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn extract_str_or_num_from_objects(
    objects: &[&serde_json::Map<String, serde_json::Value>],
    keys: &[&str],
) -> Option<String> {
    for obj in objects {
        for key in keys {
            if let Some(val) = obj.get(*key) {
                if let Some(s) = val.as_str() {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        return Some(trimmed.to_string());
                    }
                } else if val.is_number() {
                    return Some(val.to_string());
                }
            }
        }
    }
    None
}

/// Maps background task / shell inspection, stdin input, and termination tools across CLIs
/// (`manage_task`, `manage_subagents`, `BashOutput`, `TaskOutput`, `KillShell`, `TaskStop`,
/// `write_stdin`, `readBackgroundTerminalToolCall`, `killBackgroundTerminalToolCall`, etc.)
/// into an enriched `ActionType::Tool` carrying `__bg_task` metadata.
pub fn try_background_task_action_from_tool(
    tool_name: &str,
    arguments: Option<&serde_json::Value>,
    result: Option<ToolResult>,
) -> Option<(ActionType, String)> {
    let leaf = canonical_tool_leaf(tool_name);
    let compact = leaf.replace(['_', '-'], "");
    let objects = collect_arg_objects(arguments);

    let (operation, target_kind): (&'static str, &'static str) = match compact.as_str() {
        "managetask" => {
            let action = extract_str_from_objects(&objects, &["Action", "action"])
                .unwrap_or_else(|| "status".to_string())
                .to_ascii_lowercase();
            let op = match action.as_str() {
                "list" => "list",
                "send_input" | "sendinput" => "send_input",
                "kill" => "kill",
                _ => "status",
            };
            (op, "process")
        }
        "managesubagents" => {
            let action = extract_str_from_objects(&objects, &["Action", "action"])
                .unwrap_or_else(|| "list".to_string())
                .to_ascii_lowercase();
            let op = match action.as_str() {
                "kill" | "kill_all" | "killall" => "kill",
                _ => "list",
            };
            (op, "subagent")
        }
        "bashoutput"
        | "getbackgroundoutput"
        | "checkbackgroundprocess"
        | "processoutput"
        | "processstatus"
        | "readbackgroundterminal"
        | "readbackgroundterminaltoolcall"
        | "backgroundshelloutput" => ("status", "process"),
        "taskoutput" => ("status", "subagent"),
        "killshell"
        | "killbackgroundprocess"
        | "processkill"
        | "stopbackgroundprocess"
        | "killbackgroundterminal"
        | "killbackgroundterminaltoolcall" => ("kill", "process"),
        "taskstop" => ("kill", "subagent"),
        "processlist" | "listbackgroundprocesses" => ("list", "process"),
        "processinput" | "sendbackgroundinput" => ("send_input", "process"),
        "writestdin" => {
            let raw_chars = objects.iter().find_map(|obj| {
                ["chars", "input", "Input", "stdin"]
                    .iter()
                    .find_map(|k| obj.get(*k).and_then(|v| v.as_str()))
            });
            let op = match raw_chars {
                Some(s) if s.contains('\u{0003}') => "kill",
                Some(s) if !s.is_empty() => "send_input",
                _ => "status",
            };
            (op, "process")
        }
        _ => return None,
    };

    let mut task_id = extract_str_or_num_from_objects(
        &objects,
        &[
            "TaskId",
            "task_id",
            "taskId",
            "bash_id",
            "bashId",
            "shell_id",
            "shellId",
            "terminal_id",
            "terminalId",
            "session_id",
            "sessionId",
            "process_id",
            "processId",
        ],
    );
    if task_id.is_none() {
        for obj in &objects {
            if let Some(arr) = obj
                .get("ConversationIds")
                .or_else(|| obj.get("conversation_ids"))
                .and_then(|v| v.as_array())
            {
                let ids: Vec<String> = arr
                    .iter()
                    .filter_map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()))
                    .map(str::to_string)
                    .collect();
                if !ids.is_empty() {
                    task_id = Some(ids.join(", "));
                    break;
                }
            }
        }
    }

    let short_id = task_id
        .as_deref()
        .map(|id| id.rsplit('/').next().unwrap_or(id).to_string());

    let input_text = if operation == "send_input" {
        objects
            .iter()
            .find_map(|obj| {
                ["Input", "input", "chars", "stdin"]
                    .iter()
                    .find_map(|k| obj.get(*k).and_then(|v| v.as_str()))
            })
            .map(|s| s.trim_end_matches(['\r', '\n']).to_string())
    } else {
        None
    };

    let result_text = result.as_ref().map(|r| match &r.value {
        serde_json::Value::String(s) => s.clone(),
        other => serde_json::to_string_pretty(other).unwrap_or_default(),
    });
    let task_state = if operation == "kill" {
        "killed"
    } else if let Some(text) = result_text.as_deref() {
        let lower = text.to_ascii_lowercase();
        if lower.contains("status: running") || lower.contains("still running") {
            "running"
        } else if lower.contains("status: killed") || lower.contains("terminated") {
            "killed"
        } else if lower.contains("status: failed") {
            "failed"
        } else {
            "done"
        }
    } else {
        "running"
    };

    let mut enriched = arguments
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    enriched.insert(
        "__bg_task".to_string(),
        serde_json::json!({
            "operation": operation,
            "task_id": task_id,
            "short_id": short_id,
            "input": input_text,
            "target_kind": target_kind,
            "source_tool": tool_name,
            "task_state": task_state,
        }),
    );

    let summary = match operation {
        "kill" => short_id
            .as_deref()
            .map(|id| format!("Stop background task #{id}"))
            .unwrap_or_else(|| "Stop background tasks".to_string()),
        "send_input" => format!("Send input to #{}", short_id.as_deref().unwrap_or("task")),
        "list" => "List background tasks".to_string(),
        _ => short_id
            .as_deref()
            .map(|id| format!("Check background task #{id}"))
            .unwrap_or_else(|| "Check background task".to_string()),
    };

    Some((
        ActionType::Tool {
            tool_name: tool_name.to_string(),
            arguments: Some(serde_json::Value::Object(enriched)),
            result,
        },
        summary,
    ))
}

/// A single question in an AskUserQuestion tool call.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct AskUserQuestionItem {
    pub question: String,
    pub header: String,
    pub options: Vec<AskUserQuestionOption>,
    #[serde(rename = "multiSelect")]
    pub multi_select: bool,
}

/// An option for an AskUserQuestion question.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct AskUserQuestionOption {
    pub label: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum FileChange {
    /// Create a file if it doesn't exist, and overwrite its content.
    Write { content: String },
    /// Delete a file.
    Delete,
    /// Rename a file.
    Rename { new_path: String },
    /// Edit a file with a unified diff.
    Edit {
        /// Unified diff containing file header and hunks.
        unified_diff: String,
        /// Whether line number in the hunks are reliable.
        has_line_numbers: bool,
    },
}

/// Inspect normalized entry history in `msg_store` and finalize any tool/subagent
/// entries still left in `Created` or `PendingApproval` when the execution ends.
/// Idempotent: already-finalized entries produce no extra patches.
pub fn finalize_dangling_entries_in_store(
    msg_store: &workspace_utils::msg_store::MsgStore,
    fallback_status: ToolStatus,
) {
    let history = msg_store.get_history();
    let mut latest_entries: std::collections::BTreeMap<usize, NormalizedEntry> =
        std::collections::BTreeMap::new();
    let mut saw_timeout_or_stall = false;

    for msg in history {
        if let workspace_utils::log_msg::LogMsg::JsonPatch(patch) = msg
            && let Some((idx, entry)) =
                crate::logs::utils::patch::extract_normalized_entry_from_patch(&patch)
        {
            if matches!(entry.entry_type, NormalizedEntryType::ErrorMessage { .. }) {
                let lower = entry.content.to_ascii_lowercase();
                if lower.contains("timed out")
                    || lower.contains("timeout")
                    || lower.contains("10m after the last turn")
                    || lower.contains("stalled")
                    || lower.contains("quá thời gian")
                    || lower.contains("tự động ngắt")
                    || lower.contains("stopping the session")
                {
                    saw_timeout_or_stall = true;
                }
            }
            latest_entries.insert(idx, entry);
        }
    }

    let resolved_status = if saw_timeout_or_stall || matches!(fallback_status, ToolStatus::TimedOut)
    {
        ToolStatus::TimedOut
    } else {
        fallback_status
    };

    for (idx, entry) in latest_entries {
        if let NormalizedEntryType::ToolUse {
            tool_name,
            mut action_type,
            status,
        } = entry.entry_type
            && matches!(
                status,
                ToolStatus::Created | ToolStatus::PendingApproval { .. }
            )
        {
            if let ActionType::TaskCreate {
                steps: Some(ref mut steps),
                ..
            } = action_type
            {
                for step in steps.iter_mut() {
                    if step.status.is_none() || step.status.as_deref() == Some("running") {
                        step.status = Some("failed".to_string());
                    }
                }
            }

            let updated_entry = NormalizedEntry {
                timestamp: entry.timestamp,
                entry_type: NormalizedEntryType::ToolUse {
                    tool_name,
                    action_type,
                    status: resolved_status.clone(),
                },
                content: entry.content,
                metadata: entry.metadata,
            };
            msg_store.push_patch(crate::logs::utils::ConversationPatch::replace(
                idx,
                updated_entry,
            ));
        }
    }
}

/// Wrap normalizer task handles so that once all log-processing tasks finish
/// (after `LogMsg::Finished`), any remaining dangling tool/subagent entries are
/// finalized in `msg_store`.
pub fn wrap_normalizer_handles(
    msg_store: std::sync::Arc<workspace_utils::msg_store::MsgStore>,
    handles: Vec<tokio::task::JoinHandle<()>>,
) -> Vec<tokio::task::JoinHandle<()>> {
    let coordinator = tokio::spawn(async move {
        for handle in handles {
            let _ = handle.await;
        }
        finalize_dangling_entries_in_store(&msg_store, ToolStatus::Failed);
    });
    vec![coordinator]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn try_subagent_action_maps_known_tool_names() {
        let args = serde_json::json!({
            "description": "Audit backup routes",
            "subagent_type": "explore"
        });
        let action = try_subagent_action_from_tool("spawn_agent", Some(&args), None);
        match action {
            Some(ActionType::TaskCreate {
                description,
                subagent_type,
                ..
            }) => {
                assert_eq!(description, "Audit backup routes");
                assert_eq!(subagent_type.as_deref(), Some("explore"));
            }
            other => panic!("expected TaskCreate, got {other:?}"),
        }
        assert!(try_subagent_action_from_tool("read_file", Some(&args), None).is_none());
    }

    #[test]
    fn finalize_dangling_entries_marks_subagent_and_steps_timed_out_and_is_idempotent() {
        let store = workspace_utils::msg_store::MsgStore::new();
        let entry = NormalizedEntry {
            timestamp: None,
            entry_type: NormalizedEntryType::ToolUse {
                tool_name: "Task".to_string(),
                action_type: ActionType::TaskCreate {
                    description: "Implement backup".to_string(),
                    subagent_type: Some("general-purpose".to_string()),
                    result: None,
                    steps: Some(vec![
                        SubagentStep {
                            id: "s1".to_string(),
                            kind: "command".to_string(),
                            label: "Chạy lệnh".to_string(),
                            target: Some("git status".to_string()),
                            status: Some("done".to_string()),
                        },
                        SubagentStep {
                            id: "s2".to_string(),
                            kind: "command".to_string(),
                            label: "Chạy lệnh".to_string(),
                            target: Some("find /".to_string()),
                            status: Some("running".to_string()),
                        },
                    ]),
                },
                status: ToolStatus::Created,
            },
            content: "Implement backup".to_string(),
            metadata: None,
        };
        store.push_patch(crate::logs::utils::ConversationPatch::add_normalized_entry(
            0, entry,
        ));
        store.push_patch(crate::logs::utils::ConversationPatch::add_normalized_entry(
            1,
            NormalizedEntry {
                timestamp: None,
                entry_type: NormalizedEntryType::ErrorMessage {
                    error_type: NormalizedEntryError::Other,
                },
                content:
                    "Background tasks still running 10m after the last turn; stopping the session."
                        .to_string(),
                metadata: None,
            },
        ));

        finalize_dangling_entries_in_store(&store, ToolStatus::Failed);

        let patches_after_first = store
            .get_history()
            .into_iter()
            .filter_map(|m| match m {
                workspace_utils::log_msg::LogMsg::JsonPatch(p) => {
                    crate::logs::utils::patch::extract_normalized_entry_from_patch(&p)
                }
                _ => None,
            })
            .filter(|(idx, _)| *idx == 0)
            .collect::<Vec<_>>();
        let last = &patches_after_first.last().unwrap().1;
        match &last.entry_type {
            NormalizedEntryType::ToolUse {
                status,
                action_type: ActionType::TaskCreate { steps, .. },
                ..
            } => {
                assert!(matches!(status, ToolStatus::TimedOut));
                let steps = steps.as_ref().unwrap();
                assert_eq!(steps[0].status.as_deref(), Some("done"));
                assert_eq!(steps[1].status.as_deref(), Some("failed"));
            }
            other => panic!("unexpected entry type: {other:?}"),
        }

        let len_before = store.get_history().len();
        finalize_dangling_entries_in_store(&store, ToolStatus::Failed);
        assert_eq!(store.get_history().len(), len_before);
    }

    #[test]
    fn test_normalize_todo_status_str() {
        assert_eq!(normalize_todo_status_str("done"), "completed");
        assert_eq!(
            normalize_todo_status_str("TODO_STATUS_COMPLETED"),
            "completed"
        );
        assert_eq!(normalize_todo_status_str("in-progress"), "in_progress");
        assert_eq!(normalize_todo_status_str("active"), "in_progress");
        assert_eq!(normalize_todo_status_str("skipped"), "cancelled");
        assert_eq!(normalize_todo_status_str("failed"), "failed");
        assert_eq!(normalize_todo_status_str("pending"), "pending");
        assert_eq!(normalize_todo_status_str("unknown"), "pending");
    }

    #[test]
    fn test_try_plan_action_from_tool_across_clis() {
        // Antigravity exit_plan_mode
        let agy_args = serde_json::json!({ "plan": "## Step 1\nEdit file" });
        let (action, label) =
            try_plan_action_from_tool("exit_plan_mode", Some(&agy_args), None).unwrap();
        assert_eq!(label, "Plan");
        assert!(
            matches!(action, ActionType::PlanPresentation { plan } if plan.contains("## Step 1"))
        );

        // OpenCode plan_exit falling back to output text
        let (action, _) =
            try_plan_action_from_tool("plan_exit", None, Some("## Generated Plan\nDetails"))
                .unwrap();
        assert!(
            matches!(action, ActionType::PlanPresentation { plan } if plan.contains("Generated Plan"))
        );

        // Cursor createPlanToolCall with nested args + steps array
        let cursor_args = serde_json::json!({
            "args": {
                "title": "Auth Refactor",
                "steps": [
                    { "title": "Inspect middleware" },
                    { "description": "Add JWT test" }
                ]
            }
        });
        let (action, _) =
            try_plan_action_from_tool("createPlanToolCall", Some(&cursor_args), None).unwrap();
        assert!(
            matches!(action, ActionType::PlanPresentation { plan } if plan.contains("# Auth Refactor") && plan.contains("Inspect middleware"))
        );

        // Factory Droid ExitSpecMode
        let droid_args = serde_json::json!({ "reason": "Ready to implement spec" });
        let (action, _) =
            try_plan_action_from_tool("ExitSpecMode", Some(&droid_args), None).unwrap();
        assert!(
            matches!(action, ActionType::PlanPresentation { plan } if plan == "Ready to implement spec")
        );
    }

    #[test]
    fn test_try_todo_and_focus_actions_from_tool_across_clis() {
        // Antigravity update_steps
        let agy_steps = serde_json::json!({
            "steps": [
                { "title": "Read lib.rs", "status": "done" },
                { "title": "Wire IPC", "status": "in_progress" },
                { "title": "Old task", "status": "skipped" },
                { "title": "Retry", "status": "failed" },
                { "title": "Run tests", "status": "pending" }
            ]
        });
        let (action, summary) =
            try_todo_action_from_tool("update_steps", Some(&agy_steps)).unwrap();
        assert_eq!(summary, "TODO list updated (1/5)");
        match action {
            ActionType::TodoManagement { todos, operation } => {
                assert_eq!(operation, "update");
                assert_eq!(todos.len(), 5);
                assert_eq!(todos[0].status, "completed");
                assert_eq!(todos[1].status, "in_progress");
                assert_eq!(todos[2].status, "cancelled");
                assert_eq!(todos[3].status, "failed");
                assert_eq!(todos[4].status, "pending");
            }
            other => panic!("expected TodoManagement, got {other:?}"),
        }

        // Gemini write_todos
        let gemini_todos = serde_json::json!({
            "todos": [
                { "description": "Audit API", "status": "in_progress" },
                { "description": "Write test", "status": "pending" }
            ]
        });
        let (action, _) = try_todo_action_from_tool("write_todos", Some(&gemini_todos)).unwrap();
        assert!(matches!(action, ActionType::TodoManagement { todos, .. } if todos.len() == 2));

        // Antigravity update_focus & enter_plan_mode
        let focus_args = serde_json::json!({ "focus": "Wiring Tauri OCR export" });
        let (action, label) =
            try_mode_or_focus_action_from_tool("update_focus", Some(&focus_args)).unwrap();
        assert_eq!(label, "Focus: Wiring Tauri OCR export");
        assert!(matches!(action, ActionType::Other { description } if description == label));

        let enter_args = serde_json::json!({ "reason": "Need architecture decision" });
        let (action, label) =
            try_mode_or_focus_action_from_tool("enter_plan_mode", Some(&enter_args)).unwrap();
        assert_eq!(label, "Enter plan mode: Need architecture decision");
        assert!(matches!(action, ActionType::Other { description } if description == label));

        // Short enter_plan_mode does NOT promote to PlanPresentation
        assert!(try_plan_action_from_tool("enter_plan_mode", Some(&enter_args), None).is_none());

        // Rich multi-line enter_plan_mode report promotes to PlanPresentation
        let rich_enter_args = serde_json::json!({
            "reason": "Status report at plan review cadence:\n- Done:\n  - Added YTCS_DATA_DIR override\n- Remaining:\n  - Fix .bak-pill-btn"
        });
        let (action, label) =
            try_plan_action_from_tool("enter_plan_mode", Some(&rich_enter_args), None).unwrap();
        assert_eq!(label, "Plan checkpoint");
        assert!(
            matches!(action, ActionType::PlanPresentation { plan } if plan.contains("YTCS_DATA_DIR"))
        );
    }

    #[test]
    fn test_try_background_task_action_from_tool_across_clis() {
        // Antigravity manage_task status
        let agy_status = serde_json::json!({
            "Action": "status",
            "TaskId": "41aaf856-15ad-48aa-8816-4b80afa68b02/task-714"
        });
        let (action, summary) = try_background_task_action_from_tool(
            "manage_task",
            Some(&agy_status),
            Some(ToolResult::markdown("Status: RUNNING\nCompiling...")),
        )
        .unwrap();
        assert_eq!(summary, "Check background task #task-714");
        match action {
            ActionType::Tool { arguments, .. } => {
                let bg = arguments.unwrap()["__bg_task"].clone();
                assert_eq!(bg["operation"], "status");
                assert_eq!(bg["short_id"], "task-714");
                assert_eq!(bg["task_state"], "running");
            }
            other => panic!("expected Tool, got {other:?}"),
        }

        // Antigravity manage_task send_input
        let agy_input = serde_json::json!({
            "Action": "send_input",
            "TaskId": "41aaf856/task-512",
            "Input": "y\n"
        });
        let (action, summary) =
            try_background_task_action_from_tool("manage_task", Some(&agy_input), None).unwrap();
        assert_eq!(summary, "Send input to #task-512");
        if let ActionType::Tool { arguments, .. } = action {
            let bg = arguments.unwrap()["__bg_task"].clone();
            assert_eq!(bg["operation"], "send_input");
            assert_eq!(bg["input"], "y");
        }

        // Claude Code BashOutput + KillShell
        let bash_out = serde_json::json!({ "bash_id": "bash_4" });
        let (action, summary) = try_background_task_action_from_tool(
            "BashOutput",
            Some(&bash_out),
            Some(ToolResult::markdown("Server ready at :3105")),
        )
        .unwrap();
        assert_eq!(summary, "Check background task #bash_4");
        if let ActionType::Tool { arguments, .. } = action {
            assert_eq!(arguments.unwrap()["__bg_task"]["task_state"], "done");
        }

        let kill_shell = serde_json::json!({ "shell_id": "bash_4" });
        let (action, summary) =
            try_background_task_action_from_tool("KillShell", Some(&kill_shell), None).unwrap();
        assert_eq!(summary, "Stop background task #bash_4");
        if let ActionType::Tool { arguments, .. } = action {
            assert_eq!(arguments.unwrap()["__bg_task"]["task_state"], "killed");
        }

        // Codex write_stdin (empty poll, input, ctrl-c kill)
        let (poll_act, _) = try_background_task_action_from_tool(
            "write_stdin",
            Some(&serde_json::json!({ "session_id": 42, "chars": "" })),
            None,
        )
        .unwrap();
        if let ActionType::Tool { arguments, .. } = poll_act {
            assert_eq!(
                arguments.as_ref().unwrap()["__bg_task"]["operation"],
                "status"
            );
            assert_eq!(arguments.as_ref().unwrap()["__bg_task"]["short_id"], "42");
        }
        let (kill_act, _) = try_background_task_action_from_tool(
            "write_stdin",
            Some(&serde_json::json!({ "session_id": 42, "chars": "\u{0003}" })),
            None,
        )
        .unwrap();
        if let ActionType::Tool { arguments, .. } = kill_act {
            assert_eq!(arguments.unwrap()["__bg_task"]["operation"], "kill");
        }

        // Cursor readBackgroundTerminalToolCall
        let (cursor_act, cursor_sum) = try_background_task_action_from_tool(
            "readBackgroundTerminalToolCall",
            Some(&serde_json::json!({ "args": { "terminalId": "term-2" } })),
            None,
        )
        .unwrap();
        assert_eq!(cursor_sum, "Check background task #term-2");
        assert!(matches!(cursor_act, ActionType::Tool { .. }));
    }

    #[test]
    fn test_try_focus_and_todo_active_form_across_clis() {
        // Copilot report_intent & generic set_status
        let (action, label) = try_mode_or_focus_action_from_tool(
            "report_intent",
            Some(&serde_json::json!({ "intent": "Tracing OAuth refresh retry" })),
        )
        .unwrap();
        assert_eq!(label, "Focus: Tracing OAuth refresh retry");
        assert!(matches!(action, ActionType::Other { description } if description == label));

        let (_, status_label) = try_mode_or_focus_action_from_tool(
            "set_status",
            Some(&serde_json::json!({
                "title": "report_intent",
                "status": "Checking cargo clippy output"
            })),
        )
        .unwrap();
        assert_eq!(status_label, "Focus: Checking cargo clippy output");

        // TodoWrite with activeForm & Codex-style explanation
        let todo_args = serde_json::json!({
            "todos": [
                { "content": "Audit logs", "status": "completed" },
                {
                    "content": "Run unit tests",
                    "status": "in_progress",
                    "activeForm": "Running unit tests to verify fix"
                }
            ]
        });
        let (todo_act, todo_sum) =
            try_todo_action_from_tool("TodoWrite", Some(&todo_args)).unwrap();
        assert_eq!(todo_sum, "Focus: Running unit tests to verify fix");
        assert!(matches!(todo_act, ActionType::TodoManagement { todos, .. } if todos.len() == 2));

        let plan_args = serde_json::json!({
            "explanation": "Validating concurrent refresh locks",
            "plan": [{ "step": "Add mutex", "status": "in_progress" }]
        });
        let (_, plan_sum) = try_todo_action_from_tool("update_plan", Some(&plan_args)).unwrap();
        assert_eq!(plan_sum, "Focus: Validating concurrent refresh locks");
    }

    #[test]
    fn test_mirror_plan_to_artifacts_dir_lifecycle_and_guards() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();

        // Missing artifacts_dir is a no-op
        assert!(!mirror_plan_to_artifacts_dir(None, "# Plan"));

        // Short resume snippets are skipped
        assert!(!mirror_plan_to_artifacts_dir(
            Some(dir),
            "Remaining plan: finish tests"
        ));
        assert!(!dir.join("plan.md").exists());

        // Initial write succeeds
        let initial = "# Feature Plan\n\n## Steps\n- Step 1";
        assert!(mirror_plan_to_artifacts_dir(Some(dir), initial));
        assert_eq!(
            std::fs::read_to_string(dir.join("plan.md")).unwrap(),
            format!("{initial}\n")
        );

        // Identical content returns false without rewriting
        assert!(!mirror_plan_to_artifacts_dir(Some(dir), initial));

        // Full revised plan updates plan.md
        let revised = "# Feature Plan v2\n\n## Steps\n- Step 1\n- Step 2";
        assert!(mirror_plan_to_artifacts_dir(Some(dir), revised));
        assert_eq!(
            std::fs::read_to_string(dir.join("plan.md")).unwrap(),
            format!("{revised}\n")
        );

        // Freshly written rich plan is not clobbered by a short pointer summary
        let rich = format!("# Detailed Plan\n\n{}", "x".repeat(1000));
        assert!(mirror_plan_to_artifacts_dir(Some(dir), &rich));
        assert!(!mirror_plan_to_artifacts_dir(
            Some(dir),
            "See $HIVEKANBAN_ARTIFACTS_DIR/plan.md"
        ));
        assert_eq!(
            std::fs::read_to_string(dir.join("plan.md")).unwrap(),
            format!("{rich}\n")
        );
    }

    #[test]
    fn test_mirror_plan_from_tool_input_extracts_plan_field() {
        let temp = tempfile::tempdir().unwrap();
        let input = serde_json::json!({
            "plan": "# Title\n\n## Steps\n- A"
        });
        assert!(mirror_plan_from_tool_input(Some(temp.path()), &input));
        assert_eq!(
            std::fs::read_to_string(temp.path().join("plan.md")).unwrap(),
            "# Title\n\n## Steps\n- A\n"
        );
    }

    #[test]
    fn test_resolve_and_mirror_exit_plan_uses_hint_file_on_empty_input() {
        let artifacts_dir = tempfile::tempdir().unwrap();
        let claude_plans_dir = tempfile::tempdir().unwrap();
        let hint_file = claude_plans_dir.path().join("lbl3-plan.md");
        std::fs::write(&hint_file, "# LBL3 Plan\n\n## Steps\n- Replay candles\n").unwrap();

        let empty_input = serde_json::json!({});
        let resolved = resolve_and_mirror_exit_plan(
            Some(artifacts_dir.path()),
            &empty_input,
            Some(&hint_file),
        )
        .expect("should resolve plan from hint file");
        assert!(resolved.contains("# LBL3 Plan"));
        assert_eq!(
            std::fs::read_to_string(artifacts_dir.path().join("plan.md")).unwrap(),
            "# LBL3 Plan\n\n## Steps\n- Replay candles\n"
        );

        let recent = read_recent_claude_plan_file_in_dir(
            claude_plans_dir.path(),
            std::time::Duration::from_secs(60),
        )
        .expect("should find recent plan markdown in dir");
        assert_eq!(recent.0, hint_file);
    }
}
