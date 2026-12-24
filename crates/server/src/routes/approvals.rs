use std::{
    collections::{HashMap, HashSet},
    sync::{Mutex, OnceLock},
};

use axum::{
    Router,
    extract::{State, ws::Message},
    http::StatusCode,
    response::{IntoResponse, Json as ResponseJson},
    routing::{get, post},
};
use deployment::Deployment;
use futures_util::StreamExt;
use serde::Deserialize;
use services::services::approvals::{ApprovalDetails, ApprovalInfo};
use utils::approvals::{APPROVAL_TIMEOUT_SECONDS, ApprovalQuestion, ApprovalRequest};
use utils::{
    approvals::{ApprovalOutcome, ApprovalResponse},
    log_msg::LogMsg,
    response::ApiResponse,
};
use uuid::Uuid;

use crate::{
    DeploymentImpl,
    middleware::signed_ws::{MaybeSignedWebSocket, SignedWsUpgrade},
};

static HEADED_SESSION_APPROVED: OnceLock<Mutex<HashMap<Uuid, HashSet<String>>>> = OnceLock::new();

fn headed_session_approved_map() -> &'static Mutex<HashMap<Uuid, HashSet<String>>> {
    HEADED_SESSION_APPROVED.get_or_init(|| Mutex::new(HashMap::new()))
}

fn is_headed_session_tool_approved(execution_process_id: Uuid, tool_name: &str) -> bool {
    headed_session_approved_map()
        .lock()
        .ok()
        .is_some_and(|map| {
            map.get(&execution_process_id)
                .is_some_and(|tools| tools.contains(tool_name))
        })
}

fn record_headed_session_approval(execution_process_id: Uuid, tool_name: &str) {
    if let Ok(mut map) = headed_session_approved_map().lock() {
        map.entry(execution_process_id)
            .or_default()
            .insert(tool_name.to_string());
    }
}

/// Subset of the Claude Code `PreToolUse` hook payload (delivered on the hook's
/// stdin) that the headed approval bridge needs. Extra fields are ignored.
#[derive(Debug, Deserialize)]
struct HeadedHookPayload {
    #[serde(default)]
    tool_name: String,
    #[serde(default)]
    tool_use_id: Option<String>,
    /// The tool's arguments. For `AskUserQuestion` this carries `questions[]`;
    /// for `ExitPlanMode` it carries `plan`. Round-tripped (plus injected
    /// answers) back as `updatedInput` so the agent proceeds with the result.
    #[serde(default)]
    tool_input: serde_json::Value,
}

/// Build a Claude `PreToolUse` hook decision (the exact JSON the CLI reads back
/// from the hook command's stdout). `decision` is "allow" | "deny" | "ask".
fn hook_decision(decision: &str, reason: Option<&str>) -> serde_json::Value {
    let mut out = serde_json::json!({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": decision,
        }
    });
    if let Some(reason) = reason
        && let Some(obj) = out["hookSpecificOutput"].as_object_mut()
    {
        obj.insert(
            "permissionDecisionReason".to_string(),
            serde_json::Value::String(reason.to_string()),
        );
    }
    out
}

/// `allow` decision that also replaces the tool input via `updatedInput` (the
/// PreToolUse mechanism for answering `AskUserQuestion` / round-tripping an
/// `ExitPlanMode` plan). Only attaches `updatedInput` when it is an object —
/// Claude rejects a non-object here, and tools with no input just get a plain
/// allow.
fn hook_allow_with_input(updated_input: serde_json::Value) -> serde_json::Value {
    let mut out = hook_decision("allow", None);
    if updated_input.is_object()
        && let Some(obj) = out["hookSpecificOutput"].as_object_mut()
    {
        obj.insert("updatedInput".to_string(), updated_input);
    }
    out
}

/// Merge the operator's answers into the `AskUserQuestion` tool input as an
/// `answers` map (`question -> selected labels joined`), mirroring the headless
/// control-protocol path so the agent consumes them identically.
fn merge_question_answers(
    mut tool_input: serde_json::Value,
    answers: &[utils::approvals::QuestionAnswer],
) -> serde_json::Value {
    let answers_map: serde_json::Map<String, serde_json::Value> = answers
        .iter()
        .map(|qa| {
            (
                qa.question.clone(),
                serde_json::Value::String(qa.answer.join(", ")),
            )
        })
        .collect();
    let answers_value = serde_json::Value::Object(answers_map);
    match tool_input.as_object_mut() {
        Some(obj) => {
            obj.insert("answers".to_string(), answers_value);
            tool_input
        }
        None => serde_json::json!({ "answers": answers_value }),
    }
}

