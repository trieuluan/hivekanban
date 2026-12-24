use std::{
    collections::{HashMap, HashSet, VecDeque},
    io,
    path::PathBuf,
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
};

use async_trait::async_trait;
use codex_app_server_protocol::{
    ClientInfo, ClientNotification, ClientRequest, CommandExecutionApprovalDecision,
    CommandExecutionRequestApprovalResponse, ConfigBatchWriteParams, ConfigEdit, ConfigReadParams,
    ConfigReadResponse, ConfigWriteResponse, DynamicToolCallOutputContentItem,
    DynamicToolCallResponse, FileChangeApprovalDecision, FileChangeRequestApprovalResponse,
    GetAccountParams, GetAccountRateLimitsResponse, GetAccountResponse, InitializeCapabilities,
    InitializeParams, InitializeResponse, ItemCompletedNotification, JSONRPCError,
    JSONRPCNotification, JSONRPCRequest, JSONRPCResponse, ListMcpServerStatusParams,
    ListMcpServerStatusResponse, McpServerElicitationAction, McpServerElicitationRequestResponse,
    McpServerStatusDetail, RequestId, ReviewStartParams, ReviewStartResponse, ReviewTarget,
    ServerRequest, ThreadCompactStartParams, ThreadCompactStartResponse, ThreadForkParams,
    ThreadForkResponse, ThreadItem, ThreadReadParams, ThreadReadResponse, ThreadResumeParams,
    ThreadResumeResponse, ThreadStartParams, ThreadStartResponse, ToolRequestUserInputAnswer,
    ToolRequestUserInputQuestion, ToolRequestUserInputResponse, TurnCompletedNotification,
    TurnStartParams, TurnStartResponse, TurnStatus, TurnSteerParams, TurnSteerResponse, UserInput,
};
use codex_protocol::{
    config_types::{CollaborationMode, ModeKind, Settings},
    openai_models::ReasoningEffort,
};
use futures::TryFutureExt;
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{self, Value};
use tokio::{
    io::{AsyncWrite, AsyncWriteExt, BufWriter},
    sync::Mutex,
};
use tokio_util::sync::CancellationToken;
use workspace_utils::approvals::{ApprovalStatus, QuestionStatus};

use super::jsonrpc::{JsonRpcCallbacks, JsonRpcPeer};
use crate::{
    approvals::{ExecutorApprovalError, ExecutorApprovalService},
    env::RepoContext,
    executors::{
        ExecutorError, SteerError, codex::normalize_logs::Approval, synthetic_user_steer_log_line,
    },
};

struct PendingPlan {
    text: String,
    item_id: String,
}

pub struct AppServerClient {
    image_files: Mutex<Vec<tempfile::TempPath>>,
    rpc: OnceLock<JsonRpcPeer>,
    log_writer: LogWriter,
    approvals: Option<Arc<dyn ExecutorApprovalService>>,
    thread_id: Mutex<Option<String>>,
    active_turn_id: Arc<Mutex<Option<String>>>,
    pending_feedback: Mutex<VecDeque<String>>,
    auto_approve: bool,
    plan_mode: bool,
    reasoning_effort: Option<ReasoningEffort>,
    artifacts_dir: Option<PathBuf>,
    approved_tools: Mutex<HashSet<String>>,
    resolved_model: OnceLock<String>,
    pending_plan: Mutex<Option<PendingPlan>>,
    repo_context: RepoContext,
    commit_reminder: bool,
    commit_reminder_prompt: String,
    commit_reminder_sent: AtomicBool,
    cancel: CancellationToken,
}

// An empty form confirms permission. Never fabricate form data or a login.
fn confirmation_only(request: &codex_app_server_protocol::McpServerElicitationRequest) -> bool {
    use codex_app_server_protocol::McpServerElicitationRequest::*;
    match request {
        Form {
            requested_schema, ..
        } => requested_schema.properties.is_empty(),
        OpenAiForm {
            requested_schema, ..
        }
        | OpenAiElicitationForm {
            requested_schema, ..
        } => requested_schema["properties"]
            .as_object()
            .is_some_and(|p| p.is_empty()),
        Url { .. } => false,
    }
}

