use db::models::requests::{
    CreateAndStartWorkspaceRequest, CreateAndStartWorkspaceResponse, LinkedIssueInfo,
    SubIssueBaseMode, WorkspaceRepoInput,
};
use executors::profile::ExecutorConfig;
use rmcp::{
    ErrorData, handler::server::wrapper::Parameters, model::CallToolResult, schemars, tool,
    tool_router,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::McpServer;
use crate::task_server::captain_plan_target;

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpWorkspaceRepoInput {
    #[schemars(description = "The repository ID")]
    repo_id: Uuid,
    #[schemars(
        description = "Base branch for the worktree (omit or leave blank for project then repository default; for sub-issues with base_from='auto', the server automatically upgrades default root branch to the parent issue's active workspace branch when available)."
    )]
    #[serde(default)]
    branch: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct StartWorkspaceRequest {
    #[schemars(
        description = "Only for explicitly requested independent parallel work, review or handoff. Otherwise resume the existing workspace."
    )]
    separate_workspace: Option<bool>,
    #[schemars(
        description = "Captain phase: design, implementation, review or qa. Omit for manual executor selection."
    )]
    phase: Option<String>,
    #[schemars(
        description = "True for a major redesign or broad design audit. A routine mockup alone is not complex."
    )]
    complex_design: Option<bool>,
    /// Captain assessment for complex features, architecture or schema changes. Auto uses this to decide planning.
    complex_task: Option<bool>,
    #[schemars(
        description = "True only for non-UI tasks with automated verification, no browser, complex MCP or long resume."
    )]
    simple_verified: Option<bool>,
    docs_only: Option<bool>,
    #[schemars(description = "Estimated number of changed files for economy routing.")]
    file_count: Option<u16>,
    #[schemars(description = "Name for the workspace")]
    name: String,
    #[schemars(
        description = "Optional prompt for the first workspace session. If omitted/empty, the linked issue title/description is used."
    )]
    prompt: Option<String>,
    #[schemars(
        description = "The coding agent executor to run ('CLAUDE_CODE', 'AMP', 'GEMINI', 'CODEX', 'OPENCODE', 'CURSOR_AGENT', 'QWEN_CODE', 'COPILOT', 'DROID', 'ANTIGRAVITY')"
    )]
    executor: String,
    #[schemars(
        description = "Optional executor profile preset variant (e.g. 'PLAN' on ANTIGRAVITY, 'FAST', 'DEFAULT'). For native Plan mode on CLAUDE_CODE or CODEX, prefer `plan_first: true` instead of `variant: 'PLAN'`."
    )]
    variant: Option<String>,
    #[schemars(description = "Repository selection for the workspace")]
    repositories: Vec<McpWorkspaceRepoInput>,
    #[schemars(
        description = "Optional issue ID to link the workspace to. When provided, the workspace will be associated with this remote issue."
    )]
    issue_id: Option<Uuid>,
    #[schemars(
        description = "Optional list of on-demand MCP server names (e.g. ['higgsfield']) to inject into this workspace's crew sessions. Always-on MCPs (e.g. codemap) are included automatically."
    )]
    mcp_servers: Option<Vec<String>>,
    #[schemars(
        description = "Optional list of on-demand skill names to inject into this workspace's crew sessions. Select dynamically from Available On-Demand Skills for Crew whenever the card's work surface matches across any phase (including implementation, review, or qa, not only design). Skills bundled with an enabled on-demand MCP are included automatically."
    )]
    skills: Option<Vec<String>>,
    #[schemars(
        description = "Omit to use Captain policy. Set false for owner-requested direct execution, true for owner-requested Plan-First mode (produces `plan.md` and pauses for owner approval on the Right Workbench before implementation). If `issue_id` is linked, also records `plan_workflow` on the issue."
    )]
    #[serde(default)]
    plan_first: Option<bool>,
    #[schemars(
        description = "Base-branch strategy when `issue_id` is a sub-issue (`parent_issue_id` set): 'auto' (default — automatically branches from parent issue's active workspace branch if one exists, else repo default branch), 'parent' (require parent's active workspace branch), or 'root' (branch independently from repo's main/default branch)."
    )]
    #[serde(default)]
    base_from: Option<String>,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