async fn resolve_execution_artifacts_dir(
    pool: &sqlx::SqlitePool,
    execution_process_id: Uuid,
) -> Option<std::path::PathBuf> {
    let ctx =
        db::models::execution_process::ExecutionProcess::load_context(pool, execution_process_id)
            .await
            .ok()?;
    if ctx.workspace.kind == Some(db::models::workspace::WorkspaceKind::Orchestrator) {
        return None;
    }
    let root = utils::path::artifacts_dir().ok()?;
    match db::models::issue_workspace::IssueWorkspace::find_issue_and_project_by_workspace(
        pool,
        ctx.workspace.id,
    )
    .await
    .ok()
    .flatten()
    {
        Some((issue_id, _)) => Some(
            root.join(issue_id.to_string())
                .join(ctx.workspace.id.to_string()),
        ),
        None => Some(root.join(ctx.workspace.id.to_string())),
    }
}

/// Headed (interactive tmux) approval bridge: a Claude `PreToolUse` command hook
/// POSTs its payload here and blocks on the response. We create an approval in
/// the SAME store the headless flow uses (so the existing WS stream + web UI +
/// `respond` endpoint drive it), wait for the operator's decision, then return
/// the hook-decision JSON that the CLI reads from the hook's stdout.
///
/// Fail-open: on any error we return `permissionDecision: "ask"` so Claude falls
/// back to its own in-TUI permission prompt rather than blocking forever.
async fn headed_approval_request(
    State(deployment): State<DeploymentImpl>,
    axum::extract::Path(execution_process_id): axum::extract::Path<Uuid>,
    ResponseJson(payload): ResponseJson<HeadedHookPayload>,
) -> ResponseJson<serde_json::Value> {
    let tool_name = if payload.tool_name.is_empty() {
        "tool".to_string()
    } else {
        payload.tool_name.clone()
    };

    tracing::info!(
        "headed approval requested: exec={execution_process_id} tool={tool_name} \
         tool_use_id={:?}",
        payload.tool_use_id
    );

    let tool_input = payload.tool_input.clone();

    if !matches!(tool_name.as_str(), "AskUserQuestion" | "ExitPlanMode")
        && is_headed_session_tool_approved(execution_process_id, &tool_name)
    {
        return ResponseJson(hook_allow_with_input(tool_input));
    }

    // Classify the interaction so the web UI / MCP can render and resolve it,
    // and so we return the right shape on `allow`:
    // - AskUserQuestion → question approval; answered via `updatedInput.answers`.
    // - ExitPlanMode    → plan approval; allow round-trips the full tool_input.
    // - anything else   → plain tool approval (Supervised mode).
    let details = match tool_name.as_str() {
        "AskUserQuestion" => {
            let questions = tool_input
                .get("questions")
                .and_then(|q| serde_json::from_value::<Vec<ApprovalQuestion>>(q.clone()).ok())
                .unwrap_or_default();
            ApprovalDetails::question(payload.tool_use_id.clone(), questions)
        }
        "ExitPlanMode" => {
            let pool = &deployment.db().pool;
            let managed=sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM execution_processes e JOIN sessions s ON e.session_id=s.id
                JOIN issue_workspaces l ON l.workspace_id=s.workspace_id JOIN issues i ON i.id=l.issue_id
                WHERE e.id=? AND json_extract(i.extension_metadata,'$.plan_workflow.enabled')=1)").bind(execution_process_id).fetch_one(pool).await.unwrap_or(true);
            let artifacts_dir = if managed {
                None
            } else {
                resolve_execution_artifacts_dir(pool, execution_process_id).await
            };
            let plan = executors::logs::resolve_and_mirror_exit_plan(
                artifacts_dir.as_deref(),
                &tool_input,
                None,
            );
            if let Some(body) = plan.as_deref()
                && let Ok(ctx) = db::models::execution_process::ExecutionProcess::load_context(
                    &deployment.db().pool,
                    execution_process_id,
                )
                .await
                && let Err(error) = services::services::plan_first::publish(
                    &deployment.db().pool,
                    ctx.workspace.id,
                    execution_process_id,
                    body,
                    None,
                )
                .await
            {
                tracing::warn!(%error,%execution_process_id,"Cannot publish headed plan");
            }
            ApprovalDetails::plan(payload.tool_use_id.clone(), plan)
        }
        _ => ApprovalDetails::tool(payload.tool_use_id.clone()),
    };

    // Keep the store deadline just under the hook timeout so a parked request
    // resolves (and the UI clears) before Claude kills the hook.
    let request = ApprovalRequest::new_with_timeout(
        tool_name.clone(),
        execution_process_id,
        APPROVAL_TIMEOUT_SECONDS - 60,
    );
    let outcome = match deployment
        .approvals()
        .create_and_wait_with_details(request, details)
        .await
    {
        Ok(outcome) => outcome,
        Err(e) => {
            tracing::warn!(
                "headed approval bridge failed for exec={execution_process_id}: {e}; \
                 falling back to in-TUI prompt"
            );
            return ResponseJson(hook_decision(
                "ask",
                Some("hivekanban approval unavailable"),
            ));
        }
    };

    let decision = match outcome {
        // Tool/plan approvals: allow and round-trip the original input (an
        // approved ExitPlanMode requires `updatedInput`; harmless for others).
        ApprovalOutcome::Approved {
            remember_for_session,
        } => {
            if remember_for_session.unwrap_or(false) && tool_name != "ExitPlanMode" {
                record_headed_session_approval(execution_process_id, &tool_name);
            }
            hook_allow_with_input(tool_input.clone())
        }
        ApprovalOutcome::Denied { reason } => hook_decision(
            "deny",
            Some(reason.as_deref().unwrap_or("Denied in hivekanban")),
        ),
        // Fail-open to the in-TUI prompt rather than hard-denying on timeout.
        ApprovalOutcome::TimedOut => hook_decision("ask", Some("Approval request timed out")),
        // Questionnaire answered: inject the answers and allow.
        ApprovalOutcome::Answered { answers } => {
            hook_allow_with_input(merge_question_answers(tool_input.clone(), &answers))
        }
    };

    ResponseJson(decision)
}