impl AppServerClient {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        log_writer: LogWriter,
        approvals: Option<Arc<dyn ExecutorApprovalService>>,
        auto_approve: bool,
        plan_mode: bool,
        reasoning_effort: Option<ReasoningEffort>,
        artifacts_dir: Option<PathBuf>,
        repo_context: RepoContext,
        commit_reminder: bool,
        commit_reminder_prompt: String,
        cancel: CancellationToken,
    ) -> Arc<Self> {
        Arc::new(Self {
            image_files: Mutex::new(Vec::new()),
            rpc: OnceLock::new(),
            log_writer,
            approvals,
            auto_approve: auto_approve && !plan_mode,
            plan_mode,
            reasoning_effort,
            artifacts_dir,
            approved_tools: Mutex::new(HashSet::new()),
            resolved_model: OnceLock::new(),
            pending_plan: Mutex::new(None),
            thread_id: Mutex::new(None),
            active_turn_id: Arc::new(Mutex::new(None)),
            pending_feedback: Mutex::new(VecDeque::new()),
            repo_context,
            commit_reminder,
            commit_reminder_prompt,
            commit_reminder_sent: AtomicBool::new(false),
            cancel,
        })
    }

    pub fn connect(&self, peer: JsonRpcPeer) {
        let _ = self.rpc.set(peer);
    }

    pub fn set_resolved_model(&self, model: String) {
        let _ = self.resolved_model.set(model);
    }

    fn rpc(&self) -> &JsonRpcPeer {
        self.rpc.get().expect("Codex RPC peer not attached")
    }

    pub fn log_writer(&self) -> &LogWriter {
        &self.log_writer
    }

    pub async fn initialize(&self) -> Result<(), ExecutorError> {
        let request = ClientRequest::Initialize {
            request_id: self.next_request_id(),
            params: InitializeParams {
                client_info: ClientInfo {
                    name: "vibe-codex-executor".to_string(),
                    title: None,
                    version: env!("CARGO_PKG_VERSION").to_string(),
                },
                capabilities: Some(InitializeCapabilities {
                    experimental_api: true,
                    ..Default::default()
                }),
            },
        };

        self.send_request::<InitializeResponse>(request, "initialize")
            .await?;
        self.send_message(&ClientNotification::Initialized).await
    }

    pub async fn thread_start(
        &self,
        params: ThreadStartParams,
    ) -> Result<ThreadStartResponse, ExecutorError> {
        let request = ClientRequest::ThreadStart {
            request_id: self.next_request_id(),
            params,
        };
        self.send_request(request, "thread/start").await
    }

    pub async fn thread_resume(
        &self,
        params: ThreadResumeParams,
    ) -> Result<ThreadResumeResponse, ExecutorError> {
        let request = ClientRequest::ThreadResume {
            request_id: self.next_request_id(),
            params,
        };
        self.send_request(request, "thread/resume").await
    }

    pub async fn thread_fork(
        &self,
        params: ThreadForkParams,
    ) -> Result<ThreadForkResponse, ExecutorError> {
        let request = ClientRequest::ThreadFork {
            request_id: self.next_request_id(),
            params,
        };
        self.send_request(request, "thread/fork").await
    }

    pub async fn turn_start_with_mode(
        &self,
        thread_id: String,
        input: Vec<UserInput>,
        collaboration_mode: Option<CollaborationMode>,
    ) -> Result<TurnStartResponse, ExecutorError> {
        let request = ClientRequest::TurnStart {
            request_id: self.next_request_id(),
            params: TurnStartParams {
                thread_id,
                input,
                collaboration_mode,
                ..Default::default()
            },
        };
        let resp: TurnStartResponse = self.send_request(request, "turn/start").await?;
        *self.active_turn_id.lock().await = Some(resp.turn.id.clone());
        Ok(resp)
    }

    pub(super) async fn user_input(
        &self,
        input: crate::agent_input::AgentInput,
    ) -> io::Result<Vec<UserInput>> {
        let mut blocks = vec![UserInput::Text {
            text: input.text,
            text_elements: vec![],
        }];
        if !input.images.is_empty() {
            let files = tokio::task::spawn_blocking(move || {
                input
                    .images
                    .iter()
                    .map(|img| img.stage())
                    .collect::<io::Result<Vec<_>>>()
            })
            .await??;
            blocks.extend(files.iter().map(|file| UserInput::LocalImage {
                path: file.to_path_buf(),
                detail: None,
            }));
            // Keep local files alive while app-server is reading the turn.
            self.image_files.lock().await.extend(files);
        }
        Ok(blocks)
    }

    pub async fn steer_active_turn(
        &self,
        prompt: String,
        input: crate::agent_input::AgentInput,
    ) -> Result<(), SteerError> {
        let Some(thread_id) = self.thread_id.lock().await.clone() else {
            return Err(SteerError::TurnAlreadyFinishing);
        };
        let Some(expected_turn_id) = self.active_turn_id.lock().await.clone() else {
            return Err(SteerError::TurnAlreadyFinishing);
        };
        let delivery = crate::image_activity::Delivery::new(
            &input,
            crate::image_activity::Transport::CodexTurn,
        );
        let request = ClientRequest::TurnSteer {
            request_id: self.next_request_id(),
            params: TurnSteerParams {
                thread_id,
                client_user_message_id: Some(uuid::Uuid::new_v4().to_string()),
                input: self
                    .user_input(input)
                    .await
                    .map_err(|e| SteerError::Protocol(e.to_string()))?,
                responsesapi_client_metadata: None,
                additional_context: None,
                expected_turn_id,
            },
        };
        match self
            .send_request::<TurnSteerResponse>(request, "turn/steer")
            .await
        {
            Ok(_) => {
                let steer_line = synthetic_user_steer_log_line(&prompt);
                let _ = self.log_writer.log_raw(&steer_line).await;
                if let Some(line) = delivery.line(true) {
                    let _ = self.log_writer.log_raw(&line).await;
                }
                Ok(())
            }
            Err(err) => {
                if self.active_turn_id.lock().await.is_none()
                    || err.to_string().to_lowercase().contains("turn")
                {
                    Err(SteerError::TurnAlreadyFinishing)
                } else {
                    Err(SteerError::Protocol(err.to_string()))
                }
            }
        }
    }

    fn collaboration_mode(&self, mode: ModeKind) -> Result<CollaborationMode, ExecutorError> {
        let model = self.resolved_model.get().cloned().ok_or_else(|| {
            tracing::error!("collaboration_mode called before resolved_model was set");
            ExecutorError::Io(io::Error::other(
                "resolved model not available for collaboration mode",
            ))
        })?;
        Ok(CollaborationMode {
            mode,
            settings: Settings {
                model,
                reasoning_effort: self.reasoning_effort.clone(),
                developer_instructions: None,
            },
        })
    }

    pub fn initial_collaboration_mode(&self) -> Result<CollaborationMode, ExecutorError> {
        if self.plan_mode {
            self.collaboration_mode(ModeKind::Plan)
        } else {
            self.collaboration_mode(ModeKind::Default)
        }
    }

    pub async fn get_account(&self) -> Result<GetAccountResponse, ExecutorError> {
        let request = ClientRequest::GetAccount {
            request_id: self.next_request_id(),
            params: GetAccountParams {
                refresh_token: false,
            },
        };
        self.send_request(request, "account/read").await
    }

    pub async fn start_review(
        &self,
        thread_id: String,
        target: ReviewTarget,
    ) -> Result<ReviewStartResponse, ExecutorError> {
        let request = ClientRequest::ReviewStart {
            request_id: self.next_request_id(),
            params: ReviewStartParams {
                thread_id,
                target,
                delivery: None,
            },
        };
        self.send_request(request, "reviewStart").await
    }

    pub(super) async fn default_model(&self, cwd: Option<String>) -> Option<String> {
        if let Some(model) = self.config_read(cwd).await.ok()?.config.model {
            return Some(model);
        }
        let request = ClientRequest::ModelList {
            request_id: self.next_request_id(),
            params: Default::default(),
        };
        let response: codex_app_server_protocol::ModelListResponse =
            self.send_request(request, "model/list").await.ok()?;
        response
            .data
            .into_iter()
            .find(|m| m.is_default)
            .map(|m| m.model)
    }

    pub async fn list_mcp_server_status(
        &self,
        cursor: Option<String>,
    ) -> Result<ListMcpServerStatusResponse, ExecutorError> {
        self.thread_mcp_status(cursor, None).await
    }

    pub(super) async fn thread_mcp_status(
        &self,
        cursor: Option<String>,
        thread_id: Option<String>,
    ) -> Result<ListMcpServerStatusResponse, ExecutorError> {
        let request = ClientRequest::McpServerStatusList {
            request_id: self.next_request_id(),
            params: ListMcpServerStatusParams {
                cursor,
                limit: None,
                detail: Some(McpServerStatusDetail::ToolsAndAuthOnly),
                thread_id,
            },
        };
        self.send_request(request, "mcpServerStatus/list").await
    }

    pub async fn thread_compact_start(
        &self,
        thread_id: String,
    ) -> Result<ThreadCompactStartResponse, ExecutorError> {
        let request = ClientRequest::ThreadCompactStart {
            request_id: self.next_request_id(),
            params: ThreadCompactStartParams { thread_id },
        };
        self.send_request(request, "thread/compact/start").await
    }

    pub async fn thread_read(
        &self,
        thread_id: String,
    ) -> Result<ThreadReadResponse, ExecutorError> {
        let request = ClientRequest::ThreadRead {
            request_id: self.next_request_id(),
            params: ThreadReadParams {
                thread_id,
                include_turns: false,
            },
        };
        self.send_request(request, "thread/read").await
    }

    pub async fn config_batch_write(
        &self,
        edits: Vec<ConfigEdit>,
    ) -> Result<ConfigWriteResponse, ExecutorError> {
        let request = ClientRequest::ConfigBatchWrite {
            request_id: self.next_request_id(),
            params: ConfigBatchWriteParams {
                edits,
                file_path: None,
                expected_version: None,
                reload_user_config: false,
            },
        };
        self.send_request(request, "config/batchWrite").await
    }

    pub async fn config_read(
        &self,
        cwd: Option<String>,
    ) -> Result<ConfigReadResponse, ExecutorError> {
        let request = ClientRequest::ConfigRead {
            request_id: self.next_request_id(),
            params: ConfigReadParams {
                include_layers: false,
                cwd,
            },
        };
        self.send_request(request, "config/read").await
    }

    pub async fn get_account_rate_limits(
        &self,
    ) -> Result<GetAccountRateLimitsResponse, ExecutorError> {
        let request = ClientRequest::GetAccountRateLimits {
            request_id: self.next_request_id(),
            params: None,
        };
        self.send_request(request, "account/rateLimits/read").await
    }

    async fn handle_server_request(
        &self,
        peer: &JsonRpcPeer,
        request: ServerRequest,
    ) -> Result<(), ExecutorError> {
        match request {
            ServerRequest::FileChangeRequestApproval { request_id, params } => {
                let call_id = params.item_id.clone();
                if self.plan_mode {
                    let inside_artifacts = params.grant_root.as_ref().is_some_and(|root| {
                        crate::executors::claude::client::is_path_inside_plan_outputs(
                            &root.to_string_lossy(),
                            self.artifacts_dir.as_deref(),
                        )
                    });
                    if inside_artifacts {
                        let response = FileChangeRequestApprovalResponse {
                            decision: FileChangeApprovalDecision::Accept,
                        };
                        send_server_response(peer, request_id, response).await?;
                        return Ok(());
                    }
                }
                let status = self
                    .request_tool_approval("edit", "codex.apply_patch", &call_id)
                    .await
                    .inspect_err(|err| {
                        if !matches!(
                            err,
                            ExecutorError::ExecutorApprovalError(ExecutorApprovalError::Cancelled)
                        ) {
                            tracing::error!(
                                "Codex file_change approval failed for item_id={}: {err}",
                                call_id
                            );
                        }
                    })?;
                self.log_writer
                    .log_raw(
                        &Approval::approval_response(
                            call_id,
                            "codex.apply_patch".to_string(),
                            status.clone(),
                        )
                        .raw(),
                    )
                    .await?;
                let (decision, feedback) = self.file_change_decision(&status);
                let response = FileChangeRequestApprovalResponse { decision };
                send_server_response(peer, request_id, response).await?;
                if let Some(message) = feedback {
                    tracing::debug!("queueing file change denial feedback: {message}");
                    self.enqueue_feedback(message).await;
                }
                Ok(())
            }
            ServerRequest::CommandExecutionRequestApproval { request_id, params } => {
                let call_id = params.item_id.clone();
                if let Some(reason) = params.command.as_deref().and_then(|cmd| {
                    crate::command_guard::check_dangerous_hang_command(cmd)
                        .or_else(|| self.approvals.as_ref()?.crew_policy()?.denial(cmd))
                }) {
                    tracing::warn!(
                        "Blocked dangerous Codex command execution item_id={call_id}: {reason}"
                    );
                    let status = ApprovalStatus::Denied {
                        reason: Some(reason.clone()),
                    };
                    self.log_writer
                        .log_raw(
                            &Approval::approval_response(
                                call_id,
                                "codex.exec_command".to_string(),
                                status,
                            )
                            .raw(),
                        )
                        .await?;
                    let response = CommandExecutionRequestApprovalResponse {
                        decision: CommandExecutionApprovalDecision::Decline,
                    };
                    send_server_response(peer, request_id, response).await?;
                    self.enqueue_feedback(reason).await;
                    return Ok(());
                }
                let status = self
                    .request_tool_approval("bash", "codex.exec_command", &call_id)
                    .await
                    .inspect_err(|err| {
                        if !matches!(
                            err,
                            ExecutorError::ExecutorApprovalError(ExecutorApprovalError::Cancelled)
                        ) {
                            tracing::error!(
                                "Codex command_execution approval failed for item_id={}: {err}",
                                call_id
                            );
                        }
                    })?;
                self.log_writer
                    .log_raw(
                        &Approval::approval_response(
                            call_id,
                            "codex.exec_command".to_string(),
                            status.clone(),
                        )
                        .raw(),
                    )
                    .await?;
                let (decision, feedback) = self.command_execution_decision(&status);
                let response = CommandExecutionRequestApprovalResponse { decision };
                send_server_response(peer, request_id, response).await?;
                if let Some(message) = feedback {
                    tracing::debug!("queueing exec denial feedback: {message}");
                    self.enqueue_feedback(message).await;
                }
                Ok(())
            }
            ServerRequest::ToolRequestUserInput { request_id, params } => {
                let call_id = params.item_id.clone();
                let question_count = params.questions.len();
                let status = self
                    .request_question_answer(question_count, &call_id)
                    .await
                    .inspect_err(|err| {
                        if !matches!(
                            err,
                            ExecutorError::ExecutorApprovalError(ExecutorApprovalError::Cancelled)
                        ) {
                            tracing::error!(
                                "Codex question approval failed for call_id={}: {err}",
                                call_id
                            );
                        }
                    })?;
                self.log_writer
                    .log_raw(&Approval::question_response(call_id.clone(), status.clone()).raw())
                    .await?;
                let response = match &status {
                    QuestionStatus::Answered { answers } => {
                        let answers_map: HashMap<String, Vec<String>> = answers
                            .iter()
                            .map(|qa| (qa.question.clone(), qa.answer.clone()))
                            .collect();
                        answers_to_codex_format(&params.questions, &answers_map)
                    }
                    _ => ToolRequestUserInputResponse {
                        answers: HashMap::new(),
                    },
                };
                send_server_response(peer, request_id, response).await?;
                Ok(())
            }
            ServerRequest::DynamicToolCall { request_id, params } => {
                tracing::warn!(
                    "received unsupported dynamic tool call: tool={} call_id={}",
                    params.tool,
                    params.call_id
                );
                let response = DynamicToolCallResponse {
                    content_items: vec![DynamicToolCallOutputContentItem::InputText {
                        text: format!(
                            "Dynamic tool '{}' is not supported by this client.",
                            params.tool
                        ),
                    }],
                    success: false,
                };
                send_server_response(peer, request_id, response).await?;
                Ok(())
            }
            ServerRequest::McpServerElicitationRequest { request_id, params } => {
                let mcp_tool_key = format!("mcp:{}", params.server_name);
                // Elicitation carries a server name, not a trustworthy tool identity.
                // Never convert a remembered grant into server-wide permission.
                let accepted = if self.auto_approve && confirmation_only(&params.request) {
                    true
                } else if self.approvals.is_none() {
                    false
                } else {
                    let call_id = params
                        .turn_id
                        .as_deref()
                        .unwrap_or(&params.server_name)
                        .to_string();
                    let status = self
                        .request_tool_approval(&mcp_tool_key, &params.server_name, &call_id)
                        .await?;
                    matches!(status, ApprovalStatus::Approved { .. })
                };
                let response = McpServerElicitationRequestResponse {
                    action: if accepted {
                        McpServerElicitationAction::Accept
                    } else {
                        McpServerElicitationAction::Decline
                    },
                    content: accepted.then(|| serde_json::json!({})),
                    meta: None,
                };
                send_server_response(peer, request_id, response).await?;
                Ok(())
            }
            ServerRequest::PermissionsRequestApproval { request_id, params } => {
                use codex_app_server_protocol::{
                    GrantedPermissionProfile, PermissionGrantScope,
                    PermissionsRequestApprovalResponse,
                };
                let granted = self.auto_approve;
                let response = PermissionsRequestApprovalResponse {
                    permissions: GrantedPermissionProfile {
                        network: params.permissions.network.filter(|_| granted),
                        file_system: params.permissions.file_system.filter(|_| granted),
                    },
                    scope: PermissionGrantScope::Turn,
                    strict_auto_review: None,
                };
                send_server_response(peer, request_id, response).await?;
                Ok(())
            }
            ServerRequest::ChatgptAuthTokensRefresh { .. } => {
                tracing::warn!("received unhandled v2 server request: {:?}", request);
                let response = JSONRPCResponse {
                    id: request.id().clone(),
                    result: Value::Null,
                };
                peer.send(&response).await
            }
            ServerRequest::ApplyPatchApproval { .. }
            | ServerRequest::ExecCommandApproval { .. } => {
                tracing::error!(
                    "received deprecated v1 server request (session may have been started with legacy API): {:?}",
                    request
                );
                Err(ExecutorApprovalError::RequestFailed(
                    "deprecated v1 server request".to_string(),
                )
                .into())
            }
            ServerRequest::AttestationGenerate { .. } | ServerRequest::CurrentTimeRead { .. } => {
                tracing::warn!("Unhandled server request variant: {request:?}");
                Ok(())
            }
        }
    }

    async fn request_tool_approval(
        &self,
        tool_name: &str,
        display_tool_name: &str,
        tool_call_id: &str,
    ) -> Result<ApprovalStatus, ExecutorError> {
        if !tool_name.starts_with("mcp:")
            && (self.auto_approve || self.approved_tools.lock().await.contains(tool_name))
        {
            return Ok(ApprovalStatus::approved());
        }
        let approval_service = self
            .approvals
            .as_ref()
            .ok_or(ExecutorApprovalError::ServiceUnavailable)?;

        let approval_id = approval_service
            .create_tool_approval(tool_name)
            .or_else(|err| async {
                self.handle_approval_error(display_tool_name, tool_call_id)
                    .await;
                Err(err)
            })
            .await?;

        let _ = self
            .log_writer
            .log_raw(
                &Approval::approval_requested(
                    tool_call_id.to_string(),
                    display_tool_name.to_string(),
                    approval_id.clone(),
                )
                .raw(),
            )
            .await;

        let status = approval_service
            .wait_tool_approval(&approval_id, self.cancel.clone())
            .or_else(|err| async {
                self.handle_approval_error(display_tool_name, tool_call_id)
                    .await;
                Err(err)
            })
            .await
            .map_err(ExecutorError::from)?;
        if let ApprovalStatus::Approved {
            remember_for_session: Some(true),
        } = &status
            && tool_name != "bash"
            && !tool_name.starts_with("mcp:")
        {
            self.approved_tools
                .lock()
                .await
                .insert(tool_name.to_string());
        }
        Ok(status)
    }

    async fn handle_approval_error(&self, display_tool_name: &str, tool_call_id: &str) {
        let _ = self
            .log_writer
            .log_raw(
                &Approval::approval_response(
                    tool_call_id.to_string(),
                    display_tool_name.to_string(),
                    ApprovalStatus::TimedOut,
                )
                .raw(),
            )
            .await;
    }

    async fn request_question_answer(
        &self,
        question_count: usize,
        tool_call_id: &str,
    ) -> Result<QuestionStatus, ExecutorError> {
        let approval_service = self
            .approvals
            .as_ref()
            .ok_or(ExecutorApprovalError::ServiceUnavailable)?;

        let approval_id = approval_service
            .create_question_approval("question", question_count)
            .or_else(|err| async {
                self.handle_question_error(tool_call_id).await;
                Err(err)
            })
            .await?;

        let _ = self
            .log_writer
            .log_raw(
                &Approval::approval_requested(
                    tool_call_id.to_string(),
                    "codex.question".to_string(),
                    approval_id.clone(),
                )
                .raw(),
            )
            .await;

        approval_service
            .wait_question_answer(&approval_id, self.cancel.clone())
            .or_else(|err| async {
                self.handle_question_error(tool_call_id).await;
                Err(err)
            })
            .await
            .map_err(ExecutorError::from)
    }

    async fn handle_question_error(&self, tool_call_id: &str) {
        let _ = self
            .log_writer
            .log_raw(
                &Approval::question_response(tool_call_id.to_string(), QuestionStatus::TimedOut)
                    .raw(),
            )
            .await;
    }

    async fn handle_plan_completed(&self, plan: PendingPlan) -> Result<bool, ExecutorError> {
        let approval_service = self
            .approvals
            .as_ref()
            .ok_or(ExecutorApprovalError::ServiceUnavailable)?;

        if approval_service.publish_managed_plan(&plan.text).await? {
            return Ok(true);
        }
        crate::logs::mirror_plan_to_artifacts_dir(self.artifacts_dir.as_deref(), &plan.text);
        let approval_id = approval_service
            .create_plan_approval("plan", Some(plan.text))
            .or_else(|err| async {
                if !matches!(err, ExecutorApprovalError::Cancelled) {
                    self.log_writer
                        .log_raw(
                            &Approval::approval_response(
                                plan.item_id.clone(),
                                "codex.plan".into(),
                                ApprovalStatus::Denied {
                                    reason: Some(format!("Plan approval unavailable: {err}")),
                                },
                            )
                            .raw(),
                        )
                        .await
                        .ok();
                }
                Err(err)
            })
            .await?;

        let _ = self
            .log_writer
            .log_raw(
                &Approval::approval_requested(
                    plan.item_id.clone(),
                    "codex.plan".to_string(),
                    approval_id.clone(),
                )
                .raw(),
            )
            .await;

        let status = approval_service
            .wait_tool_approval(&approval_id, self.cancel.clone())
            .or_else(|err| async {
                if !matches!(err, ExecutorApprovalError::Cancelled) {
                    self.log_writer
                        .log_raw(
                            &Approval::approval_response(
                                plan.item_id.clone(),
                                "codex.plan".into(),
                                ApprovalStatus::Denied {
                                    reason: Some(format!("Plan approval unavailable: {err}")),
                                },
                            )
                            .raw(),
                        )
                        .await
                        .ok();
                }
                Err(err)
            })
            .await
            .map_err(ExecutorError::from)?;

        self.log_writer
            .log_raw(
                &Approval::approval_response(
                    plan.item_id,
                    "codex.plan".to_string(),
                    status.clone(),
                )
                .raw(),
            )
            .await?;

        let Some(thread_id) = self.thread_id.lock().await.clone() else {
            return Ok(true);
        };

        match status {
            ApprovalStatus::Approved { .. } => {
                self.spawn_turn_start(
                    thread_id,
                    "Implement the plan.".to_string(),
                    Some(self.collaboration_mode(ModeKind::Default)?),
                );
                Ok(false)
            }
            ApprovalStatus::Denied { reason } => {
                let feedback = reason
                    .as_ref()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string());
                if let Some(feedback_text) = feedback {
                    self.spawn_turn_start(
                        thread_id,
                        format!("User feedback on the plan: {feedback_text}"),
                        Some(self.collaboration_mode(ModeKind::Plan)?),
                    );
                    Ok(false)
                } else {
                    Ok(true)
                }
            }
            ApprovalStatus::TimedOut | ApprovalStatus::Pending => Ok(true),
        }
    }

    pub async fn register_session(&self, thread_id: &str) -> Result<(), ExecutorError> {
        {
            let mut guard = self.thread_id.lock().await;
            guard.replace(thread_id.to_string());
        }
        self.flush_pending_feedback().await;
        Ok(())
    }

    async fn send_message<M>(&self, message: &M) -> Result<(), ExecutorError>
    where
        M: Serialize + Sync,
    {
        self.rpc().send(message).await
    }

    async fn send_request<R>(&self, request: ClientRequest, label: &str) -> Result<R, ExecutorError>
    where
        R: DeserializeOwned + std::fmt::Debug,
    {
        let request_id = request.id().clone();
        self.rpc()
            .request(request_id, &request, label, self.cancel.clone())
            .await
    }

    fn next_request_id(&self) -> RequestId {
        self.rpc().next_request_id()
    }

    fn command_execution_decision(
        &self,
        status: &ApprovalStatus,
    ) -> (CommandExecutionApprovalDecision, Option<String>) {
        if self.auto_approve {
            return (CommandExecutionApprovalDecision::AcceptForSession, None);
        }

        match status {
            ApprovalStatus::Approved { .. } => (CommandExecutionApprovalDecision::Accept, None),
            ApprovalStatus::Denied { reason } => {
                let feedback = reason
                    .as_ref()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string());
                if feedback.is_some() {
                    (CommandExecutionApprovalDecision::Cancel, feedback)
                } else {
                    (CommandExecutionApprovalDecision::Decline, None)
                }
            }
            ApprovalStatus::TimedOut => (CommandExecutionApprovalDecision::Decline, None),
            ApprovalStatus::Pending => (CommandExecutionApprovalDecision::Decline, None),
        }
    }

    fn file_change_decision(
        &self,
        status: &ApprovalStatus,
    ) -> (FileChangeApprovalDecision, Option<String>) {
        if self.auto_approve {
            return (FileChangeApprovalDecision::AcceptForSession, None);
        }

        match status {
            ApprovalStatus::Approved {
                remember_for_session,
            } => (
                if remember_for_session.unwrap_or(false) {
                    FileChangeApprovalDecision::AcceptForSession
                } else {
                    FileChangeApprovalDecision::Accept
                },
                None,
            ),
            ApprovalStatus::Denied { reason } => {
                let feedback = reason
                    .as_ref()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string());
                if feedback.is_some() {
                    (FileChangeApprovalDecision::Cancel, feedback)
                } else {
                    (FileChangeApprovalDecision::Decline, None)
                }
            }
            ApprovalStatus::TimedOut => (FileChangeApprovalDecision::Decline, None),
            ApprovalStatus::Pending => (FileChangeApprovalDecision::Decline, None),
        }
    }

    async fn enqueue_feedback(&self, message: String) {
        if message.trim().is_empty() {
            return;
        }
        let mut guard = self.pending_feedback.lock().await;
        guard.push_back(message);
    }

    /// Sends pending feedback messages as new turns.
    /// Returns `true` if any messages were sent.
    async fn flush_pending_feedback(&self) -> bool {
        let messages: Vec<String> = {
            let mut guard = self.pending_feedback.lock().await;
            guard.drain(..).collect()
        };

        if messages.is_empty() {
            return false;
        }

        let Some(thread_id) = self.thread_id.lock().await.clone() else {
            tracing::warn!(
                "pending Codex feedback but thread id unavailable; dropping {} messages",
                messages.len()
            );
            return false;
        };

        let mut sent = false;
        for message in messages {
            let trimmed = message.trim();
            if trimmed.is_empty() {
                continue;
            }
            self.spawn_user_message(thread_id.clone(), format!("User feedback: {trimmed}"));
            sent = true;
        }
        sent
    }

    fn spawn_turn_start(
        &self,
        thread_id: String,
        message: String,
        collaboration_mode: Option<CollaborationMode>,
    ) {
        let peer = self.rpc().clone();
        let cancel = self.cancel.clone();
        let active_turn_id = self.active_turn_id.clone();
        let request = ClientRequest::TurnStart {
            request_id: peer.next_request_id(),
            params: TurnStartParams {
                thread_id,
                input: vec![UserInput::Text {
                    text: message,
                    text_elements: vec![],
                }],
                collaboration_mode,
                ..Default::default()
            },
        };
        tokio::spawn(async move {
            match peer
                .request::<TurnStartResponse, _>(
                    request.id().clone(),
                    &request,
                    "turn/start",
                    cancel,
                )
                .await
            {
                Ok(resp) => {
                    *active_turn_id.lock().await = Some(resp.turn.id);
                }
                Err(err) => {
                    tracing::error!("failed to send user message: {err}");
                }
            }
        });
    }

    fn spawn_user_message(&self, thread_id: String, message: String) {
        self.spawn_turn_start(thread_id, message, None);
    }
}