struct StartWorkspaceResponse {
    executor: String,
    variant: String,
    routing_reason: String,
    plan_first: bool,
    /// If true, present the design and wait for owner approval before implementation.
    mockup_approval: bool,
    workspace_id: String,
    #[schemars(
        description = "Session ID of the started session — pass to run_session_prompt / list_sessions."
    )]
    session_id: String,
    #[schemars(
        description = "Execution ID of the first (kickoff) execution started by this call — pass to get_execution / list_pending_approvals to monitor it."
    )]
    execution_id: String,
    #[schemars(
        description = "Target branches resolved for each attached repository (shows parent workspace branch when auto-stacked)."
    )]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    resolved_target_branches: Vec<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct LinkWorkspaceIssueRequest {
    #[schemars(description = "The workspace ID to link")]
    workspace_id: Uuid,
    #[schemars(description = "The issue ID to link the workspace to")]
    issue_id: Uuid,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
struct LinkWorkspaceIssueResponse {
    #[schemars(description = "Whether the linking was successful")]
    success: bool,
    #[schemars(description = "The workspace ID that was linked")]
    workspace_id: String,
    #[schemars(description = "The issue ID it was linked to")]
    issue_id: String,
}

#[derive(Deserialize)]
struct DispatchResult {
    executor: executors::executors::BaseCodingAgent,
    variant: Option<String>,
    reason: String,
    #[serde(default)]
    plan_first: bool,
    #[serde(default)]
    mockup_approval: bool,
}

fn build_workspace_prompt_from_issue(issue: &api_types::Issue) -> Option<String> {
    let title = issue.title.trim();
    let description = issue
        .description
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty())
        .unwrap_or_default();

    if title.is_empty() && description.is_empty() {
        return None;
    }

    if description.is_empty() {
        return Some(title.to_string());
    }

    if title.is_empty() {
        return Some(description.to_string());
    }

    Some(format!("{title}\n\n{description}"))
}

