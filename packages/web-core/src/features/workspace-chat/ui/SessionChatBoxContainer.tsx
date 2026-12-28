import { usePlanPopup } from '@/shared/lib/usePlanPopup';
import { ComputerConsent } from './ComputerConsent';
import {
  RadioApprovalSlot,
  CrewPlanBanner,
  CrewTranscript,
} from './crewTranscript';
import { useContext, type ReactNode as SlotNode } from 'react';
import { createPortal } from 'react-dom';
import {
  CaptainAttentionContext,
  SelectedWorkspaceProject,
  usePlanRuns,
  attentionGroups,
} from '@/shared/hooks/usePlanRuns';
import { ProjectContext } from '@/shared/hooks/useProjectContext';
import { suggestionActivity } from './suggestionActivity';
import { priorityCard, conversation } from './suggestionService';
import { recordFollowUp } from './ownerFollowUps';
import { PlanReview } from '@/shared/components/PlanReview';
import { CaptainDecisions } from './CaptainDecisions';
import { ContextDialog } from './ContextDialog';
import { compactFocus, historyEvent, type ContextMode } from './contextActions';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useDropzone } from 'react-dropzone';
import {
  BaseAgentCapability,
  type ExecutorAction,
  type Session,
  BaseCodingAgent,
  ExecutionProcessStatus,
  PermissionPolicy,
} from 'shared/types';
import { AgentIcon } from '@/shared/components/AgentIcon';
import { useHostId } from '@/shared/providers/HostIdProvider';
import { workspaceSessionKeys } from '@/shared/hooks/workspaceSessionKeys';
import { useWorkspaceChangesButton } from '@/shared/hooks/WorkspaceChangesContext';
import { useWorkspaceExecution } from '@/shared/hooks/useWorkspaceExecution';
import { useWorkspaceRepo } from '@/shared/hooks/useWorkspaceRepo';
import { useWorkspaceLineage } from '@/shared/hooks/useWorkspaceLineage';
import { useUserSystem } from '@/shared/hooks/useUserSystem';
import { ChatSuggestionPlugin } from './ChatSuggestionPlugin';
import { ChatSuggestionQuickToggle } from '@/shared/components/ChatSuggestionQuickToggle';
import WYSIWYGEditor from '@/shared/components/WYSIWYGEditor';
import { useMessageEditContext } from '../model/contexts/MessageEditContext';
import { useEntries, useTokenUsage } from '../model/contexts/EntriesContext';
import { useExecutionProcesses } from '@/shared/hooks/useExecutionProcesses';
import { useReviewOptional } from '@/shared/hooks/useReview';
import { useActions } from '@/shared/hooks/useActions';
import { useTodos } from '../model/hooks/useTodos';
import {
  executorConfigFromAction,
  getLatestConfigFromProcesses,
  implementationDefaults,
} from '@/shared/lib/executor';
import { WorkspaceMcpSelector } from './WorkspaceMcpSelector';
import { UniversalPlanToggle } from './UniversalPlanToggle';
import { usePlanWorkbenchSync } from '../model/hooks/usePlanWorkbenchSync';
import {
  canonicalPlanTabId,
  openInWorkbench,
  useWorkbenchInspectorStore,
} from '@/shared/stores/useWorkbenchInspectorStore';
import {
  buildInterruptedPlanContinuationPrompt,
  buildPlanModeInstructionBlock,
  executorSupportsNativePlanPolicy,
  stripPlanModeBlock,
} from '@/shared/lib/universalPlanPrompt';
import {
  getPlanWorkflowMeta,
  isPlanArtifactPath,
} from '@/shared/lib/planWorkflow';
import { useUniversalPlanStore } from '@/shared/stores/useUniversalPlanStore';
import { useTranslation } from 'react-i18next';
import {
  ArrowCounterClockwiseIcon,
  ArrowSquareOutIcon,
  BrainIcon,
  CheckIcon,
  PencilSimpleIcon,
  SpinnerIcon,
  XIcon,
} from '@phosphor-icons/react';
import {
  kanbanApi,
  memoriesApi,
  type LearnMemoryResponse,
} from '@/shared/lib/api';
import { useExecutorConfig } from '@/shared/hooks/useExecutorConfig';
import { useSessionMessageEditor } from '../model/hooks/useSessionMessageEditor';
import { useSessionQueueInteraction } from '../model/hooks/useSessionQueueInteraction';
import { useSessionSend } from '../model/hooks/useSessionSend';
import { isSteeredUserMessageEntry } from '../model/deriveConversationSemanticTimeline';
import { extractPendingApprovalContext } from '../model/extractPendingApprovalContext';
import { useSessionAttachments } from '../model/hooks/useSessionAttachments';
import { useMessageEditRetry } from '../model/hooks/useMessageEditRetry';
import { useBranchStatus } from '@/shared/hooks/useBranchStatus';
import { useWorkspaceBranch } from '../model/hooks/useWorkspaceBranch';
import { useApprovalMutation } from '../model/hooks/useApprovalMutation';
import { useApprovals } from '@/shared/hooks/useApprovals';
import { ResolveConflictsDialog } from '@/shared/dialogs/tasks/ResolveConflictsDialog';
import {
  KanbanDiffDialog,
  type KanbanDiffTarget,
} from '@/shared/dialogs/kanban/KanbanDiffDialog';
import { workspaceSummaryKeys } from '@/shared/hooks/workspaceSummaryKeys';
import { buildAgentPrompt } from '@/shared/lib/promptMessage';
import {
  applyChatTextChange,
  combineChatImageAttachments,
  splitChatImageAttachments,
} from './chatImageDraft';
import { ChatImageStrip } from './ChatImageStrip';
import { formatDateShortWithTime } from '@/shared/lib/date';
import { toPrettyCase } from '@/shared/lib/string';
import {
  SessionChatBox,
  type ExecutionStatus,
  type SessionChatBoxEditorRenderProps,
} from '@vibe/ui/components/SessionChatBox';
import { ScheduledWakeupBanner } from '@vibe/ui/components/ScheduledWakeupBanner';
import {
  ModelSelectorContainer,
  useModelSelectorSummary,
} from '@/shared/components/ModelSelectorContainer';
import {
  useWorkspacePanelState,
  RIGHT_MAIN_PANEL_MODES,
  useAnimateRunningOutline,
} from '@/shared/stores/useUiPreferencesStore';
import { splitBrowserContext, withContext } from './browserContext';
import { BrowserContextDraftTray } from './BrowserContextChips';
import { BrowserIssues } from './BrowserFeedback';
import { attachmentsApi } from '@/shared/lib/api';
import { buildWorkspaceAttachmentMarkdown } from '@/shared/lib/workspaceAttachments';
import {
  bindFeedback,
  useInspectModeStore,
} from '../model/store/useInspectModeStore';
import { Actions } from '@/shared/actions';
import {
  isSpecialIcon,
  getActionTooltip,
  isActionEnabled,
  isActionVisible,
  resolveLabel,
  type ActionDefinition,
} from '@/shared/types/actions';
import { SettingsDialog } from '@/shared/dialogs/settings/SettingsDialog';
import { useActionVisibilityContext } from '@/shared/hooks/useActionVisibilityContext';
import { PrCommentsDialog } from '@/shared/dialogs/tasks/PrCommentsDialog';
import type { NormalizedComment } from '@vibe/ui/components/pr-comment-node';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import {
  sessionsApi,
  executionProcessesApi,
  wakeupsApi,
} from '@/shared/lib/api';
import { getInteractiveConfig } from '@/shared/lib/interactive';
import { RenameSessionDialog } from '@vibe/ui/components/RenameSessionDialog';
import type { TurnNavigationItem } from '@vibe/ui/components/TurnNavigationPopup';
import {
  isAutoTickMessage,
  isGitConfirmationMessage,
  isScheduledWakeupMessage,
} from '../model/autoTick';
import { usePendingGitConfirmations } from '@/shared/hooks/usePendingGitConfirmations';
import { useWorkspaces } from '@/shared/hooks/useWorkspaces';
import { useWorkspacesContext } from '@/shared/hooks/useWorkspacesContext';

/** Compute execution status from boolean flags */
function computeExecutionStatus(params: {
  isInEditMode: boolean;
  isStopping: boolean;
  isQueueLoading: boolean;
  isSendingFollowUp: boolean;
  isQueued: boolean;
  isAttemptRunning: boolean;
}): ExecutionStatus {
  if (params.isInEditMode) return 'edit';
  if (params.isStopping) return 'stopping';
  if (params.isQueueLoading && params.isAttemptRunning) return 'queue-loading';
  if (params.isSendingFollowUp) return 'sending';
  if (params.isAttemptRunning) return params.isQueued ? 'queued' : 'running';
  return 'idle';
}

/** Shared props across all modes */
interface SharedProps {
  /** Available sessions for this workspace */
  sessions: Session[];
  /** Number of files changed in current session */
  filesChanged: number;
  /** Number of lines added */
  linesAdded: number;
  /** Number of lines removed */
  linesRemoved: number;
  /** Callback to scroll to previous user message */
  onScrollToPreviousMessage: () => void;
  /** Callback to scroll to bottom of conversation */
  onScrollToBottom: (behavior?: 'auto' | 'smooth') => void;
  /** Callback to scroll to a specific user message by patchKey */
  onScrollToUserMessage: (patchKey: string) => void;
  /** Returns the patchKey of the user message currently visible in the viewport */
  getActiveTurnPatchKey?: () => string | null;
  /** Disable the "view code" click handler (for VS Code extension) */
  disableViewCode: boolean;
  /** Read-mostly operations panels should not request predictions on mount. */
  handoff?: { marker: string; text: string; sent: () => void };
  disableSuggestions?: boolean;
  /** Replace diff stats with an "Open Workspace" button in header */
  workspacePlanView?: 'workbench' | 'dialog';
  showOpenWorkspaceButton: boolean;
  /** Workspace uses Direct Folder mode (no git diff/worktree) */
  isDirectWorkspace?: boolean;
  /** Fallback repo IDs for workspaces without workspace_repos (e.g. Captain). */
  fallbackRepoIds?: string[];
}

/** Props for existing session mode */
interface ExistingSessionProps extends SharedProps {
  mode: 'existing-session';
  /** The current session */
  session: Session;
  /** Called when a session is selected */
  onSelectSession: (sessionId: string) => void;
  /** Callback to start new session mode */
  onStartNewSession: (() => void) | undefined;
}

/** Props for new session mode */
interface NewSessionProps extends SharedProps {
  mode: 'new-session';
  /** Workspace ID for creating new sessions */
  workspaceId: string;
  /** Called when a session is selected */
  onSelectSession: (sessionId: string) => void;
}

/** Props for placeholder mode (no workspace selected) */
interface PlaceholderProps extends SharedProps {
  mode: 'placeholder';
}

type SessionChatBoxContainerProps =
  | ExistingSessionProps
  | NewSessionProps
  | PlaceholderProps;