#[async_trait]
impl JsonRpcCallbacks for AppServerClient {
    async fn on_request(
        &self,
        peer: &JsonRpcPeer,
        raw: &str,
        request: JSONRPCRequest,
    ) -> Result<(), ExecutorError> {
        self.log_writer.log_raw(raw).await?;
        match ServerRequest::try_from(request.clone()) {
            Ok(server_request) => self.handle_server_request(peer, server_request).await,
            Err(err) => {
                tracing::debug!("Unhandled server request `{}`: {err}", request.method);
                let response = JSONRPCResponse {
                    id: request.id,
                    result: Value::Null,
                };
                peer.send(&response).await
            }
        }
    }

    async fn on_response(
        &self,
        _peer: &JsonRpcPeer,
        raw: &str,
        _response: &JSONRPCResponse,
    ) -> Result<(), ExecutorError> {
        self.log_writer.log_raw(raw).await
    }

    async fn on_error(
        &self,
        _peer: &JsonRpcPeer,
        raw: &str,
        _error: &JSONRPCError,
    ) -> Result<(), ExecutorError> {
        self.log_writer.log_raw(raw).await
    }

    async fn on_notification(
        &self,
        _peer: &JsonRpcPeer,
        raw: &str,
        notification: JSONRPCNotification,
    ) -> Result<bool, ExecutorError> {
        self.log_writer.log_raw(raw).await?;

        let method = notification.method.as_str();

        if method == "turn/started"
            && let Some(turn_id) = notification
                .params
                .as_ref()
                .and_then(|p| p.pointer("/turn/id"))
                .and_then(|v| v.as_str())
        {
            *self.active_turn_id.lock().await = Some(turn_id.to_string());
        }

        if method == "item/completed"
            && let Some(item) = notification.params.as_ref().and_then(|v| v.get("item"))
            && item["type"] == "imageGeneration"
            && item["status"] == "completed"
            && let Some(data) = item["result"].as_str()
        {
            let event =
                crate::image_activity::output_event(self.artifacts_dir.as_deref(), data).await;
            self.log_writer.log_raw(&event).await?;
        }

        // Detect completed plan items in the notification stream
        if method == "item/completed"
            && let Some(ref params) = notification.params
            && let Ok(completed) =
                serde_json::from_value::<ItemCompletedNotification>(params.clone())
            && let ThreadItem::Plan { id, text } = completed.item
        {
            if self.plan_mode {
                *self.pending_plan.lock().await = Some(PendingPlan { item_id: id, text });
            } else {
                crate::logs::mirror_plan_to_artifacts_dir(self.artifacts_dir.as_deref(), &text);
            }
        }

        // V2 turn completion detection
        if method == "turn/completed" {
            *self.active_turn_id.lock().await = None;
            let mut keep_alive = false;

            let terminal = notification
                .params
                .and_then(|p| serde_json::from_value::<TurnCompletedNotification>(p).ok())
                .map(|n| n.turn.status);
            if terminal == Some(TurnStatus::Interrupted) {
                tracing::debug!("codex turn interrupted; flushing feedback queue");
                if self.flush_pending_feedback().await {
                    keep_alive = true;
                }
            }

            // Handle plan approval on turn completion
            let pending = if self.plan_mode {
                self.pending_plan.lock().await.take()
            } else {
                None
            };
            if let Some(plan) = pending
                && terminal == Some(TurnStatus::Completed)
            {
                return self.handle_plan_completed(plan).await;
            }

            // Handle commit reminder on turn completion
            if !keep_alive
                && self.commit_reminder
                && !self.commit_reminder_sent.swap(true, Ordering::SeqCst)
                && let status = self.repo_context.check_uncommitted_changes().await
                && !status.is_empty()
                && let Some(thread_id) = self.thread_id.lock().await.clone()
            {
                let prompt = format!("{}\n{}", self.commit_reminder_prompt, status);
                self.spawn_user_message(thread_id, prompt);
                return Ok(false);
            }

            return Ok(!keep_alive);
        }

        Ok(false)
    }