#[tool_router(router = task_attempts_tools_router, vis = "pub")]
impl McpServer {
    #[tool(
        description = "Start the first workspace for this card. Reuse an existing session across phases."
    )]
    async fn start_workspace(
        &self,
        Parameters(StartWorkspaceRequest {
            separate_workspace,
            phase,
            complex_design,
            complex_task,
            simple_verified,
            docs_only,
            file_count,
            name,
            prompt,
            executor,
            variant,
            repositories,
            issue_id,
            mcp_servers,
            skills,
            plan_first,
            base_from,
        }): Parameters<StartWorkspaceRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        if repositories.is_empty() {
            return Self::err("At least one repository must be specified.", None::<&str>);
        }

        let executor_trimmed = executor.trim();
        if executor_trimmed.is_empty() {
            return Self::err("Executor must not be empty.", None::<&str>);
        }

        let prompt = prompt.and_then(|prompt| {
            let trimmed = prompt.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        });

        let (base_executor, inline_variant) =
            match executors::profile::parse_executor_and_variant(executor_trimmed) {
                Some(parsed) => parsed,
                None => {
                    return Self::err(
                        format!("Unknown executor '{executor_trimmed}'."),
                        None::<String>,
                    );
                }
            };

        let variant = variant.and_then(|v| {
            let trimmed = v.trim();
            if trimmed.is_empty() {
                None
            } else {
                let canon = executors::profile::canonical_variant_key(trimmed);
                Some(canon)
            }
        });

        let base_from_mode = match base_from
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase)
            .as_deref()
        {
            None | Some("auto") => Some(SubIssueBaseMode::Auto),
            Some("parent") => Some(SubIssueBaseMode::Parent),
            Some("root") => Some(SubIssueBaseMode::Root),
            Some(other) => {
                return Self::err(
                    format!(
                        "Unknown base_from '{other}'. Allowed values: ['auto', 'parent', 'root']."
                    ),
                    None::<String>,
                );
            }
        };

        let workspace_repos: Vec<WorkspaceRepoInput> = repositories
            .into_iter()
            .map(|r| WorkspaceRepoInput {
                repo_id: r.repo_id,
                target_branch: r.branch,
            })
            .collect();

        let mut description = None;
        let mut card_plan = None;
        let (linked_issue, issue_prompt, pending_plan, existing_approved) = if let Some(issue_id) =
            issue_id
        {
            let issue_url = self.url(&format!("/api/issues/{issue_id}"));
            let issue: api_types::Issue = match self.send_json(self.client.get(&issue_url)).await {
                Ok(issue) => issue,
                Err(e) => return Ok(Self::tool_error(e)),
            };

            description = issue.description.clone();
            if issue.extension_metadata["captain_plan_first"] == false
                || issue.extension_metadata.get("read_only_criteria").is_some()
            {
                card_plan = Some(false);
            }
            let existing_plan_workflow = issue.extension_metadata.get("plan_workflow");
            let existing_enabled = existing_plan_workflow
                .and_then(|v| v.get("enabled"))
                .and_then(|v| v.as_bool())
                == Some(true);
            let existing_approved = existing_enabled
                && existing_plan_workflow
                    .and_then(|v| v.get("status"))
                    .and_then(|v| v.as_str())
                    == Some("approved");

            if existing_enabled
                && !existing_approved
                && (plan_first == Some(false)
                    || existing_plan_workflow
                        .and_then(|v| v.get("status"))
                        .and_then(|v| v.as_str())
                        == Some("awaiting_approval"))
            {
                return Self::err(
                    "Plan-First requires Owner review in the existing workspace. Do not retry, create another workspace or change the card to bypass review.",
                    None::<&str>,
                );
            }
            (
                Some(LinkedIssueInfo {
                    remote_project_id: issue.project_id,
                    issue_id,
                }),
                build_workspace_prompt_from_issue(&issue),
                existing_enabled && !existing_approved,
                existing_approved,
            )
        } else {
            (None, None, false, false)
        };

        let mut workspace_prompt = match prompt.or(issue_prompt) {
            Some(prompt) => prompt,
            None => {
                return Self::err(
                    "Provide `prompt`, or `issue_id` that has a non-empty title/description.",
                    None::<&str>,
                );
            }
        };

        let variant = variant.or(inline_variant);
        let routed = phase.is_some() || self.is_captain_dispatch();
        let DispatchResult {
            executor: base_executor,
            variant,
            reason,
            plan_first: routed_plan,
            mockup_approval,
        } = if routed {
            let payload = serde_json::json!({"phase":phase,"description":description.unwrap_or_default(),
                "plan_first":plan_first.or(card_plan),"pending_plan":pending_plan,"approved":existing_approved,
                "complex_task":complex_task.unwrap_or_default(),"complex_design":complex_design.unwrap_or_default(),
                "simple_verified":simple_verified.unwrap_or_default(),"docs_only":docs_only.unwrap_or_default(),
                "file_count":file_count,"executor":base_executor,"variant":variant});
            match self
                .send_json::<DispatchResult>(
                    self.client
                        .post(self.url("/api/captain-policy/dispatch"))
                        .json(&payload),
                )
                .await
            {
                Ok(result) => result,
                Err(e) => return Ok(Self::tool_error(e)),
            }
        } else {
            DispatchResult {
                executor: base_executor,
                variant,
                reason: "manual".into(),
                plan_first: false,
                mockup_approval: false,
            }
        };
        // Persist the resolved decision, including native planners without a PLAN preset.
        let issue_plan_first =
            pending_plan || (!existing_approved && (plan_first == Some(true) || routed_plan));
        if issue_plan_first && routed {
            if separate_workspace == Some(true) {
                return Self::err("Reuse the linked planning workspace.", None::<&str>);
            }
            if let Err(error) = executors::permissions::require_plan_support(base_executor) {
                return Self::err(error, None::<&str>);
            }
            if matches!(self.mode(), super::McpMode::Captain(_))
                && !captain_plan_target(base_executor)
            {
                return Self::err(
                    "Choose a supported Captain planner for Plan-First.",
                    None::<&str>,
                );
            }
        }
        if issue_plan_first
            && !pending_plan
            && let Some(id) = issue_id
        {
            let issue_url = self.url(&format!("/api/issues/{id}"));
            let patch = api_types::UpdateIssueRequest {
                status_id: None,
                title: None,
                description: None,
                priority: None,
                start_date: None,
                target_date: None,
                completed_at: None,
                sort_order: None,
                parent_issue_id: None,
                parent_issue_sort_order: None,
                extension_metadata: Some(serde_json::json!({
                    "plan_workflow": {
                        "enabled": true,
                        "status": "planning"
                    }
                })),
            };
            if let Err(e) = self
                .send_json::<api_types::MutationResponse<api_types::Issue>>(
                    self.client.patch(&issue_url).json(&patch),
                )
                .await
            {
                return Self::err(format!("Could not enable Plan-First: {e}"), None);
            }
        }
        if mockup_approval && !issue_plan_first {
            workspace_prompt.push_str("\n\nDesign review required. Create mockup.html and verified preview images in $HIVEKANBAN_ARTIFACTS_DIR only. Return the artifacts for owner review and stop. Do not modify project source, implement the design, or start a plan. Wait for explicit owner approval before implementation.");
        }
        let profiles = executors::profile::ExecutorConfigs::get_cached();
        let (variant, permission_policy) = resolve_start_workspace_config(
            base_executor,
            if routed {
                Some(variant.unwrap_or_else(|| "DEFAULT".into()))
            } else {
                variant
            },
            &workspace_prompt,
            issue_plan_first,
            existing_approved,
            &profiles,
        );

        let selected_variant = variant.clone().unwrap_or_else(|| "DEFAULT".into());
        let create_and_start_payload = CreateAndStartWorkspaceRequest {
            name: Some(name.clone()),
            repos: workspace_repos,
            linked_issue,
            executor_config: ExecutorConfig {
                executor: base_executor,
                variant: if routed {
                    Some(selected_variant.clone())
                } else {
                    variant
                },
                crew_phase: phase.filter(|_| self.is_captain_dispatch() && !issue_plan_first),
                model_id: None,
                agent_id: None,
                reasoning_id: None,
                permission_policy,
            },
            prompt: workspace_prompt,
            attachment_ids: None,
            kind: None,
            mcp_servers,
            skills,
            base_from: base_from_mode,
        };

        let create_and_start_url = self.url("/api/workspaces/start");
        let create_and_start_response: CreateAndStartWorkspaceResponse = match self
            .send_json(
                self.client
                    .post(&create_and_start_url)
                    .header(
                        "x-hivekanban-workspace-mode",
                        if separate_workspace == Some(true) {
                            "separate"
                        } else {
                            "reuse"
                        },
                    )
                    .json(&create_and_start_payload),
            )
            .await
        {
            Ok(response) => response,
            Err(e) => return Ok(Self::tool_error(e)),
        };

        // The start endpoint links and validates the issue before spawning.
        let resolved_target_branches = create_and_start_response
            .resolved_repos
            .unwrap_or_default()
            .into_iter()
            .map(|r| r.target_branch)
            .collect();

        let response = StartWorkspaceResponse {
            executor: base_executor.to_string(),
            variant: selected_variant,
            routing_reason: reason,
            plan_first: issue_plan_first,
            mockup_approval,
            workspace_id: create_and_start_response.workspace.id.to_string(),
            session_id: create_and_start_response
                .execution_process
                .session_id
                .to_string(),
            execution_id: create_and_start_response.execution_process.id.to_string(),
            resolved_target_branches,
        };

        McpServer::success(&response)
    }

    #[tool(
        description = "Link an existing workspace to a remote issue. This associates the workspace with the issue for tracking."
    )]
    async fn link_workspace_issue(
        &self,
        Parameters(LinkWorkspaceIssueRequest {
            workspace_id,
            issue_id,
        }): Parameters<LinkWorkspaceIssueRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        if let Err(e) = self.link_workspace_to_issue(workspace_id, issue_id).await {
            return Ok(Self::tool_error(e));
        }

        McpServer::success(&LinkWorkspaceIssueResponse {
            success: true,
            workspace_id: workspace_id.to_string(),
            issue_id: issue_id.to_string(),
        })
    }
}

