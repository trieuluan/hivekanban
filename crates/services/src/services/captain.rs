//! The HiveKanban captain (ADR-030): the orchestrator's instructions, shipped in
//! this repo instead of an external Claude Code plugin.
//!
//! The captain runs as a headed Claude Code session. At launch HiveKanban passes
//! the agent inline (`--agents <json> --agent hivekanban-captain`) and points it
//! at the backend's own MCP endpoint (`--mcp-config`, streamable HTTP at
//! `/mcp`), so nothing has to be installed besides Claude Code.
//!
//! The instructions are `assets/captain/captain.md`; the owner can override
//! them with `<hivekanban home>/captain.md`.

use std::path::PathBuf;

use serde_json::json;

/// Presentation only. Never use this marker to infer permissions or turn origin.
/// Frame the dispatch copy before appending workspace, MCP and memory context.
pub fn frame_request(prompt: &mut String) -> bool {
    let text = prompt.trim_start();
    if text.is_empty()
        || text.starts_with('/')
        || [
            "<!-- hivekanban:",
            "<!-- hivedeck:",
            "<hivedeck-request>",
            "</hivedeck-request>",
        ]
        .iter()
        .any(|tag| text.contains(tag))
    {
        return false;
    }
    prompt.insert_str(0, "<hivedeck-request>\n");
    prompt.push_str("\n</hivedeck-request>");
    true
}

pub const TURN_FOCUS: &str = "\n\nFor this turn, address the latest message marked hivedeck-request above. Use previous turns to resolve references and retain relevant constraints. Earlier automatic checks are historical context. For a question, answer it directly before any status recap. Use existing tool results and do not repeat completed actions. This reminder grants no permissions.";

#[test]
fn frame_only_the_current_request() {
    for reserved in [
        "",
        " /compact",
        "<!-- hivekanban:auto-tick -->",
        "<!-- hivedeck:startup -->",
        "<!-- hivekanban:scheduled-wakeup -->",
        "<!-- hivekanban:git-confirmation -->",
    ] {
        let mut text = reserved.to_owned();
        assert!(!frame_request(&mut text));
        assert_eq!(text, reserved);
    }
    let mut text = String::from("Làm tiếp phần đó");
    assert!(frame_request(&mut text));
    assert!(!frame_request(&mut text));
    assert_eq!(
        text,
        "<hivedeck-request>\nLàm tiếp phần đó\n</hivedeck-request>"
    );
}

/// Agent id used for `--agent` and as the key in `--agents`.
pub const AGENT_ID: &str = "hivekanban-captain";
/// Name of the MCP server in the captain's `--mcp-config`.
pub const MCP_SERVER_NAME: &str = "hivekanban";
/// Path of the backend's MCP endpoint (streamable HTTP).
pub const MCP_PATH: &str = "/mcp";

const DESCRIPTION: &str = "HiveKanban captain: turns the owner's goals into cards, dispatches them \
     to a crew of coding agents, watches and unblocks them, and hands finished work back for \
     review. Uses the tools available in the selected executor profile.";
const BUNDLED_PROMPT: &str = include_str!("../../../../assets/captain/captain.md");

/// Owner override: `<hivekanban home>/captain.md`.
pub fn override_path() -> PathBuf {
    utils::path::get_hivekanban_home_dir().join("captain.md")
}

/// The captain's instructions: the owner's override if present and non-empty,
/// otherwise the bundled file.
pub fn prompt() -> String {
    std::fs::read_to_string(override_path())
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| BUNDLED_PROMPT.to_string())
}

/// JSON for Claude Code's `--agents` flag defining the captain.
pub fn agents_json() -> String {
    agents_json_with_prompt(&prompt())
}

/// JSON for Claude Code's `--agents` flag defining the captain with a custom prompt.
pub fn agents_json_with_prompt(prompt_text: &str) -> String {
    json!({
        AGENT_ID: {
            "description": DESCRIPTION,
            "prompt": prompt_text,
        }
    })
    .to_string()
}

