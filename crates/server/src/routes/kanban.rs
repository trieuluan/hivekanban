//! Local kanban API for the MCP server (envelope-wrapped).
//!
//! Re-homes the project/issue/tag/relationship endpoints `hivekanban-mcp`
//! calls onto the local SQLite database. Unlike the frontend's `/v1/*` fallback
//! transport (which returns bare `{ "<table>": [...] }` / `{ data, txid }` shapes),
//! these handlers return the standard `ApiResponse` envelope the MCP client
//! expects, so the MCP tools only need their URLs repointed.
//!
//! Mutation endpoints wrap their payload in `ApiResponse<MutationResponse<T>>`
//! (the double-wrap the MCP client deserializes); reads return
//! `ApiResponse<List…Response>`; deletes return `ApiResponse<()>`.

use std::{
    collections::HashSet,
    sync::atomic::{AtomicI64, Ordering},
};

use api_types::{
    CreateIssueRelationshipRequest, CreateIssueRequest, CreateIssueTagRequest,
    GlobalOrchestratorPromptResponse, Issue as ApiIssue, IssuePriority,
    IssueRelationship as ApiIssueRelationship, IssueRelationshipType, IssueSortField,
    IssueTag as ApiIssueTag, ListIssueRelationshipsQuery, ListIssueRelationshipsResponse,
    ListIssueTagsResponse, ListIssuesResponse, ListProjectStatusesResponse, ListProjectsResponse,
    ListPullRequestsResponse, ListTagsResponse, MutationResponse, OrchestratorPromptResponse,
    OrchestratorPromptSource, Project as ApiProject, ProjectStatus as ApiProjectStatus,
    PullRequest as ApiPullRequest, PullRequestStatus, ResolvedOrchestratorPromptResponse,
    SearchIssuesRequest, SortDirection, Tag as ApiTag, UpdateIssueRequest,
    UpdateOrchestratorPromptRequest,
};
use axum::{
    Router,
    extract::{Json, Path, Query, State},
    response::Json as ResponseJson,
    routing::{delete, get, post},
};
use db::models::{
    execution_process::ExecutionProcess,
    file::{CommentAttachment, IssueAttachment},
    issue::Issue as DbIssue,
    issue_relationship::IssueRelationship as DbIssueRelationship,
    issue_workspace::IssueWorkspace,
    kanban_tag::{IssueTag as DbIssueTag, KanbanTag},
    merge::MergeStatus,
    project::Project as DbProject,
    project_status::ProjectStatus as DbProjectStatus,
    pull_request::PullRequest as DbPullRequest,
    session::Session,
    workspace::{Workspace, WorkspaceKind},
};
use deployment::Deployment;
use executors::{executors::BaseCodingAgent, profile::ExecutorConfig};
use serde::{Deserialize, Serialize};
use services::services::container::ContainerService;
use std::str::FromStr;
use utils::response::ApiResponse;
use uuid::Uuid;

use super::local_kanban::{
    DeleteIssueQuery, create_issue_record_from, delete_issue_workspaces,
    merge_and_update_issue_from,
};
use crate::{
    DeploymentImpl,
    error::ApiError,
    routes::sessions::{FollowUpResponse, run_follow_up},
};

/// Process-local monotonic txid for the `MutationResponse` envelope. The MCP
/// client ignores the value but the field must be present to deserialize.
static TXID: AtomicI64 = AtomicI64::new(1);
fn next_txid() -> i64 {
    TXID.fetch_add(1, Ordering::Relaxed)
}

fn ok<T: Serialize>(data: T) -> ResponseJson<ApiResponse<T>> {
    ResponseJson(ApiResponse::success(data))
}

fn mutated<T: Serialize>(data: T) -> ResponseJson<ApiResponse<MutationResponse<T>>> {
    ResponseJson(ApiResponse::success(MutationResponse {
        data,
        txid: next_txid(),
    }))
}

// --- query extractors -------------------------------------------------------

#[derive(Debug, Deserialize)]
struct ProjectScope {
    project_id: Uuid,
}

#[derive(Debug, Deserialize)]
struct IssueScope {
    issue_id: Uuid,
}

#[derive(Debug, Deserialize)]
struct WorkspaceScope {
    workspace_id: Uuid,
}

#[derive(Debug, Serialize)]
struct WorkspaceIssueLink {
    project_id: Option<Uuid>,
    issue_id: Option<Uuid>,
}

/// One row of the bulk `GET /api/workspace-issue-links` response: a workspace and
/// the issue (card) it is linked to. List-shaped consumers (the MCP's
/// `list_workspaces`, VIBE-23) join these onto workspace rows in one call instead
/// of one `GET /api/workspace-issue-link` round-trip per workspace.
#[derive(Debug, Serialize)]
struct WorkspaceIssueLinkRow {
    workspace_id: Uuid,
    issue_id: Uuid,
}

// --- conversions: DB row types -> api_types wire types ----------------------

fn priority_str(p: &IssuePriority) -> &'static str {
    match p {
        IssuePriority::Urgent => "urgent",
        IssuePriority::High => "high",
        IssuePriority::Medium => "medium",
        IssuePriority::Low => "low",
    }
}

fn priority_from_str(p: Option<&str>) -> Option<IssuePriority> {
    match p {
        Some("urgent") => Some(IssuePriority::Urgent),
        Some("high") => Some(IssuePriority::High),
        Some("medium") => Some(IssuePriority::Medium),
        Some("low") => Some(IssuePriority::Low),
        _ => None,
    }
}

/// Sort rank for priorities (urgent first); `None` sorts last.
fn priority_rank(p: Option<&str>) -> u8 {
    match p {
        Some("urgent") => 0,
        Some("high") => 1,
        Some("medium") => 2,
        Some("low") => 3,
        _ => 4,
    }
}

fn to_api_project(p: DbProject) -> ApiProject {
    ApiProject {
        id: p.id,
        name: p.name,
        color: p.color,
        sort_order: p.sort_order as i32,
        parent_id: p.parent_id,
        // ADR-016: mirror local_kanban::to_api_project — the prompt body
        // never ships on the list shape; the dedicated endpoints return
        // the raw and resolved values.
        has_orchestrator_prompt: !p.orchestrator_prompt.trim().is_empty(),
        created_at: p.created_at,
        updated_at: p.updated_at,
    }
}

pub(super) fn to_api_status(s: DbProjectStatus) -> ApiProjectStatus {
    ApiProjectStatus {
        id: s.id,
        project_id: s.project_id,
        name: s.name,
        color: s.color,
        sort_order: s.sort_order as i32,
        hidden: s.hidden,
        is_terminal: s.is_terminal,
        created_at: s.created_at,
    }
}

pub(super) fn to_api_issue(i: DbIssue) -> ApiIssue {
    ApiIssue {
        id: i.id,
        project_id: i.project_id,
        issue_number: i.issue_number as i32,
        simple_id: i.simple_id,
        status_id: i.status_id,
        title: i.title,
        description: i.description,
        priority: priority_from_str(i.priority.as_deref()),
        start_date: i.start_date,
        target_date: i.target_date,
        completed_at: i.completed_at,
        sort_order: i.sort_order,
        parent_issue_id: i.parent_issue_id,
        parent_issue_sort_order: i.parent_issue_sort_order,
        extension_metadata: i.extension_metadata,
        approval_owner: i.approval_owner,
        approval_at: i.approval_at,
        approval_revision: i.approval_revision,
        approval_scope: i.approval_scope,
        created_at: i.created_at,
        updated_at: i.updated_at,
    }
}

fn to_api_tag(t: KanbanTag) -> ApiTag {
    ApiTag {
        id: t.id,
        project_id: t.project_id,
        name: t.name,
        color: t.color,
    }
}

fn to_api_issue_tag(t: DbIssueTag) -> ApiIssueTag {
    ApiIssueTag {
        id: t.id,
        issue_id: t.issue_id,
        tag_id: t.tag_id,
    }
}

fn rel_type_from_str(s: &str) -> IssueRelationshipType {
    match s {
        "blocking" => IssueRelationshipType::Blocking,
        "has_duplicate" => IssueRelationshipType::HasDuplicate,
        _ => IssueRelationshipType::Related,
    }
}

fn rel_type_to_str(t: IssueRelationshipType) -> &'static str {
    match t {
        IssueRelationshipType::Blocking => "blocking",
        IssueRelationshipType::Related => "related",
        IssueRelationshipType::HasDuplicate => "has_duplicate",
    }
}

fn to_api_relationship(r: DbIssueRelationship) -> ApiIssueRelationship {
    ApiIssueRelationship {
        id: r.id,
        issue_id: r.issue_id,
        related_issue_id: r.related_issue_id,
        relationship_type: rel_type_from_str(&r.relationship_type),
        created_at: r.created_at,
    }
}

fn pr_status_to_api(s: MergeStatus) -> PullRequestStatus {
    match s {
        MergeStatus::Merged => PullRequestStatus::Merged,
        MergeStatus::Closed => PullRequestStatus::Closed,
        // Open and Unknown both surface as "open" on the wire.
        MergeStatus::Open | MergeStatus::Unknown => PullRequestStatus::Open,
    }
}

#[allow(deprecated)] // `issue_id` is deprecated on the wire type but still required.
fn to_api_pr(pr: DbPullRequest, project_id: Uuid, issue_id: Uuid) -> ApiPullRequest {
    ApiPullRequest {
        id: Uuid::parse_str(&pr.id).unwrap_or_else(|_| Uuid::nil()),
        url: pr.pr_url,
        number: pr.pr_number as i32,
        status: pr_status_to_api(pr.pr_status),
        merged_at: pr.merged_at,
        merge_commit_sha: pr.merge_commit_sha,
        target_branch_name: pr.target_branch_name,
        project_id,
        issue_id,
        workspace_id: pr.workspace_id,
        created_at: pr.created_at,
        updated_at: pr.updated_at,
    }
}

// --- projects / statuses ----------------------------------------------------

