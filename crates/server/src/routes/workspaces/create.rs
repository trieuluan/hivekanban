use std::collections::HashMap;

use axum::{
    Json,
    extract::{Query, State},
    response::Json as ResponseJson,
};
use db::models::{
    coding_agent_turn::CodingAgentTurn,
    execution_process::{ExecutionProcess, ExecutionProcessRunReason, ExecutionProcessStatus},
    issue::Issue,
    issue_workspace::IssueWorkspace,
    repo::Repo,
    requests::{
        CloseOrchestratorResponse, CreateAndStartWorkspaceRequest, CreateAndStartWorkspaceResponse,
        CreateWorkspaceApiRequest, OrchestratorStatus, SpawnOrchestratorRequest,
        SpawnOrchestratorResponse, SubIssueBaseMode, WorkspaceRepoInput,
    },
    scratch::{Scratch, ScratchPayload, ScratchType},
    session::Session,
    workspace::{CreateWorkspace, Workspace, WorkspaceKind},
};
use deployment::Deployment;
use executors::{
    executors::{
        AvailabilityInfo, BaseCodingAgent, CaptainCapabilities, StandardCodingAgentExecutor,
    },
    profile::{ExecutorConfig, ExecutorConfigs, ExecutorProfileId},
};
use serde::Serialize;
use services::services::container::ContainerService;
use ts_rs::TS;
use utils::response::ApiResponse;
use uuid::Uuid;

use crate::{DeploymentImpl, error::ApiError, routes::sessions::run_follow_up};

pub(crate) async fn create_workspace_record(
    deployment: &DeploymentImpl,
    name: Option<String>,
    kind: Option<WorkspaceKind>,
) -> Result<Workspace, ApiError> {
    let workspace_id = Uuid::new_v4();
    let branch_label = name
        .as_deref()
        .filter(|branch_label| !branch_label.is_empty())
        .unwrap_or("workspace");
    let git_branch_name = deployment
        .container()
        .git_branch_from_workspace(&workspace_id, branch_label)
        .await;

    let workspace = Workspace::create(
        &deployment.db().pool,
        &CreateWorkspace {
            branch: git_branch_name,
            name: name.filter(|workspace_name| !workspace_name.is_empty()),
            kind,
        },
        workspace_id,
    )
    .await?;

    Ok(workspace)
}

pub async fn create_workspace(
    State(deployment): State<DeploymentImpl>,
    Json(payload): Json<CreateWorkspaceApiRequest>,
) -> Result<ResponseJson<ApiResponse<Workspace>>, ApiError> {
    let workspace = create_workspace_record(&deployment, payload.name, None).await?;

    Ok(ResponseJson(ApiResponse::success(workspace)))
}

/// The card's repo choice (`extension_metadata.repos`). `None` = never chosen;
/// an empty list = the owner cleared it on purpose.
fn card_repos(metadata: &serde_json::Value) -> Result<Option<Vec<WorkspaceRepoInput>>, ApiError> {
    match metadata.get("repos") {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(value) => serde_json::from_value(value.clone())
            .map(Some)
            .map_err(|_| ApiError::BadRequest("Card repository selection is invalid.".into())),
    }
}

/// Repos for a card-linked workspace: explicit caller repos, else the card's
/// choice, else `fallback` (split source or project primary). Never the whole
/// project. A cleared choice blocks every start.
fn resolve_card_repos(
    caller: Vec<WorkspaceRepoInput>,
    card: Option<Vec<WorkspaceRepoInput>>,
    linked: &[Uuid],
    fallback: Option<Uuid>,
) -> Result<Vec<WorkspaceRepoInput>, ApiError> {
    if card.as_ref().is_some_and(Vec::is_empty) {
        return Err(ApiError::BadRequest(
            "No repository selected on this card. Select at least one before starting.".into(),
        ));
    }
    if card.iter().flatten().any(|r| !linked.contains(&r.repo_id)) {
        return Err(ApiError::BadRequest(
            "A repository selected on this card is no longer part of the project. Update the card's selection.".into(),
        ));
    }
    if !caller.is_empty() {
        // A blank caller branch means "the card's", then the project default.
        let mut caller = caller;
        for repo in caller
            .iter_mut()
            .filter(|r| r.target_branch.trim().is_empty())
        {
            if let Some(pick) = card.iter().flatten().find(|c| c.repo_id == repo.repo_id) {
                repo.target_branch.clone_from(&pick.target_branch);
            }
        }
        return Ok(caller);
    }
    if let Some(selected) = card {
        return Ok(selected);
    }
    Ok(fallback
        .into_iter()
        .map(|repo_id| WorkspaceRepoInput {
            repo_id,
            target_branch: String::new(),
        })
        .collect())
}

fn is_source_only(repos: &[WorkspaceRepoInput], source: Uuid) -> bool {
    matches!(repos, [only] if only.repo_id == source)
}