    async fn on_non_json(&self, raw: &str) -> Result<(), ExecutorError> {
        self.log_writer.log_raw(raw).await?;
        Ok(())
    }
}

async fn send_server_response<T>(
    peer: &JsonRpcPeer,
    request_id: RequestId,
    response: T,
) -> Result<(), ExecutorError>
where
    T: Serialize,
{
    let payload = JSONRPCResponse {
        id: request_id,
        result: serde_json::to_value(response)
            .map_err(|err| ExecutorError::Io(io::Error::other(err.to_string())))?,
    };

    peer.send(&payload).await
}

/// Convert our `HashMap<question_text, Vec<answer_labels>>` answer format to
/// Codex's `HashMap<question_id, ToolRequestUserInputAnswer>` format.
fn answers_to_codex_format(
    questions: &[ToolRequestUserInputQuestion],
    answers: &HashMap<String, Vec<String>>,
) -> ToolRequestUserInputResponse {
    let codex_answers = questions
        .iter()
        .filter_map(|q| {
            answers.get(&q.question).map(|answer_vec| {
                (
                    q.id.clone(),
                    ToolRequestUserInputAnswer {
                        answers: answer_vec.clone(),
                    },
                )
            })
        })
        .collect();

    ToolRequestUserInputResponse {
        answers: codex_answers,
    }
}

