use db::models::project_memory::{
    MemoryCategory, MemoryInjectMode, MemoryStatus, ProjectMemory, ResolvedMemoryItem,
};
use rmcp::{
    ErrorData, handler::server::wrapper::Parameters, model::CallToolResult, schemars, tool,
    tool_router,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{McpServer, ToolCallResult};

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpListMemoriesRequest {
    #[schemars(description = "Project/board ID to inspect. Omit to list Global memories.")]
    #[serde(default)]
    project_id: Option<Uuid>,
    #[schemars(
        description = "Filter by status: 'active' or 'proposed'. Omit to include both (including board proposals)."
    )]
    #[serde(default)]
    status: Option<String>,
    #[schemars(
        description = "Filter by category: 'convention', 'pitfall', 'architecture', 'command', 'procedure', 'fact' or 'preference'."
    )]
    #[serde(default)]
    category: Option<String>,
    #[schemars(description = "Optional case-insensitive substring query across slug/content.")]
    #[serde(default)]
    query: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpUpsertMemoryRequest {
    #[schemars(
        description = "Use your current project ID. Project agents cannot publish global notes."
    )]
    #[serde(default)]
    project_id: Option<Uuid>,
    #[schemars(
        description = "Stable kebab-case slug identifier (e.g. 'sqlx-migration-guard'). Reuses/updates existing active rule with the same slug."
    )]
    slug: String,
    #[schemars(
        description = "One of: 'convention', 'pitfall', 'architecture', 'command', 'procedure', 'fact', 'preference'."
    )]
    #[serde(default)]
    category: Option<String>,
    #[schemars(description = "Concise durable rule (1-5 sentences, keep all qualifications).")]
    content: String,
    #[schemars(
        description = "Injection mode: 'always' (auto-injected into all runs up to budget) or 'on_demand' (attached via @[memory:slug] or search_memories). Default: 'always'."
    )]
    #[serde(default)]
    inject_mode: Option<String>,
    #[schemars(description = "Optional short rationale explaining why this rule matters.")]
    #[serde(default)]
    rationale: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpReviewMemoryProposalRequest {
    #[schemars(description = "UUID of the proposed memory entry to approve or reject.")]
    memory_id: Uuid,
    #[schemars(description = "Decision: 'approve' or 'reject'.")]
    decision: String,
    #[schemars(
        description = "Optional override for inject_mode when approving: 'always' or 'on_demand'."
    )]
    #[serde(default)]
    inject_mode: Option<String>,
    #[schemars(description = "Optional edited content when approving.")]
    #[serde(default)]
    content: Option<String>,
    #[schemars(description = "Optional edited slug when approving.")]
    #[serde(default)]
    slug: Option<String>,
    #[schemars(description = "Optional edited category when approving.")]
    #[serde(default)]
    category: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpDeleteMemoryRequest {
    #[schemars(description = "UUID of the memory entry to delete.")]
    memory_id: Uuid,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpSearchMemoriesRequest {
    #[schemars(
        description = "Optional search substring across memory slugs, content, and rationale."
    )]
    #[serde(default)]
    query: Option<String>,
    #[schemars(
        description = "Optional category filter: 'convention', 'pitfall', 'architecture', 'command', 'procedure', 'fact', 'preference'."
    )]
    #[serde(default)]
    category: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpProposeMemoryRequest {
    #[schemars(
        description = "Concise kebab-case slug describing the reusable lesson (e.g. 'sqlx-migration-guard')."
    )]
    slug: String,
    #[schemars(
        description = "Category: 'pitfall', 'convention', 'architecture', 'command', 'procedure', 'fact' or 'preference'."
    )]
    #[serde(default)]
    category: Option<String>,
    #[schemars(
        description = "Concise, reusable rule (1-4 sentences) for future agents — never record transient card progress."
    )]
    content: String,
    #[schemars(
        description = "Short explanation of the bug or root cause that motivated this proposal."
    )]
    #[serde(default)]
    rationale: Option<String>,
}

#[derive(Debug, Serialize)]
struct ListMemoriesToolResponse {
    scope: String,
    direct: Vec<ProjectMemory>,
    inherited: Vec<ResolvedMemoryItem>,
    proposals: Vec<ProjectMemory>,
}

#[derive(Debug, Serialize)]
struct ReviewMemoryProposalToolResponse {
    decision: String,
    memory_id: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    approved: Option<ProjectMemory>,
}