/// Read surface for pending approvals of one execution process, including the
/// inline question/plan content. Backs the MCP read path (MCP is an
/// out-of-process HTTP client and cannot read the in-process store directly).
async fn pending_approvals_for_execution(
    State(deployment): State<DeploymentImpl>,
    axum::extract::Path(execution_process_id): axum::extract::Path<Uuid>,
) -> ResponseJson<ApiResponse<Vec<ApprovalInfo>>> {
    let infos = deployment
        .approvals()
        .pending_infos_for_execution(execution_process_id);
    ResponseJson(ApiResponse::success(infos))
}

async fn respond_to_approval(
    State(deployment): State<DeploymentImpl>,
    axum::extract::Path(id): axum::extract::Path<String>,
    ResponseJson(request): ResponseJson<ApprovalResponse>,
) -> Result<ResponseJson<ApiResponse<ApprovalOutcome>>, StatusCode> {
    let service = deployment.approvals();

    let denied_plan_execution = if matches!(request.status, ApprovalOutcome::Denied { .. }) {
        service.pending_plan_execution(&id)
    } else {
        None
    };

    if matches!(request.status, ApprovalOutcome::Approved { .. })
        && let Some(execution) = service.pending_plan_execution(&id)
    {
        let gated:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1
            FROM execution_processes e
            JOIN sessions s ON s.id=e.session_id
            JOIN issue_workspaces l ON l.workspace_id=s.workspace_id
            JOIN issues i ON i.id=l.issue_id
            WHERE e.id=?
            AND json_extract(i.extension_metadata,'$.plan_workflow.enabled')=1
            AND json_extract(i.extension_metadata,'$.plan_workflow.status') IN ('planning','captain_review','awaiting_approval'))").bind(execution).fetch_one(&deployment.db().pool).await.map_err(|_|StatusCode::INTERNAL_SERVER_ERROR)?;
        if gated {
            return Err(StatusCode::CONFLICT);
        }
    }
    match service.respond(&id, request).await {
        Ok((outcome, _context)) => {
            if let Some(execution) = denied_plan_execution
                && let Err(e) = services::services::plan_first::reset_for_denied_exit_plan(
                    &deployment.db().pool,
                    execution,
                )
                .await
            {
                tracing::warn!(
                    execution_id = %execution,
                    error = %e,
                    "Failed to reset denied plan workflow state"
                );
            }
            Ok(ResponseJson(ApiResponse::success(outcome)))
        }
        Err(e) => {
            tracing::error!("Failed to respond to approval: {:?}", e);
            Err(StatusCode::INTERNAL_SERVER_ERROR)
        }
    }
}

async fn stream_approvals_ws(
    ws: SignedWsUpgrade,
    State(deployment): State<DeploymentImpl>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| async move {
        if let Err(e) = handle_approvals_ws(socket, deployment).await {
            tracing::warn!("approvals WS closed: {}", e);
        }
    })
}

async fn handle_approvals_ws(
    mut socket: MaybeSignedWebSocket,
    deployment: DeploymentImpl,
) -> anyhow::Result<()> {
    let mut stream = deployment.approvals().patch_stream();

    if let Some(snapshot_patch) = stream.next().await {
        socket
            .send(LogMsg::JsonPatch(snapshot_patch).to_ws_message_unchecked())
            .await?;
    } else {
        return Ok(());
    }
    socket.send(LogMsg::Ready.to_ws_message_unchecked()).await?;

    loop {
        tokio::select! {
            patch = stream.next() => {
                let Some(patch) = patch else {
                    break;
                };

                if socket
                    .send(LogMsg::JsonPatch(patch).to_ws_message_unchecked())
                    .await
                    .is_err()
                {
                    break;
                }
            }
            inbound = socket.recv() => {
                match inbound {
                    Ok(Some(Message::Close(_))) => break,
                    Ok(Some(_)) => {}
                    Ok(None) => break,
                    Err(error) => {
                        tracing::warn!("approvals WS receive error: {}", error);
                        break;
                    }
                }
            }
        }
    }

    Ok(())
}

