// Import all necessary types from shared types

import {
  ApprovalStatus,
  ApiResponse,
  Config,
  CreateFollowUpAttempt,
  ResetProcessRequest,
  EditorType,
  CreatePrApiRequest,
  CreateTag,
  DirectoryListResponse,
  DirectoryEntry,
  ExecutionProcess,
  ExecutionProcessRepoState,
  GitBranch,
  PermissionPolicy,
  Repo,
  RepoWithTargetBranch,
  UpdateRepo,
  SearchMode,
  SearchResult,
  Tag,
  TagSearchParams,
  UpdateTag,
  UserSystemInfo,
  AttachmentResponse,
  GitOperationError,
  ApprovalResponse,
  RebaseWorkspaceRequest,
  ChangeTargetBranchRequest,
  ChangeTargetBranchResponse,
  RenameBranchRequest,
  RenameBranchResponse,
  CheckEditorAvailabilityResponse,
  AvailabilityInfo,
  CliActionResult,
  CliStatusInfo,
  BaseCodingAgent,
  ExecutorConfig,
  DraftFollowUpData,
  AgentPresetOptionsQuery,
  RunAgentSetupRequest,
  RunAgentSetupResponse,
  GhCliSetupError,
  RunScriptError,
  OpenEditorResponse,
  OpenEditorRequest,
  PrError,
  Scratch,
  ScratchType,
  CreateScratch,
  UpdateScratch,
  PushError,
  QueueStatus,
  SteerQueueResponse,
  PrCommentsResponse,
  MergeWorkspaceRequest,
  ShipWorkspaceRequest,
  ShipWorkspaceResponse,
  CleanupFinishedWorkspacesRequest,
  CleanupFinishedWorkspacesResponse,
  CommitWorkspaceRequest,
  CommitWorkspaceResponse,
  PushWorkspaceRequest,
  RepoBranchStatus,
  AbortConflictsRequest,
  ContinueRebaseRequest,
  Session,
  Workspace,
  StartReviewRequest,
  ReviewError,
  GitRemote,
  RepoReleasePreflight,
  CreateReleaseTagRequest,
  CreateReleaseTagResponse,
  ListPrsError,
  PullRequestDetail,
  AttachExistingPrRequest,
  AttachPrResponse,
  CreateWorkspaceFromPrBody,
  CreateWorkspaceFromPrResponse,
  CreateFromPrError,
  CreateAndStartWorkspaceRequest,
  CreateAndStartWorkspaceResponse,
  SpawnOrchestratorRequest,
  SpawnOrchestratorResponse,
  CloseOrchestratorResponse,
  OrchestratorStatus,
  CaptainExecutorInfo,
  GenerateSpecRequest,
  GenerateSpecResponse,
  TelegramStatus,
  NineRouterStatus,
  NineRouterLogs,
  ComboSuggestions,
  ModelCheck,
  TelegramTestResponse,
  SpecKitArtifacts,
  SpecKitArtifact,
  SpecKitTasks,
  UpdateArtifactRequest,
  ToggleTaskRequest,
  ConstitutionContent,
  SpecKitFeatureStatus,
  OrchestratorPromptResponse,
  GlobalOrchestratorPromptResponse,
  ResolvedOrchestratorPromptResponse,
  UpdateOrchestratorPromptRequest,
  Pipeline,
  Routine,
  RecurrentTomlError,
  RunRoutineResponse,
  PipelineFileStatus,
  PipelineValidation,
  AgentExtensionsResponse,
  CliExtensionPrefs,
  MemoryCategory,
  MemoryInjectMode,
  MemoryStatus,
  MemorySource,
  MemoryScopeKind,
  ProjectMemory,
  ResolvedMemoryItem,
  ResolvedProjectMemories,
  ProjectMemoryCountEntry,
  ProjectMemoryCountsResponse,
  UpsertProjectMemoryRequest,
  UpdateProjectMemoryRequest,
  ApproveMemoryProposalRequest,
  ProposeWorkspaceMemoryRequest,
  ProjectMemoriesPageResponse,
  LearnMemoryMode,
  LearnMemoryRequest,
  LearnMemoryResponse,
  SessionWakeupStatus,
  SessionWakeup,
  ScheduleWakeupRequest,
  SessionWakeupsResponse,
  CancelWakeupsResponse,
  PendingGitConfirmation,
  DeleteProjectRequest,
  DeleteProjectResponse,
  ProjectDeletionPreview,
} from 'shared/types';
import type { WorkspaceWithSession } from '@/shared/types/attempt';
import type { Issue as RemoteIssue } from 'shared/remote-types';
import { createWorkspaceWithSession } from '@/shared/types/attempt';
import { resolveHostRequestScope } from '@/shared/lib/hostRequestScope';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';

export class ApiError<E = unknown> extends Error {
  public status?: number;
  public error_data?: E;

  constructor(
    message: string,
    public statusCode?: number,
    public response?: Response,
    error_data?: E
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = statusCode;
    this.error_data = error_data;
  }
}

const makeRequest = async (url: string, options: RequestInit = {}) => {
  const headers = new Headers(options.headers ?? {});
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  return makeLocalApiRequest(url, {
    ...options,
    headers,
  });
};

const makeScopedRequest = async (
  url: string,
  hostId: string | null,
  options: RequestInit = {}
) => {
  const headers = new Headers(options.headers ?? {});
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  return makeLocalApiRequest(url, {
    ...options,
    headers,
    hostScope: 'explicit',
    hostId,
  });
};

const makeHostAwareRequest = async (
  url: string,
  hostId: string | null | undefined,
  options: RequestInit = {}
) => {
  const scope = resolveHostRequestScope(hostId);

  if (scope.kind === 'current') {
    return makeRequest(url, options);
  }

  return makeScopedRequest(
    url,
    scope.kind === 'host' ? scope.hostId : null,
    options
  );
};

export type Ok<T> = { success: true; data: T };
export type Err<E> = { success: false; error: E | undefined; message?: string };

// Result type for endpoints that need typed errors
export type Result<T, E> = Ok<T> | Err<E>;

// Special handler for Result-returning endpoints
const handleApiResponseAsResult = async <T, E>(
  response: Response
): Promise<Result<T, E>> => {
  if (!response.ok) {
    // HTTP error - no structured error data
    let errorMessage = `Request failed with status ${response.status}`;

    try {
      const errorData = await response.json();
      if (errorData.message) {
        errorMessage = errorData.message;
      }
    } catch {
      errorMessage = response.statusText || errorMessage;
    }

    return {
      success: false,
      error: undefined,
      message: errorMessage,
    };
  }

  const result: ApiResponse<T, E> = await response.json();

  if (!result.success) {
    return {
      success: false,
      error: result.error_data || undefined,
      message: result.message || undefined,
    };
  }

  return { success: true, data: result.data as T };
};