async fn list_projects(
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<ListProjectsResponse>>, ApiError> {
    let projects = DbProject::find_all(&deployment.db().pool)
        .await?
        .into_iter()
        .map(to_api_project)
        .collect();
    Ok(ok(ListProjectsResponse { projects }))
}

async fn list_project_statuses(
    State(deployment): State<DeploymentImpl>,
    Query(q): Query<ProjectScope>,
) -> Result<ResponseJson<ApiResponse<ListProjectStatusesResponse>>, ApiError> {
    let project_statuses = DbProjectStatus::list_by_project(&deployment.db().pool, q.project_id)
        .await?
        .into_iter()
        .map(to_api_status)
        .collect();
    Ok(ok(ListProjectStatusesResponse { project_statuses }))
}

async fn list_project_tags(
    State(deployment): State<DeploymentImpl>,
    Query(q): Query<ProjectScope>,
) -> Result<ResponseJson<ApiResponse<ListTagsResponse>>, ApiError> {
    let tags = KanbanTag::list_by_project(&deployment.db().pool, q.project_id)
        .await?
        .into_iter()
        .map(to_api_tag)
        .collect();
    Ok(ok(ListTagsResponse { tags }))
}

// --- issues -----------------------------------------------------------------

async fn list_issues(
    State(deployment): State<DeploymentImpl>,
    Query(q): Query<ProjectScope>,
) -> Result<ResponseJson<ApiResponse<ListIssuesResponse>>, ApiError> {
    let issues: Vec<ApiIssue> = DbIssue::list_by_project(&deployment.db().pool, q.project_id)
        .await?
        .into_iter()
        .map(to_api_issue)
        .collect();
    let total_count = issues.len();
    Ok(ok(ListIssuesResponse {
        issues,
        total_count,
        limit: total_count,
        offset: 0,
    }))
}

async fn search_issues(
    State(deployment): State<DeploymentImpl>,
    Json(req): Json<SearchIssuesRequest>,
) -> Result<ResponseJson<ApiResponse<ListIssuesResponse>>, ApiError> {
    let pool = &deployment.db().pool;
    let mut issues = DbIssue::list_by_project(pool, req.project_id).await?;

    if let Some(status_id) = req.status_id {
        issues.retain(|i| i.status_id == status_id);
    }
    if let Some(ref status_ids) = req.status_ids {
        let set: HashSet<Uuid> = status_ids.iter().copied().collect();
        issues.retain(|i| set.contains(&i.status_id));
    }
    if let Some(priority) = req.priority {
        let p = priority_str(&priority);
        issues.retain(|i| i.priority.as_deref() == Some(p));
    }
    if let Some(parent_issue_id) = req.parent_issue_id {
        issues.retain(|i| i.parent_issue_id == Some(parent_issue_id));
    }
    if let Some(ref search) = req.search {
        let needle = search.to_lowercase();
        issues.retain(|i| {
            i.title.to_lowercase().contains(&needle)
                || i.description
                    .as_deref()
                    .map(|d| d.to_lowercase().contains(&needle))
                    .unwrap_or(false)
        });
    }
    if let Some(ref simple_id) = req.simple_id {
        issues.retain(|i| i.simple_id.eq_ignore_ascii_case(simple_id));
    }
    let tag_filter: Option<HashSet<Uuid>> = match (req.tag_id, &req.tag_ids) {
        (Some(t), _) => Some(std::iter::once(t).collect()),
        (None, Some(ts)) => Some(ts.iter().copied().collect()),
        _ => None,
    };
    if let Some(tagset) = tag_filter {
        let tagged: HashSet<Uuid> = DbIssueTag::list_by_project(pool, req.project_id)
            .await?
            .into_iter()
            .filter(|it| tagset.contains(&it.tag_id))
            .map(|it| it.issue_id)
            .collect();
        issues.retain(|i| tagged.contains(&i.id));
    }

    let sort_field = req.sort_field.unwrap_or(IssueSortField::SortOrder);
    let descending = matches!(req.sort_direction, Some(SortDirection::Desc));
    issues.sort_by(|a, b| {
        let ord = match sort_field {
            IssueSortField::SortOrder => a
                .sort_order
                .partial_cmp(&b.sort_order)
                .unwrap_or(std::cmp::Ordering::Equal),
            IssueSortField::Priority => {
                priority_rank(a.priority.as_deref()).cmp(&priority_rank(b.priority.as_deref()))
            }
            IssueSortField::CreatedAt => a.created_at.cmp(&b.created_at),
            IssueSortField::UpdatedAt => a.updated_at.cmp(&b.updated_at),
            IssueSortField::Title => a.title.to_lowercase().cmp(&b.title.to_lowercase()),
        };
        if descending { ord.reverse() } else { ord }
    });

    let total_count = issues.len();
    let offset = req.offset.unwrap_or(0).max(0) as usize;
    let limit = req.limit.unwrap_or(50).max(0) as usize;
    let page: Vec<ApiIssue> = issues
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(to_api_issue)
        .collect();

    Ok(ok(ListIssuesResponse {
        issues: page,
        total_count,
        limit,
        offset,
    }))
}

async fn get_issue(
    headers: axum::http::HeaderMap,
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
) -> Result<ResponseJson<ApiResponse<ApiIssue>>, ApiError> {
    let issue = DbIssue::find_by_id(&deployment.db().pool, id)
        .await?
        .ok_or_else(|| ApiError::BadRequest("issue not found".into()))?;
    let mut issue = to_api_issue(issue);
    add_plan_review_ref(id, &mut issue.extension_metadata);
    if headers.contains_key("x-hivekanban-plan-activity")
        && let Some(fields) = issue
            .extension_metadata
            .get_mut("plan_workflow")
            .and_then(|v| v.as_object_mut())
    {
        let events =
            services::services::plan_first::activity::recent(&deployment.db().pool, id).await?;
        fields.insert("recent_activity".into(), serde_json::json!(events));
    }
    Ok(ok(issue))
}

// Only decorate the GET response. Never accept a persisted display key.
fn add_plan_review_ref(id: Uuid, metadata: &mut serde_json::Value) {
    if let Some(workflow) = metadata.get_mut("plan_workflow")
        && let Some(fields) = workflow.as_object_mut()
    {
        fields.remove("review_ref");
        if let Some(reference) = services::services::plan_first::captain_review_ref(id, workflow) {
            workflow["review_ref"] = reference.into();
        }
    }
}

#[derive(Debug, Deserialize)]
struct DispatchToWorkspaceRequest {
    workspace_id: Uuid,
    /// Optional explicit session to dispatch into. Defaults to the workspace's
    /// latest session. When provided, must belong to `workspace_id`.
    #[serde(default)]
    session_id: Option<Uuid>,
}

/// Run an issue in an existing workspace: sends the issue's title + description
/// to the workspace's (latest, or `session_id`) session as a follow-up prompt
/// (context retained), spawning a coding-agent execution. Returns the same
/// envelope as `POST /api/sessions/{id}/follow-up`.
///
/// This is the single owner of the dispatch guard matrix (archived workspace,
/// orchestrator workspace, concurrent-run, resume-stage prompt) — the MCP
/// `run_issue_in_workspace` tool delegates here so the two paths cannot drift.
async fn dispatch_issue_to_workspace(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
    headers: axum::http::HeaderMap,
    Json(body): Json<DispatchToWorkspaceRequest>,
) -> Result<ResponseJson<ApiResponse<FollowUpResponse>>, ApiError> {
    let pool = &deployment.db().pool;

    let issue = DbIssue::find_by_id(pool, id)
        .await?
        .ok_or_else(|| ApiError::BadRequest("issue not found".into()))?;

    let workspace = Workspace::find_by_id(pool, body.workspace_id)
        .await?
        .ok_or_else(|| ApiError::BadRequest("workspace not found".into()))?;

    // Cannot dispatch into an archived workspace.
    if workspace.archived {
        return Err(ApiError::BadRequest(format!(
            "cannot dispatch to archived workspace '{}'",
            workspace.name.as_deref().unwrap_or("")
        )));
    }

    // The orchestrator is a special workspace (headed /loop session); dispatching
    // a card into it would corrupt its orchestration loop.
    if workspace.kind == Some(WorkspaceKind::Orchestrator) {
        return Err(ApiError::BadRequest(
            "cannot dispatch a card to the orchestrator workspace".to_string(),
        ));
    }

    let current_link = ensure_dispatch_workspace_is_linked(pool, id, workspace.id).await?;

    // Resolve the target session: an explicit one (must belong to this
    // workspace) or the workspace's latest. The MCP tool and the UI both
    // delegate here, so session ownership is validated in one place.
    let session = match body.session_id {
        Some(session_id) => {
            let session = Session::find_by_id(pool, session_id)
                .await?
                .ok_or_else(|| ApiError::BadRequest("session not found".into()))?;
            if session.workspace_id != workspace.id {
                return Err(ApiError::BadRequest(format!(
                    "session {session_id} does not belong to workspace {}",
                    workspace.id
                )));
            }
            session
        }
        None => Session::find_latest_by_workspace_id(pool, workspace.id)
            .await?
            .ok_or_else(|| ApiError::BadRequest("workspace has no sessions".into()))?,
    };

    super::sessions::guard_automatic_retry(pool, &session, &headers).await?;
    // Reject concurrent dispatch: a second agent process on the same session
    // would corrupt the conversation. (The DB unique partial index is the hard
    // guarantee against the check-then-act race; this preflight just gives a
    // clean 409 before we mutate anything.)
    if ExecutionProcess::has_running_coding_agent_for_session(pool, session.id).await? {
        return Err(ApiError::Conflict(
            "workspace session is currently executing; wait for it to finish before dispatching another card"
                .to_string(),
        ));
    }

    // Re-dispatch of the SAME card the workspace is currently on: if it already
    // ran pipeline stages, tell the agent to continue from the next stage rather
    // than restart the whole pipeline. Only applies when this card is the
    // workspace's current linked card (the stage counter is workspace-scoped).
    let resume_stage = if workspace
        .current_pipeline_stage
        .map(|s| s > 0)
        .unwrap_or(false)
    {
        match current_link {
            Some((current_issue_id, _)) if current_issue_id == id => {
                workspace.current_pipeline_stage
            }
            _ => None,
        }
    } else {
        None
    };

    let mut prompt = match &issue.description {
        Some(desc) if !desc.is_empty() => format!("{}\n\n{}", issue.title, desc),
        _ => issue.title.clone(),
    };
    if let Some(stage) = resume_stage {
        prompt = format!(
            "You previously worked on this issue and completed stages 1 through {stage}. \
             The card text below includes the full pipeline for context. \
             Continue from stage {next}.\n\n{prompt}",
            next = stage + 1,
        );
    }

    // Preserve the session's last-used executor profile (variant/preset) instead
    // of dropping back to the base default — a workspace on a custom preset
    // would otherwise lose it on its next card. Falls back to the session's base
    // executor when there's no prior coding-agent run.
    let executor_config =
        match ExecutionProcess::latest_executor_profile_for_session(pool, session.id).await? {
            Some(profile)
                if session
                    .executor
                    .as_ref()
                    .is_none_or(|id| *id == profile.executor.to_string()) =>
            {
                ExecutorConfig::from(profile)
            }
            _ => {
                let executor_str = session.executor.as_deref().ok_or_else(|| {
                    ApiError::BadRequest("session has no executor configured".into())
                })?;
                let executor = BaseCodingAgent::from_str(executor_str)
                    .map_err(|error| ApiError::BadRequest(format!("invalid executor: {error}")))?;
                ExecutorConfig::new(executor)
            }
        };

    // Spawn first: this can still fail with a 409 (the DB unique partial index
    // is the hard gate against a concurrent dispatch between the advisory
    // preflight above and here) or a container-start error. Nothing below
    // mutates until it has succeeded, so a failed dispatch leaves the
    // workspace linked to its ORIGINAL card with its pipeline stage intact.
    let workspace_id = workspace.id;
    let response = run_follow_up(
        &deployment,
        session,
        workspace,
        prompt,
        executor_config,
        None,
        None,
        None,
    )
    .await?;

    // A dispatch runs only the card that is already linked. Linking is a
    // separate, explicitly confirmed operation and must never move as a side
    // effect of starting an execution.
    if resume_stage.is_none() {
        Workspace::set_current_pipeline_stage(pool, workspace_id, None).await?;
    }

    Ok(response)
}

async fn ensure_dispatch_workspace_is_linked(
    pool: &sqlx::SqlitePool,
    issue_id: Uuid,
    workspace_id: Uuid,
) -> Result<Option<(Uuid, Uuid)>, ApiError> {
    let current_link =
        IssueWorkspace::find_issue_and_project_by_workspace(pool, workspace_id).await?;
    let is_linked = current_link
        .as_ref()
        .map(|(current_issue_id, _)| *current_issue_id == issue_id)
        .unwrap_or(false);

    if !is_linked {
        return Err(ApiError::BadRequest(
            "workspace is not linked to this issue; link it before dispatching".to_string(),
        ));
    }

    Ok(current_link)
}

fn mcp_workspace(headers: &axum::http::HeaderMap) -> Option<Uuid> {
    headers
        .get("x-hivekanban-mcp-workspace")?
        .to_str()
        .ok()?
        .parse()
        .ok()
}

async fn create_issue(
    headers: axum::http::HeaderMap,
    State(deployment): State<DeploymentImpl>,
    Json(req): Json<CreateIssueRequest>,
) -> Result<ResponseJson<ApiResponse<MutationResponse<ApiIssue>>>, ApiError> {
    let issue =
        create_issue_record_from(&deployment.db().pool, req, mcp_workspace(&headers)).await?;
    Ok(mutated(to_api_issue(issue)))
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum PlanDecisionAction {
    Approve,
    Replan,
    Disable,
}

#[derive(Deserialize)]
struct PlanDecision {
    #[serde(default)]
    selections: Vec<Vec<usize>>,
    #[serde(default)]
    snapshot: Option<services::services::plan_first::Snapshot>,
    #[serde(default)]
    approve: Option<bool>,
    #[serde(default)]
    action: Option<PlanDecisionAction>,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    clear_queue: Option<bool>,
    #[serde(default)]
    queued_ids: Vec<Uuid>,
    #[serde(default)]
    execution_policy: Option<executors::model_selector::PermissionPolicy>,
    execution_agent: Option<BaseCodingAgent>,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum CaptainPlanDecisionAction {
    RequestRevision,
    Endorse,
}

#[derive(Deserialize)]
struct CaptainPlanDecision {
    workspace: Uuid,
    action: CaptainPlanDecisionAction,
    #[serde(alias = "review_ref")]
    revision: String,
    note: String,
}

// AGY resolves a PLAN preset to a concrete Gemini model. Removing the
// preset alone would silently switch back to the DEFAULT model.
// Historical model metadata is for display only.
async fn planner_model(
    pool: &sqlx::SqlitePool,
    execution: Uuid,
    cfg: &ExecutorConfig,
) -> Result<Option<String>, ApiError> {
    use executors::executors::StandardCodingAgentExecutor;
    if cfg.model_id.is_some() || cfg.executor != BaseCodingAgent::Antigravity {
        return Ok(cfg.model_id.clone());
    }
    let recorded = sqlx::query_scalar::<_, String>(
        "SELECT model FROM remediation_usage WHERE execution=? AND model IS NOT NULL AND trim(model)<>''"
    ).bind(execution).fetch_optional(pool).await?;
    Ok(recorded.or_else(|| {
        executors::profile::ExecutorConfigs::get_cached()
            .get_coding_agent(&cfg.profile_id())?
            .get_preset_options()
            .model_id
    }))
}

async fn plan_versions(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
) -> Result<ResponseJson<ApiResponse<Vec<serde_json::Value>>>, ApiError> {
    Ok(ok(services::services::plan_first::history::list(
        &deployment.db().pool,
        id,
    )
    .await
    .map_err(|e| ApiError::Conflict(e.to_string()))?))
}
async fn plan_version(
    State(deployment): State<DeploymentImpl>,
    Path((id, version)): Path<(Uuid, i64)>,
) -> Result<ResponseJson<ApiResponse<serde_json::Value>>, ApiError> {
    Ok(ok(services::services::plan_first::history::get(
        &deployment.db().pool,
        id,
        version,
    )
    .await
    .map_err(|e| ApiError::Conflict(e.to_string()))?))
}

async fn plan_review(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
) -> Result<ResponseJson<ApiResponse<services::services::plan_first::Review>>, ApiError> {
    let pool = &deployment.db().pool;
    let _ = services::services::plan_first::mark_delayed_captain_reviews(pool, None).await;
    let mut review = services::services::plan_first::review(pool, id)
        .await
        .map_err(|e| ApiError::Conflict(e.to_string()))?;
    review.recent_activity = services::services::plan_first::activity::recent(pool, id).await?;
    if let Some(proc) = ExecutionProcess::find_by_id(pool, review.snapshot.execution).await? {
        use db::models::execution_process::ExecutionProcessStatus;
        review.planner_running = proc.status == ExecutionProcessStatus::Running;
        review.planner_interrupted = review.status == "planning"
            && matches!(
                proc.status,
                ExecutionProcessStatus::Killed | ExecutionProcessStatus::Failed
            );
        let pending = deployment.approvals().pending_infos_for_execution(proc.id);
        review.planner_waiting = review.planner_running
            && pending.len() == 1
            && matches!(
                pending[0].kind,
                utils::approvals::ApprovalKind::PlanApproval
            );
        if let Ok(action) = proc.executor_action()
            && let Some(cfg) = action.executor_config()
        {
            review.planner = Some(cfg.executor);
            review.planner_model = planner_model(pool, review.snapshot.execution, cfg).await?;
        }
    }
    // Keep showing the proposed snapshot while a separate Crew turn discusses it.
    if review.status == "awaiting_approval"
        && services::services::plan_first::discussion_running(pool, id, review.snapshot.execution)
            .await?
    {
        review.planner_running = true;
        review.planner_waiting = false;
    }
    services::services::plan_first::history::load_previous_mirror(pool, id, &mut review, None)
        .await;
    if review.snapshot.version.is_none()
        && (!review.snapshot.revision.is_empty()
            || (review.status == "planning" && !review.markdown.is_empty()))
    {
        review.legacy_mockup =
            services::services::plan_first::history::legacy_preview(pool, &review)
                .await
                .unwrap_or_default();
    }
    review.queued_ids = deployment
        .queued_message_service()
        .list_messages(review.session)
        .into_iter()
        .map(|m| m.id)
        .collect();
    review.queued_count = review.queued_ids.len();
    Ok(ok(review))
}

fn has_owner_plan_review_header(headers: &axum::http::HeaderMap) -> bool {
    headers
        .get("x-hivekanban-owner-action")
        .and_then(|h| h.to_str().ok())
        == Some("plan-review")
}

async fn authorize_captain_workspace(
    pool: &sqlx::SqlitePool,
    issue_id: Uuid,
    workspace_id: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS(
            SELECT 1 FROM issues i
            JOIN workspaces w ON w.captain_project_id = i.project_id
            WHERE i.id = ?1 AND w.id = ?2 AND w.kind = 'orchestrator' AND w.archived = 0
        )",
    )
    .bind(issue_id)
    .bind(workspace_id)
    .fetch_one(pool)
    .await
}

// Only the executor identity crosses the approval boundary. None is the
// canonical DEFAULT variant. Explicit policy prevents follow-up inheritance.
fn implementation_config(
    planner: BaseCodingAgent,
    selected: Option<BaseCodingAgent>,
    policy: Option<executors::model_selector::PermissionPolicy>,
    profiles: &executors::profile::ExecutorConfigs,
) -> Result<ExecutorConfig, ApiError> {
    use executors::{
        executors::{CodingAgent, StandardCodingAgentExecutor, codex::SandboxMode},
        model_selector::PermissionPolicy,
    };
    let mut config = ExecutorConfig::new(selected.unwrap_or(planner));
    if policy == Some(PermissionPolicy::Plan) {
        return Err(ApiError::BadRequest(
            "Execution policy after approval cannot remain Plan".into(),
        ));
    }
    let agent = profiles
        .get_coding_agent(&config.profile_id())
        .ok_or_else(|| ApiError::BadRequest("No DEFAULT profile for the selected agent".into()))?;
    if agent.get_preset_options().permission_policy == Some(PermissionPolicy::Plan)
        || matches!(agent, CodingAgent::Codex(ref c) if c.sandbox == Some(SandboxMode::ReadOnly))
    {
        return Err(ApiError::Conflict(format!(
            "{} DEFAULT is read-only. Configure a writable DEFAULT with plan disabled or select another agent. The plan has not been approved.",
            config.executor
        )));
    }
    config.permission_policy = policy.or_else(|| agent.get_preset_options().permission_policy);
    Ok(config)
}

// Approval can come from another view with no mounted chat. Update just
// the draft config atomically, preserving unsent text and other sessions.
async fn update_implementation_draft(
    pool: &sqlx::SqlitePool,
    session: Uuid,
    config: &ExecutorConfig,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE scratch SET payload=json_set(
           json_remove(payload,'$.data.executor_profile_id','$.data.config'),
           '$.data.executor_config', json(?1)), updated_at=datetime('now','subsec')
         WHERE id=?2 AND scratch_type=?3",
    )
    .bind(sqlx::types::Json(config))
    .bind(session)
    .bind(db::models::scratch::ScratchType::DraftFollowUp.to_string())
    .execute(pool)
    .await?;
    Ok(())
}

fn plan_decision_prompt(
    is_approve: bool,
    note: Option<&str>,
    issue_id: &str,
    title: &str,
    captain_note: Option<&str>,
    markdown: &str,
) -> String {
    let instruction = if is_approve {
        "Owner approved the reviewed plan. Respect its sequence and any remaining owner review gates. If a mockup still requires approval, produce the mockup as artifacts only and stop for review before editing source. Otherwise implement the approved local changes. Use the current workspace, permissions and live tools. Historical plan-only MCP names, sandbox paths and tool lists are obsolete. Never bypass current restrictions. Implement and test only the approved deliverables. For an offline artifact-only task, keep all changes in the artifact directory and do not edit or run project code. Read the reviewed design below and consult existing mockup.html and mockup-notes.md in $HIVEKANBAN_ARTIFACTS_DIR when present. Preserve the plan and mockups. Report changed source files and checks or a blocker. Respect all other constraints, sandbox, permissions and unresolved choices. No push, merge, deploy, remote access or external effects."
    } else {
        "Review and revise the prior plan against the current checkout. Do not implement."
    };
    let note_section = match (note, is_approve) {
        (Some(n), true) => format!(
            "\n\nOwner decision note (authorizes choices among the reviewed local plan options only; still no push, deploy, remote access or external effects):\n{n}"
        ),
        (Some(n), false) => format!(
            "\n\nOwner revision feedback (incorporate into the revised plan; do not implement):\n{n}"
        ),
        (None, _) => String::new(),
    };
    // The same handoff also stands on its own when native resume is unavailable.
    // Carry the reviewed task and its evidence across the process boundary.
    let context = if is_approve {
        format!(
            "\n\nReviewed task (reference only) — {} {}\nCaptain review (reference only) — {}",
            issue_id,
            title,
            captain_note.unwrap_or("n/a")
        )
    } else {
        String::new()
    };
    format!(
        "{instruction}{note_section}{context}\n\nPrior plan (reference only):\n{}",
        markdown
    )
}

async fn stop_plan_pause(
    deployment: &DeploymentImpl,
    id: Uuid,
    review: &services::services::plan_first::Review,
    process: &ExecutionProcess,
) -> Result<(), ApiError> {
    use db::models::execution_process::ExecutionProcessStatus;
    use services::services::plan_first;
    let pool = &deployment.db().pool;
    let conflict = |e: anyhow::Error| ApiError::Conflict(e.to_string());
    let pending = || {
        deployment
            .approvals()
            .pending_infos_for_execution(process.id)
    };
    let before = pending();
    let [entry] = before.as_slice() else {
        return Err(ApiError::Conflict(
            "Wait for the planning turn to finish".into(),
        ));
    };
    if process.id != review.snapshot.execution
        || !matches!(entry.kind, utils::approvals::ApprovalKind::PlanApproval)
        || entry
            .plan_content
            .as_deref()
            .is_some_and(|body| !plan_first::matches_submission(review, body))
    {
        return Err(ApiError::Conflict("Planning approval changed".into()));
    }
    let token = plan_first::claim_stop(pool, id, review)
        .await
        .map_err(conflict)?;
    let after = pending();
    let result = if after.len() == 1 && after[0].approval_id == entry.approval_id {
        plan_first::activity::stop_request(
            pool,
            None,
            Some(process.id),
            "system",
            "release_plan_approval",
        )
        .await;
        deployment
            .container()
            .stop_execution(process, ExecutionProcessStatus::Killed)
            .await
            .map_err(ApiError::from)
    } else {
        Err(ApiError::Conflict("Planning approval changed".into()))
    };
    sqlx::query("DELETE FROM plan_stop_claims WHERE issue=? AND token=?")
        .bind(id)
        .bind(token)
        .execute(pool)
        .await?;
    result.map(|_| ())
}

// Owner UI only. No MCP tool accepts a free-form agent assertion of approval.
async fn decide_plan(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
    headers: axum::http::HeaderMap,
    Json(req): Json<PlanDecision>,
) -> Result<ResponseJson<ApiResponse<serde_json::Value>>, ApiError> {
    use db::models::execution_process::ExecutionProcessStatus;
    use executors::model_selector::PermissionPolicy;
    use services::services::plan_first;
    if !has_owner_plan_review_header(&headers) {
        return Err(ApiError::BadRequest(
            "Explicit owner confirmation required".into(),
        ));
    }
    let action = req
        .action
        .or_else(|| {
            req.approve.map(|a| {
                if a {
                    PlanDecisionAction::Approve
                } else {
                    PlanDecisionAction::Replan
                }
            })
        })
        .ok_or_else(|| ApiError::BadRequest("Missing plan decision action".into()))?;
    let note = match req.note {
        Some(raw) => {
            let cleaned: String = raw.chars().filter(|&c| c != '\0').collect();
            let trimmed = cleaned.trim().to_string();
            if trimmed.is_empty() {
                None
            } else if trimmed.chars().count() > 4000 {
                return Err(ApiError::BadRequest(
                    "Decision note exceeds 4000 characters".into(),
                ));
            } else {
                Some(trimmed)
            }
        }
        None => None,
    };

    if action == PlanDecisionAction::Replan && note.is_none() {
        return Err(ApiError::BadRequest(
            "Describe the requested plan changes before submitting".into(),
        ));
    }

    let _lock = services::services::context_handoff::lock(id)
        .map_err(|_| ApiError::Conflict("Plan action in progress".into()))?;
    let pool = &deployment.db().pool;
    let conflict = |e: anyhow::Error| ApiError::Conflict(e.to_string());

    if action == PlanDecisionAction::Disable {
        if let Ok(current) = plan_first::review(pool, id).await
            && current.status != "approved"
            && req.snapshot.as_ref() == Some(&current.snapshot)
            && !current.snapshot.execution.is_nil()
            && let Ok(Some(process)) =
                ExecutionProcess::find_by_id(pool, current.snapshot.execution).await
            && process.status == ExecutionProcessStatus::Running
        {
            plan_first::preflight(pool, id, &current, false, false)
                .await
                .map_err(conflict)?;
            stop_plan_pause(&deployment, id, &current, &process).await?;
        }
        plan_first::disable(pool, id, req.snapshot.as_ref())
            .await
            .map_err(conflict)?;
        return Ok(ok(serde_json::json!({ "disabled": true })));
    }

    let expected_snapshot = req
        .snapshot
        .ok_or_else(|| ApiError::BadRequest("Missing plan snapshot".into()))?;
    let is_approve = action == PlanDecisionAction::Approve;
    let current = plan_first::review(pool, id).await.map_err(conflict)?;
    if is_approve {
        if current.status != "awaiting_approval"
            || matches!(
                current.captain_note_kind.as_deref(),
                Some("watchdog_fallback" | "max_rounds_reached")
            )
        {
            return Err(ApiError::Conflict("Captain endorsement required".into()));
        }
        plan_first::design_evidence(pool, id, &current)
            .await
            .map_err(conflict)?;
    }
    if !matches!(
        current.status.as_str(),
        "captain_review" | "awaiting_approval"
    ) || current.snapshot != expected_snapshot
    {
        return Err(ApiError::Conflict("Review is out of date".into()));
    }
    let note =
        plan_first::choices::decision_note(&current.choices, &req.selections, note, is_approve)
            .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    let session = Session::find_by_id(pool, current.session)
        .await?
        .ok_or_else(|| ApiError::BadRequest("Missing session".into()))?;
    let workspace = Workspace::find_by_id(pool, current.snapshot.workspace)
        .await?
        .ok_or_else(|| ApiError::BadRequest("Missing workspace".into()))?;
    let process = ExecutionProcess::find_by_id(pool, current.snapshot.execution)
        .await?
        .ok_or_else(|| ApiError::BadRequest("No planning turn".into()))?;
    let mut config = process
        .executor_action()
        .map_err(conflict)?
        .executor_config()
        .cloned()
        .ok_or_else(|| ApiError::BadRequest("No planning executor".into()))?;
    let planner = config.executor;
    if is_approve {
        config = implementation_config(
            planner,
            req.execution_agent,
            req.execution_policy,
            &executors::profile::ExecutorConfigs::get_cached(),
        )?;
    }
    plan_first::preflight(pool, id, &current, is_approve, false)
        .await
        .map_err(conflict)?;
    let confirmed = if req.clear_queue.unwrap_or(false) {
        req.queued_ids.as_slice()
    } else {
        &[]
    };
    let queue = deployment
        .queued_message_service()
        .reserve_confirmed(session.id, confirmed)
        .ok_or_else(|| {
            ApiError::Conflict("Queue changed. Review pending messages again.".into())
        })?;
    // A live native planner is still using its planning profile. Only stop
    // the exact plan pause, never an unrelated running turn.
    if process.status == ExecutionProcessStatus::Running {
        stop_plan_pause(&deployment, id, &current, &process).await?;
    }
    if deployment.queued_message_service().has_queued(session.id) {
        return Err(ApiError::Conflict(
            "New messages arrived. Review the queue.".into(),
        ));
    }
    let reviewed = plan_first::decide(
        pool,
        id,
        &expected_snapshot,
        is_approve.then_some(config.executor),
        serde_json::json!({"action":if is_approve {"approve"} else {"replan"}, "selections":req.selections, "note":note, "executor":config.executor,"policy":config.permission_policy}),
    )
    .await
    .map_err(conflict)?;
    if !is_approve {
        config.permission_policy = Some(PermissionPolicy::Plan);
    }
    let prompt = plan_decision_prompt(
        is_approve,
        note.as_deref(),
        &reviewed.issue_simple_id,
        &reviewed.issue_title,
        reviewed.captain_note.as_deref(),
        &reviewed.markdown,
    );
    let result = async {
        // Session executor identity is immutable. An explicit switch gets a
        // separate session in the existing checkout, never a new workspace.
        let session = if config.executor != planner {
            Session::create(
                pool,
                &db::models::session::CreateSession {
                    executor: Some(config.executor.to_string()),
                    name: None,
                },
                Uuid::new_v4(),
                workspace.id,
            )
            .await?
        } else {
            session
        };
        let session_id = session.id;
        let response = super::sessions::dispatch_follow_up(
            &deployment,
            session,
            workspace,
            prompt,
            config.clone(),
            None,
            None,
            None,
            if is_approve {
                super::sessions::DispatchMode::Implement(reviewed.snapshot.execution)
            } else {
                super::sessions::DispatchMode::Revise
            },
        )
        .await?;
        if is_approve
            && let Err(error) = update_implementation_draft(pool, session_id, &config).await
        {
            tracing::warn!(%error, "Could not sync draft after plan approval");
        }
        Ok::<_, ApiError>(response)
    }
    .await;
    if result.is_err() {
        plan_first::restore_failed_dispatch(pool, id, &reviewed)
            .await
            .map_err(conflict)?;
    }
    match result {
        Ok(ResponseJson(api_resp)) => {
            queue.commit();
            let value = serde_json::to_value(api_resp.into_data())
                .map_err(|e| ApiError::Conflict(e.to_string()))?;
            Ok(ok(value))
        }
        Err(err) => Err(err),
    }
}

/// Captain-only plan review endpoint: can request bounded automatic revisions
/// (`request_revision`, max `MAX_CAPTAIN_PLAN_ROUNDS` rounds) or endorse a
/// `captain_review` plan to Owner (`endorse`). Never grants approval (`approved`).
async fn captain_decide_plan(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
    Json(req): Json<CaptainPlanDecision>,
) -> Result<ResponseJson<ApiResponse<serde_json::Value>>, ApiError> {
    use db::models::execution_process::ExecutionProcessStatus;
    use executors::model_selector::PermissionPolicy;
    use services::services::plan_first;

    let cleaned_note: String = req.note.chars().filter(|&c| c != '\0').collect();
    let trimmed_note = cleaned_note.trim().to_string();
    let max_note_chars = match req.action {
        CaptainPlanDecisionAction::Endorse => 1000,
        CaptainPlanDecisionAction::RequestRevision => 2000,
    };
    if trimmed_note.is_empty() || trimmed_note.chars().count() > max_note_chars {
        return Err(ApiError::BadRequest(format!(
            "Captain note must be 1..={max_note_chars} characters"
        )));
    }

    let pool = &deployment.db().pool;
    if !authorize_captain_workspace(pool, id, req.workspace).await? {
        return Err(ApiError::BadRequest(
            "Active project Captain workspace required".into(),
        ));
    }

    let _lock = services::services::context_handoff::lock(id)
        .map_err(|_| ApiError::Conflict("Plan action in progress".into()))?;
    let conflict = |e: anyhow::Error| ApiError::Conflict(e.to_string());

    let revision = req.revision.trim();
    if revision.is_empty() {
        return Err(ApiError::BadRequest(
            "Missing review_ref or revision".into(),
        ));
    }
    match req.action {
        CaptainPlanDecisionAction::Endorse => {
            let endorsed = plan_first::endorse(pool, id, revision, &trimmed_note)
                .await
                .map_err(conflict)?;
            let value =
                serde_json::to_value(endorsed).map_err(|e| ApiError::Conflict(e.to_string()))?;
            Ok(ok(value))
        }
        CaptainPlanDecisionAction::RequestRevision => {
            let current = plan_first::review(pool, id).await.map_err(conflict)?;
            current.check_captain_key(id, revision).map_err(conflict)?;
            plan_first::preflight(pool, id, &current, false, true)
                .await
                .map_err(conflict)?;
            let session = Session::find_by_id(pool, current.session)
                .await?
                .ok_or_else(|| ApiError::BadRequest("Missing session".into()))?;
            let workspace = Workspace::find_by_id(pool, current.snapshot.workspace)
                .await?
                .ok_or_else(|| ApiError::BadRequest("Missing workspace".into()))?;
            if deployment.queued_message_service().has_queued(session.id) {
                return Err(ApiError::Conflict(
                    "Pending user messages in Crew queue; wait before automatic revision".into(),
                ));
            }
            let process = ExecutionProcess::find_by_id(pool, current.snapshot.execution)
                .await?
                .ok_or_else(|| ApiError::BadRequest("No planning turn".into()))?;
            let mut config = process
                .executor_action()
                .map_err(conflict)?
                .executor_config()
                .cloned()
                .ok_or_else(|| ApiError::BadRequest("No planning executor".into()))?;
            if process.status == ExecutionProcessStatus::Running {
                stop_plan_pause(&deployment, id, &current, &process).await?;
            }
            let replan =
                plan_first::begin_replan(pool, id, Some(revision), true, Some(&trimmed_note))
                    .await
                    .map_err(conflict)?;
            config.permission_policy = Some(PermissionPolicy::Plan);
            let prompt = format!(
                "Captain plan review feedback (revise the plan in native Plan mode; do not implement codebase files):\n{trimmed_note}\n\nPrior plan (reference only):\n{}",
                replan.markdown
            );
            let result = super::sessions::dispatch_follow_up(
                &deployment,
                session,
                workspace,
                prompt,
                config,
                None,
                None,
                None,
                super::sessions::DispatchMode::Revise,
            )
            .await;
            if result.is_err() {
                let _ = plan_first::restore_failed_dispatch(pool, id, &replan).await;
            }
            match result {
                Ok(ResponseJson(api_resp)) => {
                    let value = serde_json::to_value(api_resp.into_data())
                        .map_err(|e| ApiError::Conflict(e.to_string()))?;
                    Ok(ok(value))
                }
                Err(err) => Err(err),
            }
        }
    }
}

async fn resolve_review(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
    Json(req): Json<crate::captain_loop::reviews::Decision>,
) -> Result<ResponseJson<ApiResponse<bool>>, ApiError> {
    if !crate::captain_loop::reviews::resolve(&deployment.db().pool, id, &req).await? {
        return Err(ApiError::BadRequest("Review no longer current, outside Captain scope, or missing matching work/wakeup. Read-only acceptance needs a current standalone assignment, full verified criteria, unchanged repositories and no pending gate. Recheck state without repeating actions.".into()));
    }
    Ok(ok(true))
}

async fn update_issue(
    headers: axum::http::HeaderMap,
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateIssueRequest>,
) -> Result<ResponseJson<ApiResponse<MutationResponse<ApiIssue>>>, ApiError> {
    let issue =
        merge_and_update_issue_from(&deployment.db().pool, id, req, mcp_workspace(&headers))
            .await?
            .ok_or_else(|| ApiError::BadRequest("issue not found".into()))?;
    if super::local_kanban::is_status_finished(&deployment.db().pool, issue.status_id).await {
        let dep = deployment.clone();
        let issue_id = issue.id;
        tokio::spawn(async move {
            dep.container()
                .force_clean_issue_nested_worktrees(issue_id)
                .await;
        });
    }
    Ok(mutated(to_api_issue(issue)))
}

#[derive(Debug, Deserialize)]
struct ApproveIssueRequest {
    owner: String,
    revision: Option<String>,
    scope: String,
}

#[derive(Debug, Deserialize)]
struct ProposeRevisionRequest {
    revision: String,
    reason: String,
}

#[derive(Debug, Deserialize)]
struct ConfirmRevisionRequest {
    proposal_id: Uuid,
    revision: String,
    owner: String,
}

async fn propose_revision(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
    Json(req): Json<ProposeRevisionRequest>,
) -> Result<ResponseJson<ApiResponse<MutationResponse<ApiIssue>>>, ApiError> {
    let revision = req.revision.trim();
    let reason = req.reason.trim();
    if revision.is_empty() || reason.is_empty() {
        return Err(ApiError::BadRequest(
            "revision and reason are required".into(),
        ));
    }
    let issue = DbIssue::propose_revision_approval(
        &deployment.db().pool,
        id,
        Uuid::new_v4(),
        revision,
        reason,
    )
    .await?
    .ok_or_else(|| ApiError::BadRequest("issue not found or metadata is not an object".into()))?;
    Ok(mutated(to_api_issue(issue)))
}

async fn confirm_revision(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
    Json(req): Json<ConfirmRevisionRequest>,
) -> Result<ResponseJson<ApiResponse<MutationResponse<ApiIssue>>>, ApiError> {
    let owner = req.owner.trim();
    if owner.is_empty() || req.revision.trim().is_empty() {
        return Err(ApiError::BadRequest(
            "owner and revision are required".into(),
        ));
    }
    let issue = DbIssue::confirm_revision_approval(
        &deployment.db().pool,
        id,
        req.proposal_id,
        &req.revision,
        owner,
    )
    .await?
    .ok_or_else(|| {
        ApiError::BadRequest("proposal changed or revision does not match; review it again".into())
    })?;
    deployment
        .container()
        .force_clean_issue_nested_worktrees(issue.id)
        .await;
    Ok(mutated(to_api_issue(issue)))
}

async fn approve_issue(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
    Json(req): Json<ApproveIssueRequest>,
) -> Result<ResponseJson<ApiResponse<MutationResponse<ApiIssue>>>, ApiError> {
    let scope = match req.scope.as_str() {
        "issue" => "issue",
        "revision" => "revision",
        other => {
            return Err(ApiError::BadRequest(format!(
                "invalid approval scope '{other}' (expected issue|revision)"
            )));
        }
    };
    let owner = req.owner.trim();
    if owner.is_empty() {
        return Err(ApiError::BadRequest("approval owner is required".into()));
    }
    if scope == "revision" && req.revision.as_deref().is_none_or(str::is_empty) {
        return Err(ApiError::BadRequest(
            "revision approval requires a revision SHA".into(),
        ));
    }
    let revision = if scope == "revision" {
        req.revision.as_deref()
    } else {
        None
    };
    let issue = DbIssue::set_approval(&deployment.db().pool, id, owner, revision, scope)
        .await?
        .ok_or_else(|| ApiError::BadRequest("issue not found".into()))?;
    deployment
        .container()
        .force_clean_issue_nested_worktrees(issue.id)
        .await;
    Ok(mutated(to_api_issue(issue)))
}

async fn delete_issue(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
    Query(query): Query<DeleteIssueQuery>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    if query.delete_workspaces {
        delete_issue_workspaces(&deployment, id).await?;
    }
    DbIssue::delete(&deployment.db().pool, id).await?;
    Ok(ok(()))
}

async fn list_issue_pull_requests(
    State(deployment): State<DeploymentImpl>,
    Path(issue_id): Path<Uuid>,
) -> Result<ResponseJson<ApiResponse<ListPullRequestsResponse>>, ApiError> {
    let pool = &deployment.db().pool;
    let Some(issue) = DbIssue::find_by_id(pool, issue_id).await? else {
        return Ok(ok(ListPullRequestsResponse {
            pull_requests: vec![],
        }));
    };

    let workspace_ids: Vec<Uuid> = IssueWorkspace::list_linked_all(pool)
        .await?
        .into_iter()
        .filter(|l| l.issue_id == issue_id)
        .map(|l| l.workspace_id)
        .collect();

    let mut pull_requests = Vec::new();
    for workspace_id in workspace_ids {
        for pr in DbPullRequest::find_by_workspace_id(pool, workspace_id).await? {
            pull_requests.push(to_api_pr(pr, issue.project_id, issue_id));
        }
    }
    Ok(ok(ListPullRequestsResponse { pull_requests }))
}

// --- issue tags -------------------------------------------------------------

async fn list_issue_tags(
    State(deployment): State<DeploymentImpl>,
    Query(q): Query<IssueScope>,
) -> Result<ResponseJson<ApiResponse<ListIssueTagsResponse>>, ApiError> {
    let issue_tags = DbIssueTag::list_by_issue(&deployment.db().pool, q.issue_id)
        .await?
        .into_iter()
        .map(to_api_issue_tag)
        .collect();
    Ok(ok(ListIssueTagsResponse { issue_tags }))
}

async fn create_issue_tag(
    State(deployment): State<DeploymentImpl>,
    Json(req): Json<CreateIssueTagRequest>,
) -> Result<ResponseJson<ApiResponse<MutationResponse<ApiIssueTag>>>, ApiError> {
    let id = req.id.unwrap_or_else(Uuid::new_v4);
    let row = DbIssueTag::create(&deployment.db().pool, id, req.issue_id, req.tag_id).await?;
    Ok(mutated(to_api_issue_tag(row)))
}

async fn delete_issue_tag(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    DbIssueTag::delete(&deployment.db().pool, id).await?;
    Ok(ok(()))
}

// --- issue relationships ----------------------------------------------------

async fn list_issue_relationships(
    State(deployment): State<DeploymentImpl>,
    Query(q): Query<ListIssueRelationshipsQuery>,
) -> Result<ResponseJson<ApiResponse<ListIssueRelationshipsResponse>>, ApiError> {
    list_issue_relationships_with_pool(&deployment.db().pool, q).await
}

/// One route, two scopes (same `ListIssueRelationshipsResponse` shape):
///
/// - `?issue_id=` — unchanged: that issue's OUTGOING rows only.
/// - `?project_id=` — the project's whole edge set in one call, so the
///   orchestrator's lane dependency gate costs one request per sweep instead of
///   one per non-terminal card (which is what forced it to cap the gate and
///   hold candidates it could not verify).
///
/// Exactly one is required: neither is an unscoped table read, and both at once
/// is an ambiguous caller rather than a meaningful intersection.
async fn list_issue_relationships_with_pool(
    pool: &sqlx::SqlitePool,
    q: ListIssueRelationshipsQuery,
) -> Result<ResponseJson<ApiResponse<ListIssueRelationshipsResponse>>, ApiError> {
    let rows = match (q.issue_id, q.project_id) {
        (Some(issue_id), None) => DbIssueRelationship::list_by_issue(pool, issue_id).await?,
        (None, Some(project_id)) => DbIssueRelationship::list_by_project(pool, project_id).await?,
        (Some(_), Some(_)) => {
            return Err(ApiError::BadRequest(
                "provide either issue_id or project_id, not both".into(),
            ));
        }
        (None, None) => {
            return Err(ApiError::BadRequest(
                "issue_id or project_id is required".into(),
            ));
        }
    };
    Ok(ok(ListIssueRelationshipsResponse {
        issue_relationships: rows.into_iter().map(to_api_relationship).collect(),
    }))
}

async fn create_issue_relationship(
    State(deployment): State<DeploymentImpl>,
    Json(req): Json<CreateIssueRelationshipRequest>,
) -> Result<ResponseJson<ApiResponse<MutationResponse<ApiIssueRelationship>>>, ApiError> {
    let id = req.id.unwrap_or_else(Uuid::new_v4);
    let row = DbIssueRelationship::create(
        &deployment.db().pool,
        id,
        req.issue_id,
        req.related_issue_id,
        rel_type_to_str(req.relationship_type),
    )
    .await?;
    Ok(mutated(to_api_relationship(row)))
}

async fn delete_issue_relationship(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    DbIssueRelationship::delete(&deployment.db().pool, id).await?;
    Ok(ok(()))
}

// --- workspace context ------------------------------------------------------

async fn workspace_issue_link(
    State(deployment): State<DeploymentImpl>,
    Query(q): Query<WorkspaceScope>,
) -> Result<ResponseJson<ApiResponse<WorkspaceIssueLink>>, ApiError> {
    let link =
        IssueWorkspace::find_issue_and_project_by_workspace(&deployment.db().pool, q.workspace_id)
            .await?;
    let (issue_id, project_id) = match link {
        Some((issue_id, project_id)) => (Some(issue_id), Some(project_id)),
        None => (None, None),
    };
    Ok(ok(WorkspaceIssueLink {
        project_id,
        issue_id,
    }))
}

/// Every issue↔workspace link in one call. Backed by `list_linked_all`, whose
/// JOINs against `issues`/`workspaces` naturally exclude dangling links.
async fn list_workspace_issue_links(
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<Vec<WorkspaceIssueLinkRow>>>, ApiError> {
    let links = IssueWorkspace::list_linked_all(&deployment.db().pool)
        .await?
        .into_iter()
        .map(|link| WorkspaceIssueLinkRow {
            workspace_id: link.workspace_id,
            issue_id: link.issue_id,
        })
        .collect();
    Ok(ok(links))
}

#[derive(Debug, Deserialize)]
pub struct AssociateAttachmentsRequest {
    pub attachment_ids: Vec<Uuid>,
}

async fn link_issue_attachments(
    State(deployment): State<DeploymentImpl>,
    Path(issue_id): Path<Uuid>,
    axum::Json(payload): axum::Json<AssociateAttachmentsRequest>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    IssueAttachment::associate_many_dedup(&deployment.db().pool, issue_id, &payload.attachment_ids)
        .await?;
    Ok(ok(()))
}

async fn link_comment_attachments(
    State(deployment): State<DeploymentImpl>,
    Path(comment_id): Path<Uuid>,
    axum::Json(payload): axum::Json<AssociateAttachmentsRequest>,
) -> Result<ResponseJson<ApiResponse<()>>, ApiError> {
    CommentAttachment::associate_many_dedup(
        &deployment.db().pool,
        comment_id,
        &payload.attachment_ids,
    )
    .await?;
    Ok(ok(()))
}

// --- orchestrator prompts (ADR-016) -----------------------------------------
//
// Three endpoints, all envelope-wrapped so the MCP tool
// (`get_orchestrator_prompt` in `crates/mcp/src/task_server/tools/orchestrator_prompt.rs`)
// and the frontend editor (`projectsApi.*OrchestratorPrompt` in
// `packages/web-core/src/shared/lib/api.ts`) can share one wire shape. The
// editor fetches the raw value to seed its textarea; the MCP tool fetches the
// resolved value to drive each tick.

/// GET raw local value. The editor seeds its textarea from this.
async fn get_project_orchestrator_prompt(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
) -> Result<ResponseJson<ApiResponse<OrchestratorPromptResponse>>, ApiError> {
    get_project_orchestrator_prompt_with_pool(&deployment.db().pool, id).await
}

async fn get_project_orchestrator_prompt_with_pool(
    pool: &sqlx::SqlitePool,
    id: Uuid,
) -> Result<ResponseJson<ApiResponse<OrchestratorPromptResponse>>, ApiError> {
    let project = DbProject::find_by_id(pool, id)
        .await?
        .ok_or_else(|| ApiError::BadRequest("project not found".into()))?;
    Ok(ok(OrchestratorPromptResponse {
        project_id: project.id,
        orchestrator_prompt: project.orchestrator_prompt,
    }))
}

/// PUT replaces the prompt (REPLACE semantics — no deep-merge). Empty string
/// clears.
///
/// Single round-trip: rely on `update_orchestrator_prompt`'s `RowNotFound`
/// instead of a separate `find_by_id` existence check (E1: the preflight was a
/// TOCTOU — between the check and the UPDATE another tx could DELETE the
/// row, returning a 500).
async fn put_project_orchestrator_prompt(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateOrchestratorPromptRequest>,
) -> Result<ResponseJson<ApiResponse<OrchestratorPromptResponse>>, ApiError> {
    put_project_orchestrator_prompt_with_pool(&deployment.db().pool, id, req).await
}

async fn put_project_orchestrator_prompt_with_pool(
    pool: &sqlx::SqlitePool,
    id: Uuid,
    req: UpdateOrchestratorPromptRequest,
) -> Result<ResponseJson<ApiResponse<OrchestratorPromptResponse>>, ApiError> {
    let updated = DbProject::update_orchestrator_prompt(pool, id, &req.orchestrator_prompt)
        .await
        .map_err(|err| match err {
            sqlx::Error::RowNotFound => ApiError::BadRequest("project not found".into()),
            other => ApiError::Database(other),
        })?;
    Ok(ok(OrchestratorPromptResponse {
        project_id: updated.id,
        orchestrator_prompt: updated.orchestrator_prompt,
    }))
}

/// GET walked value + provenance. The MCP tool and the editor's
/// "Inherited from {name}" badge both consume this shape (single source of
/// truth).
///
/// Resolver double-read note: we deliberately skip a `find_by_id` existence
/// preflight — `resolve_orchestrator_prompt` returns `("", None)` for a
/// missing project (the row is simply absent when walked), the same shape
/// it returns for an all-empty chain. Both collapse to `source = "default"`
/// which is the correct answer for a missing row too (orchestrator uses
/// built-in behavior; editor shows the "Using default behavior" badge).
/// `Self_` vs `Ancestor` is distinguished without an extra read by comparing
/// the resolver's `source_project_id` to the path's `id` — the resolver
/// returns the id of the MOST-SPECIFIC (top-of-stack) prompt row, which is
/// `Some(local_id)` only when the local row itself contributed a prompt.
///
/// ADR-016 (stack amendment): `orchestrator_prompt` is no longer a single
/// walked value — it's the rendered stack (preamble + `[Board: …]` /
/// `[Project: …]` sections) emitted by `resolve_orchestrator_prompt`. The
/// `source_project_id` / `source` semantics are unchanged at the
/// top-of-stack granularity (where the most-specific section came from).
async fn resolve_project_orchestrator_prompt(
    State(deployment): State<DeploymentImpl>,
    Path(id): Path<Uuid>,
) -> Result<ResponseJson<ApiResponse<ResolvedOrchestratorPromptResponse>>, ApiError> {
    resolve_project_orchestrator_prompt_with_pool(&deployment.db().pool, id).await
}

async fn get_global_orchestrator_prompt(
    State(deployment): State<DeploymentImpl>,
) -> Result<ResponseJson<ApiResponse<GlobalOrchestratorPromptResponse>>, ApiError> {
    get_global_orchestrator_prompt_with_pool(&deployment.db().pool).await
}

async fn get_global_orchestrator_prompt_with_pool(
    pool: &sqlx::SqlitePool,
) -> Result<ResponseJson<ApiResponse<GlobalOrchestratorPromptResponse>>, ApiError> {
    let orchestrator_prompt = DbProject::get_global_orchestrator_prompt(pool).await?;
    Ok(ok(GlobalOrchestratorPromptResponse {
        orchestrator_prompt,
    }))
}

async fn put_global_orchestrator_prompt(
    State(deployment): State<DeploymentImpl>,
    Json(req): Json<UpdateOrchestratorPromptRequest>,
) -> Result<ResponseJson<ApiResponse<GlobalOrchestratorPromptResponse>>, ApiError> {
    put_global_orchestrator_prompt_with_pool(&deployment.db().pool, req).await
}

async fn put_global_orchestrator_prompt_with_pool(
    pool: &sqlx::SqlitePool,
    req: UpdateOrchestratorPromptRequest,
) -> Result<ResponseJson<ApiResponse<GlobalOrchestratorPromptResponse>>, ApiError> {
    let orchestrator_prompt =
        DbProject::update_global_orchestrator_prompt(pool, &req.orchestrator_prompt).await?;
    Ok(ok(GlobalOrchestratorPromptResponse {
        orchestrator_prompt,
    }))
}

async fn resolve_project_orchestrator_prompt_with_pool(
    pool: &sqlx::SqlitePool,
    id: Uuid,
) -> Result<ResponseJson<ApiResponse<ResolvedOrchestratorPromptResponse>>, ApiError> {
    let (prompt, source_project_id) = DbProject::resolve_orchestrator_prompt(pool, id).await?;
    let has_prompt = !prompt.is_empty();
    Ok(ok(ResolvedOrchestratorPromptResponse {
        project_id: id,
        orchestrator_prompt: prompt,
        source_project_id,
        source: resolve_source_kind(id, source_project_id, has_prompt),
    }))
}

fn resolve_source_kind(
    path_id: Uuid,
    source_project_id: Option<Uuid>,
    has_prompt: bool,
) -> OrchestratorPromptSource {
    match source_project_id {
        Some(source_id) if source_id == path_id => OrchestratorPromptSource::Self_,
        Some(_) => OrchestratorPromptSource::Ancestor,
        None if has_prompt => OrchestratorPromptSource::Ancestor,
        None => OrchestratorPromptSource::Default,
    }
}

async fn project_token_usage_with_pool(
    pool: &sqlx::SqlitePool,
    project_id: Uuid,
) -> Result<
    ResponseJson<ApiResponse<services::services::remediation::usage::ProjectUsageSnapshot>>,
    ApiError,
> {
    let exists = DbProject::find_by_id(pool, project_id).await?.is_some();
    if !exists {
        return Err(ApiError::NotFound(format!(
            "project {project_id} not found"
        )));
    }
    let captain_ws = Workspace::find_captain(pool, Some(project_id))
        .await?
        .map(|w| w.id);
    let cfg = services::services::captain_policy::Policy::current().remediation;
    let snapshot = services::services::remediation::usage::project_snapshot(
        pool, project_id, captain_ws, &cfg,
    )
    .await
    .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    Ok(ok(snapshot))
}

async fn project_token_usage(
    State(deployment): State<DeploymentImpl>,
    Path(project_id): Path<Uuid>,
) -> Result<
    ResponseJson<ApiResponse<services::services::remediation::usage::ProjectUsageSnapshot>>,
    ApiError,
> {
    project_token_usage_with_pool(&deployment.db().pool, project_id).await
}

async fn list_project_workspace_lineage(
    State(deployment): State<DeploymentImpl>,
    Path(project_id): Path<Uuid>,
) -> Result<
    ResponseJson<ApiResponse<Vec<super::workspaces::lineage::WorkspaceLineageNode>>>,
    ApiError,
> {
    let nodes =
        super::workspaces::lineage::load_project_lineage(&deployment.db().pool, project_id).await?;
    Ok(ok(nodes))
}

async fn list_issue_workspace_lineage(
    State(deployment): State<DeploymentImpl>,
    Path(issue_id): Path<Uuid>,
) -> Result<
    ResponseJson<ApiResponse<Vec<super::workspaces::lineage::WorkspaceLineageNode>>>,
    ApiError,
> {
    let nodes =
        super::workspaces::lineage::load_issue_lineage(&deployment.db().pool, issue_id).await?;
    Ok(ok(nodes))
}

async fn ship_issue_handler(
    State(deployment): State<DeploymentImpl>,
    Path(issue_id): Path<Uuid>,
    Json(request): Json<super::workspaces::git::ShipIssueWorkspacesRequest>,
) -> Result<
    ResponseJson<
        utils::response::ApiResponse<
            super::workspaces::git::ShipIssueWorkspacesResponse,
            super::workspaces::git::GitOperationError,
        >,
    >,
    ApiError,
> {
    let res = super::workspaces::git::ship_issue_workspaces(&deployment, issue_id, request).await?;
    Ok(ResponseJson(res))
}

async fn merge_ready_sub_issues_handler(
    State(deployment): State<DeploymentImpl>,
    Path(issue_id): Path<Uuid>,
    request: Option<Json<super::workspaces::git::MergeReadySubIssuesRequest>>,
) -> Result<
    ResponseJson<
        utils::response::ApiResponse<
            super::workspaces::git::MergeReadySubIssuesResponse,
            super::workspaces::git::GitOperationError,
        >,
    >,
    ApiError,
> {
    let body = request
        .map(|r| r.0)
        .unwrap_or(super::workspaces::git::MergeReadySubIssuesRequest {
            approve_owner: None,
        });
    let res = super::workspaces::git::merge_ready_sub_issues(&deployment, issue_id, body).await?;
    Ok(ResponseJson(res))
}

pub fn router(_deployment: &DeploymentImpl) -> Router<DeploymentImpl> {
    Router::new()
        .route(
            "/plan-runs/stream/ws",
            get(super::local_kanban::attention::stream),
        )
        .route("/projects", get(list_projects))
        .route(
            "/projects/{id}/workspace-lineage",
            get(list_project_workspace_lineage),
        )
        .route("/projects/{id}/token-usage", get(project_token_usage))
        .route("/project-statuses", get(list_project_statuses))
        .route("/project-tags", get(list_project_tags))
        // ADR-016: orchestrator prompt endpoints. Envelope-wrapped because
        // BOTH consumers (MCP `get_orchestrator_prompt`, frontend editor)
        // speak the `ApiResponse` contract (see `routes/mod.rs` doc — the
        // `/v1/*` router returns bare/MutationResponse shapes; `/api/*`
        // returns `ApiResponse` envelopes).
        //
        // The `/resolve` sub-resource is registered on a separate static
        // route because matchit resolves static segments before dynamic
        // ones — keeping it on the same `/projects/{id}/orchestrator-prompt`
        // route would make `/resolve` a candidate for `{id}`.
        .route(
            "/projects/{id}/orchestrator-prompt",
            get(get_project_orchestrator_prompt).put(put_project_orchestrator_prompt),
        )
        .route(
            "/projects/{id}/orchestrator-prompt/resolve",
            get(resolve_project_orchestrator_prompt),
        )
        .route(
            "/orchestrator-prompt/global",
            get(get_global_orchestrator_prompt).put(put_global_orchestrator_prompt),
        )
        .route("/issues", get(list_issues).post(create_issue))
        .route("/issues/search", post(search_issues))
        .route(
            "/issues/{id}",
            get(get_issue).patch(update_issue).delete(delete_issue),
        )
        .route("/issues/{id}/plan-versions", get(plan_versions))
        .route("/issues/{id}/plan-versions/{version}", get(plan_version))
        .route(
            "/issues/{id}/plan-review",
            get(plan_review).post(decide_plan),
        )
        .route(
            "/issues/{id}/captain-plan-review",
            post(captain_decide_plan),
        )
        .route("/issues/{id}/resolve-review", post(resolve_review))
        .route("/issues/{id}/approve", post(approve_issue))
        .route("/issues/{id}/approval-proposal", post(propose_revision))
        .route(
            "/issues/{id}/approval-proposal/confirm",
            post(confirm_revision),
        )
        .route("/issues/{id}/pull-requests", get(list_issue_pull_requests))
        .route(
            "/issues/{id}/workspace-lineage",
            get(list_issue_workspace_lineage),
        )
        .route("/issues/{id}/ship", post(ship_issue_handler))
        .route(
            "/issues/{id}/merge-ready-sub-issues",
            post(merge_ready_sub_issues_handler),
        )
        .route(
            "/issues/{id}/dispatch-to-workspace",
            post(dispatch_issue_to_workspace),
        )
        .route("/issues/{id}/attachments", post(link_issue_attachments))
        .route("/comments/{id}/attachments", post(link_comment_attachments))
        .route("/issue-tags", get(list_issue_tags).post(create_issue_tag))
        .route("/issue-tags/{id}", delete(delete_issue_tag))
        .route(
            "/issue-relationships",
            get(list_issue_relationships).post(create_issue_relationship),
        )
        .route(
            "/issue-relationships/{id}",
            delete(delete_issue_relationship),
        )
        .route("/workspace-issue-link", get(workspace_issue_link))
        .route("/workspace-issue-links", get(list_workspace_issue_links))
}

#[cfg(test)]
mod tests {
    use super::super::local_kanban::clear_key_chain_cache;
    use db::models::project::{NewProject, Project as DbProject};
    use sqlx::{SqlitePool, sqlite::SqlitePoolOptions};
    use uuid::Uuid;

    use super::super::local_kanban::derive_key_chain;

    #[test]
    fn captain_plan_wire_keys_and_get_issue_lifecycle() {
        let id = Uuid::new_v4();
        let mut meta = serde_json::json!({"plan_workflow":{"status":"captain_review",
            "snapshot":{"workspace":Uuid::new_v4(),"execution":Uuid::new_v4(),"revision":"a".repeat(64)}}});
        super::add_plan_review_ref(id, &mut meta);
        let key = meta["plan_workflow"]["review_ref"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(key.starts_with("pr_"));
        for action in ["endorse", "request_revision"] {
            let mut req = serde_json::json!({"action":action,"workspace":id,"note":"checked"});
            let decode = |req: &serde_json::Value| {
                serde_json::from_value::<super::CaptainPlanDecision>(req.clone())
            };
            assert!(decode(&req).is_err());
            req["review_ref"] = serde_json::json!(key);
            assert_eq!(decode(&req).unwrap().revision, key);
            req["revision"] = serde_json::json!("a".repeat(64));
            assert!(decode(&req).is_err());
            req.as_object_mut().unwrap().remove("review_ref");
            assert_eq!(decode(&req).unwrap().revision, "a".repeat(64));
        }
        meta["plan_workflow"]["status"] = serde_json::json!("awaiting_approval");
        super::add_plan_review_ref(id, &mut meta);
        assert!(meta["plan_workflow"].get("review_ref").is_none());
    }

    async fn pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
        pool
    }

    #[tokio::test]
    async fn dispatch_requires_an_existing_link_and_does_not_relink() {
        let pool = pool().await;
        let project_id = Uuid::new_v4();
        let status_id = Uuid::new_v4();
        let issue_id = Uuid::new_v4();
        let other_issue_id = Uuid::new_v4();
        let workspace_id = Uuid::new_v4();

        DbProject::create(
            &pool,
            NewProject {
                id: project_id,
                name: "Project",
                key: Some("PROJ"),
                color: "#6366f1",
                sort_order: 0,
                default_agent_working_dir: None,
                parent_id: None,
            },
        )
        .await
        .unwrap();
        sqlx::query("INSERT INTO project_statuses (id, project_id, name, color) VALUES (?, ?, 'Todo', '#888888')")
            .bind(status_id)
            .bind(project_id)
            .execute(&pool)
            .await
            .unwrap();
        for (id, number) in [(issue_id, 1), (other_issue_id, 2)] {
            sqlx::query("INSERT INTO issues (id, project_id, issue_number, simple_id, status_id, title) VALUES (?, ?, ?, ?, ?, 'Issue')")
                .bind(id)
                .bind(project_id)
                .bind(number)
                .bind(format!("PROJ-{number}"))
                .bind(status_id)
                .execute(&pool)
                .await
                .unwrap();
        }
        sqlx::query("INSERT INTO workspaces (id, branch, name) VALUES (?, 'main', 'Workspace')")
            .bind(workspace_id)
            .execute(&pool)
            .await
            .unwrap();
        db::models::issue_workspace::IssueWorkspace::link(&pool, issue_id, workspace_id)
            .await
            .unwrap();

        super::ensure_dispatch_workspace_is_linked(&pool, issue_id, workspace_id)
            .await
            .unwrap();

        let error = super::ensure_dispatch_workspace_is_linked(&pool, other_issue_id, workspace_id)
            .await
            .unwrap_err();
        assert!(
            matches!(error, crate::error::ApiError::BadRequest(message) if message
                == "workspace is not linked to this issue; link it before dispatching")
        );

        let links = db::models::issue_workspace::IssueWorkspace::list_linked_all(&pool)
            .await
            .unwrap();
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].issue_id, issue_id);
        assert_eq!(links[0].workspace_id, workspace_id);
    }

    #[tokio::test]
    async fn orchestrator_prompt_routes_return_single_wrapped_envelopes() {
        use api_types::UpdateOrchestratorPromptRequest;
        use axum::{
            Router,
            body::{Body, to_bytes},
            extract::{Json, Path, State},
            http::{Request, StatusCode},
            routing::get,
        };
        use serde_json::{Value, json};
        use tower::ServiceExt;

        async fn put_prompt(
            State(pool): State<SqlitePool>,
            Path(id): Path<Uuid>,
            Json(req): Json<UpdateOrchestratorPromptRequest>,
        ) -> Result<impl axum::response::IntoResponse, crate::error::ApiError> {
            super::put_project_orchestrator_prompt_with_pool(&pool, id, req).await
        }

        async fn get_prompt(
            State(pool): State<SqlitePool>,
            Path(id): Path<Uuid>,
        ) -> Result<impl axum::response::IntoResponse, crate::error::ApiError> {
            super::get_project_orchestrator_prompt_with_pool(&pool, id).await
        }

        async fn resolve_prompt(
            State(pool): State<SqlitePool>,
            Path(id): Path<Uuid>,
        ) -> Result<impl axum::response::IntoResponse, crate::error::ApiError> {
            super::resolve_project_orchestrator_prompt_with_pool(&pool, id).await
        }

        let pool = pool().await;
        let project_id = Uuid::new_v4();
        DbProject::create(
            &pool,
            NewProject {
                id: project_id,
                name: "Prompt test",
                key: Some("PROMPT"),
                color: "#6366f1",
                sort_order: 0,
                default_agent_working_dir: None,
                parent_id: None,
            },
        )
        .await
        .unwrap();

        let app = Router::new()
            .route(
                "/api/projects/{id}/orchestrator-prompt",
                axum::routing::put(put_prompt).get(get_prompt),
            )
            .route(
                "/api/projects/{id}/orchestrator-prompt/resolve",
                get(resolve_prompt),
            )
            .with_state(pool);

        let put_response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/projects/{project_id}/orchestrator-prompt"))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({ "orchestrator_prompt": "Ship safely" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(put_response.status(), StatusCode::OK);
        let put_body: Value = serde_json::from_slice(
            &to_bytes(put_response.into_body(), usize::MAX)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(put_body["data"]["project_id"], json!(project_id));
        assert_eq!(put_body["data"]["orchestrator_prompt"], "Ship safely");
        assert!(put_body["data"].get("data").is_none());

        let get_response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/projects/{project_id}/orchestrator-prompt"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(get_response.status(), StatusCode::OK);
        let get_body: Value = serde_json::from_slice(
            &to_bytes(get_response.into_body(), usize::MAX)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(get_body["data"]["project_id"], json!(project_id));
        assert_eq!(get_body["data"]["orchestrator_prompt"], "Ship safely");
        assert!(get_body["data"].get("data").is_none());

        let resolve_response = app
            .oneshot(
                Request::builder()
                    .uri(format!(
                        "/api/projects/{project_id}/orchestrator-prompt/resolve"
                    ))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resolve_response.status(), StatusCode::OK);
        let resolve_body: Value = serde_json::from_slice(
            &to_bytes(resolve_response.into_body(), usize::MAX)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(resolve_body["data"]["project_id"], json!(project_id));
        // ADR-016 (stack amendment): resolve no longer returns the raw
        // walked value — it returns the rendered stack (preamble +
        // labeled sections). For a root project with its own prompt and
        // no parent, the stack is exactly one `[Project: …]` section.
        let resolved_prompt = resolve_body["data"]["orchestrator_prompt"]
            .as_str()
            .expect("orchestrator_prompt must be a JSON string (the rendered stack)");
        assert!(
            resolved_prompt.contains("[Project: Ship safely]"),
            "root-only stack must contain the Project section; got:\n{resolved_prompt}"
        );
        assert!(
            !resolved_prompt.contains("[Board:"),
            "no board scope here → no Board section; got:\n{resolved_prompt}"
        );
        assert!(resolved_prompt.contains("MANDATORY"));
        assert!(resolved_prompt.contains("<orchestrator_prompt_stack>"));
        assert_eq!(resolve_body["data"]["source_project_id"], json!(project_id));
        assert_eq!(resolve_body["data"]["source"], "self");
        assert!(resolve_body["data"].get("data").is_none());
    }

    /// B-1 regression: the MCP `create_issue` path must produce a chain-prefixed
    /// key for nested projects, not a leaf key. `derive_key_chain` is the single
    /// function the handler relies on now; assert it walks the parent chain.
    #[tokio::test]
    async fn mcp_create_issue_uses_chain_key_for_nested_projects() {
        clear_key_chain_cache();
        let pool = pool().await;
        let root_id = Uuid::new_v4();
        let sub_id = Uuid::new_v4();
        let leaf_id = Uuid::new_v4();

        DbProject::create(
            &pool,
            NewProject {
                id: root_id,
                name: "Acme",
                key: Some("ACME"),
                color: "#6366f1",
                sort_order: 0,
                default_agent_working_dir: None,
                parent_id: None,
            },
        )
        .await
        .unwrap();
        DbProject::create(
            &pool,
            NewProject {
                id: sub_id,
                name: "Sub",
                key: Some("SUB"),
                color: "#6366f1",
                sort_order: 0,
                default_agent_working_dir: None,
                parent_id: Some(root_id),
            },
        )
        .await
        .unwrap();
        DbProject::create(
            &pool,
            NewProject {
                id: leaf_id,
                name: "X",
                key: Some("X"),
                color: "#6366f1",
                sort_order: 0,
                default_agent_working_dir: None,
                parent_id: Some(sub_id),
            },
        )
        .await
        .unwrap();

        let root_key = derive_key_chain(&pool, root_id).await.unwrap();
        let sub_key = derive_key_chain(&pool, sub_id).await.unwrap();
        let leaf_key = derive_key_chain(&pool, leaf_id).await.unwrap();

        assert_eq!(root_key, "ACME");
        assert_eq!(sub_key, "ACME-SUB");
        assert_eq!(leaf_key, "ACME-SUB-X");
    }

    /// A board's lanes: `lanes[i][j]` is the j-th card of lane i, chained
    /// `card0 -blocking-> card1 -> card2 -> ...` within the lane and sharing no
    /// edge across lanes (that absence of an edge is the parallelism).
    struct Board {
        project_id: Uuid,
        lanes: Vec<Vec<Uuid>>,
    }

    /// Seed `lanes` × `cards_per_lane` issues in a fresh project, chained by
    /// `blocking` edges inside each lane.
    async fn seed_board(
        pool: &SqlitePool,
        key: &str,
        lanes: usize,
        cards_per_lane: usize,
    ) -> Board {
        use super::{DbIssue, DbIssueRelationship, DbProjectStatus};
        use db::models::issue::NewIssue;

        clear_key_chain_cache();
        let project_id = Uuid::new_v4();
        DbProject::create(
            pool,
            NewProject {
                id: project_id,
                name: key,
                key: Some(key),
                color: "#6366f1",
                sort_order: 0,
                default_agent_working_dir: None,
                parent_id: None,
            },
        )
        .await
        .unwrap();

        let status_id = Uuid::new_v4();
        DbProjectStatus::create(
            pool, status_id, project_id, "Todo", "#94a3b8", 0, false, false,
        )
        .await
        .unwrap();

        let mut board = Board {
            project_id,
            lanes: Vec::new(),
        };
        for lane in 0..lanes {
            let mut cards = Vec::new();
            for card in 0..cards_per_lane {
                let id = Uuid::new_v4();
                DbIssue::create(
                    pool,
                    NewIssue {
                        id,
                        project_id,
                        status_id,
                        title: &format!("{key} lane {lane} card {card}"),
                        description: None,
                        priority: None,
                        start_date: None,
                        target_date: None,
                        completed_at: None,
                        sort_order: card as f64,
                        parent_issue_id: None,
                        parent_issue_sort_order: None,
                        extension_metadata: "{}",
                        key,
                    },
                )
                .await
                .unwrap();
                cards.push(id);
            }
            for pair in cards.windows(2) {
                DbIssueRelationship::create(pool, Uuid::new_v4(), pair[0], pair[1], "blocking")
                    .await
                    .unwrap();
            }
            board.lanes.push(cards);
        }
        board
    }

    /// The route under test, wired to a bare pool the way the real handler is
    /// wired to the deployment's pool.
    fn relationships_app(pool: SqlitePool) -> axum::Router {
        use api_types::ListIssueRelationshipsQuery;
        use axum::{
            Router,
            extract::{Query, State},
            routing::get,
        };

        async fn list_rels(
            State(pool): State<SqlitePool>,
            Query(q): Query<ListIssueRelationshipsQuery>,
        ) -> Result<impl axum::response::IntoResponse, crate::error::ApiError> {
            super::list_issue_relationships_with_pool(&pool, q).await
        }

        Router::new()
            .route("/api/issue-relationships", get(list_rels))
            .with_state(pool)
    }

    async fn get_json(
        app: &axum::Router,
        uri: &str,
    ) -> (axum::http::StatusCode, serde_json::Value) {
        use axum::{
            body::{Body, to_bytes},
            http::Request,
        };
        use tower::ServiceExt;

        let response = app
            .clone()
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body = serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null);
        (status, body)
    }

    /// VIBE-3: the lane dependency gate must be able to read a board's whole
    /// edge set in ONE call. 3 lanes × 4 cards = 9 `blocking` edges; a second
    /// project's edges must not leak in.
    #[tokio::test]
    async fn project_scope_returns_the_whole_edge_set_in_one_call() {
        use axum::http::StatusCode;

        let pool = pool().await;
        let board = seed_board(&pool, "LANE", 3, 4).await;
        let other = seed_board(&pool, "OTHER", 2, 3).await;
        let app = relationships_app(pool);

        let (status, body) = get_json(
            &app,
            &format!("/api/issue-relationships?project_id={}", board.project_id),
        )
        .await;
        assert_eq!(status, StatusCode::OK);

        let rows = body["data"]["issue_relationships"].as_array().unwrap();
        // 3 lanes × (4 cards - 1) chain edges.
        assert_eq!(rows.len(), 9, "whole edge set in one call; got {rows:#?}");

        let mut got: Vec<(Uuid, Uuid)> = rows
            .iter()
            .map(|r| {
                (
                    serde_json::from_value(r["issue_id"].clone()).unwrap(),
                    serde_json::from_value(r["related_issue_id"].clone()).unwrap(),
                )
            })
            .collect();
        let mut expected: Vec<(Uuid, Uuid)> = board
            .lanes
            .iter()
            .flat_map(|lane| lane.windows(2).map(|p| (p[0], p[1])))
            .collect();
        got.sort();
        expected.sort();
        assert_eq!(got, expected, "edges must be this project's chains exactly");

        let other_cards: Vec<Uuid> = other.lanes.into_iter().flatten().collect();
        assert!(
            !got.iter()
                .any(|(a, b)| other_cards.contains(a) || other_cards.contains(b)),
            "another project's edges must not leak into a project-scoped read"
        );
    }

    /// The pre-existing `?issue_id=` contract is load-bearing for its current
    /// caller: OUTGOING rows only (`WHERE issue_id = ?`), same envelope, same
    /// row fields. Adding `?project_id=` must not move any of it.
    #[tokio::test]
    async fn issue_scope_response_shape_is_unchanged() {
        use axum::http::StatusCode;
        use serde_json::json;

        let pool = pool().await;
        let board = seed_board(&pool, "PIN", 1, 3).await;
        let app = relationships_app(pool);
        // The middle card: blocked by card 0, blocking card 2. Only the
        // outgoing edge may come back.
        let (a, b, c) = (board.lanes[0][0], board.lanes[0][1], board.lanes[0][2]);

        let (status, body) =
            get_json(&app, &format!("/api/issue-relationships?issue_id={b}")).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["success"], json!(true));

        let rows = body["data"]["issue_relationships"].as_array().unwrap();
        assert_eq!(
            rows.len(),
            1,
            "outgoing rows only — the a->b edge is not b's"
        );
        let row = rows[0].as_object().unwrap();
        let mut keys: Vec<&str> = row.keys().map(String::as_str).collect();
        keys.sort();
        assert_eq!(
            keys,
            [
                "created_at",
                "id",
                "issue_id",
                "related_issue_id",
                "relationship_type"
            ],
            "row fields are the frozen wire shape"
        );
        assert_eq!(row["issue_id"], json!(b));
        assert_eq!(row["related_issue_id"], json!(c));
        assert_eq!(row["relationship_type"], json!("blocking"));
        assert_ne!(row["issue_id"], json!(a));

        // Exactly one scope: neither and both are caller errors, not an
        // unscoped table read.
        let (status, _) = get_json(&app, "/api/issue-relationships").await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        let (status, _) = get_json(
            &app,
            &format!(
                "/api/issue-relationships?issue_id={b}&project_id={}",
                board.project_id
            ),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    /// The kanban router must build without a matchit path conflict (e.g.
    /// `/issues/search` static vs `/issues/{id}` param).
    #[test]
    fn router_builds_without_route_conflicts() {
        // Router construction panics on conflict; just ensure the route table
        // assembles. We can't build a DeploymentImpl here, so re-declare the
        // same paths to exercise matchit.
        let _r: axum::Router<()> = axum::Router::new()
            .route("/issues", axum::routing::get(|| async {}))
            .route("/issues/search", axum::routing::post(|| async {}))
            .route("/issues/{id}", axum::routing::get(|| async {}))
            .route(
                "/issues/{id}/pull-requests",
                axum::routing::get(|| async {}),
            )
            .route(
                "/projects/{id}/orchestrator-prompt",
                axum::routing::get(|| async {}).put(|| async {}),
            )
            .route(
                "/projects/{id}/orchestrator-prompt/resolve",
                axum::routing::get(|| async {}),
            );
    }

    /// ADR-016: `resolve_source_kind` is the branchy bit of the resolve
    /// handler — it must correctly distinguish `Self_` (local row supplied
    /// the prompt), `Ancestor` (an ancestor did), and `Default` (no prompt
    /// at any scope). The mapping now uses ONLY `(path_id,
    /// source_project_id)` — no second `find_by_id` call — so the test
    /// verifies that contract.
    #[tokio::test]
    async fn global_orchestrator_prompt_applies_to_all_projects() {
        use super::{
            ApiError, ApiResponse, Json, Path, ResolvedOrchestratorPromptResponse, ResponseJson,
            State, UpdateOrchestratorPromptRequest,
        };
        use axum::{
            Router,
            body::{Body, to_bytes},
            http::{Request, StatusCode},
            routing::get,
        };
        use serde_json::{Value, json};
        use tower::ServiceExt;

        let pool = pool().await;
        let p1 = Uuid::new_v4();
        let p2 = Uuid::new_v4();
        for (id, name) in [(p1, "One"), (p2, "Two")] {
            DbProject::create(
                &pool,
                NewProject {
                    id,
                    name,
                    key: None,
                    color: "#6366f1",
                    sort_order: 0,
                    default_agent_working_dir: None,
                    parent_id: None,
                },
            )
            .await
            .unwrap();
            if id == p1 {
                DbProject::update_orchestrator_prompt(&pool, p1, "first project")
                    .await
                    .unwrap();
            }
        }
        assert!(
            DbProject::find_by_id(&pool, p2)
                .await
                .unwrap()
                .unwrap()
                .orchestrator_prompt
                .is_empty()
        );
        DbProject::update_orchestrator_prompt(&pool, p1, "")
            .await
            .unwrap();
        DbProject::update_orchestrator_prompt(&pool, p2, "project two only")
            .await
            .unwrap();

        async fn get_global(
            State(pool): State<SqlitePool>,
        ) -> Result<ResponseJson<ApiResponse<api_types::GlobalOrchestratorPromptResponse>>, ApiError>
        {
            super::get_global_orchestrator_prompt_with_pool(&pool).await
        }
        async fn put_global(
            State(pool): State<SqlitePool>,
            Json(req): Json<UpdateOrchestratorPromptRequest>,
        ) -> Result<ResponseJson<ApiResponse<api_types::GlobalOrchestratorPromptResponse>>, ApiError>
        {
            super::put_global_orchestrator_prompt_with_pool(&pool, req).await
        }
        async fn resolve_prompt(
            State(pool): State<SqlitePool>,
            Path(id): Path<Uuid>,
        ) -> Result<ResponseJson<ApiResponse<ResolvedOrchestratorPromptResponse>>, ApiError>
        {
            super::resolve_project_orchestrator_prompt_with_pool(&pool, id).await
        }

        let app = Router::new()
            .route(
                "/api/orchestrator-prompt/global",
                get(get_global).put(put_global),
            )
            .route(
                "/api/projects/{id}/orchestrator-prompt/resolve",
                get(resolve_prompt),
            )
            .with_state(pool);

        let put_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/orchestrator-prompt/global")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({ "orchestrator_prompt": "require tags" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(put_resp.status(), StatusCode::OK);

        let r1: Value = serde_json::from_slice(
            &to_bytes(
                app.clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!("/api/projects/{p1}/orchestrator-prompt/resolve"))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap()
                    .into_body(),
                usize::MAX,
            )
            .await
            .unwrap(),
        )
        .unwrap();
        assert_eq!(r1["data"]["source"], "ancestor");
        assert!(r1["data"]["source_project_id"].is_null());
        assert!(
            r1["data"]["orchestrator_prompt"]
                .as_str()
                .unwrap()
                .contains("[Global: require tags]")
        );

        let r2: Value = serde_json::from_slice(
            &to_bytes(
                app.oneshot(
                    Request::builder()
                        .uri(format!("/api/projects/{p2}/orchestrator-prompt/resolve"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap()
                .into_body(),
                usize::MAX,
            )
            .await
            .unwrap(),
        )
        .unwrap();
        assert_eq!(r2["data"]["source"], "self");
        assert_eq!(r2["data"]["source_project_id"], json!(p2));
        let p2_text = r2["data"]["orchestrator_prompt"].as_str().unwrap();
        assert!(
            p2_text.find("[Project: project two only]").unwrap()
                < p2_text.find("[Global: require tags]").unwrap()
        );
    }

    #[test]
    fn resolve_source_kind_maps_path_and_source_to_wire_enum() {
        use api_types::OrchestratorPromptSource;
        let path_id = Uuid::new_v4();
        let ancestor_id = Uuid::new_v4();

        assert!(matches!(
            super::resolve_source_kind(path_id, Some(path_id), true),
            OrchestratorPromptSource::Self_
        ));

        assert!(matches!(
            super::resolve_source_kind(path_id, Some(ancestor_id), true),
            OrchestratorPromptSource::Ancestor
        ));

        assert!(matches!(
            super::resolve_source_kind(path_id, None, true),
            OrchestratorPromptSource::Ancestor
        ));

        assert!(matches!(
            super::resolve_source_kind(path_id, None, false),
            OrchestratorPromptSource::Default
        ));

        // Wire shape: the JSON value of `Self_` MUST rename to `"self"`
        // (per ADR). Other variants lowercase naturally.
        assert_eq!(
            serde_json::to_value(OrchestratorPromptSource::Self_).unwrap(),
            serde_json::json!("self")
        );
        assert_eq!(
            serde_json::to_value(OrchestratorPromptSource::Ancestor).unwrap(),
            serde_json::json!("ancestor")
        );
        assert_eq!(
            serde_json::to_value(OrchestratorPromptSource::Default).unwrap(),
            serde_json::json!("default")
        );
    }

    #[tokio::test]
    async fn project_token_usage_returns_snapshot_for_existing_project() {
        use super::{ApiError, ApiResponse, Path, ResponseJson, State};
        use axum::{
            Router,
            body::{Body, to_bytes},
            http::{Request, StatusCode},
            routing::get,
        };
        use serde_json::Value;
        use tower::ServiceExt;

        let pool = pool().await;
        let project_id = Uuid::new_v4();
        DbProject::create(
            &pool,
            NewProject {
                id: project_id,
                name: "Demo",
                key: None,
                color: "#000000",
                sort_order: 0,
                default_agent_working_dir: None,
                parent_id: None,
            },
        )
        .await
        .unwrap();

        async fn get_usage(
            State(pool): State<SqlitePool>,
            Path(id): Path<Uuid>,
        ) -> Result<
            ResponseJson<ApiResponse<services::services::remediation::usage::ProjectUsageSnapshot>>,
            ApiError,
        > {
            super::project_token_usage_with_pool(&pool, id).await
        }

        let app = Router::new()
            .route("/api/projects/{id}/token-usage", get(get_usage))
            .with_state(pool);

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/projects/{project_id}/token-usage"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body: Value =
            serde_json::from_slice(&to_bytes(resp.into_body(), usize::MAX).await.unwrap()).unwrap();
        assert_eq!(body["success"], true);
        assert_eq!(body["data"]["project_id"], serde_json::json!(project_id));
        assert_eq!(body["data"]["hourly"].as_array().unwrap().len(), 24);

        let missing_resp = app
            .oneshot(
                Request::builder()
                    .uri(format!("/api/projects/{}/token-usage", Uuid::new_v4()))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing_resp.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn plan_first_v2_captain_scope_denied_exit_plan_and_owner_override() {
        use axum::http::HeaderMap;
        use services::services::{plan_first, queued_message::QueuedMessageService};

        let pool = pool().await;
        let project = Uuid::new_v4();
        let status = Uuid::new_v4();
        let issue = Uuid::new_v4();
        let crew_ws = Uuid::new_v4();
        let captain_ws = Uuid::new_v4();
        let sess_id = Uuid::new_v4();
        let exec_id = Uuid::new_v4();

        sqlx::query("INSERT INTO projects(id,name,key) VALUES(?1,'PlanV2','PV2')")
            .bind(project)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO project_statuses(id,project_id,name,color) VALUES(?1,?2,'Working','#888')",
        )
        .bind(status)
        .bind(project)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO issues(id,project_id,issue_number,simple_id,status_id,title) VALUES(?1,?2,1,'PV2-1',?3,'Card')")
            .bind(issue)
            .bind(project)
            .bind(status)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO workspaces(id,branch) VALUES(?1,'crew')")
            .bind(crew_ws)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO workspaces(id,branch,kind,captain_project_id) VALUES(?1,'captain','orchestrator',?2)")
            .bind(captain_ws)
            .bind(project)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO issue_workspaces(id,issue_id,workspace_id) VALUES(?1,?2,?1)")
            .bind(crew_ws)
            .bind(issue)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO sessions(id,workspace_id) VALUES(?1,?2)")
            .bind(sess_id)
            .bind(crew_ws)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO execution_processes(id,session_id,status,run_reason) VALUES(?1,?2,'running','codingagent')")
            .bind(exec_id)
            .bind(sess_id)
            .execute(&pool)
            .await
            .unwrap();

        // Header enforcement for Owner Override route.
        assert!(!super::has_owner_plan_review_header(&HeaderMap::new()));
        let mut owner_headers = HeaderMap::new();
        owner_headers.insert("x-hivekanban-owner-action", "plan-review".parse().unwrap());
        assert!(super::has_owner_plan_review_header(&owner_headers));

        // Captain scope accepts active orchestrator workspace, rejects crew workspace.
        assert!(
            super::authorize_captain_workspace(&pool, issue, captain_ws)
                .await
                .unwrap()
        );
        assert!(
            !super::authorize_captain_workspace(&pool, issue, crew_ws)
                .await
                .unwrap()
        );

        // Denied ExitPlanMode resets `captain_review` / `awaiting_approval` back to `planning`.
        sqlx::query("UPDATE issues SET extension_metadata=?1 WHERE id=?2")
            .bind(
                serde_json::json!({
                    "plan_workflow": {
                        "enabled": true,
                        "status": "captain_review",
                        "snapshot": {
                            "workspace": crew_ws,
                            "execution": exec_id,
                            "revision": "hash-1",
                            "bases": []
                        }
                    }
                })
                .to_string(),
            )
            .bind(issue)
            .execute(&pool)
            .await
            .unwrap();
        plan_first::reset_for_denied_exit_plan(&pool, exec_id)
            .await
            .unwrap();
        let reset_status: String = sqlx::query_scalar(
            "SELECT json_extract(extension_metadata,'$.plan_workflow.status') FROM issues WHERE id=?1",
        )
        .bind(issue)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(reset_status, "planning");

        // `QueuedMessageService::clear_session` supports `clear_queue: true` path.
        let qms = QueuedMessageService::new();
        qms.enqueue_message(
            sess_id,
            db::models::scratch::DraftFollowUpData {
                discuss_plan: None,
                message: "stale".into(),
                executor_config: executors::profile::ExecutorConfig::new(
                    executors::executors::BaseCodingAgent::ClaudeCode,
                ),
            },
        );
        assert!(qms.has_queued(sess_id));
        qms.clear_session(sess_id);
        assert!(!qms.has_queued(sess_id));
    }

    #[test]
    fn approval_hands_off_full_plan_and_review_without_truncation() {
        let plan = "Mẫu giao diện 🐝".repeat(12000);
        let prompt = super::plan_decision_prompt(
            true,
            Some("Chọn A"),
            "BOTT-177",
            "Bot Brain",
            Some("Đã kiểm tra"),
            &plan,
        );
        for part in [
            "BOTT-177",
            "Bot Brain",
            "Chọn A",
            "Đã kiểm tra",
            "mockup.html",
            "mockup-notes.md",
        ] {
            assert!(prompt.contains(part));
        }
        assert!(prompt.contains("stop for review before editing source"));
        assert!(prompt.ends_with(&plan));
        let replan =
            super::plan_decision_prompt(false, Some("Sửa A"), "BOTT-177", "Bot Brain", None, &plan);
        assert!(
            replan.contains("Do not implement")
                && replan.contains("Sửa A")
                && replan.ends_with(&plan)
        );
    }

    #[tokio::test]
    async fn approval_preserves_draft_text_and_only_updates_target_session() {
        use db::models::scratch::{
            CreateScratch, DraftFollowUpData, Scratch, ScratchPayload, ScratchType,
        };
        use executors::{
            executors::BaseCodingAgent::Antigravity, model_selector::PermissionPolicy,
            profile::ExecutorConfig,
        };
        let pool = pool().await;
        let session = Uuid::new_v4();
        let other = Uuid::new_v4();
        let mut plan = ExecutorConfig::new(Antigravity);
        plan.variant = Some("PLAN".into());
        plan.model_id = Some("gemini-pro-orchestrator".into());
        let mut implementation = ExecutorConfig::new(Antigravity);
        implementation.permission_policy = Some(PermissionPolicy::Auto);
        for id in [session, other] {
            Scratch::create(
                &pool,
                id,
                &CreateScratch {
                    payload: ScratchPayload::DraftFollowUp(DraftFollowUpData {
                        discuss_plan: None,
                        message: "Bản nháp".into(),
                        executor_config: plan.clone(),
                    }),
                },
            )
            .await
            .unwrap();
        }
        super::update_implementation_draft(&pool, session, &implementation)
            .await
            .unwrap();
        for (id, expected) in [(session, implementation), (other, plan)] {
            let scratch = Scratch::find_by_id(&pool, id, &ScratchType::DraftFollowUp)
                .await
                .unwrap()
                .unwrap();
            let ScratchPayload::DraftFollowUp(draft) = scratch.payload else {
                panic!()
            };
            assert_eq!(draft.message, "Bản nháp");
            assert_eq!(draft.executor_config, expected);
        }
    }

    #[test]
    fn approval_uses_only_default_and_never_silently_switches_to_captain_dev() {
        use executors::{
            executors::BaseCodingAgent::Codex, model_selector::PermissionPolicy::Auto,
            profile::ExecutorConfigs,
        };
        for (sandbox, plan, allowed) in [
            ("workspace-write", false, true),
            ("workspace-write", true, false),
            ("read-only", false, false),
        ] {
            let mut profiles: ExecutorConfigs =
                serde_json::from_value(serde_json::json!({"executors":{"CODEX":{
                    "DEFAULT":{"CODEX":{"sandbox":sandbox,"plan":plan}},
                    "CAPTAIN_DEV":{"CODEX":{"sandbox":"workspace-write"}}
                }}}))
                .unwrap();
            assert_eq!(
                super::implementation_config(Codex, None, Some(Auto), &profiles).is_ok(),
                allowed
            );
            profiles.executors.clear();
            assert!(super::implementation_config(Codex, None, Some(Auto), &profiles).is_err());
        }
    }

    #[test]
    fn approval_resets_planning_overrides_for_every_executor() {
        use executors::{
            model_selector::PermissionPolicy as Policy,
            profile::{ExecutorConfig, ExecutorConfigs},
        };
        let profiles = ExecutorConfigs::from_defaults();
        for &agent in profiles.executors.keys() {
            let mut planner = ExecutorConfig::new(agent);
            planner.variant = Some("PLAN".into());
            planner.model_id = Some("planner-model".into());
            planner.agent_id = Some("planner-mode".into());
            planner.reasoning_id = Some("high".into());
            planner.permission_policy = Some(Policy::Plan);
            for selected in [None, Some(agent)] {
                let mut cfg =
                    super::implementation_config(planner.executor, selected, None, &profiles)
                        .unwrap();
                executors::permissions::resolve(&mut cfg, Some(&planner), false, &profiles)
                    .unwrap();
                let mut expected = ExecutorConfig::new(agent);
                expected.permission_policy = Some(Policy::Auto);
                assert_eq!(cfg, expected);
            }
        }
    }

    #[test]
    fn approval_respects_explicit_switch_and_permission_policy() {
        use executors::{
            executors::BaseCodingAgent as Agent, model_selector::PermissionPolicy as Policy,
            profile::ExecutorConfigs,
        };
        let profiles = ExecutorConfigs::from_defaults();
        let approve = |agent, policy| {
            super::implementation_config(Agent::Antigravity, agent, Some(policy), &profiles)
        };
        let agy = approve(None, Policy::Supervised).unwrap();
        assert_eq!(agy.executor, Agent::Antigravity);
        assert_eq!(agy.permission_policy, Some(Policy::Supervised));
        assert!(approve(None, Policy::Plan).is_err());
        let switched = approve(Some(Agent::Codex), Policy::Supervised).unwrap();
        assert_eq!(switched.executor, Agent::Codex);
        assert_eq!(switched.variant, None);
        assert_eq!(switched.model_id, None);
        assert_eq!(switched.permission_policy, Some(Policy::Supervised));
    }

    #[test]
    fn approval_defaults_to_profile_permissions() {
        use executors::{
            executors::BaseCodingAgent, model_selector::PermissionPolicy, profile::ExecutorConfigs,
        };
        let profiles:ExecutorConfigs=serde_json::from_value(serde_json::json!({"executors":{"CLAUDE_CODE":{"DEFAULT":{"CLAUDE_CODE":{"approvals":true}}}}})).unwrap();
        let cfg = super::implementation_config(BaseCodingAgent::ClaudeCode, None, None, &profiles)
            .unwrap();
        assert_eq!(cfg.permission_policy, Some(PermissionPolicy::Supervised));
    }
}