pub(super) fn router() -> Router<DeploymentImpl> {
    Router::new()
        .route("/approvals/{id}/respond", post(respond_to_approval))
        .route("/approvals/stream/ws", get(stream_approvals_ws))
        .route(
            "/approvals/pending/{execution_process_id}",
            get(pending_approvals_for_execution),
        )
        .route(
            "/headed-approvals/{execution_process_id}/request",
            post(headed_approval_request),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hook_decision_shapes_match_claude_contract() {
        let allow = hook_decision("allow", None);
        assert_eq!(allow["hookSpecificOutput"]["hookEventName"], "PreToolUse");
        assert_eq!(allow["hookSpecificOutput"]["permissionDecision"], "allow");
        assert!(
            allow["hookSpecificOutput"]
                .get("permissionDecisionReason")
                .is_none()
        );

        let deny = hook_decision("deny", Some("nope"));
        assert_eq!(deny["hookSpecificOutput"]["permissionDecision"], "deny");
        assert_eq!(
            deny["hookSpecificOutput"]["permissionDecisionReason"],
            "nope"
        );
    }

    #[test]
    fn headed_hook_payload_tolerates_extra_fields() {
        let raw = r#"{
            "session_id":"s","transcript_path":"/t","cwd":"/c",
            "permission_mode":"default","hook_event_name":"PreToolUse",
            "tool_name":"Bash","tool_input":{"command":"ls"},
            "tool_use_id":"toolu_1"
        }"#;
        let parsed: HeadedHookPayload = serde_json::from_str(raw).unwrap();
        assert_eq!(parsed.tool_name, "Bash");
        assert_eq!(parsed.tool_use_id.as_deref(), Some("toolu_1"));
        assert_eq!(parsed.tool_input["command"], "ls");
    }

    #[test]
    fn headed_hook_payload_parses_askuserquestion_input() {
        let raw = r#"{
            "tool_name":"AskUserQuestion","tool_use_id":"toolu_1",
            "tool_input":{"questions":[
                {"question":"Pick","header":"H","multiSelect":true,
                 "options":[{"label":"A","description":"a"},{"label":"B"}]}
            ]}
        }"#;
        let parsed: HeadedHookPayload = serde_json::from_str(raw).unwrap();
        let qs: Vec<ApprovalQuestion> =
            serde_json::from_value(parsed.tool_input["questions"].clone()).unwrap();
        assert_eq!(qs.len(), 1);
        assert!(qs[0].multi_select);
        assert_eq!(qs[0].options.len(), 2);
        assert_eq!(qs[0].options[0].label, "A");
        assert_eq!(qs[0].options[1].description, None);
    }

    #[test]
    fn hook_allow_with_input_attaches_object_and_omits_non_object() {
        let with = hook_allow_with_input(serde_json::json!({ "plan": "do it" }));
        assert_eq!(with["hookSpecificOutput"]["permissionDecision"], "allow");
        assert_eq!(with["hookSpecificOutput"]["updatedInput"]["plan"], "do it");

        let without = hook_allow_with_input(serde_json::Value::Null);
        assert_eq!(without["hookSpecificOutput"]["permissionDecision"], "allow");
        assert!(without["hookSpecificOutput"].get("updatedInput").is_none());
    }

    #[test]
    fn merge_question_answers_injects_joined_labels() {
        let tool_input = serde_json::json!({ "questions": [{ "question": "Q1" }] });
        let answers = vec![
            utils::approvals::QuestionAnswer {
                question: "Q1".to_string(),
                answer: vec!["A".to_string(), "B".to_string()],
            },
            utils::approvals::QuestionAnswer {
                question: "Q2".to_string(),
                answer: vec!["only".to_string()],
            },
        ];
        let merged = merge_question_answers(tool_input, &answers);
        // Original input preserved …
        assert_eq!(merged["questions"][0]["question"], "Q1");
        // … plus the answers map (multi-select joined with ", ").
        assert_eq!(merged["answers"]["Q1"], "A, B");
        assert_eq!(merged["answers"]["Q2"], "only");
    }

    #[test]
    fn merge_question_answers_handles_non_object_input() {
        let merged = merge_question_answers(
            serde_json::Value::Null,
            &[utils::approvals::QuestionAnswer {
                question: "Q".to_string(),
                answer: vec!["X".to_string()],
            }],
        );
        assert_eq!(merged["answers"]["Q"], "X");
    }
}