export const handleApiResponse = async <T, E = T>(
  response: Response
): Promise<T> => {
  if (!response.ok) {
    let errorMessage = `Request failed with status ${response.status}`;

    try {
      const errorData = await response.json();
      if (errorData.message) {
        errorMessage = errorData.message;
      }
    } catch {
      // Fallback to status text if JSON parsing fails
      errorMessage = response.statusText || errorMessage;
    }

    console.error('[API Error]', {
      message: errorMessage,
      status: response.status,
      response,
      endpoint: response.url,
      timestamp: new Date().toISOString(),
    });
    throw new ApiError<E>(errorMessage, response.status, response);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const result: ApiResponse<T, E> = await response.json();

  if (!result.success) {
    // Check for error_data first (structured errors), then fall back to message
    if (result.error_data) {
      console.error('[API Error with data]', {
        error_data: result.error_data,
        message: result.message,
        status: response.status,
        response,
        endpoint: response.url,
        timestamp: new Date().toISOString(),
      });
      // Throw a properly typed error with the error data
      throw new ApiError<E>(
        result.message || 'API request failed',
        response.status,
        response,
        result.error_data
      );
    }

    console.error('[API Error]', {
      message: result.message || 'API request failed',
      status: response.status,
      response,
      endpoint: response.url,
      timestamp: new Date().toISOString(),
    });
    throw new ApiError<E>(
      result.message || 'API request failed',
      response.status,
      response
    );
  }

  return result.data as T;
};

// Sessions API
export const sessionsApi = {
  getPermissions: async (id: string) =>
    handleApiResponse<{
      executor: string;
      variant: string | null;
      mode: string | null;
      stage: string | null;
      sandbox: string;
      commit: boolean;
      hold: boolean;
      planning: boolean;
      mcp: string;
    } | null>(await makeRequest(`/api/sessions/${id}/permissions`)),
  getByWorkspace: async (workspaceId: string): Promise<Session[]> => {
    const response = await makeRequest(
      `/api/sessions?workspace_id=${workspaceId}`
    );
    return handleApiResponse<Session[]>(response);
  },

  getById: async (sessionId: string): Promise<Session> => {
    const response = await makeRequest(`/api/sessions/${sessionId}`);
    return handleApiResponse<Session>(response);
  },

  create: async (data: {
    workspace_id: string;
    executor?: string;
    name?: string;
  }): Promise<Session> => {
    const response = await makeRequest('/api/sessions', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return handleApiResponse<Session>(response);
  },

  followUp: async (
    sessionId: string,
    data: CreateFollowUpAttempt
  ): Promise<ExecutionProcess> => {
    const response = await makeRequest(`/api/sessions/${sessionId}/follow-up`, {
      method: 'POST',
      headers: { 'x-hivekanban-plan-source': 'owner_ui' },
      body: JSON.stringify(data),
    });
    return handleApiResponse<ExecutionProcess>(response);
  },

  startReview: async (
    sessionId: string,
    data: StartReviewRequest
  ): Promise<ExecutionProcess> => {
    const response = await makeRequest(`/api/sessions/${sessionId}/review`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return handleApiResponse<ExecutionProcess, ReviewError>(response);
  },

  reset: async (
    sessionId: string,
    data: ResetProcessRequest
  ): Promise<void> => {
    const response = await makeRequest(`/api/sessions/${sessionId}/reset`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return handleApiResponse<void>(response);
  },

  runSetupScript: async (
    sessionId: string
  ): Promise<Result<ExecutionProcess, RunScriptError>> => {
    const response = await makeRequest(`/api/sessions/${sessionId}/setup`, {
      method: 'POST',
    });
    return handleApiResponseAsResult<ExecutionProcess, RunScriptError>(
      response
    );
  },

  update: async (
    sessionId: string,
    data: { name?: string }
  ): Promise<Session> => {
    const response = await makeRequest(`/api/sessions/${sessionId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    return handleApiResponse<Session>(response);
  },
};

// Workspace APIs
export const specApi = {
  /**
   * Expand a rough brief into a development-ready technical task by running a
   * coding agent in a throwaway multi-repo workspace. Long-running (~20-60s);
   * the client timeout (180s) strictly exceeds the 120s server timeout so the
   * server's own timeout error surfaces rather than a client abort.
   */
  generate: async (
    data: GenerateSpecRequest,
    signal?: AbortSignal
  ): Promise<GenerateSpecResponse> => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 180_000);
    if (signal) {
      signal.addEventListener('abort', () => controller.abort(), {
        once: true,
      });
    }
    try {
      const response = await makeRequest(`/api/spec/generate`, {
        method: 'POST',
        body: JSON.stringify(data),
        signal: controller.signal,
      });
      return handleApiResponse<GenerateSpecResponse>(response);
    } finally {
      clearTimeout(timeout);
    }
  },
};

// SpecKit (Spec-Driven Development) workbench API. The workbench is a
// read/edit viewer over the pipeline's artifacts — the card's execution agent
// is the only driver of SpecKit stages.
export const specKitApi = {
  /** Whether the issue is a SpecKit feature, plus its workspace id + slug.
   * Returns `enabled: false` for issues that aren't features yet. */
  getFeature: async (issueId: string): Promise<SpecKitFeatureStatus> => {
    const response = await makeRequest(`/api/speckit/feature/${issueId}`);
    return handleApiResponse<SpecKitFeatureStatus>(response);
  },

  getArtifacts: async (issueId: string): Promise<SpecKitArtifacts> => {
    const response = await makeRequest(
      `/api/speckit/feature/${issueId}/artifacts`
    );
    return handleApiResponse<SpecKitArtifacts>(response);
  },

  putArtifact: async (
    issueId: string,
    data: UpdateArtifactRequest
  ): Promise<SpecKitArtifact> => {
    const response = await makeRequest(
      `/api/speckit/feature/${issueId}/artifact`,
      { method: 'PUT', body: JSON.stringify(data) }
    );
    return handleApiResponse<SpecKitArtifact>(response);
  },

  getTasks: async (issueId: string): Promise<SpecKitTasks> => {
    const response = await makeRequest(`/api/speckit/feature/${issueId}/tasks`);
    return handleApiResponse<SpecKitTasks>(response);
  },

  toggleTask: async (
    issueId: string,
    data: ToggleTaskRequest
  ): Promise<SpecKitTasks> => {
    const response = await makeRequest(
      `/api/speckit/feature/${issueId}/tasks`,
      { method: 'PATCH', body: JSON.stringify(data) }
    );
    return handleApiResponse<SpecKitTasks>(response);
  },

  getConstitution: async (issueId: string): Promise<ConstitutionContent> => {
    const response = await makeRequest(
      `/api/speckit/feature/${issueId}/constitution`
    );
    return handleApiResponse<ConstitutionContent>(response);
  },

  putConstitution: async (
    issueId: string,
    data: ConstitutionContent
  ): Promise<ConstitutionContent> => {
    const response = await makeRequest(
      `/api/speckit/feature/${issueId}/constitution`,
      { method: 'PUT', body: JSON.stringify(data) }
    );
    return handleApiResponse<ConstitutionContent>(response);
  },
};

export const workspacesApi = {
  /** Run an issue in an existing workspace: dispatches its title + description
   *  to the workspace's latest session as a follow-up prompt. The backend
   *  returns a `FollowUpResponse`; callers ignore the body, so we surface `void`
   *  to avoid mistyping it as `ExecutionProcess`. */
  dispatchIssueToWorkspace: async (
    issueId: string,
    workspaceId: string
  ): Promise<void> => {
    const response = await makeRequest(
      `/api/issues/${issueId}/dispatch-to-workspace`,
      {
        method: 'POST',
        body: JSON.stringify({ workspace_id: workspaceId }),
      }
    );
    await handleApiResponse<unknown>(response);
  },

  createAndStart: async (
    data: CreateAndStartWorkspaceRequest
  ): Promise<CreateAndStartWorkspaceResponse> => {
    const response = await makeRequest(`/api/workspaces/start`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return handleApiResponse<CreateAndStartWorkspaceResponse>(response);
  },

  /** Spawn (or reuse) the singleton orchestrator session. */
  spawnOrchestrator: async (
    data: SpawnOrchestratorRequest
  ): Promise<SpawnOrchestratorResponse> => {
    const response = await makeRequest(`/api/workspaces/orchestrator`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return handleApiResponse<SpawnOrchestratorResponse>(response);
  },

  /** Close the singleton orchestrator's live session (no-op if none running). */
  closeOrchestrator: async (
    projectId?: string | null
  ): Promise<CloseOrchestratorResponse> => {
    const query = projectId ? `?project_id=${projectId}` : '';
    const response = await makeRequest(
      `/api/workspaces/orchestrator/close${query}`,
      { method: 'POST' }
    );
    return handleApiResponse<CloseOrchestratorResponse>(response);
  },

  /** Whether the captain is on (ADR-031), including between backend ticks. */
  orchestratorStatus: async (
    projectId?: string | null
  ): Promise<OrchestratorStatus> => {
    const query = projectId ? `?project_id=${projectId}` : '';
    const response = await makeRequest(
      `/api/workspaces/orchestrator/status${query}`
    );
    return handleApiResponse<OrchestratorStatus>(response);
  },

  /** List all known executors with captain capability metadata and local install status. */
  orchestratorExecutors: async (): Promise<CaptainExecutorInfo[]> => {
    const response = await makeRequest(
      `/api/workspaces/orchestrator/executors`
    );
    return handleApiResponse<CaptainExecutorInfo[]>(response);
  },

  getAll: async (taskId: string): Promise<Workspace[]> => {
    const response = await makeRequest(`/api/workspaces?task_id=${taskId}`);
    return handleApiResponse<Workspace[]>(response);
  },

  /** Get all workspaces across all tasks (newest first) */
  getAllWorkspaces: async (): Promise<Workspace[]> => {
    const response = await makeRequest('/api/workspaces');
    return handleApiResponse<Workspace[]>(response);
  },

  get: async (workspaceId: string): Promise<Workspace> => {
    const response = await makeRequest(`/api/workspaces/${workspaceId}`);
    return handleApiResponse<Workspace>(response);
  },

  update: async (
    workspaceId: string,
    data: { archived?: boolean; pinned?: boolean; name?: string }
  ): Promise<Workspace> => {
    const response = await makeRequest(`/api/workspaces/${workspaceId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    return handleApiResponse<Workspace>(response);
  },

  /** Get workspace with latest session */
  getWithSession: async (
    workspaceId: string
  ): Promise<WorkspaceWithSession> => {
    const [workspace, sessions] = await Promise.all([
      workspacesApi.get(workspaceId),
      sessionsApi.getByWorkspace(workspaceId),
    ]);
    return createWorkspaceWithSession(workspace, sessions[0]);
  },

  stop: async (workspaceId: string): Promise<void> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/execution/stop`,
      {
        method: 'POST',
        headers: { 'x-hivekanban-plan-source': 'owner_ui' },
      }
    );
    return handleApiResponse<void>(response);
  },

  openTerminal: async (workspaceId: string): Promise<void> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/open-terminal`,
      {
        method: 'POST',
      }
    );
    return handleApiResponse<void>(response);
  },

  delete: async (
    workspaceId: string,
    deleteBranches?: boolean
  ): Promise<void> => {
    const params = new URLSearchParams();
    if (deleteBranches) {
      params.set('delete_branches', 'true');
    }
    const queryString = params.toString();
    const url = `/api/workspaces/${workspaceId}${queryString ? `?${queryString}` : ''}`;
    const response = await makeRequest(url, {
      method: 'DELETE',
    });
    return handleApiResponse<void>(response);
  },

  linkToIssue: async (
    workspaceId: string,
    projectId: string,
    issueId: string
  ): Promise<void> => {
    const response = await makeRequest(`/api/workspaces/${workspaceId}/links`, {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, issue_id: issueId }),
    });
    return handleApiResponse<void>(response);
  },

  unlinkFromIssue: async (workspaceId: string): Promise<void> => {
    const response = await makeRequest(`/api/workspaces/${workspaceId}/links`, {
      method: 'DELETE',
    });
    return handleApiResponse<void>(response);
  },

  runAgentSetup: async (
    workspaceId: string,
    data: RunAgentSetupRequest
  ): Promise<RunAgentSetupResponse> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/integration/agent/setup`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponse<RunAgentSetupResponse>(response);
  },

  openEditor: async (
    workspaceId: string,
    data: OpenEditorRequest
  ): Promise<OpenEditorResponse> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/integration/editor/open`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponse<OpenEditorResponse>(response);
  },

  getEditorPath: async (
    workspaceId: string
  ): Promise<{ workspace_path: string }> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/integration/editor/path`
    );
    return handleApiResponse<{ workspace_path: string }>(response);
  },

  getBranchStatus: async (workspaceId: string): Promise<RepoBranchStatus[]> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/git/status`
    );
    return handleApiResponse<RepoBranchStatus[]>(response);
  },

  getRepos: async (workspaceId: string): Promise<RepoWithTargetBranch[]> => {
    const response = await makeRequest(`/api/workspaces/${workspaceId}/repos`);
    return handleApiResponse<RepoWithTargetBranch[]>(response);
  },

  getFirstUserMessage: async (workspaceId: string): Promise<string | null> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/messages/first`
    );
    return handleApiResponse<string | null>(response);
  },

  /** One-click merge from an In Review card (commit, rebase, merge, push). */
  ship: async (
    workspaceId: string,
    data: ShipWorkspaceRequest
  ): Promise<Result<ShipWorkspaceResponse, GitOperationError>> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/git/ship`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponseAsResult<ShipWorkspaceResponse, GitOperationError>(
      response
    );
  },

  cleanupProcesses: async (id: string) => {
    const response = await makeRequest(
      `/api/workspaces/${id}/cleanup-processes`
    );
    return handleApiResponse<{
      supported: boolean;
      items: {
        pid: number;
        group: number;
        name: string;
        started: number;
        ticket?: string;
        command?: string;
      }[];
    }>(response);
  },

  stopCleanupProcess: async (id: string, ticket: string) => {
    const response = await makeRequest(
      `/api/workspaces/${id}/cleanup-processes`,
      { method: 'POST', body: JSON.stringify({ ticket }) }
    );
    return handleApiResponse<{ stopped: boolean }>(response);
  },

  cleanupFinished: async (
    data: CleanupFinishedWorkspacesRequest
  ): Promise<CleanupFinishedWorkspacesResponse> => {
    const response = await makeRequest('/api/workspaces/cleanup-finished', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return handleApiResponse<CleanupFinishedWorkspacesResponse>(response);
  },

  merge: async (
    workspaceId: string,
    data: MergeWorkspaceRequest
  ): Promise<void> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/git/merge`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponse<void>(response);
  },

  commit: async (
    workspaceId: string,
    data: CommitWorkspaceRequest
  ): Promise<CommitWorkspaceResponse> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/git/commit`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponse<CommitWorkspaceResponse>(response);
  },

  push: async (
    workspaceId: string,
    data: PushWorkspaceRequest & { target?: 'workspace' | 'target_branch' }
  ): Promise<Result<void, PushError>> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/git/push`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponseAsResult<void, PushError>(response);
  },

  forcePush: async (
    workspaceId: string,
    data: PushWorkspaceRequest
  ): Promise<Result<void, PushError>> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/git/push/force`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponseAsResult<void, PushError>(response);
  },

  rebase: async (
    workspaceId: string,
    data: RebaseWorkspaceRequest
  ): Promise<Result<void, GitOperationError>> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/git/rebase`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponseAsResult<void, GitOperationError>(response);
  },

  change_target_branch: async (
    workspaceId: string,
    data: ChangeTargetBranchRequest
  ): Promise<ChangeTargetBranchResponse> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/git/target-branch`,
      {
        method: 'PUT',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponse<ChangeTargetBranchResponse>(response);
  },

  renameBranch: async (
    workspaceId: string,
    newBranchName: string
  ): Promise<RenameBranchResponse> => {
    const payload: RenameBranchRequest = {
      new_branch_name: newBranchName,
    };
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/git/branch`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
    return handleApiResponse<RenameBranchResponse>(response);
  },

  abortConflicts: async (
    workspaceId: string,
    data: AbortConflictsRequest
  ): Promise<void> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/git/conflicts/abort`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponse<void>(response);
  },

  continueRebase: async (
    workspaceId: string,
    data: ContinueRebaseRequest
  ): Promise<void> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/git/rebase/continue`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponse<void>(response);
  },

  createPR: async (
    workspaceId: string,
    data: CreatePrApiRequest
  ): Promise<Result<string, PrError>> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/pull-requests`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponseAsResult<string, PrError>(response);
  },

  /** Try to auto-attach a PR by matching the workspace branch */
  attachPr: async (
    workspaceId: string,
    data: AttachExistingPrRequest
  ): Promise<Result<AttachPrResponse, PrError>> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/pull-requests/attach`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponseAsResult<AttachPrResponse, PrError>(response);
  },

  startDevServer: async (workspaceId: string): Promise<ExecutionProcess[]> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/execution/dev-server/start`,
      {
        method: 'POST',
      }
    );
    return handleApiResponse<ExecutionProcess[]>(response);
  },

  setupGhCli: async (workspaceId: string): Promise<ExecutionProcess> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/integration/github/cli/setup`,
      {
        method: 'POST',
      }
    );
    return handleApiResponse<ExecutionProcess, GhCliSetupError>(response);
  },

  runSetupScript: async (
    workspaceId: string
  ): Promise<Result<ExecutionProcess, RunScriptError>> => {
    const sessions = await sessionsApi.getByWorkspace(workspaceId);
    const session =
      sessions[0] ??
      (await sessionsApi.create({
        workspace_id: workspaceId,
      }));

    return sessionsApi.runSetupScript(session.id);
  },

  runCleanupScript: async (
    workspaceId: string
  ): Promise<Result<ExecutionProcess, RunScriptError>> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/execution/cleanup`,
      {
        method: 'POST',
      }
    );
    return handleApiResponseAsResult<ExecutionProcess, RunScriptError>(
      response
    );
  },

  runArchiveScript: async (
    workspaceId: string
  ): Promise<Result<ExecutionProcess, RunScriptError>> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/execution/archive`,
      {
        method: 'POST',
      }
    );
    return handleApiResponseAsResult<ExecutionProcess, RunScriptError>(
      response
    );
  },

  getPrComments: async (
    workspaceId: string,
    repoId: string
  ): Promise<PrCommentsResponse> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/pull-requests/comments?repo_id=${encodeURIComponent(repoId)}`
    );
    return handleApiResponse<PrCommentsResponse>(response);
  },

  /** Mark all coding agent turns for a workspace as seen */
  markSeen: async (workspaceId: string): Promise<void> => {
    const response = await makeRequest(`/api/workspaces/${workspaceId}/seen`, {
      method: 'PUT',
    });
    return handleApiResponse<void>(response);
  },

  /** Create a workspace directly from a pull request */
  createFromPr: async (
    data: CreateWorkspaceFromPrBody
  ): Promise<Result<CreateWorkspaceFromPrResponse, CreateFromPrError>> => {
    const response = await makeRequest('/api/workspaces/from-pr', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return handleApiResponseAsResult<
      CreateWorkspaceFromPrResponse,
      CreateFromPrError
    >(response);
  },
};