#[derive(Debug, Serialize)]
struct DeleteMemoryToolResponse {
    deleted: bool,
    memory_id: Uuid,
}

#[derive(Debug, Deserialize)]
struct ProjectMemoriesPageWire {
    direct: Vec<ProjectMemory>,
    inherited: Vec<ResolvedMemoryItem>,
    proposals: Vec<ProjectMemory>,
}

fn collect_filter_params<'a>(
    status: Option<&'a str>,
    category: Option<&'a str>,
    query: Option<&'a str>,
) -> Vec<(&'static str, &'a str)> {
    let mut pairs = Vec::new();
    if let Some(s) = status.map(str::trim).filter(|s| !s.is_empty()) {
        pairs.push(("status", s));
    }
    if let Some(c) = category.map(str::trim).filter(|s| !s.is_empty()) {
        pairs.push(("category", c));
    }
    if let Some(q) = query.map(str::trim).filter(|s| !s.is_empty()) {
        pairs.push(("q", q));
    }
    pairs
}

impl McpServer {
    fn memory_request(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        match self
            .default_workspace_id
            .or_else(|| self.scoped_workspace_id())
        {
            Some(id) => request.query(&[("agent_workspace", id)]),
            None => request,
        }
    }
}

#[tool_router(router = captain_memories_tools_router, vis = "pub(super)")]
impl McpServer {
    #[tool(
        description = "List shared project memories (active direct, inherited Global/Project rules, and pending Crew proposals). Always check existing slugs before calling `upsert_memory` so rules update cleanly instead of duplicating."
    )]
    async fn list_memories(
        &self,
        Parameters(req): Parameters<McpListMemoriesRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        let params = collect_filter_params(
            req.status.as_deref(),
            req.category.as_deref(),
            req.query.as_deref(),
        );
        if let Some(pid) = req.project_id {
            let url = self.url(&format!("/api/projects/{pid}/memories"));
            let page: ProjectMemoriesPageWire = match self
                .send_json(self.memory_request(self.client.get(&url)).query(&params))
                .await
            {
                Ok(v) => v,
                Err(e) => return Ok(Self::tool_error(e)),
            };
            let status_filter = req.status.as_deref().and_then(MemoryStatus::from_str_lossy);
            let direct = if status_filter == Some(MemoryStatus::Proposed) {
                Vec::new()
            } else {
                page.direct
            };
            let inherited = if status_filter == Some(MemoryStatus::Proposed) {
                Vec::new()
            } else {
                page.inherited
            };
            let proposals = if status_filter == Some(MemoryStatus::Active) {
                Vec::new()
            } else {
                page.proposals
            };
            McpServer::success(&ListMemoriesToolResponse {
                scope: format!("project:{pid}"),
                direct,
                inherited,
                proposals,
            })
        } else {
            let url = self.url("/api/memories/global");
            let direct: Vec<ProjectMemory> = match self
                .send_json(self.memory_request(self.client.get(&url)).query(&params))
                .await
            {
                Ok(v) => v,
                Err(e) => return Ok(Self::tool_error(e)),
            };
            McpServer::success(&ListMemoriesToolResponse {
                scope: "global".to_string(),
                direct,
                inherited: Vec::new(),
                proposals: Vec::new(),
            })
        }
    }

    #[tool(
        description = "Create or update an active shared project memory by `slug`. Use this to persist durable conventions, pitfalls, architecture invariants, or build/test commands across all CLIs — never store transient card progress."
    )]
    async fn upsert_memory(
        &self,
        Parameters(req): Parameters<McpUpsertMemoryRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        let category = req
            .category
            .as_deref()
            .and_then(MemoryCategory::from_str_lossy);
        let inject_mode = req
            .inject_mode
            .as_deref()
            .and_then(MemoryInjectMode::from_str_lossy);
        let url = match req.project_id {
            Some(pid) => self.url(&format!("/api/projects/{pid}/memories")),
            None => self.url("/api/memories/global"),
        };
        let payload = serde_json::json!({
            "slug": req.slug,
            "category": category,
            "content": req.content,
            "rationale": req.rationale,
            "inject_mode": inject_mode,
            "source": "captain"
        });
        let saved: ProjectMemory = match self
            .send_json(self.memory_request(self.client.post(&url)).json(&payload))
            .await
        {
            Ok(m) => m,
            Err(e) => return Ok(Self::tool_error(e)),
        };
        McpServer::success(&saved)
    }

    #[tool(
        description = "Approve or reject a Crew-proposed memory (`status='proposed'`). When approving, you may override `inject_mode` ('always' or 'on_demand'), `content`, `slug`, or `category`."
    )]
    async fn review_memory_proposal(
        &self,
        Parameters(req): Parameters<McpReviewMemoryProposalRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        match req.decision.trim().to_ascii_lowercase().as_str() {
            "approve" => {
                let url = self.url(&format!("/api/memories/{}/approve", req.memory_id));
                let payload = serde_json::json!({
                    "slug": req.slug,
                    "category": req.category.as_deref().and_then(MemoryCategory::from_str_lossy),
                    "content": req.content,
                    "inject_mode": req.inject_mode.as_deref().and_then(MemoryInjectMode::from_str_lossy),
                });
                let approved: ProjectMemory = match self
                    .send_json(self.memory_request(self.client.post(&url)).json(&payload))
                    .await
                {
                    Ok(m) => m,
                    Err(e) => return Ok(Self::tool_error(e)),
                };
                McpServer::success(&ReviewMemoryProposalToolResponse {
                    decision: "approve".to_string(),
                    memory_id: req.memory_id,
                    approved: Some(approved),
                })
            }
            "reject" => {
                let url = self.url(&format!("/api/memories/{}/agent", req.memory_id));
                if let Err(e) = self
                    .send_empty_json(self.memory_request(self.client.delete(&url)))
                    .await
                {
                    return Ok(Self::tool_error(e));
                }
                McpServer::success(&ReviewMemoryProposalToolResponse {
                    decision: "reject".to_string(),
                    memory_id: req.memory_id,
                    approved: None,
                })
            }
            other => Self::err(
                format!("Invalid decision '{other}'. Expected 'approve' or 'reject'."),
                None::<String>,
            ),
        }
    }

    #[tool(description = "Delete an obsolete project memory by its UUID.")]
    async fn delete_memory(
        &self,
        Parameters(req): Parameters<McpDeleteMemoryRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        let url = self.url(&format!("/api/memories/{}/agent?active=1", req.memory_id));
        if let Err(e) = self
            .send_empty_json(self.memory_request(self.client.delete(&url)))
            .await
        {
            return Ok(Self::tool_error(e));
        }
        McpServer::success(&DeleteMemoryToolResponse {
            deleted: true,
            memory_id: req.memory_id,
        })
    }
}