fn normalize_prompt(prompt: &str) -> Option<String> {
    let trimmed = prompt.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

const PARENT_BRANCH_CONTEXT_MARKER: &str = "<!-- vk:parent-branch-context -->";

fn is_default_root_branch_name(
    branch: &str,
    repo_default: Option<&str>,
    scratch_default: Option<&str>,
) -> bool {
    let trimmed = branch.trim();
    trimmed.is_empty()
        || trimmed == "main"
        || trimmed == "master"
        || repo_default.is_some_and(|d| d.trim() == trimmed)
        || scratch_default.is_some_and(|d| d.trim() == trimmed)
}

fn prepend_parent_branch_context(prompt: &mut String, parent_key: &str, parent_branch: &str) {
    if prompt.contains(PARENT_BRANCH_CONTEXT_MARKER) {
        return;
    }
    let block = format!(
        "{PARENT_BRANCH_CONTEXT_MARKER}\n\
         Lưu ý ngữ cảnh nhánh cha: Workspace này được tách trực tiếp từ nhánh workspace của thẻ cha {parent_key} (`{parent_branch}`). \
         Các thay đổi hiện có của thẻ cha đã nằm sẵn trong worktree của bạn — hãy giữ nguyên phần việc của thẻ cha và chỉ tập trung giải quyết đúng phạm vi của thẻ con này.\n\
         <!-- vk:parent-branch-context:end -->"
    );
    if prompt.trim().is_empty() {
        *prompt = block;
    } else {
        *prompt = format!("{block}\n\n{prompt}");
    }
}

fn apply_sub_issue_base_resolution(
    repos: &mut [WorkspaceRepoInput],
    base_mode: SubIssueBaseMode,
    parent_key: &str,
    parent_tips: &HashMap<Uuid, super::lineage::ParentRepoTipResolution>,
    repo_defaults: &HashMap<Uuid, Option<String>>,
    scratch_defaults: &HashMap<Uuid, String>,
) -> Result<Option<String>, ApiError> {
    let mut matched_parent_branch: Option<String> = None;

    for repo_input in repos.iter_mut() {
        if db::models::repo::is_direct_branch(&repo_input.target_branch) {
            continue;
        }
        let tip = parent_tips.get(&repo_input.repo_id);
        match base_mode {
            SubIssueBaseMode::Root => {}
            SubIssueBaseMode::Parent => match tip {
                Some(super::lineage::ParentRepoTipResolution::Unique { branch, .. }) => {
                    repo_input.target_branch = branch.clone();
                    matched_parent_branch.get_or_insert_with(|| branch.clone());
                }
                Some(super::lineage::ParentRepoTipResolution::Ambiguous(branches)) => {
                    return Err(ApiError::BadRequest(format!(
                        "Thẻ cha {parent_key} đang có nhiều nhánh workspace ({}); hãy chỉ định rõ target_branch.",
                        branches.join(", ")
                    )));
                }
                Some(super::lineage::ParentRepoTipResolution::None) | None => {
                    return Err(ApiError::BadRequest(format!(
                        "Thẻ cha {parent_key} chưa có workspace branch đang hoạt động để kế thừa."
                    )));
                }
            },
            SubIssueBaseMode::Auto => {
                if let Some(super::lineage::ParentRepoTipResolution::Ambiguous(branches)) = tip
                    && branches.contains(&repo_input.target_branch)
                {
                    matched_parent_branch.get_or_insert_with(|| repo_input.target_branch.clone());
                    continue;
                }
                if let Some(super::lineage::ParentRepoTipResolution::Ambiguous(branches)) = tip
                    && is_default_root_branch_name(
                        &repo_input.target_branch,
                        repo_defaults
                            .get(&repo_input.repo_id)
                            .and_then(|d| d.as_deref()),
                        scratch_defaults
                            .get(&repo_input.repo_id)
                            .map(String::as_str),
                    )
                {
                    return Err(ApiError::BadRequest(format!(
                        "Multiple branches for {parent_key}: {branches:?}. Select one or explicitly choose root."
                    )));
                }
                if let Some(super::lineage::ParentRepoTipResolution::Unique { branch, .. }) = tip {
                    if repo_input.target_branch.trim() == branch.trim() {
                        matched_parent_branch.get_or_insert_with(|| branch.clone());
                    } else if is_default_root_branch_name(
                        &repo_input.target_branch,
                        repo_defaults
                            .get(&repo_input.repo_id)
                            .and_then(|d| d.as_deref()),
                        scratch_defaults
                            .get(&repo_input.repo_id)
                            .map(|s| s.as_str()),
                    ) {
                        repo_input.target_branch = branch.clone();
                        matched_parent_branch.get_or_insert_with(|| branch.clone());
                    }
                }
            }
        }
    }

    Ok(matched_parent_branch)
}

pub async fn create_and_start_workspace(
    headers: axum::http::HeaderMap,
    State(deployment): State<DeploymentImpl>,
    Json(payload): Json<CreateAndStartWorkspaceRequest>,
) -> Result<ResponseJson<ApiResponse<CreateAndStartWorkspaceResponse>>, ApiError> {
    let reuse = headers
        .get("x-hivekanban-workspace-mode")
        .is_some_and(|v| v != "separate");
    launch(deployment, payload, None, reuse).await
}

pub(super) async fn launch(
    deployment: DeploymentImpl,
    payload: CreateAndStartWorkspaceRequest,
    stage: Option<(&str, Option<Uuid>)>,
    reuse: bool,
) -> Result<ResponseJson<ApiResponse<CreateAndStartWorkspaceResponse>>, ApiError> {
    let CreateAndStartWorkspaceRequest {
        name,
        mut repos,
        linked_issue,
        mut executor_config,
        prompt,
        attachment_ids,
        kind,
        mut mcp_servers,
        mut skills,
        base_from,
    } = payload;

    let mut workspace_prompt = normalize_prompt(&prompt).ok_or_else(|| {
        ApiError::BadRequest(
            "A workspace prompt is required. Provide a non-empty `prompt`.".to_string(),
        )
    })?;

    let pool = &deployment.db().pool;

    // Resolve the linked issue once (read-only). Feeds link, repo union, and sub-issue base resolution.
    let linked_local_issue = match &linked_issue {
        Some(li) => match Issue::find_by_id(pool, li.issue_id).await? {
            Some(issue) if issue.project_id == li.remote_project_id => Some(issue),
            _ => {
                return Err(ApiError::BadRequest(
                    "Linked issue not found in this project".into(),
                ));
            }
        },
        None => None,
    };

    // Serialize cross-session starts before allocating a checkout. A plan or
    // dependency event must never create a second active Crew for the child.
    let _start_lock = if let Some(issue) = &linked_local_issue {
        let guard = services::services::context_handoff::lock(issue.id)
            .map_err(|_| ApiError::BadRequest("Issue launch already in progress".into()))?;
        if reuse && let Some(existing)=sqlx::query_scalar::<_,Uuid>(
            "SELECT w.id FROM issue_workspaces l JOIN workspaces w ON w.id=l.workspace_id WHERE l.issue_id=? AND w.archived=0 AND w.worktree_deleted=0 AND w.kind IS NULL AND w.ephemeral=0 ORDER BY w.created_at DESC LIMIT 1")
            .bind(issue.id).fetch_optional(pool).await? {
            return Err(ApiError::Conflict(format!("Existing workspace {existing}. Inspect its sessions and reuse after any required approvals. Do not retry with separate_workspace.")));
        }
        if issue
            .extension_metadata
            .pointer("/plan_workflow/status")
            .and_then(|v| v.as_str())
            == Some("awaiting_approval")
        {
            return Err(ApiError::BadRequest("Plan awaiting Owner approval".into()));
        }
        if issue
            .extension_metadata
            .pointer("/plan_workflow/implementation_executor")
            .is_some_and(|e| e.is_string())
            && issue
                .extension_metadata
                .pointer("/plan_workflow/status")
                .and_then(|s| s.as_str())
                == Some("approved")
        {
            return Err(ApiError::Conflict("Continue the approved plan in the reviewed workspace. Use context_handoff there to switch Crew.".into()));
        }
        if issue.extension_metadata.pointer("/plan_workflow/status").and_then(|v|v.as_str())==Some("planning") && sqlx::query_scalar::<_,bool>(
            "SELECT EXISTS(SELECT 1 FROM issue_workspaces l JOIN workspaces w ON w.id=l.workspace_id WHERE l.issue_id=? AND w.archived=0 AND w.worktree_deleted=0)")
            .bind(issue.id).fetch_one(pool).await? {
            return Err(ApiError::Conflict("A planning workspace already exists. Review its plan instead of creating another workspace.".into()));
        }
        if issue.parent_issue_id.is_some() && issue.extension_metadata["agent_child"] == true && sqlx::query_scalar::<_,bool>(
            "SELECT EXISTS(SELECT 1 FROM issue_workspaces l JOIN workspaces w ON w.id=l.workspace_id WHERE l.issue_id=? AND w.archived=0)")
            .bind(issue.id).fetch_one(pool).await? {
            return Err(ApiError::BadRequest("Child already has a workspace. Inspect its session before continuing.".into()));
        }
        Some(guard)
    } else {
        None
    };

    // Branch defaults for repos whose branch the caller/card left empty.
    let mut project_scratch_defaults: HashMap<Uuid, String> = HashMap::new();
    if let Some(issue) = &linked_local_issue {
        match Scratch::find_by_id(pool, issue.project_id, &ScratchType::ProjectRepoDefaults).await {
            Ok(Some(Scratch {
                payload: ScratchPayload::ProjectRepoDefaults(defaults),
                ..
            })) => {
                for d in defaults.repos {
                    project_scratch_defaults
                        .entry(d.repo_id)
                        .or_insert(d.target_branch);
                }
            }
            Ok(_) => {}
            Err(e) => tracing::warn!(
                "failed to read project repo defaults for project {}: {}",
                issue.project_id,
                e
            ),
        }
        let linked =
            db::models::project_repo::ProjectRepo::list_repo_ids(pool, issue.project_id).await?;
        let origin = super::origin::parse(&issue.extension_metadata)?.map(|o| o.repo_id);
        repos = resolve_card_repos(
            repos,
            card_repos(&issue.extension_metadata)?,
            &linked,
            origin.or_else(|| linked.first().copied()),
        )?;
    }
    if repos.is_empty() {
        return Err(ApiError::BadRequest(
            "At least one repository is required".to_string(),
        ));
    }

    let ids: Vec<_> = repos.iter().map(|r| r.repo_id).collect();
    let configs: HashMap<_, _> = Repo::find_by_ids(pool, &ids)
        .await?
        .into_iter()
        .map(|r| (r.id, r))
        .collect();
    let root = |id: &Uuid| {
        project_scratch_defaults
            .get(id)
            .filter(|s| !s.trim().is_empty())
            .cloned()
            .or_else(|| {
                configs
                    .get(id)
                    .and_then(|r| r.default_target_branch.clone())
                    .filter(|s| !s.trim().is_empty())
            })
    };
    for input in repos.iter_mut() {
        if input.target_branch.trim().is_empty() {
            input.target_branch = root(&input.repo_id).unwrap_or_default();
        }
    }
    if let Some(issue) = &linked_local_issue
        && let Some(origin) = super::origin::parse(&issue.extension_metadata)?
    {
        if kind.is_some()
            || !is_source_only(&repos, origin.repo_id)
            || issue.parent_issue_id.is_some()
        {
            return Err(ApiError::BadRequest(
                "A split requires only its source repository and a separate Crew workspace".into(),
            ));
        }
        let config = configs
            .get(&origin.repo_id)
            .ok_or_else(|| ApiError::BadRequest("Source repository missing".into()))?;
        let default = root(&origin.repo_id).unwrap_or_else(|| "main".into());
        if db::models::repo::is_direct_branch(&default) || !config.path.join(".git").exists() {
            return Err(ApiError::BadRequest(
                "Split tasks require an isolated worktree".into(),
            ));
        }
        repos[0].target_branch = origin
            .resolve(pool, &config.path.to_string_lossy(), issue.id, &default)
            .await?;
        workspace_prompt = format!("{}\n\n{}", origin.context(), workspace_prompt);
    }
    // Auto-base sub-issue workspaces onto their parent issue's active branch when appropriate.
    if kind != Some(WorkspaceKind::Orchestrator)
        && let Some(issue) = &linked_local_issue
        && let Some(parent_id) = issue.parent_issue_id
        && let Some(parent_issue) = Issue::find_by_id(pool, parent_id).await?
    {
        let base_mode = base_from.unwrap_or_default();
        let repo_defaults = configs
            .iter()
            .map(|(id, r)| (*id, r.default_target_branch.clone()))
            .collect();
        let parent_tips = super::lineage::resolve_parent_issue_repo_tips(pool, parent_id).await?;
        if let Some(parent_branch) = apply_sub_issue_base_resolution(
            &mut repos,
            base_mode,
            &parent_issue.simple_id,
            &parent_tips,
            &repo_defaults,
            &project_scratch_defaults,
        )? {
            prepend_parent_branch_context(
                &mut workspace_prompt,
                &parent_issue.simple_id,
                &parent_branch,
            );
        }
    }

    // Fail before a workspace row exists: a missing folder would otherwise
    // silently attach as a direct folder.
    for input in &repos {
        let Some(repo) = configs.get(&input.repo_id) else {
            return Err(ApiError::BadRequest("Selected repository not found".into()));
        };
        if !repo.path.is_dir() {
            return Err(ApiError::BadRequest(format!(
                "Folder for repository '{}' does not exist: {}",
                repo.name,
                repo.path.display()
            )));
        }
        let branch = input.target_branch.trim();
        if !branch.is_empty()
            && !db::models::repo::is_direct_branch(branch)
            && repo.path.join(".git").exists()
            && !deployment.git().check_branch_exists(&repo.path, branch)?
        {
            return Err(ApiError::BadRequest(format!(
                "Branch '{branch}' does not exist in repository '{}'",
                repo.name
            )));
        }
    }

    let mut managed_workspace = deployment
        .workspace_manager()
        .load_managed_workspace(create_workspace_record(&deployment, name, kind).await?)
        .await?;

    for repo in &repos {
        managed_workspace
            .add_repository(repo, deployment.git())
            .await
            .map_err(ApiError::from)?;
    }

    if let Some(ids) = &attachment_ids {
        managed_workspace.associate_attachments(ids).await?;
    }

    let resolved_repos: Vec<_> = repos
        .iter()
        .filter_map(|input| {
            managed_workspace
                .repos
                .iter()
                .find(|row| row.repo.id == input.repo_id)
                .map(|row| WorkspaceRepoInput {
                    repo_id: row.repo.id,
                    target_branch: row.target_branch.clone(),
                })
        })
        .collect();
    let workspace = managed_workspace.workspace.clone();
    tracing::info!("Created workspace {}", workspace.id);

    if stage.is_none() && kind != Some(WorkspaceKind::Orchestrator) {
        let mut mention_source = workspace_prompt.clone();
        if let Some(issue) = &linked_local_issue
            && let Some(desc) = issue.description.as_deref()
        {
            mention_source.push('\n');
            mention_source.push_str(desc);
        }
        if let Ok(plugins) = executors::plugins::read_plugins(&utils::assets::asset_dir()) {
            let board_id = linked_local_issue
                .as_ref()
                .map(|i| i.project_id.to_string());
            let (mentioned_mcps, mentioned_skills) =
                executors::plugins::resolve_mentioned_role_on_demand(
                    &plugins,
                    &mention_source,
                    "crew",
                    board_id.as_deref(),
                );
            if !mentioned_mcps.is_empty() {
                let mut merged = mcp_servers.unwrap_or_default();
                for name in mentioned_mcps {
                    if !merged.iter().any(|existing| existing == &name) {
                        merged.push(name);
                    }
                }
                mcp_servers = Some(merged);
            }
            if !mentioned_skills.is_empty() {
                let mut merged = skills.unwrap_or_default();
                for name in mentioned_skills {
                    if !merged.iter().any(|existing| existing == &name) {
                        merged.push(name);
                    }
                }
                skills = Some(merged);
            }
        }
    }

    if let Some(ref servers) = mcp_servers
        && let Err(e) = Workspace::set_selected_mcp_servers(pool, workspace.id, servers).await
    {
        tracing::warn!(
            "failed to save selected MCP servers for workspace {}: {}",
            workspace.id,
            e
        );
    }

    if let Some(ref skill_names) = skills
        && let Err(e) = Workspace::set_selected_skills(pool, workspace.id, skill_names).await
    {
        tracing::warn!(
            "failed to save selected skills for workspace {}: {}",
            workspace.id,
            e
        );
    }

    // Fix 1: create the local issue<->workspace link before the terminal tab
    // opens (inside `start_workspace`) so `interactive_tab_title` finds it and
    // titles the tab from the card instead of falling back to the branch. All
    // hard-fail work (caller repos, attachments) has already succeeded by this
    // point, so a failed start never leaves a workspace linked.
    if let Some(issue) = &linked_local_issue
        && let Err(e) = IssueWorkspace::link(pool, issue.id, workspace.id).await
    {
        return Err(e.into());
    }

    if kind != Some(WorkspaceKind::Orchestrator) {
        let profiles = ExecutorConfigs::get_cached();
        normalize_kickoff_executor_and_prompt(
            &mut executor_config,
            &workspace_prompt,
            linked_local_issue
                .as_ref()
                .and_then(|issue| issue.description.as_deref()),
            linked_local_issue
                .as_ref()
                .map(|issue| &issue.extension_metadata),
            &profiles,
        );
    }

    if let Some((name, source)) = stage {
        let issue = linked_local_issue
            .as_ref()
            .ok_or_else(|| ApiError::Conflict("Missing card".into()))?;
        let mut expected = super::stages::profile(name)?;
        ExecutorConfigs::get_cached().normalize_config_variant(&mut expected);
        if executor_config.profile_id() != expected.profile_id()
            || executor_config.permission_policy != expected.permission_policy
        {
            return Err(ApiError::Conflict("Stage policy changed".into()));
        }
        sqlx::query("INSERT INTO captain_stages(workspace_id,issue_id,stage,source_execution_id) VALUES(?,?,?,?)")
          .bind(workspace.id).bind(issue.id).bind(name).bind(source).execute(pool).await?;
    }
    let execution_process = deployment
        .container()
        .start_workspace(&workspace, executor_config.clone(), workspace_prompt)
        .await?;

    Ok(ResponseJson(ApiResponse::success(
        CreateAndStartWorkspaceResponse {
            workspace,
            execution_process,
            resolved_repos: Some(resolved_repos),
        },
    )))
}

fn is_plan_workflow_approved(extension_metadata: &serde_json::Value) -> bool {
    let Some(plan_workflow) = extension_metadata.get("plan_workflow") else {
        return false;
    };
    plan_workflow.get("enabled").and_then(|v| v.as_bool()) == Some(true)
        && plan_workflow.get("status").and_then(|v| v.as_str()) == Some("approved")
}

fn enable_plan_mode_for_kickoff(executor_config: &mut ExecutorConfig) {
    executor_config.permission_policy = Some(executors::model_selector::PermissionPolicy::Plan);
}

pub(crate) fn normalize_kickoff_executor_and_prompt(
    executor_config: &mut ExecutorConfig,
    workspace_prompt: &str,
    issue_description: Option<&str>,
    extension_metadata: Option<&serde_json::Value>,
    profiles: &ExecutorConfigs,
) {
    let is_plan_approved = extension_metadata.is_some_and(is_plan_workflow_approved);

    let explicit_default = executor_config.variant.as_deref() == Some("DEFAULT");
    let dropped_plan_variant = profiles.normalize_config_variant(executor_config);
    if dropped_plan_variant && !is_plan_approved {
        enable_plan_mode_for_kickoff(executor_config);
    }

    if let Some(meta) = extension_metadata {
        apply_plan_first_to_kickoff_with_profiles(executor_config, meta, profiles);
    }

    if explicit_default {
        return;
    }
    let card_text = match issue_description {
        Some(desc) if !desc.is_empty() => format!("{desc}\n{workspace_prompt}"),
        _ => workspace_prompt.to_owned(),
    };
    apply_card_directive_variant_fallback_with_approval(
        executor_config,
        &card_text,
        is_plan_approved,
        profiles,
    );
}

/// Applies single-card Plan-First workflow behavior when `extension_metadata.plan_workflow`
/// is enabled and not yet approved.
pub(crate) fn apply_plan_first_to_kickoff_with_profiles(
    executor_config: &mut ExecutorConfig,
    extension_metadata: &serde_json::Value,
    profiles: &ExecutorConfigs,
) {
    let Some(plan_workflow) = extension_metadata.get("plan_workflow") else {
        return;
    };
    if plan_workflow.get("enabled").and_then(|v| v.as_bool()) != Some(true) {
        return;
    }
    if plan_workflow.get("status").and_then(|v| v.as_str()) == Some("approved") {
        return;
    }

    if executor_config.variant.is_none() {
        executor_config.variant = profiles.plan_variant(executor_config.executor);
    }
    enable_plan_mode_for_kickoff(executor_config);
}

#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn apply_plan_first_to_kickoff(
    executor_config: &mut ExecutorConfig,
    extension_metadata: &serde_json::Value,
) {
    let profiles = ExecutorConfigs::get_cached();
    apply_plan_first_to_kickoff_with_profiles(executor_config, extension_metadata, &profiles);
}