// Execution Process APIs
export const executionProcessesApi = {
  getDetails: async (processId: string) => {
    const response = await makeRequest(`/api/execution-processes/${processId}`);
    return handleApiResponse<
      ExecutionProcess & {
        observed_models: string[];
        configured_model?: string | null;
        hive_router?: boolean | null;
        combo?: string | null;
      }
    >(response);
  },

  getRepoStates: async (
    processId: string
  ): Promise<ExecutionProcessRepoState[]> => {
    const response = await makeRequest(
      `/api/execution-processes/${processId}/repo-states`
    );
    return handleApiResponse<ExecutionProcessRepoState[]>(response);
  },

  stopExecutionProcess: async (processId: string): Promise<void> => {
    const response = await makeRequest(
      `/api/execution-processes/${processId}/stop`,
      {
        method: 'POST',
        headers: { 'x-hivekanban-plan-source': 'owner_ui' },
      }
    );
    return handleApiResponse<void>(response);
  },

  // Open the configured terminal emulator attached to an interactive (headed)
  // execution's tmux session.
  openTerminal: async (processId: string): Promise<void> => {
    const response = await makeRequest(
      `/api/execution-processes/${processId}/open-terminal`,
      {
        method: 'POST',
      }
    );
    return handleApiResponse<void>(response);
  },

  // Open a NEW detached tmux session running `claude --resume <session_uuid>`
  // for this headed execution and attach a terminal to it.
  openClaudeResume: async (processId: string): Promise<void> => {
    const response = await makeRequest(
      `/api/execution-processes/${processId}/open-claude-resume`,
      {
        method: 'POST',
      }
    );
    return handleApiResponse<void>(response);
  },

  // Open a terminal in the execution's owning workspace directory.
  openWorkspaceTerminal: async (processId: string): Promise<void> => {
    const response = await makeRequest(
      `/api/execution-processes/${processId}/open-workspace-terminal`,
      {
        method: 'POST',
      }
    );
    return handleApiResponse<void>(response);
  },

  // Reveal the execution's owning workspace directory in the OS file manager
  // (Finder / xdg-open).
  revealWorkspace: async (processId: string): Promise<void> => {
    const response = await makeRequest(
      `/api/execution-processes/${processId}/reveal-workspace`,
      {
        method: 'POST',
      }
    );
    return handleApiResponse<void>(response);
  },

  // Type a line of input into an interactive (headed) execution's tmux session
  // (e.g. answer a question or approve a prompt) and submit it.
  sendInput: async (processId: string, text: string): Promise<void> => {
    const response = await makeRequest(
      `/api/execution-processes/${processId}/send-input`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      }
    );
    return handleApiResponse<void>(response);
  },
};

// File System APIs
export const fileSystemApi = {
  list: async (path?: string): Promise<DirectoryListResponse> => {
    const queryParam = path ? `?path=${encodeURIComponent(path)}` : '';
    const response = await makeRequest(
      `/api/filesystem/directory${queryParam}`
    );
    return handleApiResponse<DirectoryListResponse>(response);
  },

  listGitRepos: async (path?: string): Promise<DirectoryEntry[]> => {
    const queryParam = path ? `?path=${encodeURIComponent(path)}` : '';
    const response = await makeRequest(
      `/api/filesystem/git-repos${queryParam}`
    );
    return handleApiResponse<DirectoryEntry[]>(response);
  },
};

export type RegisterRepoMode = 'git' | 'direct' | 'init_git';

export interface InspectFolderResponse {
  path: string;
  name: string;
  exists: boolean;
  is_git_repo: boolean;
  has_commits: boolean;
  branches: GitBranch[];
  default_branch: string | null;
  existing_repo: Repo | null;
}