fn resolve_start_workspace_config(
    base_executor: executors::executors::BaseCodingAgent,
    requested_variant: Option<String>,
    workspace_prompt: &str,
    issue_plan_first: bool,
    existing_approved: bool,
    profiles: &executors::profile::ExecutorConfigs,
) -> (
    Option<String>,
    Option<executors::model_selector::PermissionPolicy>,
) {
    let explicit_default = requested_variant.as_deref() == Some("DEFAULT");
    let mut variant = requested_variant.and_then(|v| {
        let trimmed = v.trim();
        if trimmed.is_empty() {
            None
        } else {
            let canon = executors::profile::canonical_variant_key(trimmed);
            (canon != "DEFAULT").then_some(canon)
        }
    });

    let mut effective_plan_mode = issue_plan_first;
    if let Some(ref v) = variant
        && !profiles.has_variant(base_executor, v)
    {
        if v == "PLAN" && !existing_approved {
            effective_plan_mode = true;
        }
        tracing::warn!(
            executor = %base_executor,
            variant = %v,
            "start_workspace requested unconfigured variant; falling back to DEFAULT"
        );
        variant = None;
    }

    if variant.is_none() && !explicit_default {
        if issue_plan_first && profiles.has_variant(base_executor, "PLAN") {
            variant = Some("PLAN".to_string());
        } else if let Some(inferred) =
            executors::profile::infer_variant_from_card_text(workspace_prompt, base_executor)
        {
            if profiles.has_variant(base_executor, &inferred) {
                variant = Some(inferred);
            } else if inferred == "PLAN" && !existing_approved {
                effective_plan_mode = true;
            }
        }
    }

    let permission_policy =
        effective_plan_mode.then_some(executors::model_selector::PermissionPolicy::Plan);

    (variant, permission_policy)
}