#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn apply_card_directive_variant_fallback(
    executor_config: &mut ExecutorConfig,
    card_text: &str,
    profiles: &ExecutorConfigs,
) {
    apply_card_directive_variant_fallback_with_approval(
        executor_config,
        card_text,
        false,
        profiles,
    );
}

pub(crate) fn apply_card_directive_variant_fallback_with_approval(
    executor_config: &mut ExecutorConfig,
    card_text: &str,
    is_plan_approved: bool,
    profiles: &ExecutorConfigs,
) {
    if executor_config.variant.is_some() || executor_config.model_id.is_some() {
        return;
    }

    let inferred =
        executors::profile::infer_variant_from_card_text(card_text, executor_config.executor);
    if card_text.contains("<!-- vk:plan-mode:start -->") || inferred.as_deref() == Some("PLAN") {
        if !is_plan_approved {
            executor_config.variant = profiles.plan_variant(executor_config.executor);
            enable_plan_mode_for_kickoff(executor_config);
        }
    } else if let Some(v) = inferred
        && profiles.has_variant(executor_config.executor, &v)
    {
        executor_config.variant = Some(v);
    }
}

/// Build the executor config for the orchestrator: a headed Claude Code
/// session running HiveKanban's own captain (ADR-030). The container recognises
/// the captain's agent id and adds `--agents` (the captain's instructions from
/// `assets/captain/captain.md` or the owner's override) and `--mcp-config`
/// (this backend's `/mcp` endpoint), so no external plugin is required. The
/// `/loop` body the caller composes (see `composeOrchestratorPrompt`) is only
/// the short per-tick pointer.
///
/// Keep the executor profile's permission policy on first launch and restart.
fn orchestrator_executor_config(executor: BaseCodingAgent) -> ExecutorConfig {
    let is_claude = matches!(
        executor,
        BaseCodingAgent::ClaudeCode | BaseCodingAgent::ClaudeCodeHeaded
    );
    ExecutorConfig {
        executor,
        variant: None,
        crew_phase: None,
        model_id: None,
        agent_id: is_claude.then(|| services::services::captain::AGENT_ID.to_string()),
        reasoning_id: None,
        permission_policy: None,
    }
}

/// Agents that can be the captain.
fn is_captain_executor(executor: &BaseCodingAgent) -> bool {
    executor.supports_captain()
}

fn captain_config(
    requested: Option<BaseCodingAgent>,
    variant: Option<String>,
    saved: Option<ExecutorProfileId>,
) -> Result<ExecutorConfig, ApiError> {
    let executor =
        resolve_captain_executor(requested.or_else(|| saved.as_ref().map(|p| p.executor)))?;
    let mut config = orchestrator_executor_config(executor);
    config.variant = variant.or_else(|| {
        saved
            .filter(|p| p.executor == executor)
            .and_then(|p| p.variant)
    });
    executors::permissions::validate_captain(&config)
        .map_err(|e| ApiError::BadRequest(e.into()))?;
    if config.variant.is_some()
        && ExecutorConfigs::get_cached()
            .get_coding_agent(&config.profile_id())
            .is_none()
    {
        return Err(ApiError::BadRequest(format!(
            "Missing Captain profile {}",
            config.profile_id()
        )));
    }
    Ok(config)
}