// Repo APIs
export const repoApi = {
  list: async (hostId?: string | null): Promise<Repo[]> => {
    const response = await makeHostAwareRequest('/api/repos', hostId);
    return handleApiResponse<Repo[]>(response);
  },

  listRecent: async (): Promise<Repo[]> => {
    const response = await makeRequest('/api/repos/recent');
    return handleApiResponse<Repo[]>(response);
  },

  fetchBranches: async (
    path: string,
    hostId?: string | null
  ): Promise<GitBranch[]> => {
    const response = await makeHostAwareRequest(
      '/api/repos/fetch-branches',
      hostId,
      {
        method: 'POST',
        body: JSON.stringify({ path }),
      }
    );
    await handleApiResponse<void>(response);
    return (await repoApi.inspect(path, hostId)).branches;
  },

  trackBranch: async (
    path: string,
    remoteBranch: string,
    hostId?: string | null
  ): Promise<string> => {
    const response = await makeHostAwareRequest(
      '/api/repos/track-branch',
      hostId,
      {
        method: 'POST',
        body: JSON.stringify({ path, remote_branch: remoteBranch }),
      }
    );
    return handleApiResponse<string>(response);
  },

  inspect: async (
    path: string,
    hostId?: string | null
  ): Promise<InspectFolderResponse> => {
    const response = await makeHostAwareRequest('/api/repos/inspect', hostId, {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
    return handleApiResponse<InspectFolderResponse>(response);
  },

  getById: async (repoId: string, hostId?: string | null): Promise<Repo> => {
    const response = await makeHostAwareRequest(`/api/repos/${repoId}`, hostId);
    return handleApiResponse<Repo>(response);
  },

  update: async (
    repoId: string,
    data: UpdateRepo,
    hostId?: string | null
  ): Promise<Repo> => {
    const response = await makeHostAwareRequest(
      `/api/repos/${repoId}`,
      hostId,
      {
        method: 'PUT',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponse<Repo>(response);
  },

  delete: async (repoId: string, hostId?: string | null): Promise<void> => {
    const response = await makeHostAwareRequest(
      `/api/repos/${repoId}`,
      hostId,
      {
        method: 'DELETE',
      }
    );
    return handleApiResponse<void>(response);
  },

  register: async (
    data: {
      path: string;
      display_name?: string;
      mode?: RegisterRepoMode;
      default_target_branch?: string;
    },
    hostId?: string | null
  ): Promise<Repo> => {
    const response = await makeHostAwareRequest('/api/repos', hostId, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return handleApiResponse<Repo>(response);
  },

  getBranches: async (
    repoId: string,
    hostId?: string | null
  ): Promise<GitBranch[]> => {
    const response = await makeHostAwareRequest(
      `/api/repos/${repoId}/branches`,
      hostId
    );
    return handleApiResponse<GitBranch[]>(response);
  },

  getReleasePreflight: async (
    repoId: string,
    projectId?: string | null,
    hostId?: string | null
  ): Promise<RepoReleasePreflight> => {
    const query = projectId
      ? `?project_id=${encodeURIComponent(projectId)}`
      : '';
    const response = await makeHostAwareRequest(
      `/api/repos/${repoId}/release-preflight${query}`,
      hostId
    );
    return handleApiResponse<RepoReleasePreflight>(response);
  },

  createReleaseTag: async (
    repoId: string,
    data: CreateReleaseTagRequest,
    hostId?: string | null
  ): Promise<CreateReleaseTagResponse> => {
    const response = await makeHostAwareRequest(
      `/api/repos/${repoId}/release-tag`,
      hostId,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponse<CreateReleaseTagResponse>(response);
  },

  init: async (
    data: {
      parent_path: string;
      folder_name: string;
      init_git?: boolean;
    },
    hostId?: string | null
  ): Promise<Repo> => {
    const response = await makeHostAwareRequest('/api/repos/init', hostId, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return handleApiResponse<Repo>(response);
  },

  getBatch: async (ids: string[]): Promise<Repo[]> => {
    const response = await makeRequest('/api/repos/batch', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
    return handleApiResponse<Repo[]>(response);
  },

  openEditor: async (
    repoId: string,
    data: OpenEditorRequest
  ): Promise<OpenEditorResponse> => {
    const response = await makeRequest(`/api/repos/${repoId}/open-editor`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return handleApiResponse<OpenEditorResponse>(response);
  },

  searchFiles: async (
    repoId: string,
    query: string,
    mode?: SearchMode,
    options?: RequestInit
  ): Promise<SearchResult[]> => {
    const modeParam = mode ? `&mode=${encodeURIComponent(mode)}` : '';
    const response = await makeRequest(
      `/api/repos/${repoId}/search?q=${encodeURIComponent(query)}${modeParam}`,
      options
    );
    return handleApiResponse<SearchResult[]>(response);
  },

  listOpenPrs: async (
    repoId: string,
    remoteName?: string
  ): Promise<Result<PullRequestDetail[], ListPrsError>> => {
    const params = remoteName
      ? `?remote=${encodeURIComponent(remoteName)}`
      : '';
    const response = await makeRequest(`/api/repos/${repoId}/prs${params}`);
    return handleApiResponseAsResult<PullRequestDetail[], ListPrsError>(
      response
    );
  },

  listRemotes: async (repoId: string): Promise<GitRemote[]> => {
    const response = await makeRequest(`/api/repos/${repoId}/remotes`);
    return handleApiResponse<GitRemote[]>(response);
  },
};

// Issue PR linking APIs
export const issuePrsApi = {
  getPrInfo: async (
    url: string
  ): Promise<Result<PullRequestDetail, ListPrsError>> => {
    const response = await makeRequest(
      `/api/repos/pr-info?url=${encodeURIComponent(url)}`
    );
    return handleApiResponseAsResult<PullRequestDetail, ListPrsError>(response);
  },
};

// Config APIs (backwards compatible)
export type VersionPolicy = 'auto_stable' | 'latest' | 'pinned' | 'local';
export type VersionAction =
  | { action: 'check' | 'update' | 'rollback' }
  | { action: 'set'; policy: VersionPolicy; version?: string };
export type ExecutorVersion = {
  policy: VersionPolicy;
  source: 'local' | 'managed' | 'npx';
  active: string | null;
  previous: string | null;
  checked: number;
  latest: string | null;
  error: string | null;
  package: string | null;
};
export const configApi = {
  executorVersion: async (
    bin: string,
    action?: VersionAction
  ): Promise<ExecutorVersion> => {
    const response = await makeRequest(
      '/api/agents/versions/' + encodeURIComponent(bin),
      action
        ? { method: 'POST', body: JSON.stringify(action) }
        : { cache: 'no-store' }
    );
    return handleApiResponse<ExecutorVersion>(response);
  },
  getConfig: async (hostId?: string | null): Promise<UserSystemInfo> => {
    const response = await makeHostAwareRequest('/api/info', hostId, {
      cache: 'no-store',
    });
    return handleApiResponse<UserSystemInfo>(response);
  },
  saveConfig: async (
    config: Config,
    hostId?: string | null
  ): Promise<Config> => {
    const response = await makeHostAwareRequest('/api/config', hostId, {
      method: 'PUT',
      body: JSON.stringify(config),
    });
    return handleApiResponse<Config>(response);
  },
  checkEditorAvailability: async (
    editorType: EditorType
  ): Promise<CheckEditorAvailabilityResponse> => {
    const response = await makeRequest(
      `/api/editors/check-availability?editor_type=${encodeURIComponent(editorType)}`
    );
    return handleApiResponse<CheckEditorAvailabilityResponse>(response);
  },
  checkAgentAvailability: async (
    agent: BaseCodingAgent
  ): Promise<AvailabilityInfo> => {
    const response = await makeRequest(
      `/api/agents/check-availability?executor=${encodeURIComponent(agent)}`
    );
    return handleApiResponse<AvailabilityInfo>(response);
  },
  getCliStatuses: async (): Promise<CliStatusInfo[]> => {
    const response = await makeRequest('/api/agents/cli-status', {
      cache: 'no-store',
    });
    return handleApiResponse<CliStatusInfo[]>(response);
  },
  installCli: async (executor: BaseCodingAgent): Promise<CliActionResult> => {
    const response = await makeRequest('/api/agents/cli-install', {
      method: 'POST',
      body: JSON.stringify({ executor }),
    });
    return handleApiResponse<CliActionResult>(response);
  },
  loginCli: async (executor: BaseCodingAgent): Promise<CliActionResult> => {
    const response = await makeRequest('/api/agents/cli-login', {
      method: 'POST',
      body: JSON.stringify({ executor }),
    });
    return handleApiResponse<CliActionResult>(response);
  },
};

// File-based card pipelines (`~/.hivekanban/pipelines/*.toml`).
export const pipelinesApi = {
  list: async (): Promise<Pipeline[]> => {
    const response = await makeRequest('/api/pipelines', { cache: 'no-store' });
    return handleApiResponse<Pipeline[]>(response);
  },
  status: async (): Promise<PipelineFileStatus[]> => {
    const response = await makeRequest('/api/pipelines/status', {
      cache: 'no-store',
    });
    return handleApiResponse<PipelineFileStatus[]>(response);
  },
  validate: async (
    id: string,
    content: string
  ): Promise<PipelineValidation> => {
    const response = await makeRequest('/api/pipelines/validate', {
      method: 'POST',
      body: JSON.stringify({ id, content }),
    });
    return handleApiResponse<PipelineValidation>(response);
  },
  getRaw: async (id: string): Promise<string> => {
    const response = await makeRequest(
      `/api/pipelines/${encodeURIComponent(id)}/raw`,
      { cache: 'no-store' }
    );
    return handleApiResponse<string>(response);
  },
  saveRaw: async (id: string, content: string): Promise<Pipeline> => {
    const response = await makeRequest(
      `/api/pipelines/${encodeURIComponent(id)}/raw`,
      { method: 'PUT', body: JSON.stringify({ content }) }
    );
    return handleApiResponse<Pipeline>(response);
  },
  resetOne: async (id: string): Promise<Pipeline> => {
    const response = await makeRequest(
      `/api/pipelines/${encodeURIComponent(id)}/reset`,
      { method: 'POST' }
    );
    return handleApiResponse<Pipeline>(response);
  },
  resetDefaults: async (): Promise<Pipeline[]> => {
    const response = await makeRequest('/api/pipelines/reset-defaults', {
      method: 'POST',
    });
    return handleApiResponse<Pipeline[]>(response);
  },
  remove: async (id: string): Promise<void> => {
    const response = await makeRequest(
      `/api/pipelines/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
    return handleApiResponse<void>(response);
  },
};

// File-based recurrent routines (`~/.hivekanban/recurrent/*.toml`).
export const recurrentApi = {
  list: async (): Promise<Routine[]> => {
    const response = await makeRequest('/api/recurrent', { cache: 'no-store' });
    return handleApiResponse<Routine[]>(response);
  },
  getRaw: async (id: string): Promise<string> => {
    const response = await makeRequest(
      `/api/recurrent/${encodeURIComponent(id)}/raw`,
      { cache: 'no-store' }
    );
    return handleApiResponse<string>(response);
  },
  saveRaw: async (id: string, content: string): Promise<Routine> => {
    const response = await makeRequest(
      `/api/recurrent/${encodeURIComponent(id)}/raw`,
      { method: 'PUT', body: JSON.stringify({ content }) }
    );
    return handleApiResponse<Routine, RecurrentTomlError>(response);
  },
  setEnabled: async (id: string, enabled: boolean): Promise<Routine> => {
    const response = await makeRequest(
      `/api/recurrent/${encodeURIComponent(id)}/${enabled ? 'enable' : 'disable'}`,
      { method: 'POST' }
    );
    return handleApiResponse<Routine>(response);
  },
  run: async (id: string): Promise<RunRoutineResponse> => {
    const response = await makeRequest(
      `/api/recurrent/${encodeURIComponent(id)}/run`,
      { method: 'POST' }
    );
    return handleApiResponse<RunRoutineResponse>(response);
  },
  remove: async (id: string): Promise<void> => {
    const response = await makeRequest(
      `/api/recurrent/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
    return handleApiResponse<void>(response);
  },
};

// Task Tags APIs (all tags are global)
// ADR-038: per-CLI skills/MCP/hooks for HiveKanban's headless runs.
export const agentExtensionsApi = {
  load: async (): Promise<AgentExtensionsResponse> => {
    const response = await makeRequest('/api/agent-extensions');
    return handleApiResponse<AgentExtensionsResponse>(response);
  },
  save: async (
    cli: string,
    prefs: CliExtensionPrefs
  ): Promise<CliExtensionPrefs> => {
    const response = await makeRequest('/api/agent-extensions', {
      method: 'PUT',
      body: JSON.stringify({ cli, prefs }),
    });
    return handleApiResponse<CliExtensionPrefs>(response);
  },
};

export const telegramApi = {
  getStatus: async (): Promise<TelegramStatus> => {
    const response = await makeRequest('/api/telegram/status');
    return handleApiResponse<TelegramStatus>(response);
  },

  sendTest: async (): Promise<TelegramTestResponse> => {
    const response = await makeRequest('/api/telegram/test', {
      method: 'POST',
    });
    return handleApiResponse<TelegramTestResponse>(response);
  },
};

// Embedded 9router sidecar (ADR-026)
export interface RoutingPreviewRow {
  agent: string;
  phase: 'plan' | 'implementation' | 'review' | 'captain' | 'fast';
  profile: string;
  role: string;
  routed: boolean;
  source: 'profile' | 'phase' | 'role' | 'native';
  model: string | null;
  unavailable: boolean;
}

export const nineRouterApi = {
  preview: async (): Promise<RoutingPreviewRow[]> =>
    handleApiResponse<RoutingPreviewRow[]>(
      await makeRequest('/api/router/preview')
    ),
  getStatus: async (checkUpdates = false): Promise<NineRouterStatus> => {
    const response = await makeRequest(
      `/api/router/status${checkUpdates ? '?check_updates=true' : ''}`
    );
    return handleApiResponse<NineRouterStatus>(response);
  },

  getLogs: async (limit = 300): Promise<NineRouterLogs> => {
    const response = await makeRequest(`/api/router/logs?limit=${limit}`);
    return handleApiResponse<NineRouterLogs>(response);
  },

  action: async (
    action: 'install' | 'start' | 'stop' | 'restart' | 'update' | 'rollback'
  ): Promise<NineRouterStatus> => {
    const response = await makeRequest(`/api/router/${action}`, {
      method: 'POST',
    });
    return handleApiResponse<NineRouterStatus>(response);
  },

  getSuggestions: async (): Promise<ComboSuggestions> => {
    const response = await makeRequest('/api/router/suggestions');
    return handleApiResponse<ComboSuggestions>(response);
  },

  applyCombo: async (
    name: string,
    models: string[]
  ): Promise<ComboSuggestions> => {
    const response = await makeRequest('/api/router/combos', {
      method: 'POST',
      body: JSON.stringify({ name, models }),
    });
    return handleApiResponse<ComboSuggestions>(response);
  },

  verifyModels: async (models: string[]): Promise<ModelCheck[]> => {
    const response = await makeRequest('/api/router/models/verify', {
      method: 'POST',
      body: JSON.stringify({ models }),
    });
    return handleApiResponse<ModelCheck[]>(response);
  },

  unblockModel: async (id: string): Promise<ComboSuggestions> => {
    const response = await makeRequest('/api/router/models/unblock', {
      method: 'POST',
      body: JSON.stringify({ id }),
    });
    return handleApiResponse<ComboSuggestions>(response);
  },

  undoCombo: async (name: string): Promise<ComboSuggestions> => {
    const response = await makeRequest('/api/router/combos/undo', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    return handleApiResponse<ComboSuggestions>(response);
  },

  /** Per-session combo rotation on/off; returns combo → rotation count. */
  setSessionRotation: async (
    enabled: boolean
  ): Promise<Record<string, number>> => {
    const response = await makeRequest('/api/router/session-rotation', {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    });
    return handleApiResponse<Record<string, number>>(response);
  },

  /** How every combo walks its models: fallback or round-robin. */
  setComboStrategy: async (
    strategy: 'fallback' | 'round-robin'
  ): Promise<void> => {
    const response = await makeRequest('/api/router/combo-strategy', {
      method: 'POST',
      body: JSON.stringify({ strategy }),
    });
    return handleApiResponse<void>(response);
  },
};

export const tagsApi = {
  list: async (params?: TagSearchParams): Promise<Tag[]> => {
    const queryParam = params?.search
      ? `?search=${encodeURIComponent(params.search)}`
      : '';
    const response = await makeRequest(`/api/tags${queryParam}`);
    return handleApiResponse<Tag[]>(response);
  },

  create: async (data: CreateTag): Promise<Tag> => {
    const response = await makeRequest('/api/tags', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return handleApiResponse<Tag>(response);
  },

  update: async (tagId: string, data: UpdateTag): Promise<Tag> => {
    const response = await makeRequest(`/api/tags/${tagId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    return handleApiResponse<Tag>(response);
  },

  delete: async (tagId: string): Promise<void> => {
    const response = await makeRequest(`/api/tags/${tagId}`, {
      method: 'DELETE',
    });
    return handleApiResponse<void>(response);
  },
};

// Profiles API
export const profilesApi = {
  load: async (
    hostId?: string | null
  ): Promise<{ content: string; path: string }> => {
    const response = await makeHostAwareRequest('/api/profiles', hostId);
    return handleApiResponse<{ content: string; path: string }>(response);
  },
  save: async (content: string, hostId?: string | null): Promise<string> => {
    const response = await makeHostAwareRequest('/api/profiles', hostId, {
      method: 'PUT',
      body: content,
      headers: {
        'Content-Type': 'application/json',
      },
    });
    return handleApiResponse<string>(response);
  },
};

// Downscale oversized raster screenshots (e.g. 3600x2338 Retina PNGs) before
// uploading so agent tool reads remain fast and within model context limits.
const MAX_UPLOAD_IMAGE_DIMENSION = 1600;
const MIN_BYTES_FOR_IMAGE_DOWNSCALE = 350 * 1024;

async function downscaleOversizedImage(file: File): Promise<File> {
  if (
    typeof window === 'undefined' ||
    typeof createImageBitmap !== 'function' ||
    file.size < MIN_BYTES_FOR_IMAGE_DOWNSCALE ||
    !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)
  ) {
    return file;
  }

  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    const maxSide = Math.max(width, height);
    if (maxSide <= MAX_UPLOAD_IMAGE_DIMENSION) {
      bitmap.close();
      return file;
    }

    const scale = MAX_UPLOAD_IMAGE_DIMENSION / maxSide;
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return file;
    }
    ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
    bitmap.close();

    const outputType = file.type === 'image/png' ? 'image/png' : file.type;
    const quality = outputType === 'image/png' ? undefined : 0.88;
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, outputType, quality)
    );
    if (!blob || blob.size >= file.size) {
      return file;
    }

    return new File([blob], file.name, {
      type: outputType,
      lastModified: file.lastModified,
    });
  } catch {
    return file;
  }
}

// Workspace attachments API
export const attachmentsApi = {
  upload: async (attachment: File): Promise<AttachmentResponse> => {
    const optimized = await downscaleOversizedImage(attachment);
    const formData = new FormData();
    formData.append('image', optimized);

    const response = await makeLocalApiRequest('/api/attachments/upload', {
      method: 'POST',
      body: formData,
      credentials: 'include',
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new ApiError(
        `Failed to upload attachment: ${errorText}`,
        response.status,
        response
      );
    }

    return handleApiResponse<AttachmentResponse>(response);
  },

  uploadForAttempt: async (
    workspaceId: string,
    sessionId: string,
    attachment: File
  ): Promise<AttachmentResponse> => {
    const optimized = await downscaleOversizedImage(attachment);
    const formData = new FormData();
    formData.append('image', optimized);

    const response = await makeLocalApiRequest(
      `/api/workspaces/${workspaceId}/attachments/upload?session_id=${sessionId}`,
      {
        method: 'POST',
        body: formData,
        credentials: 'include',
      }
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new ApiError(
        `Failed to upload attachment: ${errorText}`,
        response.status,
        response
      );
    }

    return handleApiResponse<AttachmentResponse>(response);
  },

  linkIssueAttachments: async (
    issueId: string,
    attachmentIds: string[]
  ): Promise<void> => {
    const response = await makeRequest(`/api/issues/${issueId}/attachments`, {
      method: 'POST',
      body: JSON.stringify({ attachment_ids: attachmentIds }),
    });
    if (!response.ok) {
      throw new ApiError(
        `Failed to link issue attachments: ${response.statusText}`,
        response.status,
        response
      );
    }
    await handleApiResponse<void>(response);
  },

  linkCommentAttachments: async (
    commentId: string,
    attachmentIds: string[]
  ): Promise<void> => {
    const response = await makeRequest(
      `/api/comments/${commentId}/attachments`,
      {
        method: 'POST',
        body: JSON.stringify({ attachment_ids: attachmentIds }),
      }
    );
    if (!response.ok) {
      throw new ApiError(
        `Failed to link comment attachments: ${response.statusText}`,
        response.status,
        response
      );
    }
    await handleApiResponse<void>(response);
  },

  getAttachmentUrl: (attachmentId: string): string => {
    return `/api/attachments/${attachmentId}/file`;
  },
};

// Approval API
export const approvalsApi = {
  respond: async (
    approvalId: string,
    payload: ApprovalResponse,
    signal?: AbortSignal
  ): Promise<ApprovalStatus> => {
    const res = await makeRequest(`/api/approvals/${approvalId}/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });

    return handleApiResponse<ApprovalStatus>(res);
  },
};

// ADR-019: the User entity has been excised — no users API.

// Scratch API
export const scratchApi = {
  // Local scratch reads currently return BadRequest for an absent row.
  getOptional: async (
    scratchType: ScratchType,
    id: string
  ): Promise<Scratch | null> => {
    const response = await makeRequest(`/api/scratch/${scratchType}/${id}`);
    if (response.status === 404) return null;
    if (response.status === 400) {
      const error = await response
        .clone()
        .json()
        .catch(() => null);
      if (error?.message === 'Scratch not found') return null;
    }
    return handleApiResponse<Scratch>(response);
  },
  create: async (
    scratchType: ScratchType,
    id: string,
    data: CreateScratch
  ): Promise<Scratch> => {
    const response = await makeRequest(`/api/scratch/${scratchType}/${id}`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return handleApiResponse<Scratch>(response);
  },

  get: async (scratchType: ScratchType, id: string): Promise<Scratch> => {
    const response = await makeRequest(`/api/scratch/${scratchType}/${id}`);
    return handleApiResponse<Scratch>(response);
  },

  update: async (
    scratchType: ScratchType,
    id: string,
    data: UpdateScratch
  ): Promise<void> => {
    const response = await makeRequest(`/api/scratch/${scratchType}/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    return handleApiResponse<void>(response);
  },

  delete: async (scratchType: ScratchType, id: string): Promise<void> => {
    const response = await makeRequest(`/api/scratch/${scratchType}/${id}`, {
      method: 'DELETE',
    });
    return handleApiResponse<void>(response);
  },

  getStreamUrl: (scratchType: ScratchType, id: string): string =>
    `/api/scratch/${scratchType}/${id}/stream/ws`,
};

// Agents API
export const agentsApi = {
  getDiscoveredOptionsStreamUrl: (
    agent: BaseCodingAgent,
    opts?: { workspaceId?: string; sessionId?: string; repoId?: string }
  ): string => {
    const params = new URLSearchParams();
    params.set('executor', agent);
    if (opts?.workspaceId) params.set('workspace_id', opts.workspaceId);
    if (opts?.sessionId) params.set('session_id', opts.sessionId);
    if (opts?.repoId) params.set('repo_id', opts.repoId);

    return `/api/agents/discovered-options/ws?${params.toString()}`;
  },

  getPresetOptions: async (
    query: AgentPresetOptionsQuery
  ): Promise<ExecutorConfig> => {
    const params = new URLSearchParams();
    params.set('executor', query.executor);
    if (query.variant) params.set('variant', query.variant);
    const response = await makeRequest(
      `/api/agents/preset-options?${params.toString()}`
    );
    return handleApiResponse<ExecutorConfig>(response);
  },
};

// Queue API for session follow-up messages
export const queueApi = {
  /**
   * Queue a follow-up message to be executed when current execution finishes
   */
  queue: async (
    sessionId: string,
    data: DraftFollowUpData
  ): Promise<QueueStatus> => {
    const response = await makeRequest(`/api/sessions/${sessionId}/queue`, {
      method: 'POST',
      headers: { 'x-hivekanban-plan-source': 'owner_ui' },
      body: JSON.stringify(data),
    });
    return handleApiResponse<QueueStatus>(response);
  },

  /**
   * Cancel/clear all queued follow-up messages for a session
   */
  cancel: async (sessionId: string): Promise<QueueStatus> => {
    const response = await makeRequest(`/api/sessions/${sessionId}/queue`, {
      method: 'DELETE',
    });
    return handleApiResponse<QueueStatus>(response);
  },

  /**
   * Remove a single queued follow-up message by id
   */
  removeItem: async (
    sessionId: string,
    itemId: string
  ): Promise<QueueStatus> => {
    const response = await makeRequest(
      `/api/sessions/${sessionId}/queue/${itemId}`,
      {
        method: 'DELETE',
      }
    );
    return handleApiResponse<QueueStatus>(response);
  },

  /**
   * Promote a queued item into an immediate live mid-turn steer
   * (or run immediately if the session is already idle)
   */
  steerItem: async (
    sessionId: string,
    itemId: string
  ): Promise<SteerQueueResponse> => {
    const response = await makeRequest(
      `/api/sessions/${sessionId}/queue/${itemId}/steer`,
      {
        method: 'POST',
        headers: { 'x-hivekanban-plan-source': 'owner_ui' },
      }
    );
    return handleApiResponse<SteerQueueResponse>(response);
  },

  /**
   * Get the current queue status for a session
   */
  getStatus: async (sessionId: string): Promise<QueueStatus> => {
    const response = await makeRequest(`/api/sessions/${sessionId}/queue`);
    return handleApiResponse<QueueStatus>(response);
  },
};

// Search API (multi-repo file search)
export const searchApi = {
  searchFiles: async (
    repoIds: string[],
    query: string,
    mode?: SearchMode,
    options?: RequestInit
  ): Promise<SearchResult[]> => {
    const repoIdsParam = repoIds.join(',');
    const modeParam = mode ? `&mode=${encodeURIComponent(mode)}` : '';
    const response = await makeRequest(
      `/api/search?q=${encodeURIComponent(query)}&repo_ids=${encodeURIComponent(repoIdsParam)}${modeParam}`,
      options
    );
    return handleApiResponse<SearchResult[]>(response);
  },
};

// ADR-016 — per-project / per-board orchestrator prompt endpoints. These
// live under `/api/*` (NOT `/v1/*`) because `handleApiResponse` requires
// the `ApiResponse` envelope (`{ success, data, error_data, message }`)
// and throws when `success === undefined` — the `/v1/*` fallback router
// returns bare shapes and would trip this immediately. The MCP
export interface TokenBudgetLimits {
  captain_tokens: number;
  crew_tokens: number;
  card_tokens: number;
}

export interface ScopeUsageSummary {
  used_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cache_write_tokens: number;
  cache_read_tokens: number;
  cost_usd: number | null;
  executions: number;
  next_release_at: string | null;
  next_release_tokens: number;
  unblocks_at: string | null;
}

export interface IssueUsageSummary {
  issue_id: string;
  simple_id: string;
  title: string;
  status_name: string;
  crew_used_tokens: number;
  captain_single_tokens: number;
  card_used_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number | null;
  executions: number;
  primary_executor: string | null;
  primary_model: string | null;
  crew_next_release_at: string | null;
  crew_next_release_tokens: number;
  crew_unblocks_at: string | null;
  card_next_release_at: string | null;
  card_next_release_tokens: number;
  card_unblocks_at: string | null;
}

export interface ModelUsageRow {
  key: string;
  executor: string | null;
  model: string | null;
  captain_tokens: number;
  crew_tokens: number;
  used_tokens: number;
  cache_read_tokens: number;
  cost_usd: number | null;
  executions: number;
}

export interface HourlyUsageBucket {
  hour_start: string;
  captain_tokens: number;
  crew_tokens: number;
  cache_read_tokens: number;
}

export interface ProjectTokenUsageSnapshot {
  project_id: string;
  generated_at: string;
  captain_workspace_id: string | null;
  limits: TokenBudgetLimits;
  captain: ScopeUsageSummary;
  crew_total: ScopeUsageSummary;
  project_total: ScopeUsageSummary;
  issues: IssueUsageSummary[];
  models: ModelUsageRow[];
  hourly: HourlyUsageBucket[];
}

// `get_orchestrator_prompt` tool shares the same wire contract.
export const projectsApi = {
  getTokenUsage: async (
    projectId: string,
    signal?: AbortSignal
  ): Promise<ProjectTokenUsageSnapshot> => {
    const response = await makeRequest(
      `/api/projects/${encodeURIComponent(projectId)}/token-usage`,
      { signal }
    );
    return handleApiResponse<ProjectTokenUsageSnapshot>(response);
  },

  /** Repos linked to a project (`GET /v1/projects/{id}/repos`). */
  listRepos: async (projectId: string): Promise<Repo[]> => {
    const response = await makeRequest(`/v1/projects/${projectId}/repos`);
    if (!response.ok) {
      throw new Error(`Failed to load project repos (${response.status})`);
    }
    const body = (await response.json()) as { repos?: Repo[] };
    return body.repos ?? [];
  },

  /** Linked repos (primary first) with each repo's project default branch. */
  listReposWithBranches: async (
    projectId: string
  ): Promise<{
    repos: Repo[];
    branches: Record<string, string>;
    overrides: Record<string, string>;
  }> => {
    const response = await makeRequest(`/v1/projects/${projectId}/repos`);
    if (!response.ok) {
      throw new Error(`Failed to load project repos (${response.status})`);
    }
    const body = (await response.json()) as {
      repos?: Repo[];
      branches?: Record<string, string>;
      overrides?: Record<string, string>;
    };
    // Older backends only expose resolved branches. Preserve distinct choices.
    const repos = body.repos ?? [];
    const branches = body.branches ?? {};
    const overrides =
      body.overrides ??
      Object.fromEntries(
        repos
          .filter(
            (r) => branches[r.id] && branches[r.id] !== r.default_target_branch
          )
          .map((r) => [r.id, branches[r.id]])
      );
    return { repos, branches, overrides };
  },

  setPrimaryRepo: async (projectId: string, repoId: string): Promise<void> => {
    const response = await makeRequest(
      `/v1/projects/${projectId}/repos/${repoId}/primary`,
      { method: 'PUT' }
    );
    if (!response.ok) {
      throw new Error(`Failed to set primary repo (${response.status})`);
    }
  },

  linkRepo: async (projectId: string, repoId: string): Promise<void> => {
    const response = await makeRequest(`/v1/projects/${projectId}/repos`, {
      method: 'POST',
      body: JSON.stringify({ repo_id: repoId }),
    });
    if (!response.ok) {
      throw new Error(`Failed to link repo (${response.status})`);
    }
  },

  unlinkRepo: async (projectId: string, repoId: string): Promise<void> => {
    const response = await makeRequest(
      `/v1/projects/${projectId}/repos/${repoId}`,
      { method: 'DELETE' }
    );
    if (!response.ok) {
      throw new Error(`Failed to unlink repo (${response.status})`);
    }
  },

  getOrchestratorPrompt: async (
    projectId: string
  ): Promise<OrchestratorPromptResponse> => {
    const response = await makeRequest(
      `/api/projects/${projectId}/orchestrator-prompt`
    );
    return handleApiResponse<OrchestratorPromptResponse>(response);
  },

  getGlobalOrchestratorPrompt:
    async (): Promise<GlobalOrchestratorPromptResponse> => {
      const response = await makeRequest('/api/orchestrator-prompt/global');
      return handleApiResponse(response);
    },

  putGlobalOrchestratorPrompt: async (
    orchestrator_prompt: string
  ): Promise<GlobalOrchestratorPromptResponse> => {
    const response = await makeRequest('/api/orchestrator-prompt/global', {
      method: 'PUT',
      body: JSON.stringify({ orchestrator_prompt }),
    });
    return handleApiResponse(response);
  },

  resolveOrchestratorPrompt: async (
    projectId: string
  ): Promise<ResolvedOrchestratorPromptResponse> => {
    const response = await makeRequest(
      `/api/projects/${projectId}/orchestrator-prompt/resolve`
    );
    return handleApiResponse<ResolvedOrchestratorPromptResponse>(response);
  },

  putOrchestratorPrompt: async (
    projectId: string,
    data: UpdateOrchestratorPromptRequest
  ): Promise<OrchestratorPromptResponse> => {
    const response = await makeRequest(
      `/api/projects/${projectId}/orchestrator-prompt`,
      { method: 'PUT', body: JSON.stringify(data) }
    );
    return handleApiResponse<OrchestratorPromptResponse>(response);
  },
};

export type ApproveIssueScope = 'issue' | 'revision';

export interface ApproveIssueRequest {
  owner: string;
  revision?: string | null;
  scope: ApproveIssueScope;
}

/**
 * MCP-facing `/api/issues/{id}/approve` contract (HIVE-85). The UI uses this
 * REST route directly rather than calling MCP from the frontend.
 */
export type WorkspaceRelationKind =
  | 'root'
  | 'stacked'
  | 'parallel'
  | 'divergent';

export interface WorkspaceLineageNode {
  workspaceId: string;
  issueId: string;
  branch: string;
  targetBranch: string | null;
  parentWorkspaceId: string | null;
  rootBranch: string | null;
  depth: number;
  relationKind: WorkspaceRelationKind;
  isLeafTip: boolean;
  childWorkspaceIds: string[];
  parentIssueId?: string | null;
  targetWorkspaceId?: string | null;
  targetWorkspaceIssueId?: string | null;
  targetWorkspaceIssueKey?: string | null;
}

export interface MergeReadySubIssuesResponse {
  mergedIssueIds: string[];
  mergedWorkspaceIds: string[];
  failedAt: ShipFailure | null;
}

export interface ShipIssueWorkspacesRequest {
  workspaceIds?: string[];
  mode?: 'to_root' | 'to_parent';
  push?: boolean;
  archiveUnselected?: boolean;
}

export interface ShipFailure {
  workspaceId: string;
  targetBranch: string;
  op: string;
  conflictedFiles: string[];
  message: string;
}

export interface ShipIssueWorkspacesResponse {
  succeededWorkspaceIds: string[];
  mergedToRoot: boolean;
  pushed: boolean;
  pushError: string | null;
  failedAt: ShipFailure | null;
}

export interface PlanSnapshot {
  version?: number;
  workspace: string;
  execution: string;
  revision: string;
  bases: [string, string][];
}

export type PlanCheckoutState =
  | 'ready'
  | 'missing_base'
  | 'base_changed'
  | 'branch_changed'
  | 'dirty_worktree'
  | 'git_unwritable';

export interface PlanCheckoutRepoStatus {
  repo_id: string;
  repo_name: string;
  expected_sha: string;
  current_sha: string | null;
  expected_branch: string;
  current_branch: string | null;
  clean: boolean;
}

export interface PlanCheckoutInspection {
  state: PlanCheckoutState;
  message: string | null;
  repos: PlanCheckoutRepoStatus[];
}

export interface PlanVersionSummary {
  version: number;
  snapshot: PlanSnapshot;
  published_at: string;
}
export interface ArchivedPlan {
  snapshot: PlanSnapshot;
  markdown: string;
  mockup: string | null;
  notes: string | null;
  captain_note: string | null;
  decision: {
    action: string;
    note?: string;
    executor?: string;
    selections?: number[][];
  } | null;
}

export interface PlanReviewResponse {
  queued_ids?: string[];
  planner_running?: boolean;
  planner_interrupted?: boolean;
  recent_activity?: {
    execution: string;
    action: string;
    actor: string;
    reason: string;
    occurred_at: string;
  }[];
  planner_waiting?: boolean;
  legacy_mockup?: string | null;
  choices?: {
    label: string;
    options: string[];
    multiple: boolean;
    required: boolean;
    recommended?: string | null;
  }[];
  planner?: BaseCodingAgent | null;
  planner_model?: string | null;
  snapshot: PlanSnapshot;
  markdown: string;
  session: string;
  status: string;
  issue_simple_id?: string;
  issue_title?: string;
  workspace_name?: string | null;
  workspace_branch?: string;
  checkout?: PlanCheckoutInspection;
  captain_rounds?: number;
  captain_note?: string | null;
  captain_note_kind?: string | null;
  captain_review_started_at?: string | null;
  queued_count?: number;
}

export type PlanDecisionAction = 'approve' | 'replan' | 'disable';

export interface PlanDecisionPayload {
  queued_ids?: string[];
  selections?: number[][];
  execution_agent?: BaseCodingAgent | null;
  snapshot?: PlanSnapshot | null;
  action: PlanDecisionAction;
  note?: string;
  clear_queue?: boolean;
  execution_policy?: PermissionPolicy;
}

export const kanbanApi = {
  planVersions: async (id: string) =>
    handleApiResponse<PlanVersionSummary[]>(
      await makeRequest('/api/issues/' + id + '/plan-versions', {
        cache: 'no-store',
      })
    ),
  planVersion: async (id: string, version: number) =>
    handleApiResponse<ArchivedPlan>(
      await makeRequest('/api/issues/' + id + '/plan-versions/' + version, {
        cache: 'no-store',
      })
    ),
  planReview: async (id: string) =>
    handleApiResponse<PlanReviewResponse>(
      await makeRequest('/api/issues/' + id + '/plan-review', {
        cache: 'no-store',
      })
    ),
  decidePlan: async (id: string, decision: PlanDecisionPayload) => {
    const trimmedNote = decision.note?.trim();
    const result = await handleApiResponse<
      ExecutionProcess | { disabled: boolean }
    >(
      await makeRequest('/api/issues/' + id + '/plan-review', {
        method: 'POST',
        headers: { 'x-hivekanban-owner-action': 'plan-review' },
        body: JSON.stringify({
          ...(decision.snapshot ? { snapshot: decision.snapshot } : {}),
          ...(decision.action !== 'disable'
            ? { approve: decision.action === 'approve' }
            : {}),
          action: decision.action,
          ...(decision.selections?.length
            ? { selections: decision.selections }
            : {}),
          ...(trimmedNote ? { note: trimmedNote } : {}),
          ...(decision.clear_queue
            ? { clear_queue: true, queued_ids: decision.queued_ids }
            : {}),
          ...(decision.action === 'approve' && decision.execution_agent
            ? { execution_agent: decision.execution_agent }
            : {}),
          ...(decision.action === 'approve' && decision.execution_policy
            ? { execution_policy: decision.execution_policy }
            : {}),
        }),
      })
    );
    if (
      decision.action === 'approve' &&
      decision.snapshot &&
      result &&
      'session_id' in result
    ) {
      window.dispatchEvent(
        new CustomEvent('hivekanban:implementation-session', {
          detail: {
            workspace: decision.snapshot.workspace,
            session: result.session_id,
            action: result.executor_action,
          },
        })
      );
    }
    return result;
  },
  getProjectWorkspaceLineage: async (
    projectId: string
  ): Promise<WorkspaceLineageNode[]> => {
    const response = await makeRequest(
      `/api/projects/${projectId}/workspace-lineage`
    );
    return handleApiResponse<WorkspaceLineageNode[]>(response);
  },
  getIssueWorkspaceLineage: async (
    issueId: string
  ): Promise<WorkspaceLineageNode[]> => {
    const response = await makeRequest(
      `/api/issues/${issueId}/workspace-lineage`
    );
    return handleApiResponse<WorkspaceLineageNode[]>(response);
  },
  getWorkspaceLineage: async (
    workspaceId: string
  ): Promise<WorkspaceLineageNode[]> => {
    const response = await makeRequest(
      `/api/workspaces/${workspaceId}/lineage`
    );
    return handleApiResponse<WorkspaceLineageNode[]>(response);
  },
  shipIssueWorkspaces: async (
    issueId: string,
    data: ShipIssueWorkspacesRequest
  ): Promise<ShipIssueWorkspacesResponse> => {
    const response = await makeRequest(`/api/issues/${issueId}/ship`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return handleApiResponse<ShipIssueWorkspacesResponse>(response);
  },
  mergeReadySubIssues: async (
    issueId: string,
    data?: { approveOwner?: string }
  ): Promise<MergeReadySubIssuesResponse> => {
    const response = await makeRequest(
      `/api/issues/${issueId}/merge-ready-sub-issues`,
      {
        method: 'POST',
        body: JSON.stringify(data ?? {}),
      }
    );
    return handleApiResponse<MergeReadySubIssuesResponse>(response);
  },
  getIssue: async (issueId: string): Promise<RemoteIssue> => {
    const response = await makeRequest(`/api/issues/${issueId}`);
    return handleApiResponse<RemoteIssue>(response);
  },
  updateIssue: async (
    issueId: string,
    data: { extension_metadata?: unknown }
  ): Promise<void> => {
    const response = await makeRequest(`/api/issues/${issueId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    if (!response.ok) {
      throw new Error(`Failed to update issue (${response.status})`);
    }
  },
  approveIssue: async (
    issueId: string,
    data: ApproveIssueRequest
  ): Promise<RemoteIssue> => {
    const response = await makeRequest(`/api/issues/${issueId}/approve`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    const result = await handleApiResponse<{ data: RemoteIssue; txid: number }>(
      response
    );
    return result.data;
  },
  confirmRevisionProposal: async (
    issueId: string,
    data: { proposal_id: string; revision: string; owner: string }
  ): Promise<RemoteIssue> => {
    const response = await makeRequest(
      `/api/issues/${issueId}/approval-proposal/confirm`,
      { method: 'POST', body: JSON.stringify(data) }
    );
    const result = await handleApiResponse<{ data: RemoteIssue; txid: number }>(
      response
    );
    return result.data;
  },
};

function buildMemoryQueryString(filter?: {
  status?: string;
  category?: string;
  q?: string;
}): string {
  if (!filter) return '';
  const params = new URLSearchParams();
  if (filter.status) params.set('status', filter.status);
  if (filter.category) params.set('category', filter.category);
  if (filter.q) params.set('q', filter.q);
  const query = params.toString();
  return query ? `?${query}` : '';
}

export const memoriesApi = {
  history: async (id: string) =>
    handleApiResponse<
      Array<{
        version: number;
        source: string;
        category: string;
        content: string;
        rationale: string | null;
        status: string;
        inject_mode: string;
        recorded: string;
      }>
    >(
      await makeRequest('/api/memories/' + encodeURIComponent(id) + '/history')
    ),
  getCounts: async (): Promise<ProjectMemoryCountsResponse> => {
    const response = await makeRequest('/api/memories/counts');
    return handleApiResponse<ProjectMemoryCountsResponse>(response);
  },

  listGlobal: async (filter?: {
    status?: string;
    category?: string;
    q?: string;
  }): Promise<ProjectMemory[]> => {
    const response = await makeRequest(
      `/api/memories/global${buildMemoryQueryString(filter)}`
    );
    return handleApiResponse<ProjectMemory[]>(response);
  },

  upsertGlobal: async (
    data: Pick<UpsertProjectMemoryRequest, 'slug' | 'content'> &
      Partial<Omit<UpsertProjectMemoryRequest, 'slug' | 'content'>>
  ): Promise<ProjectMemory> => {
    const response = await makeRequest('/api/memories/global', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return handleApiResponse<ProjectMemory>(response);
  },

  resolveGlobal: async (): Promise<ResolvedProjectMemories> => {
    const response = await makeRequest('/api/memories/global/resolve');
    return handleApiResponse<ResolvedProjectMemories>(response);
  },

  getProjectPage: async (
    projectId: string,
    filter?: {
      status?: string;
      category?: string;
      q?: string;
    }
  ): Promise<ProjectMemoriesPageResponse> => {
    const response = await makeRequest(
      `/api/projects/${encodeURIComponent(projectId)}/memories${buildMemoryQueryString(filter)}`
    );
    return handleApiResponse<ProjectMemoriesPageResponse>(response);
  },

  upsertProject: async (
    projectId: string,
    data: Pick<UpsertProjectMemoryRequest, 'slug' | 'content'> &
      Partial<Omit<UpsertProjectMemoryRequest, 'slug' | 'content'>>
  ): Promise<ProjectMemory> => {
    const response = await makeRequest(
      `/api/projects/${encodeURIComponent(projectId)}/memories`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponse<ProjectMemory>(response);
  },

  resolveProject: async (
    projectId: string
  ): Promise<ResolvedProjectMemories> => {
    const response = await makeRequest(
      `/api/projects/${encodeURIComponent(projectId)}/memories/resolve`
    );
    return handleApiResponse<ResolvedProjectMemories>(response);
  },

  update: async (
    memoryId: string,
    data: Partial<UpdateProjectMemoryRequest>
  ): Promise<ProjectMemory> => {
    const response = await makeRequest(
      `/api/memories/${encodeURIComponent(memoryId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponse<ProjectMemory>(response);
  },

  approve: async (
    memoryId: string,
    data?: Partial<ApproveMemoryProposalRequest>
  ): Promise<ProjectMemory> => {
    const response = await makeRequest(
      `/api/memories/${encodeURIComponent(memoryId)}/approve`,
      {
        method: 'POST',
        body: JSON.stringify(data ?? {}),
      }
    );
    return handleApiResponse<ProjectMemory>(response);
  },

  delete: async (memoryId: string): Promise<void> => {
    const response = await makeRequest(
      `/api/memories/${encodeURIComponent(memoryId)}`,
      {
        method: 'DELETE',
      }
    );
    await handleApiResponse<void>(response);
  },

  searchWorkspace: async (
    workspaceId: string,
    filter?: { category?: string; q?: string }
  ): Promise<ResolvedMemoryItem[]> => {
    const response = await makeRequest(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/memories/search${buildMemoryQueryString(filter)}`
    );
    return handleApiResponse<ResolvedMemoryItem[]>(response);
  },

  learnFromWorkspace: async (
    workspaceId: string,
    data: Partial<LearnMemoryRequest>
  ): Promise<LearnMemoryResponse> => {
    const response = await makeRequest(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/learn`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponse<LearnMemoryResponse>(response);
  },
};

export type {
  MemoryCategory,
  MemoryInjectMode,
  MemoryStatus,
  MemorySource,
  MemoryScopeKind,
  ProjectMemory,
  ResolvedMemoryItem,
  ResolvedProjectMemories,
  ProjectMemoryCountEntry,
  ProjectMemoryCountsResponse,
  UpsertProjectMemoryRequest,
  UpdateProjectMemoryRequest,
  ApproveMemoryProposalRequest,
  ProposeWorkspaceMemoryRequest,
  ProjectMemoriesPageResponse,
  LearnMemoryMode,
  LearnMemoryRequest,
  LearnMemoryResponse,
  SessionWakeupStatus,
  SessionWakeup,
  ScheduleWakeupRequest,
  SessionWakeupsResponse,
  CancelWakeupsResponse,
};

export const wakeupsApi = {
  listForSession: async (
    sessionId: string,
    includeHistory = false
  ): Promise<SessionWakeupsResponse> => {
    const query = includeHistory ? '?include_history=true' : '';
    const response = await makeRequest(
      `/api/sessions/${encodeURIComponent(sessionId)}/wakeups${query}`
    );
    return handleApiResponse<SessionWakeupsResponse>(response);
  },

  scheduleForSession: async (
    sessionId: string,
    data: {
      delay_seconds?: number | null;
      wake_at?: string | null;
      reason: string;
      replace_existing?: boolean | null;
    }
  ): Promise<SessionWakeup> => {
    const response = await makeRequest(
      `/api/sessions/${encodeURIComponent(sessionId)}/wakeups`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
    return handleApiResponse<SessionWakeup>(response);
  },

  fireNow: async (wakeupId: string): Promise<SessionWakeup> => {
    const response = await makeRequest(
      `/api/wakeups/${encodeURIComponent(wakeupId)}/fire-now`,
      {
        method: 'POST',
      }
    );
    return handleApiResponse<SessionWakeup>(response);
  },

  cancel: async (wakeupId: string): Promise<SessionWakeup> => {
    const response = await makeRequest(
      `/api/wakeups/${encodeURIComponent(wakeupId)}`,
      {
        method: 'DELETE',
      }
    );
    return handleApiResponse<SessionWakeup>(response);
  },

  cancelAllForSession: async (
    sessionId: string
  ): Promise<CancelWakeupsResponse> => {
    const response = await makeRequest(
      `/api/sessions/${encodeURIComponent(sessionId)}/wakeups`,
      {
        method: 'DELETE',
      }
    );
    return handleApiResponse<CancelWakeupsResponse>(response);
  },
};

export interface GitConfirmationActionResult {
  confirmation_id: string;
  status: string;
  message: string;
}

export const gitConfirmationsApi = {
  listByCaptain: async (
    captainWorkspaceId: string
  ): Promise<PendingGitConfirmation[]> => {
    const response = await makeRequest(
      `/api/git-confirmations?captain_workspace_id=${encodeURIComponent(captainWorkspaceId)}`
    );
    return handleApiResponse<PendingGitConfirmation[]>(response);
  },

  confirm: async (
    confirmationId: string
  ): Promise<GitConfirmationActionResult> => {
    const response = await makeRequest(
      `/api/git-confirmations/${encodeURIComponent(confirmationId)}/confirm`,
      {
        method: 'POST',
      }
    );
    return handleApiResponse<GitConfirmationActionResult>(response);
  },

  deny: async (
    confirmationId: string,
    reason?: string
  ): Promise<GitConfirmationActionResult> => {
    const response = await makeRequest(
      `/api/git-confirmations/${encodeURIComponent(confirmationId)}/deny`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }
    );
    return handleApiResponse<GitConfirmationActionResult>(response);
  },
};

export const projectDeletionApi = {
  preview: async (projectId: string): Promise<ProjectDeletionPreview> => {
    const response = await makeRequest(`/v1/projects/${projectId}/deletion`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  },
  /** Rejects only when the outcome is unknown. */
  delete: async (
    projectId: string,
    request: DeleteProjectRequest
  ): Promise<DeleteProjectResponse> => {
    const response = await makeRequest(`/v1/projects/${projectId}/deletion`, {
      method: 'POST',
      body: JSON.stringify(request),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  },
};