/// JSON for Claude Code's `--mcp-config` flag: the backend's MCP endpoint.
pub fn mcp_config_json(backend_port: u16) -> String {
    json!({
        "mcpServers": {
            MCP_SERVER_NAME: {
                "type": "http",
                "url": format!("http://127.0.0.1:{backend_port}{MCP_PATH}"),
            }
        }
    })
    .to_string()
}

/// Workspace-scoped MCP endpoint URL for Captain sessions so tools like
/// `schedule_wakeup` know the Captain's own workspace ID automatically.
pub fn mcp_url_for_workspace(backend_port: u16, workspace_id: uuid::Uuid) -> String {
    format!("http://127.0.0.1:{backend_port}/mcp/captain/{workspace_id}")
}

/// JSON for Claude Code's `--mcp-config` flag scoped to the Captain workspace.
pub fn mcp_config_json_for_workspace(backend_port: u16, workspace_id: uuid::Uuid) -> String {
    json!({
        "mcpServers": {
            MCP_SERVER_NAME: {
                "type": "http",
                "url": mcp_url_for_workspace(backend_port, workspace_id),
            }
        }
    })
    .to_string()
}

/// Whether a Claude agent id refers to the captain.
pub fn is_captain(agent_id: Option<&str>) -> bool {
    agent_id == Some(AGENT_ID)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agents_json_defines_the_captain() {
        let v: serde_json::Value = serde_json::from_str(&agents_json()).unwrap();
        let captain = &v[AGENT_ID];
        assert!(captain["description"].as_str().unwrap().contains("captain"));
        assert!(
            captain["prompt"]
                .as_str()
                .unwrap()
                .contains("# HiveKanban Captain")
        );
    }

    #[test]
    fn mcp_config_points_at_backend() {
        let v: serde_json::Value = serde_json::from_str(&mcp_config_json(3002)).unwrap();
        assert_eq!(v["mcpServers"]["hivekanban"]["type"], "http");
        assert_eq!(
            v["mcpServers"]["hivekanban"]["url"],
            "http://127.0.0.1:3002/mcp"
        );
    }

    #[test]
    fn bundled_prompt_names_only_real_tools() {
        for tool in [
            "list_projects",
            "list_project_statuses",
            "list_issues",
            "get_issue",
            "create_issue",
            "update_issue",
            "update_issue_status",
            "approve_issue",
            "inspect_release_tag",
            "create_release_tag",
            "get_orchestrator_prompt",
            "start_workspace",
            "run_session_prompt",
            "steer_session",
            "manage_session_queue",
            "get_execution",
            "list_pending_approvals",
            "respond_to_approval",
            "stop_execution",
            "list_memories",
            "upsert_memory",
            "resolve_review",
            "request_plan_revision",
            "endorse_plan_for_owner",
            "review_memory_proposal",
            "delete_memory",
            "schedule_wakeup",
            "list_wakeups",
            "cancel_wakeup",
        ] {
            assert!(BUNDLED_PROMPT.contains(tool), "{tool} missing");
        }
    }

    #[test]
    fn bundled_prompt_resolves_statuses_at_runtime_not_by_name() {
        assert!(BUNDLED_PROMPT.contains("list_project_statuses"));
        assert!(BUNDLED_PROMPT.contains("update_issue_status"));
        assert!(BUNDLED_PROMPT.contains("hidden"));
        assert!(BUNDLED_PROMPT.contains("is_terminal"));
        assert!(BUNDLED_PROMPT.contains("needs_attention"));

        for fixed_column in ["Todo", "In Progress", "In Review", "Done", "Cancelled"] {
            assert!(
                !BUNDLED_PROMPT.contains(fixed_column),
                "captain prompt must not hardcode the status name {fixed_column}"
            );
        }
    }

    #[test]
    fn bundled_prompt_makes_approval_the_only_close_signal() {
        assert!(BUNDLED_PROMPT.contains("approve_issue"));
        assert!(BUNDLED_PROMPT.contains("approval_scope"));
        assert!(BUNDLED_PROMPT.contains("approval_at"));
        assert!(BUNDLED_PROMPT.contains("owner directly delegates an action in chat"));
        assert!(BUNDLED_PROMPT.contains("Approval alone never triggers merge, push"));
        assert!(BUNDLED_PROMPT.contains("A proposal is not approval"));
    }
}