/// Resolve and validate the requested captain executor at the API boundary.
fn resolve_captain_executor(
    executor: Option<BaseCodingAgent>,
) -> Result<BaseCodingAgent, ApiError> {
    match executor {
        None => Ok(BaseCodingAgent::ClaudeCodeHeaded),
        Some(exec) if is_captain_executor(&exec) => Ok(exec),
        Some(exec) => Err(ApiError::BadRequest(format!(
            "Executor {exec} is not supported as captain."
        ))),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum CaptainExecutorStatus {
    Installed,
    NotInstalled,
    Unsupported,
}

#[derive(Debug, Clone, Serialize, TS)]
pub struct CaptainExecutorInfo {
    pub executor: BaseCodingAgent,
    #[serde(flatten)]
    pub capabilities: CaptainCapabilities,
    pub installed: bool,
    pub logged_in: bool,
    pub availability: AvailabilityInfo,
    pub status: CaptainExecutorStatus,
}

fn build_captain_executors(npx_available: bool) -> Vec<CaptainExecutorInfo> {
    let profiles = ExecutorConfigs::get_cached();
    BaseCodingAgent::all()
        .into_iter()
        .map(|executor| {
            let capabilities = executor.captain_capabilities();
            let availability = profiles
                .get_coding_agent(&ExecutorProfileId::new(executor))
                .map(|a| a.get_availability_info())
                .unwrap_or(AvailabilityInfo::NotFound);
            let installed = crate::routes::config::is_cli_installed(executor, npx_available);
            let logged_in = matches!(availability, AvailabilityInfo::LoginDetected { .. });
            let status = if !capabilities.supports_captain {
                CaptainExecutorStatus::Unsupported
            } else if installed {
                CaptainExecutorStatus::Installed
            } else {
                CaptainExecutorStatus::NotInstalled
            };

            CaptainExecutorInfo {
                executor,
                capabilities,
                installed,
                logged_in,
                availability,
                status,
            }
        })
        .collect()
}

/// Return all known executors with their captain capability metadata and
/// local installation status.
pub async fn list_captain_executors(
    State(_deployment): State<DeploymentImpl>,
) -> ResponseJson<ApiResponse<Vec<CaptainExecutorInfo>>> {
    let npx_available = crate::routes::config::is_npx_available();
    ResponseJson(ApiResponse::success(build_captain_executors(npx_available)))
}

/// Start the backend loop for a captain without its own `/loop`.
async fn start_captain_loop(
    deployment: &DeploymentImpl,
    workspace_id: Uuid,
    executor_config: &ExecutorConfig,
    baseline: Option<crate::captain_loop::BoardState>,
    tick_prompt: String,
) -> Result<(), ApiError> {
    let pool = &deployment.db().pool;
    let generation = Uuid::new_v4();
    let project = Workspace::captain_project_id(pool, workspace_id).await?;
    if let Some(project) = project {
        let executor = serde_json::to_string(&executor_config.profile_id())
            .map_err(|e| ApiError::BadRequest(e.to_string()))?;
        sqlx::query(
            "INSERT INTO captain_loop_intent(workspace,project,generation,executor,body,checkpoint)
          VALUES(?,?,?,?,?,?) ON CONFLICT(project) DO UPDATE SET workspace=excluded.workspace,
          generation=excluded.generation,executor=excluded.executor,body=excluded.body,checkpoint=excluded.checkpoint,dispatched=NULL,candidate=NULL,notices=NULL",
        )
        .bind(workspace_id)
        .bind(project)
        .bind(generation)
        .bind(executor)
        .bind(&tick_prompt)
        .bind(baseline.as_ref().and_then(|b|serde_json::to_string(b).ok()))
        .execute(pool)
        .await?;
    }
    crate::captain_loop::start(
        deployment.clone(),
        crate::captain_loop::LoopInfo {
            project,
            workspace_id,
            executor: executor_config.executor,
            // Event-driven (ADR-035); the `/loop` interval is not used.
            interval: crate::captain_loop::HEARTBEAT,
        },
        executor_config.clone(),
        tick_prompt,
        generation,
        baseline,
    );
    Ok(())
}

/// Reattach the watcher only. Never replay an Owner message or start Crew here.
pub async fn restore_captains(deployment: &DeploymentImpl) -> Result<(), sqlx::Error> {
    let pool = &deployment.db().pool;
    let intents:Vec<(Uuid,Uuid,Uuid,String,String,Option<String>)>=sqlx::query_as(
        "SELECT l.workspace,l.project,l.generation,l.executor,l.body,l.checkpoint FROM captain_loop_intent l
         JOIN workspaces w ON w.id=l.workspace AND w.kind='orchestrator' AND w.archived=0 AND w.captain_project_id=l.project")
         .fetch_all(pool).await?;
    for (workspace, project, prior, raw, body, saved) in intents {
        // Legacy watchers stored just the executor name.
        let Ok(profile) = serde_json::from_str::<ExecutorProfileId>(&raw)
            .or_else(|_| serde_json::from_str(&raw).map(ExecutorProfileId::new))
        else {
            continue;
        };
        let executor = profile.executor;
        let Ok(config) = captain_config(Some(executor), profile.variant, None) else {
            tracing::warn!(%workspace, "Captain profile unavailable, skipping automatic resume");
            continue;
        };
        if executor.is_headed() {
            continue;
        }
        let Ok(scope) = project_scope_line(pool, project).await else {
            continue;
        };
        if !body.starts_with(&format!("{scope}\n\n")) {
            tracing::warn!(%workspace,"Captain scope changed, skipping automatic resume");
            continue;
        }
        let generation = Uuid::new_v4();
        let claimed = sqlx::query(
            "UPDATE captain_loop_intent SET generation=? WHERE workspace=? AND generation=?",
        )
        .bind(generation)
        .bind(workspace)
        .bind(prior)
        .execute(pool)
        .await?;
        if claimed.rows_affected() == 1 {
            crate::captain_loop::start(
                deployment.clone(),
                crate::captain_loop::LoopInfo {
                    project: Some(project),
                    workspace_id: workspace,
                    executor,
                    interval: crate::captain_loop::HEARTBEAT,
                },
                config,
                body,
                generation,
                saved.and_then(|raw| serde_json::from_str(&raw).ok()),
            );
        }
    }
    Ok(())
}

/// ADR-032: which captain a request is about: a project's (`project_id`) or
/// the global one.
#[derive(Debug, serde::Deserialize, Default)]
pub struct CaptainScope {
    #[serde(default)]
    pub project_id: Option<Uuid>,
}

/// Prefix the per-tick body with the captain's project, so both a headed
/// `/loop` and backend ticks carry it. `/loop <interval>` stays first.
fn scope_prompt(prompt: &str, scope: Option<&str>) -> String {
    let Some(scope) = scope else {
        return prompt.to_string();
    };
    let trimmed = prompt.trim_start();
    if let Some(rest) = trimmed.strip_prefix("/loop ") {
        let rest = rest.trim_start();
        if let Some((interval, body)) = rest.split_once(char::is_whitespace) {
            return format!("/loop {interval} {scope}\n\n{}", body.trim_start());
        }
    }
    format!("{scope}\n\n{}", prompt.trim())
}

/// The scope line for a project's captain: name, id and repos on disk.
async fn project_scope_line(pool: &sqlx::SqlitePool, project_id: Uuid) -> Result<String, ApiError> {
    let project = db::models::project::Project::find_by_id(pool, project_id)
        .await?
        .ok_or_else(|| ApiError::BadRequest("Project not found.".to_string()))?;
    let repo_ids = db::models::project_repo::ProjectRepo::list_repo_ids(pool, project_id).await?;
    let repos = db::models::repo::Repo::find_by_ids(pool, &repo_ids).await?;
    let scratch_defaults =
        match Scratch::find_by_id(pool, project_id, &ScratchType::ProjectRepoDefaults).await {
            Ok(Some(Scratch {
                payload: ScratchPayload::ProjectRepoDefaults(defaults),
                ..
            })) => defaults.repos,
            _ => Vec::new(),
        };
    let default_branches: std::collections::HashMap<Uuid, String> = scratch_defaults
        .into_iter()
        .map(|d| (d.repo_id, d.target_branch))
        .collect();

    let mut has_direct_repo = false;
    let repos_desc = if repos.is_empty() {
        "no repository linked yet".to_string()
    } else {
        repos
            .iter()
            .map(|r| {
                let target_branch = default_branches
                    .get(&r.id)
                    .map(|b| b.as_str())
                    .or(r.default_target_branch.as_deref());
                let is_direct = r.is_direct_folder()
                    || target_branch.is_some_and(db::models::repo::is_direct_branch);
                if is_direct {
                    has_direct_repo = true;
                    format!(
                        "{} (id={}, DIRECT FOLDER MODE target_branch=\"{}\")",
                        r.path.display(),
                        r.id,
                        db::models::repo::DIRECT_FOLDER_TARGET_BRANCH
                    )
                } else if let Some(branch) = target_branch.filter(|b| !b.trim().is_empty()) {
                    format!(
                        "{} (id={}, target_branch=\"{}\")",
                        r.path.display(),
                        r.id,
                        branch
                    )
                } else {
                    format!("{} (id={})", r.path.display(), r.id)
                }
            })
            .collect::<Vec<_>>()
            .join(", ")
    };

    let direct_rule = if has_direct_repo {
        " DIRECT FOLDER RULE: Work runs directly in-place without git worktrees — when calling `start_workspace` use target_branch=\"__direct__\" and run AT MOST ONE active card at a time sequentially (wait until it finishes before starting another card) to prevent overlapping file edits."
    } else {
        ""
    };

    Ok(format!(
        "You are the captain of project \"{}\" (project_id {}; repos: {}). The first repo is the primary one. \
         Each card picks its own repos: omit `repositories` in `start_workspace` to use the card's selection (primary when never chosen); never add every project repo. \
         Work only on this project's board and repos; ignore other projects. \
         When the owner references a repo-relative `@path` in chat, inspect it read-only (`Read`/`Grep`/`Glob`) against the project repo paths above (never edit files or run git yourself), and always keep repo-relative paths (not host-absolute paths) in Crew card descriptions so Crew agents stay inside their isolated worktrees.{}",
        project.name, project_id, repos_desc, direct_rule
    ))
}

// Only a failed attempt to continue the same executor should show the
// fallback warning. An executor switch and “New session” are intentional.
enum CaptainStart {
    Fresh,
    Resume(Session),
    Fallback,
}

async fn captain_start(
    pool: &sqlx::SqlitePool,
    workspace: Uuid,
    executor: BaseCodingAgent,
    new_session: bool,
) -> Result<CaptainStart, sqlx::Error> {
    if new_session {
        return Ok(CaptainStart::Fresh);
    }
    let Some(session) = Session::find_latest_by_workspace_id(pool, workspace).await? else {
        return Ok(CaptainStart::Fresh);
    };
    let name = executor.to_string();
    if session
        .executor
        .as_ref()
        .is_some_and(|previous| !previous.eq_ignore_ascii_case(&name))
    {
        return Ok(CaptainStart::Fresh);
    }
    // Older rows may lack session.executor. The retained turn must still match.
    let info = CodingAgentTurn::find_latest_session_info(pool, session.id, &name).await?;
    Ok(
        if info.is_some_and(|info| !info.session_id.trim().is_empty()) {
            CaptainStart::Resume(session)
        } else {
            CaptainStart::Fallback
        },
    )
}

/// Spawn (or reuse) the singleton orchestrator.
///
/// The orchestrator is repo-independent and runs from a fixed
/// `~/.hivekanban/orchestrator` folder. There is at most one active
/// orchestrator workspace:
/// - if one is already running, its live tmux session is reused (`reused: true`);
/// - if one exists but is idle, its latest session is resumed when possible;
/// - otherwise the singleton workspace is created and started.
pub async fn spawn_orchestrator(
    State(deployment): State<DeploymentImpl>,
    Json(payload): Json<SpawnOrchestratorRequest>,
) -> Result<ResponseJson<ApiResponse<SpawnOrchestratorResponse>>, ApiError> {
    let prompt = normalize_prompt(&payload.prompt)
        .ok_or_else(|| ApiError::BadRequest("An orchestrator prompt is required.".to_string()))?;
    let name = payload
        .name
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| "Orchestrator".to_string());
    let executor_config = captain_config(
        payload.executor,
        payload.variant,
        services::services::captain_policy::Policy::current().launch,
    )?;
    let executor = executor_config.executor;
    // Headed agents run the `/loop` themselves; for the others the backend
    // loops, so the agent only ever sees the per-tick body.
    let backend_loop = !executor.is_headed();
    let pool = &deployment.db().pool;
    let project_id = payload.project_id;
    let scope = match project_id {
        Some(pid) => Some(project_scope_line(pool, pid).await?),
        None => None,
    };
    let prompt = scope_prompt(&prompt, scope.as_deref());
    let (_, tick_prompt) = crate::captain_loop::split_loop_prompt(&prompt);
    let prompt = if backend_loop {
        crate::captain_loop::startup_message(&tick_prompt)
    } else {
        prompt
    };

    // Singleton: at most one active orchestrator workspace.
    if let Some(existing) = Workspace::find_captain(pool, project_id).await? {
        // A backend-driven captain is "on" between ticks too.
        if crate::captain_loop::active(existing.id).is_some() {
            // Match the backend loop's process lookup, even between ticks.
            let session_id = ExecutionProcess::find_latest_by_workspace_and_run_reason(
                pool,
                existing.id,
                &ExecutionProcessRunReason::CodingAgent,
            )
            .await?
            .map(|process| process.session_id);
            return Ok(ResponseJson(ApiResponse::success(
                SpawnOrchestratorResponse {
                    session_id,
                    workspace: existing,
                    reused: true,
                    resume_fallback: false,
                },
            )));
        }
        // Reuse only when a headed coding-agent session is *genuinely* live.
        // The DB `running` status lags behind a tmux session that ended
        // out-of-band (Claude exited, the `/loop` finished, or it crashed), so
        // attaching on the strength of the DB alone would drop the user into a
        // dead session. Confirm the tmux session itself is alive instead.
        let candidate =
            ExecutionProcess::find_latest_running_coding_agent_for_workspace(pool, existing.id)
                .await?;
        let live = match &candidate {
            Some(proc)
                if proc
                    .executor_action()
                    .is_ok_and(|a| a.interactive_config().is_none()) =>
            {
                // A headless run is live while the DB says it's running.
                true
            }
            Some(proc) => {
                deployment
                    .container()
                    .is_interactive_session_live(proc)
                    .await
            }
            None => false,
        };

        if live {
            // A session is already live — reuse its tmux session.
            return Ok(ResponseJson(ApiResponse::success(
                SpawnOrchestratorResponse {
                    session_id: candidate.as_ref().map(|process| process.session_id),
                    workspace: existing,
                    reused: true,
                    resume_fallback: false,
                },
            )));
        }

        // DB still marks a coding-agent process running even though its tmux
        // session is gone; finalize it so the respawn starts from a clean slate
        // (and the liveness poller doesn't later double-finalize it).
        if let Some(stale) = candidate
            && let Err(e) = deployment
                .container()
                .stop_execution(&stale, ExecutionProcessStatus::Completed)
                .await
        {
            tracing::warn!(
                "Failed to finalize stale orchestrator process {}: {}",
                stale.id,
                e
            );
        }

        let baseline = if backend_loop {
            Some(crate::captain_loop::watch_state(&deployment, project_id).await?)
        } else {
            None
        };
        let start = captain_start(pool, existing.id, executor, payload.new_session).await?;
        let intended_fresh = matches!(start, CaptainStart::Fresh);
        let resumed = if let CaptainStart::Resume(session) = start {
            let session_id = session.id;
            let resume_prompt = crate::captain_loop::tick_message(if backend_loop {
                &tick_prompt
            } else {
                &prompt
            });
            match run_follow_up(
                &deployment,
                session,
                existing.clone(),
                resume_prompt,
                executor_config.clone(),
                None,
                None,
                None,
            )
            .await
            {
                Ok(_) => Some(session_id),
                Err(error) => {
                    tracing::warn!("Captain resume failed: {error:?}");
                    None
                }
            }
        } else {
            None
        };
        let resume_fallback = !intended_fresh && resumed.is_none();
        let session_id = match resumed {
            Some(id) => id,
            None => {
                deployment
                    .container()
                    .start_workspace(&existing, executor_config.clone(), prompt)
                    .await?
                    .session_id
            }
        };
        if backend_loop {
            start_captain_loop(
                &deployment,
                existing.id,
                &executor_config,
                baseline,
                tick_prompt,
            )
            .await?;
        }
        let workspace = Workspace::find_by_id(pool, existing.id)
            .await?
            .unwrap_or(existing);
        return Ok(ResponseJson(ApiResponse::success(
            SpawnOrchestratorResponse {
                session_id: Some(session_id),
                workspace,
                reused: false,
                resume_fallback,
            },
        )));
    }

    // None exists — create the singleton orchestrator workspace and start it.
    // `branch` is just a label here; no git worktree is ever created for it.
    let workspace = Workspace::create(
        pool,
        &CreateWorkspace {
            branch: "orchestrator".to_string(),
            name: Some(name),
            kind: Some(WorkspaceKind::Orchestrator),
        },
        Uuid::new_v4(),
    )
    .await?;
    if let Some(pid) = project_id {
        Workspace::set_captain_project_id(pool, workspace.id, pid).await?;
    }

    // Snapshot before dispatch, so a fast Captain or concurrent Owner cannot
    // race initialization of the event loop.
    let baseline = if backend_loop {
        Some(crate::captain_loop::watch_state(&deployment, project_id).await?)
    } else {
        None
    };
    let process = deployment
        .container()
        .start_workspace(&workspace, executor_config.clone(), prompt)
        .await?;
    if backend_loop {
        start_captain_loop(
            &deployment,
            workspace.id,
            &executor_config,
            baseline,
            tick_prompt,
        )
        .await?;
    }

    let workspace = Workspace::find_by_id(pool, workspace.id)
        .await?
        .unwrap_or(workspace);

    Ok(ResponseJson(ApiResponse::success(
        SpawnOrchestratorResponse {
            session_id: Some(process.session_id),
            workspace,
            reused: false,
            resume_fallback: false,
        },
    )))
}

/// Close the singleton orchestrator: stop its live headed session (killing the
/// tmux session). The singleton workspace itself
/// is preserved for reuse. No-op (`closed: false`) when no orchestrator — or no
/// running session — exists.
pub async fn close_orchestrator(
    State(deployment): State<DeploymentImpl>,
    Query(scope): Query<CaptainScope>,
) -> Result<ResponseJson<ApiResponse<CloseOrchestratorResponse>>, ApiError> {
    let pool = &deployment.db().pool;
    let Some(existing) = Workspace::find_captain(pool, scope.project_id).await? else {
        return Ok(ResponseJson(ApiResponse::success(
            CloseOrchestratorResponse { closed: false },
        )));
    };
    // Stop a backend-driven loop first so it can't start another tick.
    sqlx::query("DELETE FROM captain_loop_intent WHERE workspace=?")
        .bind(existing.id)
        .execute(pool)
        .await?;
    let loop_stopped = crate::captain_loop::stop(existing.id);

    let Some(process) =
        ExecutionProcess::find_latest_running_coding_agent_for_workspace(pool, existing.id).await?
    else {
        return Ok(ResponseJson(ApiResponse::success(
            CloseOrchestratorResponse {
                closed: loop_stopped,
            },
        )));
    };

    // Stop the headed session, killing its tmux session. If the tmux session
    // already vanished (so there's no tracked handle to stop), the process is
    // effectively gone already — finalize the DB record directly so it stops
    // reporting as running.
    if let Err(e) = deployment
        .container()
        .stop_execution(&process, ExecutionProcessStatus::Killed)
        .await
    {
        tracing::warn!(
            "stop_execution failed for orchestrator process {}: {}; marking killed",
            process.id,
            e
        );
        ExecutionProcess::update_completion(pool, process.id, ExecutionProcessStatus::Killed, None)
            .await?;
    }

    Ok(ResponseJson(ApiResponse::success(
        CloseOrchestratorResponse { closed: true },
    )))
}

/// Whether the captain is on, on which agent, and (for a backend-driven
/// loop) how often it ticks. A headed captain counts as on while its tmux
/// session is alive; a backend-driven one while its loop runs, including
/// between ticks.
pub async fn orchestrator_status(
    State(deployment): State<DeploymentImpl>,
    Query(scope): Query<CaptainScope>,
) -> Result<ResponseJson<ApiResponse<OrchestratorStatus>>, ApiError> {
    let pool = &deployment.db().pool;
    let captain = Workspace::find_captain(pool, scope.project_id).await?;
    let mut status = OrchestratorStatus {
        active: false,
        executor: None,
        loop_interval_secs: None,
        workspace_id: captain.as_ref().map(|w| w.id),
    };
    if let Some(info) = captain
        .as_ref()
        .and_then(|w| crate::captain_loop::active(w.id))
    {
        status.active = true;
        status.executor = Some(info.executor);
        status.loop_interval_secs = Some(info.interval.as_secs());
        return Ok(ResponseJson(ApiResponse::success(status)));
    }
    if let Some(existing) = captain
        && let Some(process) =
            ExecutionProcess::find_latest_running_coding_agent_for_workspace(pool, existing.id)
                .await?
    {
        let action = process.executor_action().ok();
        status.executor = action.and_then(|a| a.base_executor());
        status.active = match action {
            Some(a) if a.interactive_config().is_some() => {
                deployment
                    .container()
                    .is_interactive_session_live(&process)
                    .await
            }
            _ => true,
        };
    }
    Ok(ResponseJson(ApiResponse::success(status)))
}

#[cfg(test)]
mod scope_prompt_tests {
    use super::scope_prompt;
    use db::models::requests::SpawnOrchestratorRequest;

    #[test]
    fn new_session_is_opt_in() {
        let default: SpawnOrchestratorRequest =
            serde_json::from_str(r#"{"prompt":"tick"}"#).unwrap();
        let fresh: SpawnOrchestratorRequest =
            serde_json::from_str(r#"{"prompt":"tick","new_session":true}"#).unwrap();
        assert!(!default.new_session);
        assert!(fresh.new_session);
    }

    #[tokio::test]
    async fn captain_session_selection_for_every_executor() -> Result<(), sqlx::Error> {
        use super::{BaseCodingAgent, CaptainStart, Uuid, captain_start};
        let db = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await?;
        sqlx::raw_sql("
          CREATE TABLE sessions(id BLOB, workspace_id BLOB, name TEXT, executor TEXT, agent_working_dir TEXT, created_at TEXT, updated_at TEXT);
          CREATE TABLE execution_processes(id BLOB, session_id BLOB, status TEXT, run_reason TEXT, dropped INTEGER, created_at TEXT, executor_action TEXT);
          CREATE TABLE coding_agent_turns(execution_process_id BLOB, agent_session_id TEXT, agent_message_id TEXT);
        ").execute(&db).await?;
        let ws = Uuid::new_v4();
        let id = Uuid::new_v4();
        let exec = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO sessions VALUES(?,?,NULL,NULL,NULL,datetime('now'),datetime('now'))",
        )
        .bind(id)
        .bind(ws)
        .execute(&db)
        .await?;
        sqlx::query("INSERT INTO execution_processes VALUES(?,?,'completed','codingagent',0,datetime('now'),NULL)").bind(exec).bind(id).execute(&db).await?;
        sqlx::query("INSERT INTO coding_agent_turns VALUES(?,'provider-id',NULL)")
            .bind(exec)
            .execute(&db)
            .await?;
        for agent in BaseCodingAgent::all() {
            let name = agent.to_string();
            sqlx::query("UPDATE sessions SET executor=?")
                .bind(&name)
                .execute(&db)
                .await?;
            sqlx::query("UPDATE execution_processes SET executor_action=json_object('typ',json_object('executor_config',json_object('executor',?)))").bind(&name).execute(&db).await?;
            assert!(
                matches!(captain_start(&db,ws,agent,false).await?, CaptainStart::Resume(s) if s.id==id)
            );
            assert!(matches!(
                captain_start(&db, ws, agent, true).await?,
                CaptainStart::Fresh
            ));
            for other in BaseCodingAgent::all()
                .into_iter()
                .filter(|other| *other != agent)
            {
                assert!(matches!(
                    captain_start(&db, ws, other, false).await?,
                    CaptainStart::Fresh
                ));
            }
            sqlx::query("UPDATE execution_processes SET executor_action=NULL")
                .execute(&db)
                .await?;
            assert!(matches!(
                captain_start(&db, ws, agent, false).await?,
                CaptainStart::Fallback
            ));
        }
        Ok(())
    }

    #[test]
    fn keeps_loop_prefix_first() {
        assert_eq!(
            scope_prompt("/loop 5m Run one tick.", Some("SCOPE")),
            "/loop 5m SCOPE\n\nRun one tick."
        );
    }

    #[test]
    fn plain_prompt_and_no_scope() {
        assert_eq!(scope_prompt("Do it", Some("SCOPE")), "SCOPE\n\nDo it");
        assert_eq!(scope_prompt("/loop 5m Do it", None), "/loop 5m Do it");
    }
}

#[cfg(test)]
mod card_repo_tests {
    use serde_json::json;
    use uuid::Uuid;

    use super::{WorkspaceRepoInput, card_repos, resolve_card_repos};

    fn input(repo_id: Uuid, branch: &str) -> WorkspaceRepoInput {
        WorkspaceRepoInput {
            repo_id,
            target_branch: branch.into(),
        }
    }

    fn picked(result: Vec<WorkspaceRepoInput>) -> Vec<(Uuid, String)> {
        result
            .into_iter()
            .map(|r| (r.repo_id, r.target_branch))
            .collect()
    }

    #[test]
    fn selection_rules() {
        let [a, b, gone] = [Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4()];
        let linked = [a, b];
        let run = |caller, card| resolve_card_repos(caller, card, &linked, Some(a));

        // explicit caller repos win; never widened to the project
        let got = run(vec![input(b, "dev")], None).unwrap();
        assert_eq!(picked(got), vec![(b, "dev".into())]);
        // card choice with its own branch
        let got = run(vec![], Some(vec![input(b, "release")])).unwrap();
        assert_eq!(picked(got), vec![(b, "release".into())]);
        // blank caller branch takes the card's; an explicit one wins
        let card = Some(vec![input(b, "release")]);
        let got = run(vec![input(b, " "), input(a, "")], card.clone()).unwrap();
        assert_eq!(picked(got), vec![(b, "release".into()), (a, String::new())]);
        let got = run(vec![input(b, "hotfix")], card).unwrap();
        assert_eq!(picked(got), vec![(b, "hotfix".into())]);
        // legacy card: primary only
        assert_eq!(picked(run(vec![], None).unwrap()), vec![(a, String::new())]);
        // cleared choice blocks even explicit starts
        assert!(run(vec![], Some(vec![])).is_err());
        assert!(run(vec![input(a, "main")], Some(vec![])).is_err());
        // removed repo blocks
        assert!(run(vec![], Some(vec![input(gone, "")])).is_err());
        assert!(run(vec![input(a, "main")], Some(vec![input(gone, "")])).is_err());

        assert!(card_repos(&json!({})).unwrap().is_none());
        assert!(
            card_repos(&json!({"repos": []}))
                .unwrap()
                .unwrap()
                .is_empty()
        );
        assert!(card_repos(&json!({"repos": "x"})).is_err());
    }
}

#[cfg(test)]
mod captain_executor_tests {
    use std::collections::HashMap;

    use super::{
        CaptainExecutorStatus, PARENT_BRANCH_CONTEXT_MARKER, apply_card_directive_variant_fallback,
        apply_plan_first_to_kickoff, apply_plan_first_to_kickoff_with_profiles,
        apply_sub_issue_base_resolution, build_captain_executors,
        normalize_kickoff_executor_and_prompt, orchestrator_executor_config,
        prepend_parent_branch_context, resolve_captain_executor,
    };
    use crate::error::ApiError;
    use db::models::requests::{SpawnOrchestratorRequest, SubIssueBaseMode, WorkspaceRepoInput};
    use executors::profile::{ExecutorConfig, ExecutorConfigs, ExecutorProfileId};
    use executors::{executors::BaseCodingAgent, model_selector::PermissionPolicy};
    use uuid::Uuid;

    #[test]
    fn resolve_captain_executor_accepts_supported_and_defaults_to_claude_headed() {
        assert_eq!(
            resolve_captain_executor(None).unwrap(),
            BaseCodingAgent::ClaudeCodeHeaded
        );
        for agent in [
            BaseCodingAgent::ClaudeCode,
            BaseCodingAgent::ClaudeCodeHeaded,
            BaseCodingAgent::Codex,
            BaseCodingAgent::Opencode,
            BaseCodingAgent::OpencodeHeaded,
            BaseCodingAgent::Gemini,
            BaseCodingAgent::QwenCode,
            BaseCodingAgent::Copilot,
            BaseCodingAgent::Droid,
            BaseCodingAgent::Antigravity,
        ] {
            assert_eq!(
                resolve_captain_executor(Some(agent)).unwrap(),
                agent,
                "{agent} should be allowed as captain"
            );
        }
    }

    #[test]
    fn resolve_captain_executor_rejects_unsupported_executors() {
        for agent in [BaseCodingAgent::Amp, BaseCodingAgent::CursorAgent] {
            let err = resolve_captain_executor(Some(agent)).unwrap_err();
            assert!(
                matches!(err, ApiError::BadRequest(_)),
                "expected BadRequest for {agent}, got {err:?}"
            );
        }
    }

    #[test]
    fn spawn_orchestrator_request_rejects_unknown_executor_string() {
        let parsed: Result<SpawnOrchestratorRequest, _> =
            serde_json::from_str(r#"{"prompt":"tick","executor":"NOT_A_REAL_EXECUTOR"}"#);
        assert!(parsed.is_err());

        let valid: SpawnOrchestratorRequest =
            serde_json::from_str(r#"{"prompt":"tick","executor":"GEMINI"}"#).unwrap();
        assert_eq!(valid.executor, Some(BaseCodingAgent::Gemini));
    }

    #[test]
    fn captain_profile_is_scoped_to_the_selected_executor() {
        let saved =
            ExecutorProfileId::with_variant(BaseCodingAgent::Codex, "REMOVED_PROFILE".into());
        assert!(super::captain_config(None, None, Some(saved.clone())).is_err());
        let base =
            super::captain_config(None, Some("DEFAULT".into()), Some(saved.clone())).unwrap();
        assert_eq!(base.executor, BaseCodingAgent::Codex);
        assert_eq!(base.variant.as_deref(), Some("DEFAULT"));
        assert!(
            super::captain_config(
                Some(BaseCodingAgent::Antigravity),
                Some("UNCONFIGURED_TEST".into()),
                None
            )
            .is_err()
        );
        let other =
            super::captain_config(Some(BaseCodingAgent::ClaudeCode), None, Some(saved)).unwrap();
        assert_eq!(other.variant, None);
        assert!(other.agent_id.is_some());
    }

    #[test]
    fn orchestrator_executor_config_only_sets_claude_agent_id_for_claude() {
        let claude = orchestrator_executor_config(BaseCodingAgent::ClaudeCode);
        assert_eq!(
            claude.agent_id.as_deref(),
            Some(services::services::captain::AGENT_ID)
        );
        assert_eq!(claude.permission_policy, None);

        let claude_headed = orchestrator_executor_config(BaseCodingAgent::ClaudeCodeHeaded);
        assert_eq!(
            claude_headed.agent_id.as_deref(),
            Some(services::services::captain::AGENT_ID)
        );
        assert_eq!(claude_headed.permission_policy, None);

        for agent in [
            BaseCodingAgent::Codex,
            BaseCodingAgent::Opencode,
            BaseCodingAgent::Gemini,
            BaseCodingAgent::QwenCode,
            BaseCodingAgent::Copilot,
            BaseCodingAgent::Droid,
        ] {
            let cfg = orchestrator_executor_config(agent);
            assert_eq!(
                cfg.agent_id, None,
                "{agent} must not receive Claude agent_id"
            );
            assert_eq!(cfg.permission_policy, None);
        }
    }

    #[test]
    fn build_captain_executors_returns_all_agents_with_capabilities_and_status() {
        let list = build_captain_executors(false);
        assert_eq!(list.len(), BaseCodingAgent::all().len());

        for item in &list {
            if !item.capabilities.supports_captain {
                assert_eq!(item.status, CaptainExecutorStatus::Unsupported);
                assert!(item.capabilities.unavailable_reason.is_some());
                assert!(!item.capabilities.wakes_on_board_change);
            } else if item.installed {
                assert_eq!(item.status, CaptainExecutorStatus::Installed);
                assert!(item.capabilities.unavailable_reason.is_none());
            } else {
                assert_eq!(item.status, CaptainExecutorStatus::NotInstalled);
                assert!(item.capabilities.unavailable_reason.is_none());
            }
        }

        let amp = list
            .iter()
            .find(|e| e.executor == BaseCodingAgent::Amp)
            .unwrap();
        assert_eq!(amp.status, CaptainExecutorStatus::Unsupported);

        let antigravity = list
            .iter()
            .find(|e| e.executor == BaseCodingAgent::Antigravity)
            .unwrap();
        assert_ne!(antigravity.status, CaptainExecutorStatus::Unsupported);
        assert!(antigravity.capabilities.runs_in_background);
        assert!(antigravity.capabilities.wakes_on_board_change);

        let gemini = list
            .iter()
            .find(|e| e.executor == BaseCodingAgent::Gemini)
            .unwrap();
        assert!(gemini.capabilities.supports_captain);
        assert!(gemini.capabilities.runs_in_background);
        assert!(gemini.capabilities.wakes_on_board_change);
    }

    #[test]
    fn apply_plan_first_to_kickoff_respects_executor_and_status() {
        let mut profiles = ExecutorConfigs::from_defaults();
        // Exercise legacy installations without generated plan presets.
        for profile in profiles.executors.values_mut() {
            profile.configurations.remove("PLAN");
        }
        let agy_default = profiles
            .get_coding_agent(&ExecutorProfileId::new(BaseCodingAgent::Antigravity))
            .expect("ANTIGRAVITY default profile exists");
        profiles
            .executors
            .get_mut(&BaseCodingAgent::Antigravity)
            .expect("ANTIGRAVITY default profile exists")
            .set_variant("PLAN".to_string(), agy_default)
            .unwrap();
        let claude_default = profiles
            .get_coding_agent(&ExecutorProfileId::new(BaseCodingAgent::ClaudeCode))
            .expect("CLAUDE_CODE default profile exists");
        profiles
            .executors
            .get_mut(&BaseCodingAgent::ClaudeCode)
            .expect("CLAUDE_CODE default profile exists")
            .set_variant("FAST".to_string(), claude_default)
            .unwrap();

        let pending_meta = serde_json::json!({
            "plan_workflow": { "enabled": true, "status": "planning" }
        });

        let mut claude_cfg = ExecutorConfig {
            executor: BaseCodingAgent::ClaudeCode,
            variant: None,
            crew_phase: None,
            model_id: None,
            agent_id: None,
            reasoning_id: None,
            permission_policy: Some(PermissionPolicy::Auto),
        };
        apply_plan_first_to_kickoff_with_profiles(&mut claude_cfg, &pending_meta, &profiles);
        assert_eq!(claude_cfg.permission_policy, Some(PermissionPolicy::Plan));

        let mut agy_cfg = ExecutorConfig {
            executor: BaseCodingAgent::Antigravity,
            variant: None,
            crew_phase: None,
            model_id: None,
            agent_id: None,
            reasoning_id: None,
            permission_policy: Some(PermissionPolicy::Auto),
        };
        apply_plan_first_to_kickoff_with_profiles(&mut agy_cfg, &pending_meta, &profiles);
        assert_eq!(agy_cfg.variant, None);
        assert_eq!(agy_cfg.permission_policy, Some(PermissionPolicy::Plan));

        let mut explicit_model_cfg = ExecutorConfig {
            executor: BaseCodingAgent::Antigravity,
            variant: None,
            crew_phase: None,
            model_id: Some("custom-model".to_string()),
            agent_id: None,
            reasoning_id: None,
            permission_policy: Some(PermissionPolicy::Auto),
        };
        apply_plan_first_to_kickoff_with_profiles(
            &mut explicit_model_cfg,
            &pending_meta,
            &profiles,
        );
        assert_eq!(explicit_model_cfg.variant, None);

        let approved_meta = serde_json::json!({
            "plan_workflow": { "enabled": true, "status": "approved" }
        });
        let mut approved_cfg = ExecutorConfig {
            executor: BaseCodingAgent::ClaudeCode,
            variant: None,
            crew_phase: None,
            model_id: None,
            agent_id: None,
            reasoning_id: None,
            permission_policy: Some(PermissionPolicy::Auto),
        };
        apply_plan_first_to_kickoff(&mut approved_cfg, &approved_meta);
        assert_eq!(approved_cfg.permission_policy, Some(PermissionPolicy::Auto));
        assert_eq!(approved_cfg.variant, None);

        let mut directive_agy = ExecutorConfig::new(BaseCodingAgent::Antigravity);
        apply_card_directive_variant_fallback(
            &mut directive_agy,
            "Execution agent: ANTIGRAVITY PLAN\nTier: standard",
            &profiles,
        );
        assert_eq!(directive_agy.variant, None);
        assert_eq!(
            directive_agy.permission_policy,
            Some(PermissionPolicy::Plan)
        );

        let mut tier_agy = ExecutorConfig::new(BaseCodingAgent::Antigravity);
        apply_card_directive_variant_fallback(
            &mut tier_agy,
            "Execution agent: ANTIGRAVITY\nTier: design-plan",
            &profiles,
        );
        assert_eq!(tier_agy.variant, None);
        assert_eq!(tier_agy.permission_policy, Some(PermissionPolicy::Plan));

        let mut fast_claude = ExecutorConfig::new(BaseCodingAgent::ClaudeCode);
        apply_card_directive_variant_fallback(&mut fast_claude, "Tier: fast", &profiles);
        assert_eq!(fast_claude.variant.as_deref(), Some("FAST"));

        let mut missing_variant_codex = ExecutorConfig::new(BaseCodingAgent::Codex);
        apply_card_directive_variant_fallback(&mut missing_variant_codex, "Tier: fast", &profiles);
        assert_eq!(missing_variant_codex.variant, None);

        // Unconfigured CLAUDE_CODE:PLAN variant falls back to DEFAULT + PermissionPolicy::Plan
        let mut claude_plan_with_pending = ExecutorConfig {
            executor: BaseCodingAgent::ClaudeCode,
            variant: Some("PLAN".to_string()),
            crew_phase: None,
            model_id: None,
            agent_id: None,
            reasoning_id: None,
            permission_policy: Some(PermissionPolicy::Auto),
        };
        let prompt1 = "Design regime plugin".to_string();
        normalize_kickoff_executor_and_prompt(
            &mut claude_plan_with_pending,
            &prompt1,
            Some("Execution agent: CLAUDE_CODE PLAN\nTier: design-plan"),
            Some(&pending_meta),
            &profiles,
        );
        assert_eq!(claude_plan_with_pending.variant, None);
        assert_eq!(
            claude_plan_with_pending.permission_policy,
            Some(PermissionPolicy::Plan)
        );

        let mut claude_plan_without_meta = ExecutorConfig {
            executor: BaseCodingAgent::ClaudeCode,
            variant: Some("PLAN".to_string()),
            crew_phase: None,
            model_id: None,
            agent_id: None,
            reasoning_id: None,
            permission_policy: None,
        };
        let prompt2 = "Design regime plugin".to_string();
        normalize_kickoff_executor_and_prompt(
            &mut claude_plan_without_meta,
            &prompt2,
            None,
            None,
            &profiles,
        );
        assert_eq!(claude_plan_without_meta.variant, None);
        assert_eq!(
            claude_plan_without_meta.permission_policy,
            Some(PermissionPolicy::Plan)
        );

        // Card directive "Execution agent: CLAUDE_CODE PLAN\nTier: design-plan" with variant: None
        let mut claude_directive = ExecutorConfig {
            executor: BaseCodingAgent::ClaudeCode,
            variant: None,
            crew_phase: None,
            model_id: None,
            agent_id: None,
            reasoning_id: None,
            permission_policy: Some(PermissionPolicy::Auto),
        };
        let prompt3 = "Goal: plan".to_string();
        normalize_kickoff_executor_and_prompt(
            &mut claude_directive,
            &prompt3,
            Some("Execution agent: CLAUDE_CODE PLAN\nTier: design-plan"),
            None,
            &profiles,
        );
        assert_eq!(claude_directive.variant, None);
        assert_eq!(
            claude_directive.permission_policy,
            Some(PermissionPolicy::Plan)
        );

        // Once plan_workflow.status == "approved", do not force Plan mode back on
        let mut claude_approved = ExecutorConfig {
            executor: BaseCodingAgent::ClaudeCode,
            variant: None,
            crew_phase: None,
            model_id: None,
            agent_id: None,
            reasoning_id: None,
            permission_policy: Some(PermissionPolicy::Auto),
        };
        let prompt4 = "Implement approved plan".to_string();
        normalize_kickoff_executor_and_prompt(
            &mut claude_approved,
            &prompt4,
            Some("Execution agent: CLAUDE_CODE PLAN\nTier: design-plan"),
            Some(&approved_meta),
            &profiles,
        );
        assert_eq!(claude_approved.variant, None);
        assert_eq!(
            claude_approved.permission_policy,
            Some(PermissionPolicy::Auto)
        );

        // Configured variant (ANTIGRAVITY:PLAN) is preserved
        let mut agy_explicit_plan = ExecutorConfig::new(BaseCodingAgent::Antigravity);
        agy_explicit_plan.variant = Some("PLAN".to_string());
        let prompt5 = "Design UI".to_string();
        normalize_kickoff_executor_and_prompt(
            &mut agy_explicit_plan,
            &prompt5,
            None,
            None,
            &profiles,
        );
        assert_eq!(agy_explicit_plan.variant.as_deref(), Some("PLAN"));

        // Unconfigured non-plan variant (CODEX:FAST) clears variant without enabling Plan mode
        let mut codex_fast = ExecutorConfig {
            executor: BaseCodingAgent::Codex,
            variant: Some("FAST".to_string()),
            crew_phase: None,
            model_id: None,
            agent_id: None,
            reasoning_id: None,
            permission_policy: Some(PermissionPolicy::Auto),
        };
        let prompt6 = "Quick fix".to_string();
        normalize_kickoff_executor_and_prompt(&mut codex_fast, &prompt6, None, None, &profiles);
        assert_eq!(codex_fast.variant, None);
        assert_eq!(codex_fast.permission_policy, Some(PermissionPolicy::Auto));
    }

    #[test]
    fn card_selection_survives_sub_issue_bases_and_split() {
        use super::{super::lineage::ParentRepoTipResolution, is_source_only, resolve_card_repos};

        let (web, api) = (Uuid::new_v4(), Uuid::new_v4());
        let pick = |repo_id, branch: &str| WorkspaceRepoInput {
            repo_id,
            target_branch: branch.into(),
        };
        // Parent card only ran `web`; the child card also picks `api`.
        let tips = HashMap::from([(
            web,
            ParentRepoTipResolution::Unique {
                workspace_id: Uuid::new_v4(),
                branch: "vk/parent".into(),
            },
        )]);
        let defaults = HashMap::from([(web, Some("main".into())), (api, Some("main".into()))]);
        let run = |mode, branches: [&str; 2]| {
            let card = vec![pick(web, branches[0]), pick(api, branches[1])];
            let mut repos = resolve_card_repos(vec![], Some(card), &[web, api], Some(web)).unwrap();
            apply_sub_issue_base_resolution(
                &mut repos,
                mode,
                "A-1",
                &tips,
                &defaults,
                &HashMap::new(),
            )
            .map(|_| {
                repos
                    .into_iter()
                    .map(|r| (r.repo_id, r.target_branch))
                    .collect::<Vec<_>>()
            })
        };
        let want = |w: &str, a: &str| vec![(web, w.to_string()), (api, a.to_string())];

        assert_eq!(
            run(SubIssueBaseMode::Auto, ["main", "main"]).unwrap(),
            want("vk/parent", "main")
        );
        assert_eq!(
            run(SubIssueBaseMode::Auto, ["release", "dev"]).unwrap(),
            want("release", "dev")
        );
        assert_eq!(
            run(SubIssueBaseMode::Root, ["main", "dev"]).unwrap(),
            want("main", "dev")
        );
        // `parent` demands a parent branch for every repo, as before this card.
        assert!(run(SubIssueBaseMode::Parent, ["main", "main"]).is_err());

        let split = |card| resolve_card_repos(vec![], card, &[web, api], Some(api)).unwrap();
        assert!(is_source_only(&split(None), api));
        assert!(!is_source_only(&split(Some(vec![pick(web, "")])), api));
        assert!(!is_source_only(
            &split(Some(vec![pick(api, ""), pick(web, "")])),
            api
        ));
    }

    #[test]
    fn sub_issue_base_resolution_supports_auto_parent_and_root() {
        let repo_id = Uuid::new_v4();
        let mut tips = HashMap::new();
        tips.insert(
            repo_id,
            super::super::lineage::ParentRepoTipResolution::Unique {
                workspace_id: Uuid::new_v4(),
                branch: "vk/parent-128".to_string(),
            },
        );
        let mut repo_defaults = HashMap::new();
        repo_defaults.insert(repo_id, Some("main".to_string()));
        let scratch_defaults = HashMap::new();

        // Auto rewrites default 'main' to parent branch
        let mut repos_auto = vec![WorkspaceRepoInput {
            repo_id,
            target_branch: "main".to_string(),
        }];
        let matched = apply_sub_issue_base_resolution(
            &mut repos_auto,
            SubIssueBaseMode::Auto,
            "BOTT-128",
            &tips,
            &repo_defaults,
            &scratch_defaults,
        )
        .unwrap();
        assert_eq!(repos_auto[0].target_branch, "vk/parent-128");
        assert_eq!(matched.as_deref(), Some("vk/parent-128"));

        // Root preserves 'main'
        let mut repos_root = vec![WorkspaceRepoInput {
            repo_id,
            target_branch: "main".to_string(),
        }];
        let matched_root = apply_sub_issue_base_resolution(
            &mut repos_root,
            SubIssueBaseMode::Root,
            "BOTT-128",
            &tips,
            &repo_defaults,
            &scratch_defaults,
        )
        .unwrap();
        assert_eq!(repos_root[0].target_branch, "main");
        assert_eq!(matched_root, None);

        // Parent errors when parent has no active workspace tip
        let empty_tips = HashMap::new();
        let mut repos_parent = vec![WorkspaceRepoInput {
            repo_id,
            target_branch: "main".to_string(),
        }];
        assert!(
            apply_sub_issue_base_resolution(
                &mut repos_parent,
                SubIssueBaseMode::Parent,
                "BOTT-128",
                &empty_tips,
                &repo_defaults,
                &scratch_defaults,
            )
            .is_err()
        );

        tips.insert(
            repo_id,
            super::super::lineage::ParentRepoTipResolution::Ambiguous(vec![
                "vk/a".into(),
                "vk/b".into(),
            ]),
        );
        assert!(
            apply_sub_issue_base_resolution(
                &mut repos_root,
                SubIssueBaseMode::Auto,
                "A-1",
                &tips,
                &repo_defaults,
                &scratch_defaults
            )
            .is_err()
        );
        let mut prompt = "Fix Gate 2".to_string();
        prepend_parent_branch_context(&mut prompt, "BOTT-128", "vk/parent-128");
        assert!(prompt.contains(PARENT_BRANCH_CONTEXT_MARKER));
        assert!(prompt.contains("BOTT-128"));
        assert!(prompt.contains("vk/parent-128"));
        // Idempotent
        let once = prompt.clone();
        prepend_parent_branch_context(&mut prompt, "BOTT-128", "vk/parent-128");
        assert_eq!(prompt, once);
    }
}