#[cfg(test)]
mod tests {
    use executors::{
        executors::BaseCodingAgent,
        model_selector::PermissionPolicy,
        profile::{ExecutorConfigs, ExecutorProfileId},
    };

    use super::resolve_start_workspace_config;

    fn profiles_with_agy_plan() -> ExecutorConfigs {
        let mut profiles = ExecutorConfigs::from_defaults();
        let agy_default = profiles
            .get_coding_agent(&ExecutorProfileId::new(BaseCodingAgent::Antigravity))
            .expect("ANTIGRAVITY default profile exists");
        profiles
            .executors
            .get_mut(&BaseCodingAgent::Antigravity)
            .expect("ANTIGRAVITY profile exists")
            .set_variant("PLAN".to_string(), agy_default)
            .unwrap();
        profiles
    }

    #[test]
    fn ordinary_codex_card_keeps_its_default_mode_and_prompt() {
        let original = "Execution agent: CODEX\nTier: strong";
        let prompt = original.to_owned();
        let config = resolve_start_workspace_config(
            BaseCodingAgent::Codex,
            None,
            &prompt,
            false,
            false,
            &profiles_with_agy_plan(),
        );
        assert_eq!(config, (None, None));
        assert_eq!(prompt, original);
    }

    #[test]
    fn resolve_start_workspace_config_handles_missing_and_configured_variants() {
        let profiles = profiles_with_agy_plan();

        let p1 = "Goal: design plugin".to_string();
        let (v1, pol1) = resolve_start_workspace_config(
            BaseCodingAgent::ClaudeCode,
            Some("PLAN".to_string()),
            &p1,
            false,
            false,
            &profiles,
        );
        assert_eq!(v1, None);
        assert_eq!(pol1, Some(PermissionPolicy::Plan));

        let p2 = "EDGE3\nExecution agent: CLAUDE_CODE PLAN\nTier: design-plan".to_string();
        let (v2, pol2) = resolve_start_workspace_config(
            BaseCodingAgent::ClaudeCode,
            None,
            &p2,
            false,
            false,
            &profiles,
        );
        assert_eq!(v2, None);
        assert_eq!(pol2, Some(PermissionPolicy::Plan));

        let p3 = "EDGE3\nExecution agent: CLAUDE_CODE PLAN\nTier: design-plan".to_string();
        let (v3, pol3) = resolve_start_workspace_config(
            BaseCodingAgent::ClaudeCode,
            None,
            &p3,
            false,
            true,
            &profiles,
        );
        assert_eq!(v3, None);
        assert_eq!(pol3, None);

        let p4 = "Redesign UI".to_string();
        let (v4, pol4) = resolve_start_workspace_config(
            BaseCodingAgent::Antigravity,
            Some("PLAN".to_string()),
            &p4,
            true,
            false,
            &profiles,
        );
        assert_eq!(v4.as_deref(), Some("PLAN"));
        assert_eq!(pol4, Some(PermissionPolicy::Plan));
        assert_eq!(p4, "Redesign UI");

        let p5 = "Small fix".to_string();
        let (v5, pol5) = resolve_start_workspace_config(
            BaseCodingAgent::Codex,
            Some("FAST".to_string()),
            &p5,
            false,
            false,
            &profiles,
        );
        assert_eq!(v5, None);
        assert_eq!(pol5, None);
    }
}