#[tool_router(router = crew_memories_tools_router, vis = "pub(super)")]
impl McpServer {
    #[tool(
        description = "Search active shared project memories (including `on_demand` rules not pre-injected in your prompt) for this workspace's project hierarchy."
    )]
    async fn search_memories(
        &self,
        Parameters(req): Parameters<McpSearchMemoriesRequest>,
    ) -> ToolCallResult {
        let ws_id = match self.resolve_preview_workspace_id(None) {
            Ok(id) => id,
            Err(e) => return Ok(Self::tool_error(e)),
        };
        let params = collect_filter_params(None, req.category.as_deref(), req.query.as_deref());
        let url = self.url(&format!("/api/workspaces/{ws_id}/memories/search"));
        let items: Vec<ResolvedMemoryItem> = match self
            .send_json(self.memory_request(self.client.get(&url)).query(&params))
            .await
        {
            Ok(v) => v,
            Err(e) => return Ok(Self::tool_error(e)),
        };
        McpServer::success(&items)
    }

    #[tool(
        description = "Propose a new reusable project memory after solving a tricky bug or discovering an undocumented pitfall/command. Proposals are queued for Captain/Owner review and do NOT become active until approved. Never propose transient task status."
    )]
    async fn propose_memory(
        &self,
        Parameters(req): Parameters<McpProposeMemoryRequest>,
    ) -> ToolCallResult {
        let ws_id = match self.resolve_preview_workspace_id(None) {
            Ok(id) => id,
            Err(e) => return Ok(Self::tool_error(e)),
        };
        let url = self.url(&format!("/api/workspaces/{ws_id}/memories/propose"));
        let payload = serde_json::json!({
            "slug": req.slug,
            "category": req.category.as_deref().and_then(MemoryCategory::from_str_lossy),
            "content": req.content,
            "rationale": req.rationale,
            "inject_mode": "on_demand"
        });
        let proposed: ProjectMemory = match self
            .send_json(self.memory_request(self.client.post(&url)).json(&payload))
            .await
        {
            Ok(v) => v,
            Err(e) => return Ok(Self::tool_error(e)),
        };
        McpServer::success(&proposed)
    }
}