export function SessionChatBoxContainer(props: SessionChatBoxContainerProps) {
  const {
    mode,
    sessions,
    filesChanged,
    linesAdded,
    linesRemoved,
    onScrollToPreviousMessage,
    onScrollToBottom,
    onScrollToUserMessage,
    getActiveTurnPatchKey,
    disableViewCode = false,
    showOpenWorkspaceButton,
    isDirectWorkspace = false,
    fallbackRepoIds,
  } = props;

  // Extract mode-specific values
  const session = mode === 'existing-session' ? props.session : undefined;
  const workspaceId =
    mode === 'existing-session'
      ? props.session.workspace_id
      : mode === 'new-session'
        ? props.workspaceId
        : undefined;
  const isNewSessionMode = mode === 'new-session';
  const onSelectSession =
    mode === 'placeholder' ? undefined : props.onSelectSession;
  const onStartNewSession =
    mode === 'existing-session' ? props.onStartNewSession : undefined;

  const sessionId = session?.id;
  const { i18n } = useTranslation();
  const isVi = (i18n.resolvedLanguage ?? i18n.language ?? 'vi').startsWith(
    'vi'
  );
  const queryClient = useQueryClient();
  const hostId = useHostId();
  const [animateRunningOutline] = useAnimateRunningOutline();

  const handleRenameSession = useCallback(
    (targetSessionId: string, currentName: string) => {
      void RenameSessionDialog.show({
        currentName,
        onRename: async (newName: string) => {
          await sessionsApi.update(targetSessionId, { name: newName });
          void queryClient.invalidateQueries({
            queryKey: workspaceSessionKeys.byWorkspace(workspaceId, hostId),
          });
        },
      });
    },
    [queryClient, hostId, workspaceId]
  );
  const appNavigation = useAppNavigation();
  const [gitDiffTarget, setGitDiffTarget] = useState<KanbanDiffTarget | null>(
    null
  );

  const { executeAction } = useActions();
  const actionCtx = useActionVisibilityContext();
  const { rightMainPanelMode, setRightMainPanelMode } =
    useWorkspacePanelState(workspaceId);

  const handleViewCode = useCallback(() => {
    if (isDirectWorkspace) {
      setRightMainPanelMode(
        rightMainPanelMode === RIGHT_MAIN_PANEL_MODES.INSPECTOR
          ? null
          : RIGHT_MAIN_PANEL_MODES.INSPECTOR
      );
      return;
    }
    setRightMainPanelMode(
      rightMainPanelMode === RIGHT_MAIN_PANEL_MODES.CHANGES
        ? null
        : RIGHT_MAIN_PANEL_MODES.CHANGES
    );
  }, [isDirectWorkspace, rightMainPanelMode, setRightMainPanelMode]);

  const handleOpenWorkspace = useCallback(() => {
    if (!workspaceId) return;
    appNavigation.goToWorkspace(workspaceId);
  }, [appNavigation, workspaceId]);

  // The composer speaks to the captain only in a captain workspace.
  const { workspaces: allWorkspaces } = useWorkspaces();
  const currentWorkspace = allWorkspaces.find((ws) => ws.id === workspaceId);
  const isCaptain = currentWorkspace?.kind === 'orchestrator';

  const [baseGuardUnlocked, setBaseGuardUnlocked] = useState(false);
  useEffect(() => {
    setBaseGuardUnlocked(false);
  }, [workspaceId]);

  const { data: workspaceLineage = [] } = useWorkspaceLineage(
    !isCaptain ? workspaceId : undefined
  );
  const currentLineageNode = workspaceId
    ? workspaceLineage.find((n) => n.workspaceId === workspaceId)
    : undefined;
  const activeChildIds = currentLineageNode?.childWorkspaceIds ?? [];
  const isBaseLocked = activeChildIds.length > 0 && !baseGuardUnlocked;
  const primaryChildId = activeChildIds[0];
  const baseGuardBanner = isBaseLocked ? (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs">
      <div className="min-w-0">
        <span className="font-semibold text-amber-200">
          Workspace này đang làm nền cho {activeChildIds.length} workspace con
        </span>
        <span className="ml-1.5 text-amber-100/80">
          — sửa code ở đây dễ gây conflict khi merge chuỗi.
        </span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        {primaryChildId && (
          <button
            type="button"
            onClick={() => appNavigation.goToWorkspace(primaryChildId)}
            className="rounded bg-brand px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-brand-hover"
          >
            Mở workspace con
          </button>
        )}
        <button
          type="button"
          onClick={() => setBaseGuardUnlocked(true)}
          className="rounded border border-border bg-secondary/70 px-2 py-1 text-[11px] font-medium text-normal hover:bg-secondary hover:text-high"
        >
          Vẫn mở khóa chạy tại đây
        </button>
      </div>
    </div>
  ) : undefined;

  // Get entries early to extract pending approval for scratch key
  const { entries, beginSend } = useEntries();
  const tokenUsageInfo = useTokenUsage();

  // Extract user messages for turn navigation
  const userMessageTurns: TurnNavigationItem[] = useMemo(() => {
    let turnNumber = 0;
    return entries
      .filter(
        (entry) =>
          entry.type === 'NORMALIZED_ENTRY' &&
          entry.content.entry_type.type === 'user_message' &&
          // The captain's automatic ticks and scheduled wake-ups are not the owner's messages.
          !isAutoTickMessage(entry.content.content) &&
          !isScheduledWakeupMessage(entry.content.content) &&
          !isGitConfirmationMessage(entry.content.content)
      )
      .map((entry) => {
        turnNumber++;
        const rawContent =
          entry.type === 'NORMALIZED_ENTRY' ? entry.content.content : '';
        const isSteered = isSteeredUserMessageEntry(entry);
        return {
          patchKey: entry.patchKey,
          content: isSteered ? `⚡ ${rawContent}` : rawContent,
          turnNumber,
        };
      });
  }, [entries]);

  // Execution state
  const { isAttemptRunning, stopExecution, isStopping, processes } =
    useWorkspaceExecution(workspaceId);

  // Approvals state
  const { getPendingForProcess } = useApprovals();

  // Persistent zero-timeout git confirmations for Captain (works even when Idle)
  const {
    activeItem: activePersistentGitConfirmation,
    totalCount: persistentGitQueueCount,
    confirmAsync: confirmPersistentGitAsync,
    denyAsync: denyPersistentGitAsync,
    isConfirming: isConfirmingPersistentGit,
    isDenying: isDenyingPersistentGit,
    error: persistentGitError,
    invalidate: invalidatePersistentGitConfirmations,
  } = usePendingGitConfirmations({
    captainWorkspaceId: workspaceId,
    enabled: Boolean(isCaptain && !isNewSessionMode),
  });

  const runningAgentProcess = useMemo(
    () =>
      processes.findLast(
        (p) =>
          p.run_reason === 'codingagent' &&
          p.status === ExecutionProcessStatus.running
      ) ?? null,
    [processes]
  );

  const isCompacting = useMemo(() => {
    const typ = runningAgentProcess?.executor_action?.typ;
    if (!typ) return false;
    if (
      typ.type === 'CodingAgentInitialRequest' ||
      typ.type === 'CodingAgentFollowUpRequest'
    ) {
      return compactFocus(typ.prompt) !== null;
    }
    return false;
  }, [runningAgentProcess]);

  const [proxyContextPercent, setProxyContextPercent] = useState<
    number | undefined
  >(undefined);

  useEffect(() => {
    if (!sessionId || isNewSessionMode) {
      setProxyContextPercent(undefined);
      return;
    }
    let cancelled = false;
    const loadBreakdown = async () => {
      try {
        const res = await fetch(`/api/sessions/${sessionId}/context-breakdown`);
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as {
          data?: {
            payload_tokens?: number;
            model_context_window?: number | null;
          } | null;
        };
        const data = json?.data;
        if (
          !cancelled &&
          data?.model_context_window &&
          data.model_context_window > 0 &&
          data.payload_tokens &&
          data.payload_tokens > 0
        ) {
          setProxyContextPercent(
            Math.min(
              100,
              Math.round(
                (data.payload_tokens / data.model_context_window) * 100
              )
            )
          );
        } else if (!cancelled) {
          setProxyContextPercent(undefined);
        }
      } catch {
        // Ignore transient network errors while polling telemetry
      }
    };
    void loadBreakdown();
    if (!isAttemptRunning)
      return () => {
        cancelled = true;
      };
    const timer = window.setInterval(() => {
      void loadBreakdown();
    }, 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sessionId, isNewSessionMode, isAttemptRunning]);

  const contextPercent = useMemo(() => {
    if (proxyContextPercent !== undefined) {
      return proxyContextPercent;
    }
    if (
      !tokenUsageInfo ||
      !tokenUsageInfo.model_context_window ||
      tokenUsageInfo.model_context_window <= 0
    ) {
      return undefined;
    }
    return Math.min(
      100,
      Math.round(
        (tokenUsageInfo.total_tokens / tokenUsageInfo.model_context_window) *
          100
      )
    );
  }, [proxyContextPercent, tokenUsageInfo]);
  const [observedEntryAt, setObservedEntryAt] = useState<number | null>(null);
  useEffect(() => {
    if (entries.length > 0) setObservedEntryAt(Date.now());
  }, [entries]);
  const agentActivity = useMemo(() => {
    if (!runningAgentProcess) return null;
    const startedAt = Date.parse(runningAgentProcess.started_at);
    if (Number.isNaN(startedAt)) return null;
    // ponytail: many entries lack timestamps; client-seen entry changes fill in
    let lastActivityAt = startedAt;
    for (const entry of entries) {
      if (entry.type !== 'NORMALIZED_ENTRY' || !entry.content.timestamp)
        continue;
      const ts = Date.parse(entry.content.timestamp);
      if (!Number.isNaN(ts)) lastActivityAt = Math.max(lastActivityAt, ts);
    }
    if (observedEntryAt !== null && observedEntryAt > lastActivityAt)
      lastActivityAt = observedEntryAt;
    return { startedAt, lastActivityAt };
  }, [runningAgentProcess, entries, observedEntryAt]);

  // Get pending approval from running processes
  const pendingApproval = useMemo(() => {
    const runningProcesses = processes.filter(
      (p) => p.status === ExecutionProcessStatus.running
    );
    for (const proc of runningProcesses) {
      const info = getPendingForProcess(proc.id);
      if (info) {
        return extractPendingApprovalContext(info, entries);
      }
    }
    return null;
  }, [processes, getPendingForProcess, entries]);

  // Keep scratchId bound to the session/workspace so pending approvals never
  // wipe or replace the user's in-progress chat draft.
  const scratchId = useMemo(
    () => (isNewSessionMode ? workspaceId : sessionId),
    [isNewSessionMode, workspaceId, sessionId]
  );

  // Get repos for file search (fallback to project repos for Captain)
  const { repos } = useWorkspaceRepo(workspaceId);
  const repoIds = useMemo(
    () => (repos.length > 0 ? repos.map((r) => r.id) : (fallbackRepoIds ?? [])),
    [repos, fallbackRepoIds]
  );

  // Message edit context
  const editContext = useMessageEditContext();
  const isInEditMode = editContext.isInEditMode;

  // Get todos from entries
  const { todos, inProgressTodo, snapshots } = useTodos(entries);

  const handleOpenTodosWorkbench = useCallback(() => {
    if (!workspaceId || todos.length === 0) return;
    const latestKey =
      snapshots[snapshots.length - 1]?.key ??
      `toolbar-todos:${sessionId ?? workspaceId}`;
    openInWorkbench(workspaceId, {
      type: 'todos',
      payload: {
        expansionKey: latestKey,
        todos,
        snapshots,
        sessionId,
      },
    });
  }, [sessionId, snapshots, todos, workspaceId]);

  // Review comments context (optional - only available when ReviewProvider wraps this)
  const reviewContext = useReviewOptional();
  const reviewMarkdown = useMemo(
    () => reviewContext?.generateReviewMarkdown() ?? '',
    [reviewContext]
  );
  const hasReviewComments = (reviewContext?.comments.length ?? 0) > 0;

  // Approval mutation for approve/deny/answer actions
  const {
    approveAsync,
    denyAsync,
    answerAsync,
    isApproving,
    isDenying,
    isAnswering,
    denyError,
    answerError,
  } = useApprovalMutation();

  // Branch status for edit retry and conflict detection
  const { data: branchStatus } = useBranchStatus(workspaceId);

  // Derive conflict state from branch status
  const hasConflicts = useMemo(() => {
    return (
      branchStatus?.some((r) => (r.conflicted_files?.length ?? 0) > 0) ?? false
    );
  }, [branchStatus]);

  const conflictedFilesCount = useMemo(() => {
    return (
      branchStatus?.reduce(
        (sum, r) => sum + (r.conflicted_files?.length ?? 0),
        0
      ) ?? 0
    );
  }, [branchStatus]);

  // Get workspace branch for conflict resolution dialog
  const { branch: attemptBranch } = useWorkspaceBranch(workspaceId);

  // Find the first repo with conflicts (for the resolve dialog)
  const repoWithConflicts = useMemo(
    () =>
      branchStatus?.find(
        (r) => r.is_rebase_in_progress || (r.conflicted_files?.length ?? 0) > 0
      ),
    [branchStatus]
  );

  const handleResolveConflicts = useCallback(() => {
    if (!workspaceId || !repoWithConflicts) return;
    ResolveConflictsDialog.show({
      workspaceId,
      conflictOp: repoWithConflicts.conflict_op ?? 'rebase',
      sourceBranch: attemptBranch,
      targetBranch: repoWithConflicts.target_branch_name,
      conflictedFiles: repoWithConflicts.conflicted_files ?? [],
      repoName: repoWithConflicts.repo_name,
    });
  }, [workspaceId, repoWithConflicts, attemptBranch]);

  // User profiles, config preference, and latest executor from processes
  const { profiles, config, capabilities } = useUserSystem();

  // Fetch processes from last session to get full profile (only in new session mode)
  const lastSessionId = isNewSessionMode ? sessions?.[0]?.id : undefined;
  const { executionProcesses: lastSessionProcesses } =
    useExecutionProcesses(lastSessionId);

  // Compute latestConfig: current processes > last session processes > session metadata
  const latestConfig = useMemo(() => {
    // Current session's processes take priority (full ExecutorConfig)
    const fromProcesses = getLatestConfigFromProcesses(processes);
    if (fromProcesses) return fromProcesses;

    // Try full config from last session's processes
    const fromLastSession = getLatestConfigFromProcesses(lastSessionProcesses);
    if (fromLastSession) return fromLastSession;

    // Fallback: just executor from session metadata
    const lastSessionExecutor = session?.executor ?? sessions?.[0]?.executor;
    if (lastSessionExecutor) {
      return {
        executor: lastSessionExecutor as BaseCodingAgent,
      };
    }

    return null;
  }, [processes, lastSessionProcesses, sessions, session?.executor]);

  const needsExecutorSelection =
    isNewSessionMode || (!session?.executor && !latestConfig?.executor);

  // Message editor state
  const {
    localMessage,
    setLocalMessage,
    scratchData,
    isScratchLoading,
    hasInitialValue,
    saveToScratch,
    clearDraft,
    cancelDebouncedSave,
    handleMessageChange,
  } = useSessionMessageEditor({ scratchId });

  // Ref to access current message value for attachment handler
  const localMessageRef = useRef(localMessage);
  useLayoutEffect(() => {
    localMessageRef.current = localMessage;
  }, [localMessage]);

  // Attachment handling - insert markdown when attachments are uploaded
  const handleInsertMarkdown = useCallback(
    (markdown: string) => {
      const currentMessage = localMessageRef.current;
      const newMessage = currentMessage.trim()
        ? `${currentMessage}\n\n${markdown}`
        : markdown;
      localMessageRef.current = newMessage;
      setLocalMessage(newMessage);
    },
    [setLocalMessage]
  );

  const { uploadFiles, localAttachments, clearUploadedAttachments } =
    useSessionAttachments(workspaceId, sessionId, handleInsertMarkdown);

  const [sentTurn, setSentTurn] = useState('');
  const latestEntries = useRef(entries);
  latestEntries.current = entries;
  const resetSentDraft = useCallback(() => {
    setSentTurn(conversation(latestEntries.current).turn);
    // Invalidate the old attachment list before React commits the empty editor.
    localMessageRef.current = '';
    cancelDebouncedSave();
    setLocalMessage('');
    clearUploadedAttachments();
  }, [cancelDebouncedSave, setLocalMessage, clearUploadedAttachments]);

  // Allow Browser pane's Screenshot button to attach captured viewport PNG straight to Chat
  useEffect(() => {
    const onAttachChatFiles = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{ workspaceId?: string; files?: File[] }>
      ).detail;
      if (
        !detail ||
        !Array.isArray(detail.files) ||
        detail.files.length === 0
      ) {
        return;
      }
      if (detail.workspaceId && detail.workspaceId !== workspaceId) return;
      void uploadFiles(detail.files);
    };
    window.addEventListener('hivekanban:attach-chat-files', onAttachChatFiles);
    return () => {
      window.removeEventListener(
        'hivekanban:attach-chat-files',
        onAttachChatFiles
      );
    };
  }, [uploadFiles, workspaceId]);

  const [externalApprovalDraft, setExternalApprovalDraft] = useState<{
    nonce: number;
    text: string;
  } | null>(null);
  const pendingApprovalRef = useRef(pendingApproval);
  pendingApprovalRef.current = pendingApproval;

  // Allow Logs/Flutter/Workbench companion cards to insert markdown snippets:
  // route plan revision comments into the decoupled approval tray when a plan
  // approval is active, otherwise append into the main chat draft.
  useEffect(() => {
    const onInsertChatMarkdown = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          workspaceId?: string;
          markdown?: string;
          planFeedback?: boolean;
        }>
      ).detail;
      if (!detail?.markdown) return;
      if (detail.workspaceId && detail.workspaceId !== workspaceId) return;
      if (!detail.planFeedback && pendingApprovalRef.current?.isPlanApproval) {
        setExternalApprovalDraft((prev) => ({
          nonce: (prev?.nonce ?? 0) + 1,
          text: detail.markdown!,
        }));
        return;
      }
      handleInsertMarkdown(detail.markdown);
    };
    window.addEventListener(
      'hivekanban:insert-chat-markdown',
      onInsertChatMarkdown
    );
    return () => {
      window.removeEventListener(
        'hivekanban:insert-chat-markdown',
        onInsertChatMarkdown
      );
    };
  }, [handleInsertMarkdown, workspaceId]);

  // Unified executor + variant + model selector options resolution
  const {
    executorConfig,
    effectiveExecutor,
    selectedVariant,
    executorOptions,
    variantOptions,
    presetOptions,
    setExecutor: handleExecutorChange,
    setVariant: setSelectedVariant,
    setOverrides: setExecutorOverrides,
    applyImplementation,
  } = useExecutorConfig({
    profiles,
    lastUsedConfig: latestConfig,
    scratchConfig: scratchData?.executor_config ?? undefined,
    configExecutorProfile: config?.executor_profile,
    onPersist: (cfg) => void saveToScratch(localMessageRef.current, cfg),
  });

  const supportsContextUsage =
    (!!effectiveExecutor &&
      capabilities?.[effectiveExecutor]?.includes(
        BaseAgentCapability.CONTEXT_USAGE
      )) ||
    (!isNewSessionMode && !!sessionId);

  const fallbackModel = useMemo(() => {
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (
        entry?.type === 'NORMALIZED_ENTRY' &&
        entry.content.entry_type.type === 'system_message'
      ) {
        const match = entry.content.content.match(/^Model:\s*(.+)$/m);
        if (match?.[1]?.trim()) {
          return match[1].trim();
        }
      }
    }
    return executorConfig?.model_id ?? null;
  }, [entries, executorConfig?.model_id]);

  // Navigate to agent settings to customise variants
  const handleCustomise = () => {
    SettingsDialog.show({ initialSection: 'agents' });
  };

  // Queue interaction
  const {
    isQueued,
    queuedMessages,
    isQueueLoading,
    steeringItemId,
    queueMessage,
    removeQueuedItem,
    steerQueuedItem,
    cancelQueue,
    refreshQueueStatus,
  } = useSessionQueueInteraction({
    sessionId,
    isRunning: isAttemptRunning,
  });

  // Send actions
  const {
    send,
    isSending,
    error: sendError,
    clearError,
  } = useSessionSend({
    sessionId,
    workspaceId,
    isNewSessionMode,
    onSelectSession,
    executorConfig,
  });

  // Keep Right Workbench in sync with generated `plan.md` / `plan_presentation`
  usePlanWorkbenchSync({
    workspaceId: !isCaptain ? workspaceId : undefined,
    sessionId,
    entries,
    processes,
    isAttemptRunning,
    pendingApproval: pendingApproval?.isPlanApproval ? pendingApproval : null,
  });

  const { workspaces: remoteWorkspaces } = useWorkspacesContext();
  const linkedIssueId = useMemo(() => {
    if (!workspaceId) return null;
    return (
      remoteWorkspaces.find((w) => w.local_workspace_id === workspaceId)
        ?.issue_id ?? null
    );
  }, [remoteWorkspaces, workspaceId]);

  const { data: linkedIssue } = useQuery({
    queryKey: ['issue', linkedIssueId],
    queryFn: () => kanbanApi.getIssue(linkedIssueId!),
    enabled: Boolean(linkedIssueId),
  });

  const captainAttention = useContext(CaptainAttentionContext);
  const selectedProject = useContext(SelectedWorkspaceProject);
  const suggestionProject = isCaptain
    ? selectedProject && selectedProject.workspaceId === workspaceId
      ? selectedProject.projectId
      : ''
    : (linkedIssue?.project_id ?? '');
  const { data: attentionRuns } = usePlanRuns(
    suggestionProject,
    isCaptain ? !captainAttention : !!config?.next_prompt && !!linkedIssueId
  );
  const project = useContext(ProjectContext);
  const runs =
    isCaptain && captainAttention ? captainAttention.runs : attentionRuns;
  const board =
    project?.projectId ===
    (isCaptain
      ? (captainAttention?.projectId ?? suggestionProject)
      : suggestionProject)
      ? project
      : undefined;
  const activity = useMemo(() => {
    if (!config?.next_prompt) return;
    return suggestionActivity(
      runs,
      allWorkspaces,
      board?.issues ?? (linkedIssue ? [linkedIssue] : []),
      board?.statuses ?? [],
      isCaptain ? undefined : (linkedIssueId ?? undefined)
    );
  }, [
    config?.next_prompt,
    runs,
    allWorkspaces,
    board?.issues,
    board?.statuses,
    linkedIssue,
    isCaptain,
    linkedIssueId,
  ]);
  const nextCard = useMemo(() => {
    if (!isCaptain && !linkedIssueId) return;
    const groups =
      (isCaptain && captainAttention) ||
      attentionGroups(
        runs,
        new Set(
          allWorkspaces.filter((w) => w.hasPendingApproval).map((w) => w.id)
        )
      );
    return priorityCard(
      groups,
      isCaptain ? undefined : (linkedIssueId ?? undefined),
      activity?.excluded
    );
  }, [
    isCaptain,
    captainAttention,
    linkedIssueId,
    runs,
    allWorkspaces,
    activity,
  ]);

  const predictionScope =
    config?.next_prompt && workspaceId && !isNewSessionMode
      ? isCaptain
        ? 'captain:' + workspaceId
        : 'crew:' + (linkedIssue?.project_id ?? workspaceId)
      : '';
  const captureFollowUp = useCallback(
    (text: string) => {
      if (!predictionScope) return;
      const { stage } = conversation(
        latestEntries.current,
        nextCard,
        predictionScope,
        isCaptain ? 'captain' : 'crew'
      );
      if (!stage) return;
      return () => recordFollowUp(predictionScope, stage, text);
    },
    [predictionScope, nextCard, isCaptain]
  );

  const [reviewIssue, setReviewIssue] = useState<string>();

  const linkedPlanWorkflow = useMemo(
    () => getPlanWorkflowMeta(linkedIssue?.extension_metadata),
    [linkedIssue?.extension_metadata]
  );

  const boundPlanWorkspaceId = linkedPlanWorkflow?.workspace ?? null;
  const boundPlanWorkspaceName = useMemo(() => {
    if (!boundPlanWorkspaceId) return null;
    const found = allWorkspaces.find((w) => w.id === boundPlanWorkspaceId);
    return found?.name || found?.branch || null;
  }, [allWorkspaces, boundPlanWorkspaceId]);

  const isWrongPlanWorkspace = Boolean(
    !isCaptain &&
      boundPlanWorkspaceId &&
      workspaceId &&
      boundPlanWorkspaceId !== workspaceId &&
      (linkedPlanWorkflow?.status === 'captain_review' ||
        linkedPlanWorkflow?.status === 'awaiting_approval' ||
        linkedPlanWorkflow?.status === 'approved')
  );
  const isCaptainReviewHere = Boolean(
    !isCaptain &&
      linkedIssueId &&
      !isWrongPlanWorkspace &&
      linkedPlanWorkflow?.status === 'captain_review'
  );
  const crewPlan = useContext(CrewPlanBanner);
  const inRadio = useContext(CrewTranscript);
  const isAwaitingApprovalHere = Boolean(
    !isCaptain &&
      linkedIssueId &&
      !isWrongPlanWorkspace &&
      linkedPlanWorkflow?.status === 'awaiting_approval'
  );
  usePlanPopup(
    linkedIssue &&
      isAwaitingApprovalHere &&
      workspaceId === boundPlanWorkspaceId
      ? [linkedIssue]
      : [],
    !!reviewIssue,
    (card) => setReviewIssue(card.id)
  );
  const isPlanningReadOnlyHere = Boolean(
    !isCaptain && linkedIssueId && linkedPlanWorkflow?.status === 'planning'
  );
  const isPlanComposerLocked = Boolean(!isCaptain && isWrongPlanWorkspace);

  const directPlan =
    props.workspacePlanView === 'workbench' &&
    !inRadio &&
    !isCaptain &&
    !isWrongPlanWorkspace &&
    workspaceId;
  const openPlanInWorkbench = useCallback(
    (targetWsId: string, targetIssueId: string, planVersion?: number) => {
      openInWorkbench(targetWsId, {
        type: 'artifact',
        issueId: targetIssueId,
        planVersion,
        path: `${targetWsId}/plan.md`,
        name: 'plan.md',
      });
      if (targetWsId !== directPlan) appNavigation.goToWorkspace(targetWsId);
    },
    [appNavigation, directPlan]
  );
  const openReview = useCallback(
    (id: string) => {
      if (directPlan) openPlanInWorkbench(directPlan, id);
      else setReviewIssue(id);
    },
    [directPlan, openPlanInWorkbench]
  );

  const planHoldLockBanner = isPlanComposerLocked ? (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs">
      <div className="min-w-0">
        {isWrongPlanWorkspace ? (
          <>
            <span className="font-semibold text-amber-200">
              {isVi
                ? 'Workspace phụ đang bị khóa ghi (ADR-115)'
                : 'Secondary workspace write-locked (ADR-115)'}
            </span>
            <span className="ml-1.5 text-amber-100/80">
              {isVi
                ? `— Plan gắn với ${boundPlanWorkspaceName || boundPlanWorkspaceId?.slice(0, 8)}; hãy chuyển về đó để duyệt/triển khai.`
                : `— Plan is bound to ${boundPlanWorkspaceName || boundPlanWorkspaceId?.slice(0, 8)}. Switch there to review or implement.`}
            </span>
          </>
        ) : (
          <>
            <span className="font-semibold text-amber-200">
              {isVi
                ? '🔒 Đang tạm khóa chat Crew khi chờ duyệt Plan'
                : '🔒 Crew chat locked while plan awaits approval'}
            </span>
            <span className="ml-1.5 text-amber-100/80">
              {isVi
                ? '— Dùng nút "Xem & Duyệt Plan" hoặc "Góp ý lập lại Plan" phía trên (tránh lỗi 409).'
                : '— Use "Review & Approve" or "Request revision" above instead of sending chat follow-ups.'}
            </span>
          </>
        )}
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        {isWrongPlanWorkspace && boundPlanWorkspaceId && (
          <button
            type="button"
            onClick={() => appNavigation.goToWorkspace(boundPlanWorkspaceId)}
            className="rounded bg-brand px-2.5 py-1 text-xs font-semibold text-on-brand hover:bg-brand-hover"
          >
            {isVi ? 'Mở workspace thực thi →' : 'Open plan workspace →'}
          </button>
        )}
        {linkedIssueId &&
          linkedPlanWorkflow?.status === 'awaiting_approval' && (
            <button
              type="button"
              onClick={() => openReview(linkedIssueId)}
              className="rounded border border-border bg-secondary px-2.5 py-1 text-xs font-medium text-normal hover:text-high"
            >
              {isVi ? 'Xem & Duyệt Plan' : 'Review & Approve'}
            </button>
          )}
      </div>
    </div>
  ) : undefined;

  const isIssuePlanFirstActive = Boolean(
    linkedPlanWorkflow?.enabled && linkedPlanWorkflow.status !== 'approved'
  );

  const handleIssuePlanFirstChange = useCallback(
    (enabled: boolean) => {
      if (!linkedIssueId) return;
      if (linkedPlanWorkflow?.enabled) {
        if (
          linkedPlanWorkflow.status === 'awaiting_approval' ||
          linkedPlanWorkflow.status === 'captain_review'
        ) {
          openReview(linkedIssueId);
          return;
        }
        if (!enabled && linkedPlanWorkflow.status !== 'approved')
          setContextNotice(
            isVi
              ? 'Mở kế hoạch hoặc hoàn tất lượt hiện tại để tắt khóa Plan-First.'
              : 'Review the plan or wait for the active turn before disabling Plan-First.'
          );
        return;
      }
      if (!enabled) return;
      void kanbanApi
        .updateIssue(linkedIssueId, {
          extension_metadata: {
            plan_workflow: { enabled: true, status: 'planning' },
          },
        })
        .then(() =>
          queryClient.invalidateQueries({ queryKey: ['issue', linkedIssueId] })
        )
        .catch((e: Error) => setContextNotice(e.message));
    },
    [linkedIssueId, linkedPlanWorkflow, isVi, queryClient, openReview]
  );

  const [isLearningMemory, setIsLearningMemory] = useState(false);
  const [lastLearnedMemory, setLastLearnedMemory] =
    useState<LearnMemoryResponse | null>(null);
  const [learnError, setLearnError] = useState<string | null>(null);
  const [isEditingLearned, setIsEditingLearned] = useState(false);
  const [learnedContentDraft, setLearnedContentDraft] = useState('');
  const [isUpdatingLearned, setIsUpdatingLearned] = useState(false);

  const tryHandleUniversalLearn = useCallback(
    async (rawInput: string): Promise<boolean> => {
      const match = rawInput.trim().match(/^\/learn(?:\s+([\s\S]*))?$/i);
      if (!match || !workspaceId) return false;
      const instruction = (match[1] ?? '').trim();
      setIsLearningMemory(true);
      setLearnError(null);
      setIsEditingLearned(false);
      try {
        const res = await memoriesApi.learnFromWorkspace(workspaceId, {
          instruction: instruction || null,
          source_cli: effectiveExecutor ?? null,
        });
        setLastLearnedMemory(res);
        setLearnedContentDraft(res.memory.content);
        resetSentDraft();
        if (scratchData) {
          void clearDraft().catch(() => {});
        }
        await queryClient.invalidateQueries({ queryKey: ['memories'] });
      } catch (err) {
        setLearnError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsLearningMemory(false);
      }
      return true;
    },
    [
      workspaceId,
      effectiveExecutor,
      resetSentDraft,
      scratchData,
      clearDraft,
      queryClient,
    ]
  );

  const handleToggleLearnedInjectMode = useCallback(async () => {
    if (!lastLearnedMemory || isUpdatingLearned) return;
    setIsUpdatingLearned(true);
    setLearnError(null);
    try {
      const updated = await memoriesApi.update(lastLearnedMemory.memory.id, {
        inject_mode:
          lastLearnedMemory.memory.inject_mode === 'always'
            ? 'on_demand'
            : 'always',
      });
      setLastLearnedMemory((prev) =>
        prev ? { ...prev, memory: updated } : null
      );
      await queryClient.invalidateQueries({ queryKey: ['memories'] });
    } catch (err) {
      setLearnError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsUpdatingLearned(false);
    }
  }, [lastLearnedMemory, isUpdatingLearned, queryClient]);

  const handleSaveLearnedContent = useCallback(async () => {
    if (!lastLearnedMemory || isUpdatingLearned) return;
    const trimmed = learnedContentDraft.trim();
    if (!trimmed) return;
    setIsUpdatingLearned(true);
    setLearnError(null);
    try {
      const updated = await memoriesApi.update(lastLearnedMemory.memory.id, {
        content: trimmed,
      });
      setLastLearnedMemory((prev) =>
        prev ? { ...prev, memory: updated } : null
      );
      setIsEditingLearned(false);
      await queryClient.invalidateQueries({ queryKey: ['memories'] });
    } catch (err) {
      setLearnError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsUpdatingLearned(false);
    }
  }, [lastLearnedMemory, learnedContentDraft, isUpdatingLearned, queryClient]);

  const handleUndoLearnedMemory = useCallback(async () => {
    if (!lastLearnedMemory || isUpdatingLearned) return;
    setIsUpdatingLearned(true);
    setLearnError(null);
    try {
      await memoriesApi.delete(lastLearnedMemory.memory.id);
      setLastLearnedMemory(null);
      setIsEditingLearned(false);
      await queryClient.invalidateQueries({ queryKey: ['memories'] });
    } catch (err) {
      setLearnError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsUpdatingLearned(false);
    }
  }, [lastLearnedMemory, isUpdatingLearned, queryClient]);

  const { handoff } = props;
  const sendMessage = useCallback(
    async (message: string, standalone = false) => {
      if (!standalone && (await tryHandleUniversalLearn(message))) {
        return true;
      }
      const isUniversalPlanOn =
        !isCaptain &&
        Boolean(workspaceId) &&
        (useUniversalPlanStore.getState().planModeByWorkspace[workspaceId!] ||
          isIssuePlanFirstActive ||
          (executorSupportsNativePlanPolicy(effectiveExecutor) &&
            executorConfig?.permission_policy === PermissionPolicy.PLAN) ||
          (!executorSupportsNativePlanPolicy(effectiveExecutor) &&
            executorConfig?.variant === 'PLAN'));
      const planContextBlock =
        isUniversalPlanOn &&
        !executorSupportsNativePlanPolicy(effectiveExecutor)
          ? buildPlanModeInstructionBlock()
          : null;

      const { prompt, isSlashCommand } = buildAgentPrompt(message, [
        planContextBlock,
        standalone ? null : reviewMarkdown,
      ]);

      onScrollToBottom('auto');

      const learn =
        !standalone && !isSlashCommand ? captureFollowUp(message) : undefined;
      const success = await send(prompt, standalone ? undefined : message);
      if (standalone) return success;
      if (success) {
        if (handoff && !isSlashCommand && message.includes(handoff.marker))
          handoff.sent();
        learn?.();
        void refreshQueueStatus();
        resetSentDraft();
        if (isNewSessionMode) {
          await clearDraft();
        } else if (scratchData) {
          void clearDraft().catch(() => {});
        }
        if (!isSlashCommand) {
          reviewContext?.clearComments();
        }
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            onScrollToBottom('auto');
          });
        });
      }
      return success;
    },
    [
      isCaptain,
      workspaceId,
      isIssuePlanFirstActive,
      effectiveExecutor,
      executorConfig?.permission_policy,
      executorConfig?.variant,
      onScrollToBottom,
      send,
      handoff,
      captureFollowUp,
      refreshQueueStatus,
      reviewMarkdown,
      resetSentDraft,
      isNewSessionMode,
      scratchData,
      clearDraft,
      reviewContext,
      tryHandleUniversalLearn,
    ]
  );

  const [contextDialog, setContextDialog] = useState<{
    id: string;
    mode: ContextMode;
    command?: string;
  }>();
  const [contextNotice, setContextNotice] = useState('');
  useEffect(() => {
    function history(event: Event) {
      if (sessionId && (event as CustomEvent).detail === sessionId)
        setContextDialog({ id: sessionId, mode: 'history' });
    }
    window.addEventListener(historyEvent, history);
    return () => window.removeEventListener(historyEvent, history);
  }, [sessionId]);
  useEffect(() => {
    if (!contextNotice) return;
    const timer = window.setTimeout(() => setContextNotice(''), 7000);
    return () => window.clearTimeout(timer);
  }, [contextNotice]);
  const handleSend = useCallback(async () => {
    await sendMessage(localMessage);
  }, [sendMessage, localMessage]);

  // --- Headed (interactive tmux) live input ---------------------------------
  // A headed session stays `running` across turns, so queueing never flushes.
  // When it is idle between turns, Send types the message straight into the live
  // agent via send-input; while mid-turn, Send is disabled. Headless is unchanged.
  const [liveSendError, setLiveSendError] = useState<string | null>(null);
  const [isSendingLiveInput, setIsSendingLiveInput] = useState(false);

  // Latest running coding-agent process that is headed (`processes` is sorted
  // created_at ascending, so take the last match).
  const headedLiveProcess = useMemo(
    () =>
      processes.findLast(
        (p) =>
          p.run_reason === 'codingagent' &&
          p.status === 'running' &&
          getInteractiveConfig(p) != null
      ) ?? null,
    [processes]
  );

  // Busy = the spinner's loading patch is present for this process (the same
  // signal that drives the timeline spinner).
  const headedLoadingPresent = useMemo(
    () =>
      !!headedLiveProcess &&
      entries.some(
        (e) =>
          e.type === 'NORMALIZED_ENTRY' &&
          e.content.entry_type.type === 'loading' &&
          e.executionProcessId === headedLiveProcess.id
      ),
    [entries, headedLiveProcess]
  );

  // Hand off the local "pending" guard to the real loading signal once it lands.
  useEffect(() => {
    if (headedLoadingPresent) setIsSendingLiveInput(false);
  }, [headedLoadingPresent]);

  // A parked Plan approval still owns a process, but feedback must use the
  // revision endpoint, never live stdin or a queue that cannot drain.
  const crewWaiting =
    (isCaptainReviewHere || isAwaitingApprovalHere) &&
    !isCaptain &&
    !isWrongPlanWorkspace &&
    (!pendingApproval || pendingApproval.isPlanApproval) &&
    !processes.some(
      (p) =>
        p.status === ExecutionProcessStatus.running &&
        (p.id !== linkedPlanWorkflow?.execution ||
          pendingApproval?.executionProcessId !== p.id)
    );
  const headedLive =
    headedLiveProcess && !crewWaiting
      ? {
          processId: headedLiveProcess.id,
          idle: !(headedLoadingPresent || isSendingLiveInput),
        }
      : null;

  const workspaceChanges = useWorkspaceChangesButton({
    workspaceId,
    attachments: localAttachments,
    upload: sessionId && !headedLive ? uploadFiles : undefined,
  });

  const handleSendLive = useCallback(async () => {
    const text = localMessage.trim();
    if (!text || isSendingLiveInput || !headedLiveProcess) return;
    if (await tryHandleUniversalLearn(text)) {
      return;
    }
    const settle = sessionId
      ? beginSend({
          session: sessionId,
          text,
          prompt: text,
          liveProcess: headedLiveProcess.id,
        })
      : undefined;
    setIsSendingLiveInput(true);
    setLiveSendError(null);
    try {
      const learn = captureFollowUp(text);
      await executionProcessesApi.sendInput(headedLiveProcess.id, text);
      settle?.(headedLiveProcess.id);
      learn?.();
      resetSentDraft();
      if (scratchData) {
        void clearDraft().catch(() => {});
      }
      requestAnimationFrame(() => onScrollToBottom('auto'));
    } catch (err) {
      settle?.();
      setLiveSendError(err instanceof Error ? err.message : String(err));
      setIsSendingLiveInput(false);
    }
  }, [
    localMessage,
    beginSend,
    sessionId,
    isSendingLiveInput,
    headedLiveProcess,
    captureFollowUp,
    resetSentDraft,
    scratchData,
    clearDraft,
    onScrollToBottom,
    tryHandleUniversalLearn,
  ]);

  // Track previous process count for queue refresh
  const prevProcessCountRef = useRef(processes.length);

  // Refresh queue status when execution stops or new process starts
  useEffect(() => {
    const prevCount = prevProcessCountRef.current;
    prevProcessCountRef.current = processes.length;

    if (!workspaceId) return;

    if (!isAttemptRunning) {
      refreshQueueStatus();
      return;
    }

    if (processes.length > prevCount) {
      refreshQueueStatus();
    }
  }, [isAttemptRunning, workspaceId, processes.length, refreshQueueStatus]);

  // Queue message handler
  const handleQueueMessage = useCallback(async () => {
    if (await tryHandleUniversalLearn(localMessage)) {
      return;
    }
    // Allow queueing if there's a message OR review comments, and we have a config
    if ((!localMessage.trim() && !reviewMarkdown) || !executorConfig) return;

    const isUniversalPlanOn =
      !isCaptain &&
      Boolean(workspaceId) &&
      (useUniversalPlanStore.getState().planModeByWorkspace[workspaceId!] ||
        isIssuePlanFirstActive ||
        (executorSupportsNativePlanPolicy(effectiveExecutor) &&
          executorConfig?.permission_policy === PermissionPolicy.PLAN) ||
        (!executorSupportsNativePlanPolicy(effectiveExecutor) &&
          executorConfig?.variant === 'PLAN'));
    const planContextBlock =
      isUniversalPlanOn && !executorSupportsNativePlanPolicy(effectiveExecutor)
        ? buildPlanModeInstructionBlock()
        : null;

    const { prompt, isSlashCommand } = buildAgentPrompt(localMessage, [
      planContextBlock,
      reviewMarkdown,
    ]);

    await queueMessage(prompt, executorConfig);

    resetSentDraft();
    if (scratchData) {
      void clearDraft().catch(() => {});
    }
    if (!isSlashCommand) {
      reviewContext?.clearComments();
    }
  }, [
    tryHandleUniversalLearn,
    localMessage,
    reviewMarkdown,
    executorConfig,
    isCaptain,
    workspaceId,
    isIssuePlanFirstActive,
    effectiveExecutor,
    queueMessage,
    resetSentDraft,
    scratchData,
    clearDraft,
    reviewContext,
  ]);

  // Editor change handler (unlocked while running; typing never discards queued items)
  const handleEditorChange = useCallback(
    (value: string) => {
      if (executorConfig) {
        handleMessageChange(value, executorConfig);
      } else {
        setLocalMessage(value);
      }
      if (sendError) clearError();
    },
    [
      handleMessageChange,
      executorConfig,
      sendError,
      clearError,
      setLocalMessage,
    ]
  );

  const handleSteerQueuedItem = useCallback(
    async (itemId: string) => {
      try {
        await steerQueuedItem(itemId);
        void queryClient.invalidateQueries({
          queryKey: workspaceSummaryKeys.all,
        });
        void queryClient.invalidateQueries({
          queryKey: workspaceSessionKeys.byWorkspace(workspaceId, hostId),
        });
        onScrollToBottom('smooth');
      } catch (err) {
        setLiveSendError(err instanceof Error ? err.message : String(err));
      }
    },
    [steerQueuedItem, queryClient, workspaceId, hostId, onScrollToBottom]
  );

  const handleEditQueuedItem = useCallback(
    async (itemId: string) => {
      const target = queuedMessages.find((item) => item.id === itemId);
      if (!target) return;
      await removeQueuedItem(itemId);
      const cleaned = stripPlanModeBlock(target.data.message);
      const nextText = localMessage.trim()
        ? `${localMessage}\n${cleaned}`
        : cleaned;
      if (executorConfig) {
        handleMessageChange(nextText, executorConfig);
      } else {
        setLocalMessage(nextText);
      }
    },
    [
      queuedMessages,
      removeQueuedItem,
      localMessage,
      executorConfig,
      handleMessageChange,
      setLocalMessage,
    ]
  );

  const handleRemoveQueuedItem = useCallback(
    async (itemId: string) => {
      await removeQueuedItem(itemId);
    },
    [removeQueuedItem]
  );

  // Handle cancel queue - clear all items
  const handleCancelQueue = useCallback(async () => {
    await cancelQueue();
  }, [cancelQueue]);

  // Auto-drain FIFO queue when a headed-live tmux session finishes a turn and becomes idle
  useEffect(() => {
    if (headedLive?.idle && queuedMessages.length > 0 && !steeringItemId) {
      void handleSteerQueuedItem(queuedMessages[0].id);
    }
  }, [headedLive?.idle, queuedMessages, steeringItemId, handleSteerQueuedItem]);

  // Message edit retry mutation
  const editRetryMutation = useMessageEditRetry(sessionId ?? '', () => {
    // On success, clear edit mode and reset editor
    editContext.cancelEdit();
    resetSentDraft();
  });

  const areAttachmentInputsDisabled =
    mode === 'placeholder' ||
    Boolean(headedLive) ||
    isSending ||
    isStopping ||
    editRetryMutation.isPending;

  const onDrop = useCallback(
    (acceptedFiles: File[]) => {
      if (acceptedFiles.length > 0) {
        uploadFiles(acceptedFiles);
      }
    },
    [uploadFiles]
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    disabled: areAttachmentInputsDisabled,
    noClick: true,
    noKeyboard: true,
  });

  // Handle edit submission
  const handleSubmitEdit = useCallback(async () => {
    if (!editContext.activeEdit || !localMessage.trim() || !executorConfig)
      return;
    editRetryMutation.mutate({
      message: localMessage,
      executorConfig,
      executionProcessId: editContext.activeEdit.processId,
      branchStatus,
      processes,
    });
  }, [
    editContext.activeEdit,
    localMessage,
    executorConfig,
    branchStatus,
    processes,
    editRetryMutation,
  ]);

  // Handle cancel edit mode
  const handleCancelEdit = useCallback(() => {
    editContext.cancelEdit();
    setLocalMessage('');
  }, [editContext, setLocalMessage]);

  // Populate editor with original message when entering edit mode
  const prevEditRef = useRef(editContext.activeEdit);
  useEffect(() => {
    if (editContext.activeEdit && !prevEditRef.current) {
      // Just entered edit mode - populate with original message
      setLocalMessage(editContext.activeEdit.originalMessage);
    }
    prevEditRef.current = editContext.activeEdit;
  }, [editContext.activeEdit, setLocalMessage]);

  // Handle inserting PR comments into the message editor
  const handleInsertPrComments = useCallback(async () => {
    if (!workspaceId) return;
    const repoId = repos[0]?.id;
    if (!repoId) return;

    const result = await PrCommentsDialog.show({
      workspaceId: workspaceId,
      repoId,
    });
    if (result.comments.length > 0) {
      const markdownBlocks = result.comments.map((comment) => {
        const payload: NormalizedComment = {
          id:
            comment.comment_type === 'general'
              ? comment.id
              : comment.id.toString(),
          comment_type: comment.comment_type,
          author: comment.author,
          body: comment.body,
          created_at: comment.created_at,
          url: comment.url,
          ...(comment.comment_type === 'review' && {
            path: comment.path,
            line: comment.line != null ? Number(comment.line) : null,
            diff_hunk: comment.diff_hunk,
          }),
        };
        return '```gh-comment\n' + JSON.stringify(payload, null, 2) + '\n```';
      });
      handleInsertMarkdown(markdownBlocks.join('\n\n'));
    }
  }, [workspaceId, repos, handleInsertMarkdown]);

  // Toolbar actions handler
  const handleToolbarAction = useCallback(
    (action: ActionDefinition) => {
      if (action.requiresTarget && workspaceId) {
        executeAction(action, workspaceId);
      } else {
        executeAction(action);
      }
    },
    [executeAction, workspaceId]
  );

  // Define which actions appear in the toolbar
  const toolbarActionsList = useMemo(
    () =>
      [Actions.StartReview].filter((action) =>
        isActionVisible(action, actionCtx)
      ),
    [actionCtx]
  );

  const toolbarActionItems = useMemo(
    () =>
      toolbarActionsList.flatMap((action) => {
        if (isSpecialIcon(action.icon)) {
          return [];
        }

        const label = resolveLabel(action);

        return [
          {
            id: action.id,
            icon: action.icon,
            label,
            tooltip: getActionTooltip(action, actionCtx),
            disabled: !isActionEnabled(action, actionCtx),
            onClick: () => handleToolbarAction(action),
          },
        ];
      }),
    [toolbarActionsList, actionCtx, handleToolbarAction]
  );

  // Handle approve action
  const handleApprove = useCallback(async () => {
    if (!pendingApproval) return;

    try {
      await approveAsync({
        approvalId: pendingApproval.approvalId,
        executionProcessId: pendingApproval.executionProcessId,
      });

      // Invalidate workspace summary cache to update sidebar & release preflight
      queryClient.invalidateQueries({ queryKey: workspaceSummaryKeys.all });
      queryClient.invalidateQueries({ queryKey: ['repo-release-preflight'] });
      onScrollToBottom();
    } catch {
      // Error is handled by mutation
    }
  }, [pendingApproval, approveAsync, queryClient, onScrollToBottom]);

  const handleApproveSession = useCallback(async () => {
    if (!pendingApproval) return;

    try {
      await approveAsync({
        approvalId: pendingApproval.approvalId,
        executionProcessId: pendingApproval.executionProcessId,
        rememberForSession: true,
      });

      queryClient.invalidateQueries({ queryKey: workspaceSummaryKeys.all });
      queryClient.invalidateQueries({ queryKey: ['repo-release-preflight'] });
      onScrollToBottom();
    } catch {
      // Error is handled by mutation
    }
  }, [pendingApproval, approveAsync, queryClient, onScrollToBottom]);

  const handleApproveFromTray = useCallback(() => {
    if (!pendingApproval) return;
    if (pendingApproval.isPlanApproval && workspaceId && !isCaptain) {
      const targetId = linkedIssueId ?? workspaceId;
      window.dispatchEvent(
        new CustomEvent('hivekanban:approve-and-execute-plan', {
          detail: {
            workspaceId,
            planKey: `artifact:${targetId}:plan.md`,
            planPath: 'plan.md',
            isInlinePlan: true,
            approvalId: pendingApproval.approvalId,
            executionProcessId: pendingApproval.executionProcessId,
          },
        })
      );
      return;
    }
    void handleApprove();
  }, [pendingApproval, workspaceId, isCaptain, linkedIssueId, handleApprove]);

  // Approve and immediately execute the reviewed plan from Right Workbench / Chat
  useEffect(() => {
    if (!workspaceId || isCaptain) return;

    const onApproveAndExecute = async (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          workspaceId?: string;
          mode?: 'approve' | 'continue_interrupted';
          planKey?: string;
          planPath?: string;
          hasMockup?: boolean;
          isInlinePlan?: boolean;
          approvalId?: string;
          executionProcessId?: string;
        }>
      ).detail;
      if (!detail || detail.workspaceId !== workspaceId) return;

      if (linkedIssueId) {
        try {
          const current = await kanbanApi.getIssue(linkedIssueId);
          const wf = getPlanWorkflowMeta(current.extension_metadata);
          if (
            wf?.enabled &&
            !(
              wf.status === 'approved' && detail.mode === 'continue_interrupted'
            )
          ) {
            if (
              wf.status === 'awaiting_approval' ||
              wf.status === 'captain_review'
            )
              openReview(linkedIssueId);
            else
              setContextNotice(
                wf.status === 'approved'
                  ? isVi
                    ? 'Plan đã được duyệt.'
                    : 'Plan already approved.'
                  : isVi
                    ? 'Chưa có phiên bản plan để duyệt. Hãy yêu cầu Crew lập lại plan.'
                    : 'No reviewable revision. Ask Crew to re-plan.'
              );
            return;
          }
        } catch (e) {
          setContextNotice(e instanceof Error ? e.message : String(e));
          return;
        }
      }
      const store = useUniversalPlanStore.getState();
      const effectivePlanPath = detail.planPath?.trim() || 'plan.md';
      const nextExecutorConfig =
        executorConfig && detail.mode !== 'continue_interrupted'
          ? implementationDefaults(executorConfig)
          : executorConfig;

      const syncImplementation = () => {
        if (detail.planKey) {
          store.markPlanApproved(workspaceId, detail.planKey);
        }
        store.markPlanApproved(
          workspaceId,
          `artifact:${workspaceId}:${effectivePlanPath}`
        );
        store.markPlanApproved(workspaceId, `artifact:${workspaceId}:plan.md`);
        if (linkedIssueId) {
          store.markPlanApproved(
            workspaceId,
            `artifact:${linkedIssueId}:${effectivePlanPath}`
          );
          store.markPlanApproved(
            workspaceId,
            `artifact:${linkedIssueId}:plan.md`
          );
        }
        store.setPlanMode(workspaceId, false);

        // Immediately clear any stale `planApprovalId` latch on open plan tabs so
        // a subsequent Turn 2 run cannot revert Right Workbench to `Chờ duyệt Plan`.
        const wbStore = useWorkbenchInspectorStore.getState();
        const canonicalId = canonicalPlanTabId(workspaceId);
        for (const tab of wbStore.tabsByWorkspace[workspaceId] ?? []) {
          if (
            tab.id === canonicalId ||
            tab.isPlanDoc ||
            isPlanArtifactPath(tab.path)
          ) {
            wbStore.updateInspectorTab(workspaceId, tab.id, {
              planStatus: 'approved',
              planApprovalId: undefined,
              planExecutionProcessId: undefined,
            });
          }
        }

        if (nextExecutorConfig && detail.mode !== 'continue_interrupted') {
          cancelDebouncedSave();
          applyImplementation(nextExecutorConfig);
        }
      };

      void (async () => {
        if (
          detail.mode !== 'continue_interrupted' ||
          detail.approvalId ||
          detail.executionProcessId ||
          pendingApproval
        ) {
          if (
            !pendingApproval?.isPlanApproval ||
            pendingApproval.approvalId !== detail.approvalId ||
            (detail.executionProcessId &&
              pendingApproval.executionProcessId !== detail.executionProcessId)
          )
            throw new Error(
              isVi
                ? 'Yêu cầu duyệt đã thay đổi. Hãy mở lại kế hoạch.'
                : 'Approval changed. Reopen the plan.'
            );
          await approveAsync({
            approvalId: pendingApproval.approvalId,
            executionProcessId: pendingApproval.executionProcessId,
          });
          syncImplementation();
          void queryClient.invalidateQueries({
            queryKey: workspaceSummaryKeys.all,
          });
          onScrollToBottom();
          return;
        }
        const followUpPrompt = buildInterruptedPlanContinuationPrompt({
          planPath: detail.planPath,
          isInlinePlan: detail.isInlinePlan,
        });
        if (headedLive?.idle && headedLiveProcess) {
          await executionProcessesApi.sendInput(
            headedLiveProcess.id,
            followUpPrompt
          );
          syncImplementation();
          onScrollToBottom('auto');
          return;
        }

        if (!isAttemptRunning && sessionId && nextExecutorConfig) {
          await sessionsApi.followUp(sessionId, {
            prompt: followUpPrompt,
            executor_config: nextExecutorConfig,
            retry_process_id: null,
            force_when_dirty: null,
            perform_git_reset: null,
          });
          syncImplementation();
          onScrollToBottom('auto');
        } else if (isAttemptRunning && nextExecutorConfig) {
          await queueMessage(followUpPrompt, nextExecutorConfig);
          syncImplementation();
          onScrollToBottom('auto');
        }
      })().catch((e: Error) => setContextNotice(e.message));
    };

    window.addEventListener(
      'hivekanban:approve-and-execute-plan',
      onApproveAndExecute
    );
    const onImplementation = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          workspace: string;
          session: string;
          action: ExecutorAction;
        }>
      ).detail;
      if (detail.workspace !== workspaceId || detail.session !== sessionId)
        return;
      const config = executorConfigFromAction(detail.action);
      if (config) {
        cancelDebouncedSave();
        applyImplementation(config);
      }
    };
    window.addEventListener(
      'hivekanban:implementation-session',
      onImplementation
    );
    const onPlanDecisionApplied = (event: Event) => {
      const detail = (
        event as CustomEvent<{ workspaceId?: string; action?: string }>
      ).detail;
      if (detail?.workspaceId === workspaceId && detail.action === 'replan') {
        setExecutorOverrides({ permission_policy: PermissionPolicy.PLAN });
      }
    };
    window.addEventListener(
      'hivekanban:plan-decision-applied',
      onPlanDecisionApplied
    );
    return () => {
      window.removeEventListener(
        'hivekanban:approve-and-execute-plan',
        onApproveAndExecute
      );
      window.removeEventListener(
        'hivekanban:implementation-session',
        onImplementation
      );
      window.removeEventListener(
        'hivekanban:plan-decision-applied',
        onPlanDecisionApplied
      );
    };
  }, [
    approveAsync,
    openReview,
    isVi,
    effectiveExecutor,
    executorConfig,
    headedLive?.idle,
    headedLiveProcess,
    isAttemptRunning,
    isCaptain,
    linkedIssueId,
    onScrollToBottom,
    pendingApproval,
    queryClient,
    queueMessage,
    sessionId,
    setExecutorOverrides,
    cancelDebouncedSave,
    applyImplementation,
    workspaceId,
  ]);

  // Handle deny / request changes from the decoupled PendingApprovalTray
  // (never reads or clears the user's main chat draft)
  const handleDenyApproval = useCallback(
    async (reason?: string) => {
      if (!pendingApproval) return;

      try {
        await denyAsync({
          approvalId: pendingApproval.approvalId,
          executionProcessId: pendingApproval.executionProcessId,
          reason: reason?.trim() || undefined,
        });

        queryClient.invalidateQueries({ queryKey: workspaceSummaryKeys.all });
        queryClient.invalidateQueries({ queryKey: ['repo-release-preflight'] });
        onScrollToBottom();
      } catch {
        // Error is handled by mutation
      }
    },
    [pendingApproval, denyAsync, queryClient, onScrollToBottom]
  );

  // Handle AskUserQuestion answer submission
  const handleAnswerQuestion = useCallback(
    async (answers: Array<{ question: string; answer: string[] }>) => {
      if (!pendingApproval) return;

      try {
        await answerAsync({
          approvalId: pendingApproval.approvalId,
          executionProcessId: pendingApproval.executionProcessId,
          answers,
        });
        queryClient.invalidateQueries({
          queryKey: workspaceSummaryKeys.all,
        });
        onScrollToBottom();
      } catch {
        // Error is handled by mutation
      }
    },
    [pendingApproval, answerAsync, queryClient, onScrollToBottom]
  );

  // Check if approval is timed out
  const isApprovalTimedOut = pendingApproval
    ? new Date() > new Date(pendingApproval.timeoutAt)
    : false;

  // Trigger an immediate refresh of persistent git confirmations whenever
  // Captain output changes or its turn finishes.
  useEffect(() => {
    if (!isCaptain || isNewSessionMode || !workspaceId) return;
    invalidatePersistentGitConfirmations();
  }, [
    isCaptain,
    isNewSessionMode,
    workspaceId,
    isAttemptRunning,
    entries.length,
    invalidatePersistentGitConfirmations,
  ]);

  const handleConfirmPersistentGit = useCallback(async () => {
    if (!activePersistentGitConfirmation) return;
    try {
      await confirmPersistentGitAsync(
        activePersistentGitConfirmation.confirmation.id
      );
      queryClient.invalidateQueries({ queryKey: workspaceSummaryKeys.all });
      onScrollToBottom();
    } catch {
      // Error surfaced on PendingApprovalTray
    }
  }, [
    activePersistentGitConfirmation,
    confirmPersistentGitAsync,
    queryClient,
    onScrollToBottom,
  ]);

  const handleDenyPersistentGit = useCallback(
    async (reason?: string) => {
      if (!activePersistentGitConfirmation) return;
      try {
        await denyPersistentGitAsync({
          confirmationId: activePersistentGitConfirmation.confirmation.id,
          reason: reason?.trim() || undefined,
        });
        queryClient.invalidateQueries({ queryKey: workspaceSummaryKeys.all });
        onScrollToBottom();
      } catch {
        // Error surfaced on PendingApprovalTray
      }
    },
    [
      activePersistentGitConfirmation,
      denyPersistentGitAsync,
      queryClient,
      onScrollToBottom,
    ]
  );

  const status = computeExecutionStatus({
    isInEditMode,
    isStopping,
    isQueueLoading,
    isSendingFollowUp: isSending,
    isQueued,
    isAttemptRunning: isAttemptRunning && !crewWaiting,
  });

  // Headed-live overrides: idle -> normal Send compose (routed to send-input via
  // onSend below); mid-turn -> a disabled "Agent is working…" Send.
  const effectiveStatus: ExecutionStatus =
    headedLive && !isStopping
      ? headedLive.idle
        ? 'idle'
        : 'headed-busy'
      : status;

  const submittingFeedback = useRef(false);
  useEffect(() => {
    if (
      !workspaceId ||
      !sessionId ||
      isNewSessionMode ||
      isBaseLocked ||
      isPlanComposerLocked ||
      isInEditMode ||
      areAttachmentInputsDisabled
    )
      return;
    const canSend = effectiveStatus === 'idle' && !!executorConfig;
    return bindFeedback(workspaceId, {
      session: sessionId,
      canSend,
      async submit(text, images, direct) {
        if (submittingFeedback.current || (direct && !canSend)) return false;
        submittingFeedback.current = true;
        try {
          const parts = [text];
          for (const image of images) {
            const uploaded = await attachmentsApi.uploadForAttempt(
              workspaceId,
              sessionId,
              image
            );
            parts.push(buildWorkspaceAttachmentMarkdown(uploaded));
          }
          const target =
            useInspectModeStore.getState().byWorkspace[workspaceId];
          if (target?.session !== sessionId || (direct && !target.canSend))
            return false;
          const message = parts.join('\n\n');
          if (direct) return await sendMessage(message, true);
          handleInsertMarkdown(message);
          return true;
        } finally {
          submittingFeedback.current = false;
        }
      },
    });
  }, [
    workspaceId,
    sessionId,
    isNewSessionMode,
    isBaseLocked,
    isPlanComposerLocked,
    isInEditMode,
    areAttachmentInputsDisabled,
    effectiveStatus,
    executorConfig,
    sendMessage,
    handleInsertMarkdown,
  ]);

  const { data: sessionWakeups } = useQuery({
    queryKey: ['session-wakeups', sessionId],
    queryFn: () => wakeupsApi.listForSession(sessionId!),
    enabled: Boolean(sessionId),
    refetchInterval: 15_000,
  });
  const pendingWakeup = sessionWakeups?.pending ?? null;

  const prevEffectiveStatusRef = useRef<ExecutionStatus>(effectiveStatus);
  useEffect(() => {
    const prev = prevEffectiveStatusRef.current;
    prevEffectiveStatusRef.current = effectiveStatus;
    if (sessionId && prev !== 'idle' && effectiveStatus === 'idle') {
      void queryClient.invalidateQueries({
        queryKey: ['session-wakeups', sessionId],
      });
      void queryClient.invalidateQueries({
        queryKey: workspaceSummaryKeys.all,
      });
    }
  }, [effectiveStatus, sessionId, queryClient]);

  const [isFiringWakeup, setIsFiringWakeup] = useState(false);
  const [isCancellingWakeup, setIsCancellingWakeup] = useState(false);

  const handleFireWakeupNow = useCallback(async () => {
    if (!pendingWakeup || isFiringWakeup) return;
    setIsFiringWakeup(true);
    try {
      await wakeupsApi.fireNow(pendingWakeup.id);
      await queryClient.invalidateQueries({
        queryKey: ['session-wakeups', sessionId],
      });
      await queryClient.invalidateQueries({
        queryKey: workspaceSummaryKeys.all,
      });
    } finally {
      setIsFiringWakeup(false);
    }
  }, [pendingWakeup, isFiringWakeup, queryClient, sessionId]);

  const handleCancelWakeup = useCallback(async () => {
    if (!pendingWakeup || isCancellingWakeup) return;
    setIsCancellingWakeup(true);
    try {
      await wakeupsApi.cancel(pendingWakeup.id);
      await queryClient.invalidateQueries({
        queryKey: ['session-wakeups', sessionId],
      });
      await queryClient.invalidateQueries({
        queryKey: workspaceSummaryKeys.all,
      });
    } finally {
      setIsCancellingWakeup(false);
    }
  }, [pendingWakeup, isCancellingWakeup, queryClient, sessionId]);

  // During loading, render with empty editor to preserve container UI.
  // Keep editor decoupled from queuedMessages so users can keep typing freely.
  const editorValue = useMemo(() => {
    if (isScratchLoading || !hasInitialValue) return '';
    return localMessage;
  }, [isScratchLoading, hasInitialValue, localMessage]);

  const renderEditor = useCallback(
    ({
      focusKey,
      placeholder,
      value,
      onChange,
      onCmdEnter,
      disabled,
      repoIds,
      executor,
      onPasteFiles,
      localAttachments,
    }: SessionChatBoxEditorRenderProps<BaseCodingAgent>) => {
      const { images, text } = splitChatImageAttachments(value);
      const { blocks, body } = splitBrowserContext(text);
      return (
        <div className="flex flex-col">
          <BrowserContextDraftTray
            blocks={blocks}
            disabled={disabled}
            onRemove={(index) =>
              onChange(
                combineChatImageAttachments(
                  images,
                  withContext(
                    body,
                    blocks.filter((_, i) => i !== index)
                  )
                )
              )
            }
          />
          <ChatImageStrip
            images={images}
            executor={executor}
            markdown={value}
            localAttachments={localAttachments}
            workspaceId={workspaceId}
            sessionId={sessionId}
            disabled={disabled}
            onRemove={(idx) =>
              onChange(
                combineChatImageAttachments(
                  images.filter((_, i) => i !== idx),
                  text
                )
              )
            }
          />
          <WYSIWYGEditor
            key={focusKey}
            placeholder={placeholder}
            value={body}
            onChange={(nextText) => {
              if (
                blocks.length ||
                localMessageRef.current.includes('Preview · ')
              ) {
                const current = splitBrowserContext(
                  splitChatImageAttachments(localMessageRef.current).text
                ).blocks;
                if (
                  current.length !== blocks.length ||
                  current.some((b, i) => b.raw !== blocks[i].raw)
                )
                  return;
              }
              const next = applyChatTextChange(
                localMessageRef.current,
                images,
                withContext(nextText, blocks)
              );
              if (next !== null) onChange(next);
            }}
            onCmdEnter={onCmdEnter}
            disabled={disabled}
            className="min-h-[64px] max-h-[50vh] overflow-y-auto text-[13px] leading-relaxed"
            repoIds={repoIds}
            executor={executor}
            workspaceId={workspaceId}
            sessionId={sessionId}
            composerPlugin={
              config &&
              !props.disableSuggestions &&
              (config.chat_suggestions || config.next_prompt) &&
              sessionId &&
              !isNewSessionMode &&
              !blocks.length &&
              !images.length &&
              !localAttachments?.length ? (
                <ChatSuggestionPlugin
                  key={sessionId}
                  sessionId={sessionId}
                  workspace={
                    linkedIssue
                      ? [
                          linkedIssue.simple_id,
                          linkedIssue.completed_at ? 'completed' : 'open',
                          linkedIssue.title,
                        ].join(' ')
                      : (currentWorkspace?.name ?? '')
                  }
                  role={isCaptain ? 'captain' : 'crew'}
                  scope={predictionScope}
                  card={nextCard}
                  activity={activity}
                  sentTurn={sentTurn}
                  preferences={config}
                  vi={isVi}
                  next={
                    config.next_prompt &&
                    effectiveStatus === 'idle' &&
                    !pendingApproval &&
                    !isQueued &&
                    !currentWorkspace?.hasPendingApproval &&
                    !currentWorkspace?.isArchived
                  }
                  inline={config.chat_suggestions}
                  delay={config.chat_suggestion_delay_ms}
                />
              ) : null
            }
            pluginRole={isCaptain ? 'captain' : 'crew'}
            autoFocus
            onPasteFiles={onPasteFiles}
            localAttachments={localAttachments}
            sendShortcut={config?.send_message_shortcut}
          />
        </div>
      );
    },
    [
      props.disableSuggestions,
      config,
      activity,
      nextCard,
      predictionScope,
      sentTurn,
      isVi,
      effectiveStatus,
      pendingApproval,
      isQueued,
      currentWorkspace,
      linkedIssue,
      isNewSessionMode,
      isCaptain,
      sessionId,
      workspaceId,
    ]
  );

  const selectorSummary = useModelSelectorSummary({
    agent: mode === 'placeholder' ? null : effectiveExecutor,
    workspaceId,
    sessionId,
    presets: variantOptions,
    selectedPreset: selectedVariant,
    executorConfig,
    presetOptions,
    issuePlanFirstActive: !isCaptain ? isIssuePlanFirstActive : false,
    enabled: mode !== 'placeholder',
  });

  const modelSelectorNode = effectiveExecutor ? (
    <ModelSelectorContainer
      agent={effectiveExecutor}
      workspaceId={workspaceId}
      sessionId={sessionId}
      onAdvancedSettings={handleCustomise}
      presets={variantOptions}
      selectedPreset={selectedVariant}
      onPresetSelect={setSelectedVariant}
      onOverrideChange={setExecutorOverrides}
      executorConfig={executorConfig}
      presetOptions={presetOptions}
      lockAgent={isCaptain}
      showAgentBadge={!needsExecutorSelection}
      issuePlanFirstActive={!isCaptain ? isIssuePlanFirstActive : false}
      onIssuePlanFirstChange={
        !isCaptain && linkedIssueId ? handleIssuePlanFirstChange : undefined
      }
      externalDiscovery={selectorSummary.discovery}
    />
  ) : undefined;

  const chatSettingsSummary = effectiveExecutor
    ? {
        label: selectorSummary.label || toPrettyCase(effectiveExecutor),
        leadingIcon: (
          <AgentIcon
            agent={effectiveExecutor}
            className="size-icon-xs shrink-0"
          />
        ),
        modeBadge:
          selectorSummary.policy === PermissionPolicy.PLAN ? (
            <span className="shrink-0 rounded-sm border border-amber-500/45 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
              Plan
            </span>
          ) : selectorSummary.policy === PermissionPolicy.SUPERVISED ? (
            <span className="shrink-0 rounded-sm border border-border bg-primary px-1.5 py-0.5 text-[10px] font-medium text-low">
              {isVi ? 'Hỏi quyền' : 'Ask'}
            </span>
          ) : undefined,
      }
    : undefined;

  const steerMode: 'native_mid_turn' | 'soft_interrupt_resume' =
    effectiveExecutor === BaseCodingAgent.CLAUDE_CODE ||
    effectiveExecutor === BaseCodingAgent.CLAUDE_CODE_HEADED ||
    effectiveExecutor === BaseCodingAgent.CODEX ||
    effectiveExecutor === BaseCodingAgent.OPENCODE_HEADED
      ? 'native_mid_turn'
      : 'soft_interrupt_resume';

  const queueTrayItems = useMemo(
    () =>
      queuedMessages.map((item) => ({
        id: item.id,
        message: stripPlanModeBlock(item.data.message) || item.data.message,
      })),
    [queuedMessages]
  );

  // In placeholder mode, render a disabled version to maintain visual structure
  if (mode === 'placeholder') {
    return (
      <SessionChatBox<BaseCodingAgent>
        isCaptain={isCaptain}
        chatSettingsSummary={chatSettingsSummary}
        composerLocked={isBaseLocked}
        composerLockBanner={baseGuardBanner}
        status="idle"
        renderEditor={renderEditor}
        repoIds={repoIds}
        tokenUsageInfo={tokenUsageInfo}
        supportsContextUsage={false}
        formatExecutorLabel={toPrettyCase}
        formatSessionDate={(createdAt) =>
          formatDateShortWithTime(
            createdAt instanceof Date ? createdAt.toISOString() : createdAt
          )
        }
        renderAgentIcon={(executor, className) => (
          <AgentIcon
            agent={executor as BaseCodingAgent | null | undefined}
            className={className}
          />
        )}
        editor={{
          value: '',
          onChange: () => {},
        }}
        actions={{
          onSend: () => {},
          onQueue: () => {},
          onCancelQueue: () => {},
          onStop: () => {},
          onPasteFiles: () => {},
        }}
        session={{
          sessions: [],
          selectedSessionId: undefined,
          onSelectSession: () => {},
          isNewSessionMode: false,
          onNewSession: undefined,
        }}
        stats={{
          filesChanged: 0,
          linesAdded: 0,
          linesRemoved: 0,
        }}
        workspaceChanges={workspaceChanges}
        onViewCode={disableViewCode ? undefined : handleViewCode}
        viewFilesLabel={isDirectWorkspace ? '📁 Tệp thư mục' : undefined}
      />
    );
  }

  const learnedMemoryBanner =
    isLearningMemory || lastLearnedMemory || learnError ? (
      <div className="@container flex min-w-0 flex-col gap-1.5 border-b border-border/70 bg-brand/[0.06] px-3 py-2 text-xs text-normal">
        {isLearningMemory ? (
          <div className="flex min-w-0 items-center gap-2">
            <SpinnerIcon className="size-3.5 shrink-0 animate-spin text-brand" />
            <span className="truncate font-medium text-high">
              {isVi
                ? 'Đang rút trích & lưu vào Bộ nhớ dự án…'
                : 'Saving rule to Project Memory…'}
            </span>
          </div>
        ) : lastLearnedMemory ? (
          <>
            <div className="flex min-w-0 items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                <BrainIcon
                  className="size-3.5 shrink-0 text-brand"
                  weight="duotone"
                />
                <span className="shrink-0 font-semibold text-high">
                  {lastLearnedMemory.memory.status === 'proposed'
                    ? isVi
                      ? 'Đề xuất AI · Chờ duyệt'
                      : 'AI proposal · Pending review'
                    : isVi
                      ? 'Đã nhớ'
                      : 'Saved'}
                </span>
                <span
                  title={`@[memory:${lastLearnedMemory.memory.slug}]`}
                  className="min-w-0 truncate rounded border border-brand/35 bg-brand/10 px-1.5 py-0.5 font-ibm-plex-mono text-[11px] text-brand"
                >
                  @{lastLearnedMemory.memory.slug}
                </span>
                <span className="hidden shrink-0 rounded border border-border bg-panel/80 px-1.5 py-0.5 text-[10px] font-medium text-low @[380px]:inline-flex">
                  {(() => {
                    const cat = lastLearnedMemory.memory.category;
                    if (!isVi) {
                      return cat.charAt(0).toUpperCase() + cat.slice(1);
                    }
                    switch (cat) {
                      case 'pitfall':
                        return 'Bẫy kỹ thuật';
                      case 'convention':
                        return 'Quy ước';
                      case 'architecture':
                        return 'Kiến trúc';
                      case 'command':
                        return 'Lệnh';
                      case 'preference':
                        return 'Ưu tiên';
                      default:
                        return cat;
                    }
                  })()}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={isUpdatingLearned}
                  onClick={handleToggleLearnedInjectMode}
                  title={
                    lastLearnedMemory.memory.inject_mode === 'always'
                      ? isVi
                        ? 'Luôn tự động nạp vào mỗi phiên agent'
                        : 'Always injected into every agent session'
                      : isVi
                        ? 'Chỉ nạp khi tag @[memory:...] hoặc gọi tool'
                        : 'Injected only when tagged or requested'
                  }
                  className={`cursor-pointer whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                    lastLearnedMemory.memory.inject_mode === 'always'
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                      : 'border-border bg-panel text-low hover:text-high'
                  }`}
                >
                  {lastLearnedMemory.memory.inject_mode === 'always'
                    ? isVi
                      ? 'Luôn nạp'
                      : 'Always'
                    : isVi
                      ? 'Khi gọi @'
                      : 'On-demand'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsEditingLearned((prev) => !prev);
                    setLearnedContentDraft(lastLearnedMemory.memory.content);
                  }}
                  title={isVi ? 'Sửa quy tắc' : 'Edit rule'}
                  aria-label={isVi ? 'Sửa quy tắc' : 'Edit rule'}
                  className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-border/80 bg-panel/80 text-normal transition-colors hover:bg-panel hover:text-high"
                >
                  <PencilSimpleIcon className="size-3" />
                </button>
                {lastLearnedMemory.memory.project_id && (
                  <button
                    type="button"
                    onClick={() =>
                      appNavigation.goToProjectMemories(
                        lastLearnedMemory.memory.project_id!
                      )
                    }
                    title={
                      isVi ? 'Mở trang Bộ nhớ dự án' : 'Open Project Memory'
                    }
                    aria-label={
                      isVi ? 'Mở trang Bộ nhớ dự án' : 'Open Project Memory'
                    }
                    className="inline-flex h-6 cursor-pointer items-center gap-1 whitespace-nowrap rounded border border-border/80 bg-panel/80 px-1.5 text-[11px] text-normal transition-colors hover:bg-panel hover:text-high"
                  >
                    <ArrowSquareOutIcon className="size-3 shrink-0" />
                    <span className="hidden @[440px]:inline">
                      {isVi ? 'Bộ nhớ' : 'Memories'}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={isUpdatingLearned}
                  onClick={handleUndoLearnedMemory}
                  title={
                    isVi
                      ? 'Hoàn tác (xoá quy tắc vừa lưu)'
                      : 'Undo (delete saved memory)'
                  }
                  aria-label={
                    isVi
                      ? 'Hoàn tác (xoá quy tắc vừa lưu)'
                      : 'Undo (delete saved memory)'
                  }
                  className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-border/80 bg-panel/80 text-low transition-colors hover:border-error/40 hover:bg-error/10 hover:text-error disabled:opacity-50"
                >
                  <ArrowCounterClockwiseIcon className="size-3" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLastLearnedMemory(null);
                    setLearnError(null);
                    setIsEditingLearned(false);
                  }}
                  className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-low transition-colors hover:text-high"
                  aria-label={isVi ? 'Đóng' : 'Dismiss'}
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>
            </div>

            {isEditingLearned ? (
              <div className="flex flex-col gap-1.5 pt-0.5">
                <textarea
                  rows={2}
                  autoFocus
                  value={learnedContentDraft}
                  onChange={(e) => setLearnedContentDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSaveLearnedContent();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setIsEditingLearned(false);
                      setLearnedContentDraft(lastLearnedMemory.memory.content);
                    }
                  }}
                  className="w-full resize-none rounded border border-border bg-primary px-2.5 py-1.5 text-xs leading-relaxed text-high focus:border-brand focus:outline-none"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] text-low">
                    {isVi
                      ? 'Enter để lưu · Esc để huỷ'
                      : 'Enter to save · Esc to cancel'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setIsEditingLearned(false);
                        setLearnedContentDraft(
                          lastLearnedMemory.memory.content
                        );
                      }}
                      className="cursor-pointer rounded border border-border bg-panel px-2 py-0.5 text-[11px] text-normal transition-colors hover:text-high"
                    >
                      {isVi ? 'Huỷ' : 'Cancel'}
                    </button>
                    <button
                      type="button"
                      disabled={
                        isUpdatingLearned || !learnedContentDraft.trim()
                      }
                      onClick={handleSaveLearnedContent}
                      className="inline-flex cursor-pointer items-center gap-1 rounded bg-brand px-2.5 py-0.5 text-[11px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                    >
                      <CheckIcon className="size-3" weight="bold" />
                      {isVi ? 'Lưu' : 'Save'}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <p
                onClick={() => {
                  setIsEditingLearned(true);
                  setLearnedContentDraft(lastLearnedMemory.memory.content);
                }}
                title={isVi ? 'Bấm để sửa nhanh' : 'Click to edit'}
                className="-mx-1 line-clamp-2 cursor-pointer break-words rounded px-1 py-0.5 text-xs leading-relaxed text-high/95 transition-colors hover:bg-panel/50"
              >
                {lastLearnedMemory.memory.content}
              </p>
            )}

            {learnError && (
              <div className="text-[11px] text-error">{learnError}</div>
            )}
          </>
        ) : (
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <BrainIcon
                className="size-3.5 shrink-0 text-error"
                weight="duotone"
              />
              <span className="min-w-0 flex-1 break-words text-[11px] text-error">
                {learnError}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setLastLearnedMemory(null);
                setLearnError(null);
                setIsEditingLearned(false);
              }}
              className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-low transition-colors hover:text-high"
              aria-label={isVi ? 'Đóng' : 'Dismiss'}
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        )}
      </div>
    ) : undefined;

  const scheduledWakeupBanner = pendingWakeup ? (
    <ScheduledWakeupBanner
      wakeAt={pendingWakeup.wake_at}
      scheduledAt={pendingWakeup.scheduled_at}
      delaySeconds={Number(pendingWakeup.delay_seconds)}
      reason={pendingWakeup.reason}
      chainedHop={Number(pendingWakeup.chained_hop)}
      isSessionIdle={effectiveStatus === 'idle'}
      isFiring={isFiringWakeup}
      isCancelling={isCancellingWakeup}
      onFireNow={() => {
        void handleFireWakeupNow();
      }}
      onCancel={() => {
        void handleCancelWakeup();
      }}
      isVietnamese={isVi}
    />
  ) : undefined;

  const combinedTopBanner =
    scheduledWakeupBanner || learnedMemoryBanner ? (
      <>
        {scheduledWakeupBanner}
        {learnedMemoryBanner}
      </>
    ) : undefined;

  function withCompact(send: () => void) {
    return () => {
      if (sessionId && compactFocus(localMessage) !== null) {
        setContextDialog({
          id: sessionId,
          mode: 'compact',
          command: localMessage,
        });
        return;
      }
      void send();
    };
  }
  return (
    <>
      {contextDialog && sessionId === contextDialog.id && (
        <ContextDialog
          id={sessionId}
          mode={contextDialog.mode}
          branch={attemptBranch}
          initialFocus={compactFocus(contextDialog.command ?? '') ?? ''}
          close={() => setContextDialog(undefined)}
          complete={(next, message) => {
            setContextDialog(undefined);
            if (
              contextDialog.command &&
              localMessageRef.current === contextDialog.command
            )
              handleEditorChange('');
            setContextNotice(message);
            if (next && next !== sessionId) {
              cancelDebouncedSave();
              const save =
                localMessageRef.current && executorConfig
                  ? saveToScratch(localMessageRef.current, executorConfig)
                  : Promise.resolve();
              void save
                .then(() =>
                  queryClient.invalidateQueries({
                    queryKey: workspaceSessionKeys.byWorkspace(
                      workspaceId,
                      hostId
                    ),
                  })
                )
                .then(() => onSelectSession?.(next));
            }
          }}
        />
      )}
      <div className="flex w-chat max-w-full flex-col gap-1.5">
        {isCaptain &&
          (
            captainAttention?.decision ??
            attentionGroups(attentionRuns, new Set()).decision
          )
            .filter((card) => card.plan_revision)
            .map((card) => {
              const targetWs = card.plan_workspace
                ? allWorkspaces.find((w) => w.id === card.plan_workspace)
                : undefined;
              return (
                <PlanReview
                  key={card.id + card.plan_revision}
                  issue={card.id}
                  label={card.simple_id}
                  title={card.title}
                  workspaceId={card.plan_workspace}
                  workspaceName={targetWs?.name || targetWs?.branch || null}
                  revision={card.plan_revision}
                  variant="captain_card"
                  vi={isVi}
                  onOpenWorkbench={openPlanInWorkbench}
                />
              );
            })}
        {!isCaptain && linkedIssueId && isWrongPlanWorkspace && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-rose-200">
                {isVi
                  ? '⚠️ Workspace này không sở hữu bản Plan hiện tại'
                  : '⚠️ This workspace does not own the bound plan'}
              </span>
              {boundPlanWorkspaceId && (
                <span className="rounded border border-border bg-secondary px-2 py-0.5 font-ibm-plex-mono text-xs text-normal">
                  {boundPlanWorkspaceName || boundPlanWorkspaceId.slice(0, 8)}
                </span>
              )}
            </div>
            <p className="text-xs text-low leading-relaxed">
              {isVi
                ? `Bản Plan của ${linkedIssue?.simple_id ?? 'thẻ'} gắn với workspace ${boundPlanWorkspaceName || boundPlanWorkspaceId?.slice(0, 8)}. Duyệt Plan sẽ chỉ mở quyền ghi tại workspace đó.`
                : `The plan for ${linkedIssue?.simple_id ?? 'this issue'} is bound to ${boundPlanWorkspaceName || boundPlanWorkspaceId?.slice(0, 8)}. Approval only unlocks writes there.`}
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              {boundPlanWorkspaceId && (
                <button
                  type="button"
                  onClick={() =>
                    appNavigation.goToWorkspace(boundPlanWorkspaceId)
                  }
                  className="rounded-md bg-brand px-2.5 py-1 text-xs font-semibold text-on-brand hover:bg-brand-hover transition-colors"
                >
                  {isVi ? 'Mở workspace thực thi →' : 'Open plan workspace →'}
                </button>
              )}
              {(linkedPlanWorkflow?.status === 'awaiting_approval' ||
                linkedPlanWorkflow?.status === 'captain_review') && (
                <PlanReview
                  key={
                    linkedIssueId + (linkedPlanWorkflow.revision ?? 'legacy')
                  }
                  issue={linkedIssueId}
                  label={linkedIssue?.simple_id ?? 'Plan'}
                  title={linkedIssue?.title}
                  workspaceId={boundPlanWorkspaceId ?? undefined}
                  workspaceName={boundPlanWorkspaceName}
                  revision={linkedPlanWorkflow.revision}
                  variant="compact_button"
                  vi={isVi}
                  onOpenWorkbench={openPlanInWorkbench}
                />
              )}
            </div>
          </div>
        )}
        {(isCaptainReviewHere || isAwaitingApprovalHere) && crewPlan}
        {!crewPlan && !isCaptain && linkedIssueId && isCaptainReviewHere && (
          <div className="rounded-xl border border-indigo-500/35 bg-indigo-500/10 p-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <div className="font-semibold text-indigo-200">
                {isVi
                  ? `🟣 Captain đang rà soát Plan (Vòng ${linkedPlanWorkflow?.captain_rounds ?? 0}/2)`
                  : `🟣 Captain reviewing plan (Round ${linkedPlanWorkflow?.captain_rounds ?? 0}/2)`}
              </div>
              <p className="text-xs text-low">
                {isVi
                  ? 'Nhắn Crew bên dưới nếu cần chỉnh kế hoạch.'
                  : 'Message Crew below to request changes.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => openReview(linkedIssueId)}
              className="shrink-0 rounded-md border border-indigo-400/40 bg-indigo-500/15 px-2.5 py-1 text-xs font-medium text-indigo-100 hover:bg-indigo-500/25 transition-colors"
            >
              {isVi ? 'Xem kế hoạch' : 'View plan'}
            </button>
          </div>
        )}
        {!crewPlan && !isCaptain && linkedIssueId && isAwaitingApprovalHere && (
          <PlanReview
            key={linkedIssueId + (linkedPlanWorkflow?.revision ?? 'legacy')}
            issue={linkedIssueId}
            label={linkedIssue?.simple_id ?? 'Plan'}
            title={linkedIssue?.title}
            workspaceId={boundPlanWorkspaceId ?? workspaceId}
            workspaceName={
              boundPlanWorkspaceName ??
              currentWorkspace?.name ??
              currentWorkspace?.branch ??
              null
            }
            revision={linkedPlanWorkflow?.revision}
            onWorkspaceReview={
              props.workspacePlanView && !inRadio
                ? () => openReview(linkedIssueId)
                : undefined
            }
            variant="crew_banner"
            vi={isVi}
            onOpenWorkbench={openPlanInWorkbench}
          />
        )}
        {!isCaptain && linkedIssueId && isPlanningReadOnlyHere && (
          <div className="rounded-xl border border-sky-500/35 bg-sky-500/10 p-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <div className="font-semibold text-sky-200">
                {isVi
                  ? 'Plan-First · Chế độ lập kế hoạch của CLI'
                  : 'Plan-First · Native CLI plan mode'}
              </div>
              <p className="text-xs text-low">
                {isVi
                  ? 'CLI và MCP có thể ghi file tùy cấu hình agent. HiveDeck sẽ lưu plan.md để bạn duyệt.'
                  : 'CLI and MCP tools may write files depending on agent settings. HiveDeck saves plan.md for review.'}
              </p>
            </div>
            {(directPlan || effectiveStatus === 'idle') && (
              <button
                type="button"
                onClick={() => openReview(linkedIssueId)}
                className="shrink-0 rounded-md border border-border bg-secondary px-2.5 py-1 text-xs font-medium text-normal hover:text-high transition-colors"
              >
                {directPlan
                  ? isVi
                    ? 'Xem kế hoạch'
                    : 'View plan'
                  : isVi
                    ? 'Tắt Plan-First…'
                    : 'Manage Plan-First…'}
              </button>
            )}
          </div>
        )}
        {reviewIssue && reviewIssue === linkedIssueId && (
          <PlanReview
            key={reviewIssue}
            issue={reviewIssue}
            label={linkedIssue?.simple_id ?? 'Plan'}
            title={linkedIssue?.title}
            workspaceId={boundPlanWorkspaceId ?? workspaceId}
            workspaceName={
              boundPlanWorkspaceName ??
              currentWorkspace?.name ??
              currentWorkspace?.branch ??
              null
            }
            revision={linkedPlanWorkflow?.revision}
            variant="modal_only"
            vi={isVi}
            openInitially
            onOpenWorkbench={openPlanInWorkbench}
            onClose={() => setReviewIssue(undefined)}
          />
        )}
        {contextNotice && (
          <div
            role="status"
            className="rounded-xl border border-border bg-panel px-3 py-2 text-xs text-normal"
          >
            {contextNotice}
          </div>
        )}
        {isCaptain && sessionId && !isNewSessionMode && (
          <CaptainDecisions key={sessionId} id={sessionId} />
        )}
        {workspaceId && (
          <ComputerConsent
            workspace={workspaceId}
            role={isCaptain ? 'captain' : 'crew'}
            executions={processes
              .filter((p) => p.status === ExecutionProcessStatus.running)
              .map((p) => p.id)}
          />
        )}
        <SessionChatBox<BaseCodingAgent>
          isCaptain={isCaptain}
          chatSettingsSummary={chatSettingsSummary}
          composerLocked={isBaseLocked || isPlanComposerLocked}
          composerLockBanner={baseGuardBanner ?? planHoldLockBanner}
          topBanner={combinedTopBanner}
          queueTray={
            queueTrayItems.length > 0
              ? {
                  items: queueTrayItems,
                  steerMode,
                  steeringItemId,
                  onSteerItem: (itemId) => {
                    void handleSteerQueuedItem(itemId);
                  },
                  onEditItem: (itemId) => {
                    void handleEditQueuedItem(itemId);
                  },
                  onRemoveItem: (itemId) => {
                    void handleRemoveQueuedItem(itemId);
                  },
                  onClearAll: () => {
                    void handleCancelQueue();
                  },
                }
              : undefined
          }
          status={effectiveStatus}
          activity={crewWaiting ? null : agentActivity}
          animateRunningOutline={!crewWaiting && animateRunningOutline}
          disableContentInsert={!!headedLive}
          workspaceChanges={workspaceChanges}
          browserIssues={
            workspaceId && sessionId && !headedLive ? (
              <BrowserIssues workspace={workspaceId} />
            ) : undefined
          }
          onViewCode={disableViewCode ? undefined : handleViewCode}
          viewFilesLabel={isDirectWorkspace ? '📁 Tệp thư mục' : undefined}
          onOpenWorkspace={
            showOpenWorkspaceButton && workspaceId
              ? handleOpenWorkspace
              : undefined
          }
          onScrollToPreviousMessage={onScrollToPreviousMessage}
          userMessageTurns={userMessageTurns}
          onScrollToUserMessage={onScrollToUserMessage}
          getActiveTurnPatchKey={getActiveTurnPatchKey}
          renderEditor={renderEditor}
          repoIds={repoIds}
          tokenUsageInfo={tokenUsageInfo}
          supportsContextUsage={supportsContextUsage}
          onContextAction={
            sessionId && !isNewSessionMode
              ? (mode) => setContextDialog({ id: sessionId, mode })
              : undefined
          }
          fallbackModel={fallbackModel}
          workspaceMcpControl={
            (!isCaptain || handoff) && workspaceId ? (
              <div className="flex items-center gap-1.5">
                {handoff && !pendingApproval && !isAttemptRunning && (
                  <button
                    type="button"
                    className="quick-chip"
                    title={handoff.text}
                    disabled={localMessage.includes(handoff.marker)}
                    onClick={() => handleInsertMarkdown(handoff.text)}
                  >
                    Chèn nhiệm vụ
                  </button>
                )}
                {!isCaptain && (
                  <>
                    <UniversalPlanToggle
                      workspaceId={workspaceId}
                      executor={effectiveExecutor}
                      executorConfig={executorConfig}
                      onOverrideChange={setExecutorOverrides}
                      variantOptions={variantOptions}
                      onVariantChange={setSelectedVariant}
                      issuePlanFirstActive={isIssuePlanFirstActive}
                      issuePlanStatus={linkedPlanWorkflow?.status ?? null}
                      onIssuePlanFirstChange={
                        linkedIssueId ? handleIssuePlanFirstChange : undefined
                      }
                      disabled={isAttemptRunning}
                    />
                    <WorkspaceMcpSelector
                      workspaceId={workspaceId}
                      isRunning={isAttemptRunning}
                    />
                  </>
                )}{' '}
              </div>
            ) : undefined
          }
          isCompacting={isCompacting}
          contextPercent={contextPercent}
          sendShortcut={config?.send_message_shortcut ?? 'ModifierEnter'}
          formatExecutorLabel={toPrettyCase}
          formatSessionDate={(createdAt) =>
            formatDateShortWithTime(
              createdAt instanceof Date ? createdAt.toISOString() : createdAt
            )
          }
          renderAgentIcon={(executor, className) => (
            <AgentIcon
              agent={executor as BaseCodingAgent | null | undefined}
              className={className}
            />
          )}
          editor={{
            value: editorValue,
            onChange: handleEditorChange,
          }}
          actions={{
            // Headed-live: Send types into the live tmux session (idle only); files
            // are not uploadable for live input, so onPasteFiles is a no-op.
            onSend: withCompact(headedLive ? handleSendLive : handleSend),
            onQueue: withCompact(handleQueueMessage),
            onCancelQueue: handleCancelQueue,
            onStop: stopExecution,
            onPasteFiles: headedLive ? () => {} : uploadFiles,
          }}
          session={{
            sessions,
            selectedSessionId: sessionId,
            onSelectSession: onSelectSession ?? (() => {}),
            isNewSessionMode: needsExecutorSelection,
            onNewSession: onStartNewSession,
            onRenameSession: handleRenameSession,
          }}
          toolbarActions={{
            items: toolbarActionItems,
          }}
          onPrCommentClick={
            headedLive
              ? undefined
              : actionCtx.hasOpenPR
                ? handleInsertPrComments
                : undefined
          }
          stats={{
            filesChanged,
            linesAdded,
            linesRemoved,
            hasConflicts,
            conflictedFilesCount,
            onResolveConflicts: handleResolveConflicts,
          }}
          error={liveSendError ?? sendError}
          agent={effectiveExecutor}
          todos={todos}
          inProgressTodo={inProgressTodo}
          onOpenTodosWorkbench={
            workspaceId && todos.length > 0
              ? handleOpenTodosWorkbench
              : undefined
          }
          executor={
            needsExecutorSelection
              ? {
                  selected: effectiveExecutor,
                  options: executorOptions,
                  onChange: handleExecutorChange,
                }
              : undefined
          }
          radioRole={inRadio ?? undefined}
          renderApproval={inRadio ? renderRadioApproval : undefined}
          pendingApprovalTray={
            pendingApproval &&
            !pendingApproval.isQuestion &&
            !(
              !isCaptain &&
              pendingApproval.isPlanApproval &&
              linkedPlanWorkflow?.enabled &&
              linkedPlanWorkflow.status !== 'approved'
            )
              ? {
                  approvalId: pendingApproval.approvalId,
                  kind: pendingApproval.gitAction
                    ? 'git'
                    : pendingApproval.isPlanApproval
                      ? 'plan'
                      : 'tool',
                  toolTitle: pendingApproval.toolTitle,
                  toolSubject: pendingApproval.toolSubject,
                  gitAction: pendingApproval.gitAction,
                  isSubmitting: isApproving || isDenying,
                  isTimedOut: isApprovalTimedOut,
                  error: denyError?.message ?? null,
                  externalFeedbackDraft: pendingApproval.isPlanApproval
                    ? externalApprovalDraft
                    : null,
                  onApprove: handleApproveFromTray,
                  onApproveSession:
                    !pendingApproval.gitAction &&
                    !pendingApproval.isPlanApproval
                      ? handleApproveSession
                      : undefined,
                  onDeny: (reason) => {
                    void handleDenyApproval(reason);
                  },
                  onJumpToTimeline: pendingApproval.entryPatchKey
                    ? () =>
                        onScrollToUserMessage(pendingApproval.entryPatchKey!)
                    : undefined,
                  onOpenWorkbench:
                    pendingApproval.isPlanApproval && workspaceId
                      ? () =>
                          openInWorkbench(workspaceId, {
                            type: 'plan',
                            id: canonicalPlanTabId(workspaceId),
                            title: 'plan.md',
                            path: 'plan.md',
                            sessionId,
                            inlineContent: pendingApproval.planContent ?? '',
                            planApprovalId: pendingApproval.approvalId,
                            planStatus: 'pending_approval',
                          })
                      : undefined,
                  onViewGitDiff:
                    pendingApproval.gitAction?.workspaceId &&
                    pendingApproval.gitAction?.issueId
                      ? () => {
                          const ga = pendingApproval.gitAction!;
                          if (!ga.issueId || !ga.workspaceId) return;
                          const branch = ga.branch ?? ga.destination;
                          setGitDiffTarget({
                            issueId: ga.issueId,
                            issueKey: ga.issueKey ?? 'ISSUE',
                            issueTitle: `${branch} → ${ga.destination}`,
                            workspaceId: ga.workspaceId,
                            workspaceName: branch,
                          });
                        }
                      : undefined,
                }
              : activePersistentGitConfirmation
                ? {
                    approvalId: activePersistentGitConfirmation.confirmation.id,
                    kind: 'git',
                    toolTitle: activePersistentGitConfirmation.toolTitle,
                    queueBadge:
                      persistentGitQueueCount > 1
                        ? `1/${persistentGitQueueCount}`
                        : undefined,
                    gitAction: activePersistentGitConfirmation.gitAction,
                    isSubmitting:
                      isConfirmingPersistentGit || isDenyingPersistentGit,
                    isTimedOut: false,
                    error: persistentGitError,
                    onApprove: () => {
                      void handleConfirmPersistentGit();
                    },
                    onDeny: (reason) => {
                      void handleDenyPersistentGit(reason);
                    },
                    onViewGitDiff:
                      activePersistentGitConfirmation.gitAction.workspaceId &&
                      activePersistentGitConfirmation.gitAction.issueId
                        ? () => {
                            const ga =
                              activePersistentGitConfirmation.gitAction;
                            if (!ga.issueId || !ga.workspaceId) return;
                            const branch = ga.branch ?? ga.destination;
                            setGitDiffTarget({
                              issueId: ga.issueId,
                              issueKey: ga.issueKey ?? 'ISSUE',
                              issueTitle: `${branch} → ${ga.destination}`,
                              workspaceId: ga.workspaceId,
                              workspaceName: branch,
                            });
                          }
                        : undefined,
                  }
                : undefined
          }
          askQuestionBanner={
            pendingApproval?.isQuestion &&
            pendingApproval.questions &&
            pendingApproval.questions.length > 0
              ? {
                  questions: pendingApproval.questions,
                  onSubmitAnswers: handleAnswerQuestion,
                  isSubmitting: isAnswering,
                  isTimedOut: isApprovalTimedOut,
                  error: answerError?.message ?? null,
                }
              : undefined
          }
          editMode={{
            isActive: isInEditMode,
            onSubmitEdit: handleSubmitEdit,
            onCancel: handleCancelEdit,
            isSubmitting: editRetryMutation.isPending,
          }}
          reviewComments={
            // Not supported in headed-live mode (would feed hasContent / banner and
            // could be re-sent or left staged); gated off there.
            headedLive
              ? undefined
              : hasReviewComments && reviewContext
                ? {
                    count: reviewContext.comments.length,
                    previewMarkdown: reviewMarkdown,
                    onClear: reviewContext.clearComments,
                  }
                : undefined
          }
          localAttachments={localAttachments}
          dropzone={{ getRootProps, getInputProps, isDragActive }}
          modelSelector={modelSelectorNode}
          suggestionControl={
            <ChatSuggestionQuickToggle
              disabled={
                isBaseLocked ||
                isPlanComposerLocked ||
                Boolean(currentWorkspace?.isArchived)
              }
            />
          }
        />
      </div>
      <KanbanDiffDialog
        target={gitDiffTarget}
        onOpenChange={(open) => {
          if (!open) setGitDiffTarget(null);
        }}
        onOpenWorkspace={(issueId, wsId) => {
          setGitDiffTarget(null);
          const projectId = pendingApproval?.gitAction?.projectId;
          if (projectId) {
            appNavigation.goToProjectIssue(projectId, issueId);
          } else {
            appNavigation.goToWorkspace(wsId);
          }
        }}
      />
    </>
  );
}

// Keep the native tray and its denial draft mounted when switching tabs.
// The portal belongs to this session only. No second approvals subscription.
function RadioApproval({ children }: { children: SlotNode }) {
  const slot = useContext(RadioApprovalSlot);
  const local = useRef<HTMLDivElement>(null);
  const [host] = useState(() => document.createElement('div'));
  useLayoutEffect(() => {
    const parent = slot ?? local.current;
    parent?.appendChild(host);
    return () => host.remove();
  }, [slot, host]);
  return (
    <>
      <div ref={local} hidden={!!slot} />
      {createPortal(children, host)}
    </>
  );
}
function renderRadioApproval(tray: SlotNode) {
  return <RadioApproval key="radio-approval">{tray}</RadioApproval>;
}