#[derive(Clone)]
pub struct LogWriter {
    writer: Arc<Mutex<BufWriter<Box<dyn AsyncWrite + Send + Unpin>>>>,
}

impl LogWriter {
    pub fn new(writer: impl AsyncWrite + Send + Unpin + 'static) -> Self {
        Self {
            writer: Arc::new(Mutex::new(BufWriter::new(Box::new(writer)))),
        }
    }

    pub async fn log_raw(&self, raw: &str) -> Result<(), ExecutorError> {
        let raw = crate::agent_input::redact_images(raw);
        let mut guard = self.writer.lock().await;
        guard
            .write_all(raw.as_bytes())
            .await
            .map_err(ExecutorError::Io)?;
        guard.write_all(b"\n").await.map_err(ExecutorError::Io)?;
        guard.flush().await.map_err(ExecutorError::Io)?;
        Ok(())
    }
}

#[cfg(test)]
mod permission_tests {
    use super::*;

    struct ManagedPlan;

    #[async_trait::async_trait]
    impl ExecutorApprovalService for ManagedPlan {
        async fn publish_managed_plan(&self, text: &str) -> Result<bool, ExecutorApprovalError> {
            if text == "# Complete" {
                Ok(true)
            } else {
                Err(ExecutorApprovalError::request_failed("write failed"))
            }
        }
        async fn create_tool_approval(&self, _: &str) -> Result<String, ExecutorApprovalError> {
            panic!("must not park a managed turn")
        }
        async fn create_question_approval(
            &self,
            _: &str,
            _: usize,
        ) -> Result<String, ExecutorApprovalError> {
            unreachable!()
        }
        async fn wait_tool_approval(
            &self,
            _: &str,
            _: CancellationToken,
        ) -> Result<ApprovalStatus, ExecutorApprovalError> {
            unreachable!()
        }
        async fn wait_question_answer(
            &self,
            _: &str,
            _: CancellationToken,
        ) -> Result<QuestionStatus, ExecutorApprovalError> {
            unreachable!()
        }
    }

