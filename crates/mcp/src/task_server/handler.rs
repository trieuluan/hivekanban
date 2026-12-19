use rmcp::{
    ServerHandler,
    model::{Implementation, ProtocolVersion, ServerCapabilities, ServerInfo},
    tool_handler,
};

use super::{McpMode, McpServer};

#[tool_handler]
impl ServerHandler for McpServer {
    fn get_info(&self) -> ServerInfo {
        let mut tool_names = self
            .tool_router
            .list_all()
            .into_iter()
            .map(|tool| format!("'{}'", tool.name))
            .collect::<Vec<_>>();
        tool_names.sort();

        let preamble = match self.mode() {
            McpMode::Captain(_) => {
                "Manage only this Captain's project. Use list_project_statuses for valid status IDs. Owner decisions stay with the owner."
            }
            McpMode::Global => {
                "A HiveKanban MCP server for task, issue, repository, workspace, and session management."
            }
            McpMode::Orchestrator => {
                "An orchestrator-scoped HiveKanban MCP server with tools limited to the configured workspace and orchestrator session context."
            }
            McpMode::Preview => {
                "A HiveKanban Chromium CDP Preview Browser MCP server scoped to the workspace's Auxiliary Pane browser."
            }
            McpMode::Memory => {
                "A scoped HiveKanban Project Memory MCP server exposing only search_memories and propose_memory for crew agents."
            }
            McpMode::Wakeup => {
                "A scoped HiveKanban Scheduled Wake-up MCP server exposing schedule_wakeup, list_wakeups, and cancel_wakeup for this workspace."
            }
        };
        let mut instruction = format!(
            "{} Use list/read tools first when you need IDs or current state. TOOLS: {}.",
            preamble,
            tool_names.join(", ")
        );
        if self.context.is_some() {
            instruction = format!(
                "Use 'get_context' to fetch project, issue, workspace, and orchestrator-session metadata for the active MCP context when available. {}",
                instruction
            );
        }

        ServerInfo::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("hivekanban-mcp", "1.0.0"))
            .with_protocol_version(ProtocolVersion::V_2025_03_26)
            .with_instructions(instruction)
    }
}