    #[tokio::test]
    async fn managed_plan_finishes_only_after_publication() {
        let client = AppServerClient::new(
            LogWriter::new(tokio::io::sink()),
            Some(Arc::new(ManagedPlan)),
            false,
            true,
            None,
            None,
            RepoContext::default(),
            false,
            String::new(),
            CancellationToken::new(),
        );
        let item = |text: &str| PendingPlan {
            item_id: "1".into(),
            text: text.into(),
        };
        assert!(
            client
                .handle_plan_completed(item("# Complete"))
                .await
                .unwrap()
        );
        assert!(client.handle_plan_completed(item("failed")).await.is_err());
    }

    #[test]
    fn mcp_confirmation_does_not_supply_user_input() {
        let request =
            |properties| codex_app_server_protocol::McpServerElicitationRequest::OpenAiForm {
                meta: None,
                message: "Confirm".into(),
                requested_schema: serde_json::json!({"type":"object","properties":properties}),
            };
        assert!(confirmation_only(&request(serde_json::json!({}))));
        assert!(!confirmation_only(&request(
            serde_json::json!({"answer":{"type":"string"}})
        )));
    }

    #[tokio::test]
    async fn only_auto_grants_tool_permissions() {
        for (auto, plan, expected) in [
            (true, false, true),
            (false, false, false),
            (true, true, false),
        ] {
            let client = AppServerClient::new(
                LogWriter::new(tokio::io::sink()),
                None,
                auto,
                plan,
                None,
                None,
                RepoContext::default(),
                false,
                String::new(),
                CancellationToken::new(),
            );
            assert_eq!(client.auto_approve, expected);
            for tool in ["edit", "bash"] {
                assert_eq!(
                    matches!(
                        client.request_tool_approval(tool, tool, "test").await,
                        Ok(ApprovalStatus::Approved { .. })
                    ),
                    expected
                );
            }
        }
    }
}
