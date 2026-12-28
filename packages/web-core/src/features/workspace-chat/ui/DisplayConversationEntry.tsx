import { useQuery } from '@tanstack/react-query';
import { kanbanApi } from '@/shared/lib/api';
import { WorkspacesContext } from '@/shared/hooks/useWorkspacesContext';
import {
  Bot as RadioBot,
  Crown as RadioCrown,
  FileText as RadioFile,
  ChevronDown as RadioChevron,
  Activity as RadioPulse,
  Terminal as RadioTerminal,
} from 'lucide-react';
import { RadioPlanWorkspace, CrewTranscript } from './crewTranscript';
import { stripOwnerReceipt } from '../model/ownerReceipt';
import {
  useContext,
  useEffect,
  useMemo,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  ActionType,
  BaseAgentCapability,
  NormalizedEntry,
  PermissionPolicy,
  ToolStatus,
  ToolResult,
  TodoItem,
  type RepoWithTargetBranch,
} from 'shared/types';
import type { WorkspaceWithSession } from '@/shared/types/attempt';
import { parseDiffStats } from '@/shared/lib/diffStatsParser';
import {
  usePersistedExpanded,
  type PersistKey,
} from '@/shared/stores/useUiPreferencesStore';
import { getActualTheme } from '@/shared/lib/theme';
import { getFileIcon } from '@/shared/lib/fileTypeIcon';
import { useUserSystem } from '@/shared/hooks/useUserSystem';
import { useTheme } from '@/shared/hooks/useTheme';
import WYSIWYGEditor from '@/shared/components/WYSIWYGEditor';
import { ViewImageEntry, ImageDeliveryEntry } from './ChatImageActivity';
import {
  imageActivity,
  imageDelivery,
  unavailableImage,
} from '@/shared/lib/imageActivity';
import { splitChatImageAttachments } from './chatImageDraft';
import { useMessageEditContext } from '../model/contexts/MessageEditContext';
import { useEntriesOptional } from '../model/contexts/EntriesContext';
import { extractTodoSnapshots } from '../model/hooks/useTodos';
import type { UseResetProcessResult } from '../model/hooks/useResetProcess';
import { useChangesViewActions } from '@/shared/hooks/useChangesView';
import { useLogsPanelActions } from '@/shared/hooks/useLogsPanel';
import {
  parseInlineCodeFileCandidate,
  resolveInlineCodeFileTarget,
  useWorkspaceFileIndex,
} from '@/shared/hooks/useWorkspaceFileIndex';
import {
  canonicalPlanTabId,
  openInWorkbench,
  useWorkbenchInspectorStore,
} from '@/shared/stores/useWorkbenchInspectorStore';
import {
  extractPlanModeBlock,
  stripPlanModeBlock,
} from '@/shared/lib/universalPlanPrompt';
import { ExecutionProcessesContext } from '@/shared/hooks/useExecutionProcessesContext';
import { executorConfigFromAction } from '@/shared/lib/executor';
import {
  isCanonicalPrimaryPlanKey,
  useUniversalPlanStore,
} from '@/shared/stores/useUniversalPlanStore';
import {
  getPlanWorkflowMeta,
  parsePlanTransitionMessage,
  type PlanTransitionInfo,
} from '@/shared/lib/planWorkflow';
import { hasSteerMetadata } from '../model/deriveConversationSemanticTimeline';
import { cn } from '@/shared/lib/utils';
import {
  ScriptFixerDialog,
  type ScriptType,
} from '@/shared/dialogs/scripts/ScriptFixerDialog';
import { ChatToolSummary } from '@vibe/ui/components/ChatToolSummary';
import { ChatTodoList } from '@vibe/ui/components/ChatTodoList';
import {
  ChatFileEntry,
  type ChatFileEntryDiffInput,
} from '@vibe/ui/components/ChatFileEntry';
import { ChatApprovalCard } from '@vibe/ui/components/ChatApprovalCard';
import { ChatUserMessage } from '@vibe/ui/components/ChatUserMessage';
import { TranscriptAnswer } from './TranscriptAnswer';
import { ChatSystemMessage } from '@vibe/ui/components/ChatSystemMessage';
import { ChatThinkingMessage } from '@vibe/ui/components/ChatThinkingMessage';
import { ChatErrorMessage } from '@vibe/ui/components/ChatErrorMessage';
import {
  describeAgentError,
  isAgentErrorText,
} from '../model/describeAgentError';
import {
  autoTickBody,
  isAutoTickMessage,
  isGitConfirmationMessage,
  isScheduledWakeupMessage,
  isStartupTick,
  parseGitConfirmationSummary,
  parseScheduledWakeupSummary,
} from '../model/autoTick';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { ChatScriptEntry } from '@vibe/ui/components/ChatScriptEntry';
import { ChatSubagentEntry } from '@vibe/ui/components/ChatSubagentEntry';
import { ChatAggregatedToolEntries } from '@vibe/ui/components/ChatAggregatedToolEntries';
import { ChatAggregatedDiffEntries } from '@vibe/ui/components/ChatAggregatedDiffEntries';
import { ChatCollapsedThinking } from '@vibe/ui/components/ChatCollapsedThinking';
import { ChatMarkdown } from '@vibe/ui/components/ChatMarkdown';
import {
  DiffViewBody,
  useDiffData,
} from '@vibe/ui/components/PierreConversationDiff';
import { inIframe, openFileInVSCode } from '@/integrations/vscode/bridge';
import { useDiffViewMode } from '@/shared/stores/useDiffViewStore';
import { splitBrowserContext } from './browserContext';
import { BrowserContextMessageCard } from './BrowserContextChips';
import {
  PIPELINE_END,
  PIPELINE_START,
  extractPipelineBlock,
  stripPipelineBlock,
  summarizePipelineBlock,
} from '@/shared/lib/pipeline/cardPipeline';
import type {
  AggregatedPatchGroup,
  AggregatedDiffGroup,
  AggregatedThinkingGroup,
} from '@/shared/hooks/useConversationHistory/types';
import {
  ArrowsLeftRightIcon,
  CaretDownIcon,
  CheckCircleIcon,
  CompassIcon,
  FlowArrowIcon,
  FileTextIcon,
  ListMagnifyingGlassIcon,
  GlobeIcon,
  PaperPlaneTiltIcon,
  PencilSimpleIcon,
  StopIcon,
  TerminalWindowIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react';
import {
  classifySinglePlanMilestone,
  extractPlanMilestones,
} from '@/shared/lib/planMilestones';
import {
  extractBackgroundTaskGroups,
  parseBackgroundTaskToolUse,
  type ParsedBackgroundTaskAction,
} from '@/shared/lib/backgroundTasks';
import { parseFocusToolUse } from '@/shared/lib/focusStatus';

type Props = {
  expansionKey: string;
  executionProcessId: string;
  workspaceWithSession: WorkspaceWithSession;
  resetAction: UseResetProcessResult;
  repos: RepoWithTargetBranch[];
  entry: NormalizedEntry | null;
  aggregatedGroup: AggregatedPatchGroup | null;
  aggregatedDiffGroup: AggregatedDiffGroup | null;
  aggregatedThinkingGroup: AggregatedThinkingGroup | null;
};

type FileEditAction = Extract<ActionType, { action: 'file_edit' }>;

/**
 * Generate tool summary text from action type
 */
function getToolSummary(
  entryType: Extract<NormalizedEntry['entry_type'], { type: 'tool_use' }>,
  t: TFunction<'common'>
): string {
  const { action_type, tool_name } = entryType;

  switch (action_type.action) {
    case 'file_read':
      return t('conversation.toolSummary.read', { path: action_type.path });
    case 'search':
      return t('conversation.toolSummary.searched', {
        query: action_type.query,
      });
    case 'web_fetch':
      return t('conversation.toolSummary.fetched', { url: action_type.url });
    case 'command_run':
      return action_type.command || t('conversation.toolSummary.ranCommand');
    case 'task_create':
      return t('conversation.toolSummary.createdTask', {
        description: action_type.description,
      });
    case 'todo_management':
      return t('conversation.toolSummary.todoOperation', {
        operation: action_type.operation,
      });
    case 'tool': {
      const normalizedTool = (action_type.tool_name || tool_name || '')
        .split('__')
        .pop()
        ?.toLowerCase();
      const args =
        action_type.arguments &&
        typeof action_type.arguments === 'object' &&
        !Array.isArray(action_type.arguments)
          ? (action_type.arguments as Record<string, unknown>)
          : null;
      if (normalizedTool === 'schedule_wakeup') {
        const wakeAt =
          typeof args?.wake_at === 'string' ? args.wake_at.trim() : null;
        const delaySec =
          typeof args?.delay_seconds === 'number' ? args.delay_seconds : null;
        const reason =
          typeof args?.reason === 'string' ? args.reason.trim() : null;
        const when = wakeAt
          ? wakeAt
          : delaySec != null
            ? `+${Math.round(delaySec)}s`
            : '';
        return [
          '⏱ schedule_wakeup',
          when ? `· ${when}` : '',
          reason ? `— ${reason}` : '',
        ]
          .filter(Boolean)
          .join(' ');
      }
      if (normalizedTool === 'cancel_wakeup') {
        return '⏱ cancel_wakeup';
      }
      if (normalizedTool === 'list_wakeups') {
        return '⏱ list_wakeups';
      }
      return tool_name || t('conversation.tool');
    }
    case 'other':
      return action_type.description || tool_name || t('conversation.tool');
    default:
      return tool_name || t('conversation.tool');
  }
}

/**
 * Extract the actual tool output from action_type.result
 * The output location depends on the action type:
 * - command_run: result.output
 * - tool: result.value (JSON stringified if object)
 * - others: fall back to entry.content
 */
function getToolOutput(
  entryType: Extract<NormalizedEntry['entry_type'], { type: 'tool_use' }>,
  entryContent: string
): string {
  const { action_type } = entryType;

  switch (action_type.action) {
    case 'command_run':
      return action_type.result?.output ?? entryContent;
    case 'tool':
      if (action_type.result?.value != null) {
        return typeof action_type.result.value === 'string'
          ? action_type.result.value
          : JSON.stringify(action_type.result.value, null, 2);
      }
      return entryContent;
    default:
      return entryContent;
  }
}

/**
 * Extract the command from action_type for command_run actions
 */
function getToolCommand(
  entryType: Extract<NormalizedEntry['entry_type'], { type: 'tool_use' }>
): string | undefined {
  const { action_type } = entryType;

  if (action_type.action === 'command_run') {
    return action_type.command;
  }
  return undefined;
}

/**
 * Render tool_use entry types with appropriate components
 */
function renderToolUseEntry(
  entryType: Extract<NormalizedEntry['entry_type'], { type: 'tool_use' }>,
  entry: NormalizedEntry,
  props: Props,
  t: TFunction<'common'>
): React.ReactNode {
  const { expansionKey, executionProcessId, workspaceWithSession, repos } =
    props;
  const sessionId = workspaceWithSession?.session?.id;
  const { action_type, status } = entryType;

  const activity = imageActivity(entryType);
  if (activity && workspaceWithSession) {
    return (
      <>
        {activity.kind === 'screenshot' && (
          <ToolSummaryEntry
            summary={getToolSummary(entryType, t)}
            command={getToolCommand(entryType)}
            expansionKey={expansionKey}
            status={status}
            content={getToolOutput(entryType, entry.content)}
            toolName={entryType.tool_name}
            actionType={action_type.action}
            workspaceId={workspaceWithSession.id}
            sessionId={sessionId}
          />
        )}
        {activity.paths.map((path) => (
          <ViewImageEntry
            executionProcessId={executionProcessId}
            key={[
              workspaceWithSession.id,
              sessionId,
              executionProcessId,
              path,
            ].join(':')}
            path={path}
            kind={activity.kind}
            toolName={entryType.tool_name}
            status={status}
            workspaceId={workspaceWithSession.id}
            sessionId={sessionId}
          />
        ))}
      </>
    );
  }
  // File edit - use ChatFileEntry
  if (action_type.action === 'file_edit') {
    const fileEditAction = action_type as FileEditAction;
    return (
      <>
        {fileEditAction.changes.map((change, idx) => (
          <FileEditEntry
            key={idx}
            path={fileEditAction.path}
            change={change}
            expansionKey={`edit:${expansionKey}:${idx}`}
            status={status}
            workspaceId={workspaceWithSession?.id}
            sessionId={sessionId}
          />
        ))}
      </>
    );
  }

  // Plan presentation - use ChatApprovalCard
  if (action_type.action === 'plan_presentation') {
    // Codex can emit an initial empty plan placeholder before content arrives.
    // Suppress empty cards to avoid duplicate-looking plan boxes.
    if (!action_type.plan.trim()) {
      return null;
    }
    return (
      <PlanEntry
        executionProcessId={executionProcessId}
        plan={action_type.plan}
        toolName={entryType.tool_name}
        expansionKey={expansionKey}
        workspaceId={workspaceWithSession?.id}
        sessionId={sessionId}
        status={status}
      />
    );
  }

  // Todo management - use ChatTodoList
  if (action_type.action === 'todo_management') {
    return (
      <TodoManagementEntry
        todos={action_type.todos}
        expansionKey={expansionKey}
        workspaceId={workspaceWithSession?.id}
        sessionId={sessionId}
      />
    );
  }

  // Task/Subagent - use ChatSubagentEntry
  if (action_type.action === 'task_create') {
    return (
      <SubagentEntry
        description={action_type.description}
        subagentType={action_type.subagent_type}
        result={action_type.result}
        steps={action_type.steps}
        expansionKey={expansionKey}
        status={status}
        workspaceId={workspaceWithSession?.id}
        sessionId={sessionId}
      />
    );
  }

  // Script entries (Setup Script, Cleanup Script, Archive Script, Tool Install Script)
  const scriptToolNames = [
    'Setup Script',
    'Cleanup Script',
    'Archive Script',
    'Tool Install Script',
  ];
  if (
    action_type.action === 'command_run' &&
    scriptToolNames.includes(entryType.tool_name)
  ) {
    const exitCode =
      action_type.result?.exit_status?.type === 'exit_code'
        ? action_type.result.exit_status.code
        : null;

    return (
      <ScriptEntryWithFix
        title={entryType.tool_name}
        command={action_type.command}
        processId={executionProcessId ?? ''}
        exitCode={exitCode}
        status={status}
        workspaceId={workspaceWithSession?.id}
        sessionId={sessionId}
        repos={repos}
      />
    );
  }

  // Generic tool pending approval - use plan-style card
  if (status.status === 'pending_approval') {
    // Question approvals are rendered via askQuestionBanner in SessionChatBoxContainer.
    // Avoid showing a duplicate inline approval card in the conversation timeline.
    if (action_type.action === 'ask_user_question') {
      return null;
    }
    return (
      <GenericToolApprovalEntry
        toolName={entryType.tool_name}
        content={entry.content}
        expansionKey={expansionKey}
        workspaceId={workspaceWithSession?.id}
        sessionId={sessionId}
        status={status}
      />
    );
  }

  // Simple EnterPlanMode / plan_enter without long report -> compact pill (never raw Tasks pane)
  if (
    action_type.action === 'other' &&
    /^Enter plan mode/i.test(action_type.description)
  ) {
    return (
      <SimpleEnterPlanPill
        description={action_type.description}
        expansionKey={expansionKey}
        workspaceId={workspaceWithSession?.id}
        sessionId={sessionId}
      />
    );
  }

  // Explicit phase focus breadcrumb (update_focus, Copilot report_intent, set_status, etc.)
  const focusInfo = parseFocusToolUse(entryType, entry.content);
  if (focusInfo) {
    if (!focusInfo.focus) {
      return null;
    }
    return <FocusEntryPill focus={focusInfo.focus} status={status} />;
  }

  // Background task / process management (manage_task, BashOutput, KillShell, write_stdin, etc.)
  const bgTask = parseBackgroundTaskToolUse(entryType, entry.content);
  if (bgTask) {
    return (
      <BackgroundTaskEntry
        parsed={bgTask}
        expansionKey={expansionKey}
        workspaceId={workspaceWithSession?.id}
        sessionId={sessionId}
      />
    );
  }

  // Other tool uses - use ChatToolSummary
  return (
    <ToolSummaryEntry
      summary={getToolSummary(entryType, t)}
      expansionKey={expansionKey}
      status={status}
      content={getToolOutput(entryType, entry.content)}
      toolName={entryType.tool_name}
      command={getToolCommand(entryType)}
      actionType={action_type.action}
      workspaceId={workspaceWithSession?.id}
      sessionId={sessionId}
      filePath={
        action_type.action === 'file_read' ? action_type.path : undefined
      }
    />
  );
}

function DisplayConversationEntry(props: Props) {
  const crew = useContext(CrewTranscript);
  const { t } = useTranslation('common');
  const { capabilities } = useUserSystem();
  const {
    entry,
    aggregatedGroup,
    aggregatedDiffGroup,
    aggregatedThinkingGroup,
    expansionKey,
    executionProcessId,
    workspaceWithSession,
    resetAction,
  } = props;
  const sessionId = workspaceWithSession?.session?.id;
  const executorCanFork = !!(
    workspaceWithSession?.session?.executor &&
    capabilities?.[workspaceWithSession.session.executor]?.includes(
      BaseAgentCapability.SESSION_FORK
    )
  );

  // Handle aggregated groups (consecutive file_read or search entries)
  if (aggregatedGroup) {
    return (
      <AggregatedGroupEntry
        group={aggregatedGroup}
        workspaceId={workspaceWithSession?.id}
        sessionId={sessionId}
      />
    );
  }

  // Handle aggregated diff groups (consecutive file_edit entries for same file)
  if (aggregatedDiffGroup) {
    return (
      <AggregatedDiffGroupEntry
        group={aggregatedDiffGroup}
        workspaceId={workspaceWithSession?.id}
        sessionId={sessionId}
      />
    );
  }

  // Handle aggregated thinking groups (thinking entries in previous turns)
  if (aggregatedThinkingGroup) {
    return (
      <AggregatedThinkingGroupEntry
        group={aggregatedThinkingGroup}
        workspaceId={workspaceWithSession?.id}
        sessionId={sessionId}
      />
    );
  }

  // If no entry, return null (shouldn't happen in normal usage)
  if (!entry) {
    return null;
  }

  const entryType = entry.entry_type;

  switch (entryType.type) {
    case 'tool_use':
      return renderToolUseEntry(entryType, entry, props, t);

    case 'user_message': {
      const isSteeredMidTurn = hasSteerMetadata(entry);
      const executor = workspaceWithSession?.session?.executor?.toUpperCase();
      const links =
        executor && !['CODEX', 'CLAUDE_CODE'].includes(executor)
          ? splitChatImageAttachments(entry.content).images.length
          : 0;
      return (
        <>
          <UserMessageEntry
            content={entry.content}
            timestamp={entry.timestamp}
            expansionKey={expansionKey}
            workspaceId={workspaceWithSession?.id}
            sessionId={sessionId}
            executionProcessId={executionProcessId}
            executorCanFork={executorCanFork}
            resetAction={resetAction}
            isSteeredMidTurn={isSteeredMidTurn}
          />
          {links > 0 && (
            <div className="text-right text-xs text-low">
              {t('conversation.viewImage.links', { amount: links })}
            </div>
          )}
        </>
      );
    }

    case 'assistant_message': {
      // Claude Code reports provider failures as plain answer text.
      if (isAgentErrorText(entry.content)) {
        return (
          <ErrorMessageEntry
            content={entry.content}
            expansionKey={expansionKey}
          />
        );
      }
      const Icon = crew === 'Captain' ? RadioCrown : RadioBot;
      const stamp = crew ? Date.parse(entry.timestamp ?? '') : NaN;
      return (
        <AssistantMessageEntry
          content={entry.content}
          workspaceId={workspaceWithSession?.id}
          sessionId={sessionId}
          author={
            crew && (
              <div className="hd-author">
                <Icon size={15} />
                {crew}
                {Number.isFinite(stamp) && (
                  <time
                    dateTime={entry.timestamp ?? undefined}
                    title={new Date(stamp).toLocaleString('vi-VN')}
                  >
                    {radioClock.format(stamp)}
                  </time>
                )}
              </div>
            )
          }
        />
      );
    }
    case 'system_message': {
      const delivery = imageDelivery(entry);
      if (delivery || unavailableImage(entry))
        return <ImageDeliveryEntry delivery={delivery} />;
      if (entry.content.startsWith('Unrecognized JSON message:'))
        return (
          <details className="text-xs text-low">
            <summary className="cursor-pointer">
              {t('conversation.viewImage.diagnostic')}
            </summary>
            <code>
              {entry.content.match(
                /^Unrecognized JSON message: ([a-z0-9_.:/-]{1,80})$/i
              )?.[1] ?? 'unknown'}
            </code>
          </details>
        );
      if (crew)
        return (
          <details className="lf-log">
            <summary>
              <RadioTerminal size={13} />
              Nhật ký hệ thống
              <RadioChevron size={13} />
            </summary>
            <SystemMessageEntry
              content={entry.content}
              expansionKey={expansionKey}
            />
          </details>
        );
      return (
        <SystemMessageEntry
          content={entry.content}
          expansionKey={expansionKey}
        />
      );
    }
    case 'thinking':
      // Some models (via 9router) emit empty thinking blocks; skip them.
      if (!entry.content.trim()) return null;
      return (
        <ChatThinkingMessage
          content={entry.content}
          workspaceId={workspaceWithSession?.id}
          renderMarkdown={({ content, workspaceId, className }) => (
            <AppChatMarkdown
              content={content}
              workspaceId={workspaceId}
              sessionId={sessionId}
              className={className}
              maxWidth={undefined}
            />
          )}
        />
      );

    case 'error_message':
      if (crew && entry.content.trim() === 'Approval timed out for tool Plan')
        return (
          <details className="lf-log">
            <summary>Nhật ký công cụ · Lượt duyệt Plan đã hết hạn</summary>
            <ErrorMessageEntry
              content={entry.content}
              expansionKey={expansionKey}
            />
          </details>
        );
      return (
        <ErrorMessageEntry
          content={entry.content}
          expansionKey={expansionKey}
        />
      );

    case 'next_action':
      // The new design doesn't need the next action bar
      return null;

    case 'token_usage_info':
      // Displayed in the chat header as the context-usage gauge
      return null;

    case 'user_feedback':
      return (
        <UserFeedbackEntry
          content={entry.content}
          deniedTool={entryType.denied_tool}
          workspaceId={workspaceWithSession?.id}
          sessionId={sessionId}
        />
      );

    case 'user_answered_questions':
      return (
        <UserAnsweredQuestionsEntry
          answers={entryType.answers}
          expansionKey={expansionKey}
        />
      );

    case 'loading':
      return <LoadingEntry />;

    // Non-visible markers (filtered from visibleEntries before render;
    // handled here only to satisfy the exhaustive check).
    case 'turn_complete':
    case 'heartbeat':
      return null;

    default: {
      // Exhaustive check - TypeScript will error if a case is missing
      const _exhaustiveCheck: never = entryType;
      return _exhaustiveCheck;
    }
  }
}

/**
 * File edit entry with expandable diff
 */
function FileEntryDiffBody({
  diffContent,
}: {
  diffContent: ChatFileEntryDiffInput;
}) {
  const { theme } = useTheme();
  const actualTheme = getActualTheme(theme);
  const diffMode = useDiffViewMode();
  const diffData = useDiffData(diffContent);

  if (!diffData.isValid) {
    return null;
  }

  return (
    <DiffViewBody
      fileDiffMetadata={diffData.fileDiffMetadata}
      unifiedDiff={diffData.unifiedDiff}
      isValid={diffData.isValid}
      hideLineNumbers={diffData.hideLineNumbers}
      theme={actualTheme}
      diffMode={diffMode}
    />
  );
}

function AppChatMarkdown({
  content,
  copyValue,
  workspaceId,
  sessionId,
  className,
  maxWidth,
}: {
  content: string;
  copyValue?: string;
  workspaceId: string | undefined;
  sessionId: string | undefined;
  className: string | undefined;
  maxWidth: string | undefined;
}) {
  const { viewFileInChanges, findMatchingDiffPath, hasDiffPath } =
    useChangesViewActions();
  const workspaceFileLookup = useWorkspaceFileIndex(workspaceId);

  const resolveCodeTarget = useCallback(
    (text: string): string | null =>
      resolveInlineCodeFileTarget(text, {
        findMatchingDiffPath,
        lookup: workspaceFileLookup,
      }),
    [findMatchingDiffPath, workspaceFileLookup]
  );

  const handleCodeClick = useCallback(
    (encodedPath: string) => {
      if (!workspaceId) {
        viewFileInChanges(encodedPath);
        return;
      }
      const parsed = parseInlineCodeFileCandidate(encodedPath);
      const targetPath = parsed?.path ?? encodedPath;
      openInWorkbench(workspaceId, {
        type: 'file',
        path: targetPath,
        sessionId,
        lineStart: parsed?.lineStart,
        lineEnd: parsed?.lineEnd,
        hasDiff: hasDiffPath(targetPath),
      });
    },
    [hasDiffPath, sessionId, viewFileInChanges, workspaceId]
  );

  return (
    <ChatMarkdown
      content={content}
      workspaceId={workspaceId}
      className={className}
      maxWidth={maxWidth}
      renderContent={({ content, className, workspaceId }) => (
        <WYSIWYGEditor
          value={content}
          copyValue={copyValue}
          disabled
          className={className}
          workspaceId={workspaceId}
          sessionId={sessionId}
          findMatchingDiffPath={resolveCodeTarget}
          onCodeClick={handleCodeClick}
        />
      )}
    />
  );
}

function FileEditEntry({
  path,
  change,
  expansionKey,
  status,
  workspaceId,
  sessionId,
}: {
  path: string;
  change: FileEditAction['changes'][number];
  expansionKey: string;
  status: ToolStatus;
  workspaceId: string | undefined;
  sessionId: string | undefined;
}) {
  // Auto-expand when pending approval
  const pendingApproval = status.status === 'pending_approval';
  const [expanded, toggle] = usePersistedExpanded(
    expansionKey as PersistKey,
    pendingApproval
  );
  const { theme } = useTheme();
  const actualTheme = getActualTheme(theme);
  const { viewFileInChanges, hasDiffPath } = useChangesViewActions();
  const FileIcon = useMemo(
    () => getFileIcon(path, actualTheme),
    [path, actualTheme]
  );
  const isVSCode = inIframe();

  // Calculate diff stats for edit changes
  const { additions, deletions } = useMemo(() => {
    if (change.action === 'edit' && change.unified_diff) {
      return parseDiffStats(change.unified_diff);
    }
    return { additions: undefined, deletions: undefined };
  }, [change]);

  // For write actions, count as all additions
  const writeAdditions =
    change.action === 'write' ? change.content.split('\n').length : undefined;

  // Build diff content for rendering when expanded
  const diffContent: ChatFileEntryDiffInput | undefined = useMemo(() => {
    if (change.action === 'edit' && change.unified_diff) {
      return {
        type: 'unified',
        path,
        unifiedDiff: change.unified_diff,
        hasLineNumbers: change.has_line_numbers ?? true,
      };
    }
    // For write actions, use content-based diff (empty old, new content)
    if (change.action === 'write' && change.content) {
      return {
        type: 'content',
        oldContent: '',
        newContent: change.content,
        newPath: path,
      };
    }
    return undefined;
  }, [change, path]);
  const diffPreviewData = useDiffData(
    diffContent ?? { type: 'unified', path, unifiedDiff: '' }
  );
  const hasDiffContent = Boolean(diffContent && diffPreviewData.isValid);

  // Open file in Right Workbench (Diff first when modified, Code otherwise)
  const handleOpenInChanges = useCallback(() => {
    if (workspaceId) {
      openInWorkbench(workspaceId, {
        type: 'file',
        path,
        sessionId,
        hasDiff: hasDiffPath(path),
      });
      return;
    }
    if (!hasDiffPath(path)) return;
    viewFileInChanges(path);
  }, [workspaceId, path, sessionId, hasDiffPath, viewFileInChanges]);
  const handleOpenInVSCode = useCallback((filename: string) => {
    openFileInVSCode(filename, { openAsDiff: false });
  }, []);

  return (
    <ChatFileEntry
      filename={path}
      additions={additions ?? writeAdditions}
      deletions={deletions}
      expanded={expanded}
      onToggle={toggle}
      status={status}
      fileIcon={FileIcon}
      isVSCode={isVSCode}
      onOpenInVSCode={handleOpenInVSCode}
      diffContent={hasDiffContent ? diffContent : undefined}
      renderDiffBody={
        hasDiffContent
          ? (entryDiffContent) => (
              <FileEntryDiffBody diffContent={entryDiffContent} />
            )
          : undefined
      }
      onOpenInChanges={handleOpenInChanges}
    />
  );
}

function FocusEntryPill({
  focus,
  status,
}: {
  focus: string;
  status: ToolStatus;
}) {
  const isRunning = status.status === 'created';
  return (
    <div className="my-0.5 inline-flex max-w-full items-center gap-1.5 rounded-md border border-white/[0.06] bg-secondary/25 px-2 py-0.5 text-xs text-low">
      <span
        aria-hidden="true"
        className="flex size-3 shrink-0 items-center justify-center rounded-full border border-brand/70"
      >
        <span
          className={cn(
            'size-1 rounded-full bg-brand',
            isRunning && 'motion-safe:animate-pulse'
          )}
        />
      </span>
      <span className="truncate font-medium text-normal/85">{focus}</span>
    </div>
  );
}

function SimpleEnterPlanPill({
  description,
  expansionKey,
  workspaceId,
  sessionId,
}: {
  description: string;
  expansionKey: string;
  workspaceId: string | undefined;
  sessionId: string | undefined;
}) {
  const entriesCtx = useEntriesOptional();
  const milestones = useMemo(
    () => (entriesCtx ? extractPlanMilestones(entriesCtx.entries) : []),
    [entriesCtx]
  );
  const reason = description.replace(/^Enter plan mode:\s*/i, '').trim();
  const isBare = !reason || /^enter plan mode$/i.test(description.trim());
  const label = isBare
    ? 'Chuyển sang chế độ lập kế hoạch'
    : `Chuyển sang chế độ Lên kế hoạch · ${reason}`;

  const canOpen = Boolean(workspaceId && milestones.length > 0);
  const handleClick = () => {
    if (!workspaceId || milestones.length === 0) return;
    openInWorkbench(workspaceId, {
      type: 'plan',
      id: canonicalPlanTabId(workspaceId),
      title: 'plan.md',
      path: 'plan.md',
      sessionId,
      inlineContent: label,
      planMilestones: milestones,
      activeMilestoneKey: milestones.length > 1 ? expansionKey : undefined,
      planStatus: 'handed_off',
    });
  };

  return (
    <button
      type="button"
      disabled={!canOpen}
      onClick={handleClick}
      className={cn(
        'my-1 inline-flex max-w-full items-center gap-2 rounded-md border border-border bg-secondary/30 px-2.5 py-1 text-xs text-low transition-colors text-left',
        canOpen && 'hover:border-amber-500/40 hover:text-high cursor-pointer',
        !canOpen && 'cursor-default'
      )}
    >
      <CompassIcon className="size-3.5 shrink-0 text-amber-300" />
      <span className="truncate">{label}</span>
    </button>
  );
}

/**
 * Plan & Orchestrator-Executor Handoff entry with expandable content + unified Workbench view
 */
function PlanEntry({
  executionProcessId,
  plan,
  toolName,
  expansionKey,
  workspaceId,
  sessionId,
  status,
}: {
  executionProcessId: string;
  plan: string;
  toolName: string;
  expansionKey: string;
  workspaceId: string | undefined;
  sessionId: string | undefined;
  status: ToolStatus;
}) {
  const { t } = useTranslation('common');
  const [expanded, toggle] = usePersistedExpanded(
    `plan:${expansionKey}`,
    false
  );
  const crew = useContext(CrewTranscript);
  const radioPlan = useContext(RadioPlanWorkspace);
  const [previewOpen, setPreviewOpen] = useState(false);
  const planKey = `artifact:${workspaceId ?? ''}:plan.md`;
  const approvedPlanKeys = useUniversalPlanStore((s) =>
    workspaceId ? s.approvedPlanKeysByWorkspace[workspaceId] : undefined
  );
  const isApprovedLocally = useMemo(() => {
    if (!workspaceId) return false;
    const keys = approvedPlanKeys ?? [];
    if (keys.includes(planKey)) return true;
    return (
      isCanonicalPrimaryPlanKey(planKey) && keys.some(isCanonicalPrimaryPlanKey)
    );
  }, [approvedPlanKeys, planKey, workspaceId]);
  const entriesCtx = useEntriesOptional();
  const milestones = useMemo(
    () =>
      entriesCtx
        ? extractPlanMilestones(entriesCtx.entries, isApprovedLocally)
        : [],
    [entriesCtx, isApprovedLocally]
  );

  const currentMilestone = useMemo(
    () =>
      milestones.find((m) => m.key === expansionKey) ??
      classifySinglePlanMilestone({
        key: expansionKey,
        toolName,
        plan,
        status,
        isApprovedLocally,
      }),
    [expansionKey, isApprovedLocally, milestones, plan, status, toolName]
  );

  const pendingApproval = status.status === 'pending_approval';
  const isAutoHandedOff =
    currentMilestone.semanticKind === 'exit_handoff' ||
    currentMilestone.semanticKind === 'exit_resume';
  const isApproved =
    currentMilestone.semanticKind === 'exit_approval' &&
    (status.status === 'success' || (!pendingApproval && isApprovedLocally));
  const resolvedPlanStatus:
    | 'pending_approval'
    | 'approved'
    | 'handed_off'
    | undefined = pendingApproval
    ? 'pending_approval'
    : isAutoHandedOff
      ? 'handed_off'
      : isApproved
        ? 'approved'
        : undefined;

  const title = currentMilestone.title || t('conversation.plan');
  const sectionCount = useMemo(
    () => (plan.match(/^#{2,3}\s+/gm) ?? []).length,
    [plan]
  );

  const allMilestones = useMemo(
    () => (milestones.length > 0 ? milestones : [currentMilestone]),
    [currentMilestone, milestones]
  );
  const planTabId = workspaceId
    ? canonicalPlanTabId(workspaceId)
    : `plan:${expansionKey}`;

  const workspaces = useContext(WorkspacesContext)?.workspaces ?? [];
  const issue = workspaces.find(
    (w) => w.local_workspace_id === workspaceId
  )?.issue_id;
  const linked = useQuery({
    queryKey: ['issue', issue],
    queryFn: () => kanbanApi.getIssue(issue!),
    enabled: !!issue,
    staleTime: 5000,
  });
  const workflow = getPlanWorkflowMeta(linked.data?.extension_metadata);
  const versions = useQuery({
    queryKey: ['plan-versions', issue, workflow?.version],
    queryFn: () => kanbanApi.planVersions(issue!),
    enabled: !!issue && !!workflow?.enabled && workflow.version != null,
    staleTime: Infinity,
  });
  if (
    workspaceId &&
    issue &&
    (workflow?.enabled || !linked.data) &&
    !currentMilestone.semanticKind.startsWith('enter_')
  ) {
    const candidates = versions.data?.filter(
      (v) =>
        v.snapshot.execution === executionProcessId &&
        v.snapshot.workspace === workspaceId
    );
    const match = candidates?.length === 1 ? candidates[0] : undefined;
    const current = match && workflow?.version === match.version;
    return (
      <div className="my-2 rounded-lg border border-border bg-secondary p-3 text-xs">
        <div className="flex flex-wrap gap-2 items-center">
          <strong className="truncate">{title}</strong>
          <span className="text-low">
            {match ? 'Bản ' + match.version : 'Lịch sử chat'} ·{' '}
            {current
              ? ((
                  {
                    captain_review: 'Captain đang rà',
                    planning: 'Đang lập kế hoạch',
                    approved: 'Đã duyệt',
                    awaiting_approval: 'Chờ bạn duyệt',
                  } as Record<string, string>
                )[workflow?.status ?? ''] ?? 'Chỉ xem')
              : 'Chỉ xem'}
          </span>
          {match && (
            <button
              className="ml-auto text-brand"
              onClick={() =>
                openInWorkbench(workspaceId, {
                  type: 'plan',
                  issueId: issue,
                  planVersion: match.version,
                  sessionId,
                })
              }
            >
              Xem bản {match.version}
            </button>
          )}
          <button onClick={() => toggle()}>
            {expanded ? 'Thu gọn' : 'Xem nhanh'}
          </button>
        </div>
        {expanded && (
          <pre className="whitespace-pre-wrap break-words">{plan}</pre>
        )}
      </div>
    );
  }
  if (workspaceId) {
    const handleOpenInWorkbench = () =>
      openInWorkbench(workspaceId, {
        type: 'plan',
        id: planTabId,
        title: 'plan.md',
        path: 'plan.md',
        sessionId,
        inlineContent: plan,
        planApprovalId: pendingApproval ? status.approval_id : undefined,
        planStatus: resolvedPlanStatus,
        planMilestones: allMilestones,
        activeMilestoneKey: allMilestones.length > 1 ? expansionKey : undefined,
      });

    // Cadence checkpoint & Re-plan escalation cards (enter_plan_mode)
    if (
      currentMilestone.semanticKind === 'enter_cadence' ||
      currentMilestone.semanticKind === 'enter_replan'
    ) {
      const isCadence = currentMilestone.semanticKind === 'enter_cadence';
      return (
        <div
          className={cn(
            'my-2 rounded-md border px-3 py-2.5 text-xs',
            isCadence
              ? 'border-indigo-500/35 bg-indigo-500/10'
              : 'border-amber-500/40 bg-amber-500/10'
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 font-semibold text-high">
                {isCadence ? (
                  <ArrowsLeftRightIcon className="size-4 shrink-0 text-indigo-300" />
                ) : (
                  <WarningCircleIcon className="size-4 shrink-0 text-amber-300" />
                )}
                <span className="truncate">{currentMilestone.title}</span>
                <span
                  className={cn(
                    'shrink-0 rounded-full border px-2 py-0.5 font-ibm-plex-mono text-[10px] font-semibold',
                    isCadence
                      ? 'border-indigo-500/35 bg-indigo-500/20 text-indigo-200'
                      : 'border-amber-500/35 bg-amber-500/20 text-amber-200'
                  )}
                >
                  {currentMilestone.directionLabel}
                </span>
              </div>
              {!expanded && (
                <div className="mt-1 line-clamp-2 text-[11.5px] text-normal">
                  {currentMilestone.summary}
                </div>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleOpenInWorkbench}
                className={cn(
                  'rounded border px-2.5 py-1 text-[11px] font-medium transition-colors',
                  isCadence
                    ? 'border-indigo-500/40 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25'
                    : 'border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                )}
              >
                Xem trên Workbench →
              </button>
              <button
                type="button"
                onClick={() => toggle()}
                className="rounded border border-border bg-primary px-2 py-1 text-[11px] text-low hover:text-normal transition-colors"
              >
                {expanded ? 'Thu gọn' : 'Xem nhanh'}
              </button>
            </div>
          </div>
          {expanded && (
            <div className="mt-2 border-t border-border/70 pt-2">
              <AssistantMessageEntry
                content={plan}
                workspaceId={workspaceId}
                sessionId={sessionId}
              />
            </div>
          )}
        </div>
      );
    }

    // Compact confirmation pill when Orchestrator resumes execution after a checkpoint
    if (currentMilestone.semanticKind === 'exit_resume') {
      return (
        <div className="my-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <CheckCircleIcon
                className="size-4 shrink-0 text-emerald-400"
                weight="fill"
              />
              <span className="font-semibold text-high shrink-0">
                Orchestrator xác nhận đúng hướng
              </span>
              <span className="truncate text-normal">
                · {currentMilestone.summary}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleOpenInWorkbench}
                className="rounded border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25 transition-colors"
              >
                Workbench →
              </button>
              <button
                type="button"
                onClick={() => toggle()}
                className="rounded border border-border bg-primary px-2 py-0.5 text-[11px] text-low hover:text-normal transition-colors"
              >
                {expanded ? 'Thu gọn' : 'Xem nhanh'}
              </button>
            </div>
          </div>
          {expanded && (
            <div className="mt-2 border-t border-emerald-500/20 pt-2">
              <AssistantMessageEntry
                content={plan}
                workspaceId={workspaceId}
                sessionId={sessionId}
              />
            </div>
          )}
        </div>
      );
    }

    if (radioPlan && radioPlan === workspaceId) {
      return (
        <details
          className="lf-log hd-plan-summary"
          onToggle={(e) => setPreviewOpen(e.currentTarget.open)}
        >
          <summary>
            <RadioFile size={18} />
            <span>
              <strong>{title}</strong>
              <small>
                {sectionCount ? sectionCount + ' mục · ' : ''}
                {plan.split('\n').length} dòng · Bản trong chat
              </small>
            </span>
            <RadioChevron size={15} />
          </summary>
          {previewOpen && (
            <AssistantMessageEntry
              content={plan}
              workspaceId={workspaceId}
              sessionId={sessionId}
            />
          )}
          <button type="button" onClick={handleOpenInWorkbench}>
            Xem trên Workbench →
          </button>
        </details>
      );
    }
    const card = (
      <div
        className={cn(
          'my-2 rounded-md border bg-secondary/40 px-3 py-2.5 text-xs',
          isAutoHandedOff
            ? 'border-sky-500/40'
            : isApproved
              ? 'border-emerald-500/40'
              : 'border-amber-500/40'
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 font-semibold text-high">
              <span className="truncate">📋 {title}</span>
              <span
                className={cn(
                  'shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold',
                  isAutoHandedOff
                    ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                    : isApproved
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                      : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                )}
              >
                {isAutoHandedOff
                  ? 'Đã bàn giao thực thi'
                  : isApproved
                    ? 'Đã duyệt'
                    : pendingApproval
                      ? 'Chờ duyệt'
                      : 'Bản kế hoạch'}
              </span>
            </div>
            <div className="mt-1 font-ibm-plex-mono text-[11px] text-low">
              {sectionCount > 0 ? `${sectionCount} mục` : 'Bản kế hoạch'} ·{' '}
              {plan.split('\n').length} dòng
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleOpenInWorkbench}
              className="rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25 transition-colors"
            >
              Xem trên Workbench →
            </button>
            <button
              type="button"
              onClick={() => toggle()}
              className="rounded border border-border bg-primary px-2 py-1 text-[11px] text-low hover:text-normal transition-colors"
            >
              {expanded ? 'Thu gọn' : 'Xem nhanh'}
            </button>
          </div>
        </div>
        {expanded && (
          <div className="mt-2 border-t border-border pt-2">
            <AssistantMessageEntry
              content={plan}
              workspaceId={workspaceId}
              sessionId={sessionId}
            />
          </div>
        )}
      </div>
    );
    return crew && !pendingApproval ? (
      <details className="lf-log">
        <summary>
          Plan · {sectionCount ? sectionCount + ' mục · ' : ''}
          {plan.split('\n').length} dòng
        </summary>
        {card}
      </details>
    ) : (
      card
    );
  }

  return (
    <ChatApprovalCard
      title={title}
      content={plan}
      expanded={expanded}
      onToggle={toggle}
      workspaceId={workspaceId}
      status={status}
      renderMarkdown={({ content, workspaceId }) => (
        <AssistantMessageEntry
          content={content}
          workspaceId={workspaceId}
          sessionId={sessionId}
        />
      )}
    />
  );
}

/** Collapsed view of a pipeline block appended to a user prompt. */
function PipelineChip({
  block,
  workspaceId,
  sessionId,
}: {
  block: string;
  workspaceId: string | undefined;
  sessionId: string | undefined;
}) {
  const { t } = useTranslation('common');
  const { name, stageCount } = summarizePipelineBlock(block);
  const label = name
    ? t('cardPipeline.chatChip', { name, count: stageCount })
    : t('cardPipeline.chatChipUnnamed', { count: stageCount });
  return (
    <details className="group mt-2">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-sm border border-border bg-secondary/60 px-2 py-0.5 text-xs text-low hover:text-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
        <FlowArrowIcon className="size-icon-xs" />
        {label}
        <span className="text-low/80 group-open:hidden">
          · {t('cardPipeline.chatShow')}
        </span>
        <span className="hidden text-low/80 group-open:inline">
          · {t('cardPipeline.chatHide')}
        </span>
      </summary>
      <div className="mt-2 border-l border-border pl-3 text-low">
        <AppChatMarkdown
          content={stripPipelineMarkers(block)}
          workspaceId={workspaceId}
          sessionId={sessionId}
          className={undefined}
          maxWidth={undefined}
        />
      </div>
    </details>
  );
}

function stripPipelineMarkers(block: string): string {
  return block.replace(PIPELINE_START, '').replace(PIPELINE_END, '').trim();
}

/**
 * Generic tool approval entry - renders with plan-style card when pending approval
 */
function GenericToolApprovalEntry({
  toolName,
  content,
  expansionKey,
  workspaceId,
  sessionId,
  status,
}: {
  toolName: string;
  content: string;
  expansionKey: string;
  workspaceId: string | undefined;
  sessionId: string | undefined;
  status: ToolStatus;
}) {
  const [expanded, toggle] = usePersistedExpanded(
    `tool:${expansionKey}`,
    true // auto-expand for pending approval
  );

  return (
    <ChatApprovalCard
      title={toolName}
      content={content}
      expanded={expanded}
      onToggle={toggle}
      workspaceId={workspaceId}
      status={status}
      renderMarkdown={({ content, workspaceId }) => (
        <AppChatMarkdown
          content={content}
          workspaceId={workspaceId}
          sessionId={sessionId}
          className={undefined}
          maxWidth={undefined}
        />
      )}
    />
  );
}

/**
 * User message entry with expandable content
 */
function UserMessageEntry({
  content: rawContent,
  timestamp,
  expansionKey,
  workspaceId,
  sessionId,
  executionProcessId,
  executorCanFork,
  resetAction,
  isSteeredMidTurn = false,
}: {
  content: string;
  timestamp: string | null;
  expansionKey: string;
  workspaceId: string | undefined;
  sessionId: string | undefined;
  executionProcessId: string | undefined;
  executorCanFork: boolean;
  resetAction: UseResetProcessResult;
  isSteeredMidTurn?: boolean;
}) {
  const radioRole = useContext(CrewTranscript);
  const content = stripOwnerReceipt(rawContent);
  const [expanded, toggle] = usePersistedExpanded(`user:${expansionKey}`, true);
  const { startEdit, isEntryGreyed, isInEditMode } = useMessageEditContext();
  const { t } = useTranslation('common');
  const [tickExpanded, toggleTick] = usePersistedExpanded(
    `tick:${expansionKey}`,
    false
  );
  const { resetProcess, canResetProcess, isResetPending } = resetAction;
  const executionProcessesCtx = useContext(ExecutionProcessesContext);
  const isNativePlanProcess = useMemo(() => {
    if (!executionProcessId || !executionProcessesCtx?.executionProcessesAll) {
      return false;
    }
    const proc = executionProcessesCtx.executionProcessesAll.find(
      (p) => p.id === executionProcessId
    );
    const cfg = executorConfigFromAction(proc?.executor_action ?? null);
    return cfg?.permission_policy === PermissionPolicy.PLAN;
  }, [executionProcessId, executionProcessesCtx]);

  const planTransition = useMemo(
    () => parsePlanTransitionMessage(content),
    [content]
  );

  const isGreyed = isEntryGreyed(expansionKey);

  const handleEdit = () => {
    if (executionProcessId) {
      startEdit(expansionKey, executionProcessId, content);
    }
  };

  const handleReset = () => {
    if (executionProcessId) {
      resetProcess(executionProcessId);
    }
  };

  // Only show actions when we have a process ID and not already in edit mode
  const canShowActions =
    !!executionProcessId && !isInEditMode && !isResetPending;
  // Edit/retry/reset is not supported when the executor doesn't have the fork capability,
  // or for mid-turn steered messages injected into an active execution process.
  const canEdit = canShowActions && executorCanFork && !isSteeredMidTurn;
  // Only show reset if we have a process ID, not in edit mode, and not pending
  const canReset = canEdit && canResetProcess(executionProcessId);

  // Backend-scheduled session wake-ups: compact system divider, not an owner message.
  if (isScheduledWakeupMessage(content)) {
    const parsed = parseScheduledWakeupSummary(content);
    const time =
      parsed.targetTime ??
      (timestamp
        ? new Date(timestamp).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })
        : null);
    const label = time
      ? t('chatWakeup.labelAt', { time, reason: parsed.reason })
      : t('chatWakeup.labelWithReason', { reason: parsed.reason });
    const summaryLabel = parsed.hopLabel
      ? `⚡ ${label} (${parsed.hopLabel})`
      : `⚡ ${label}`;
    return (
      <ChatSystemMessage
        content={
          tickExpanded ? `${summaryLabel}\n\n${parsed.body}` : summaryLabel
        }
        expanded={tickExpanded}
        onToggle={toggleTick}
      />
    );
  }

  // Persistent git confirmation outcomes (ADR-055): compact system divider.
  if (isGitConfirmationMessage(content)) {
    const parsed = parseGitConfirmationSummary(content);
    return (
      <ChatSystemMessage
        content={
          tickExpanded
            ? `${parsed.headline}\n\n${parsed.body}`
            : parsed.headline
        }
        expanded={tickExpanded}
        onToggle={toggleTick}
      />
    );
  }

  // The captain's automatic ticks: one quiet line, not a message from you.
  if (isAutoTickMessage(content)) {
    const time = timestamp
      ? new Date(timestamp).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        })
      : null;
    if (radioRole) {
      return (
        <div className="hd-turn">
          <button
            type="button"
            aria-expanded={tickExpanded}
            onClick={() => toggleTick()}
          >
            <RadioPulse size={14} />
            {isStartupTick(content) ? 'Khởi động Captain' : 'Lượt tự động'}
            {time && <time>{time}</time>}
            <RadioChevron size={12} />
          </button>
          {tickExpanded && <div>{autoTickBody(content)}</div>}
        </div>
      );
    }
    const label = isStartupTick(content)
      ? time
        ? t('chatAutoTick.startupAt', { time })
        : t('chatAutoTick.startup')
      : time
        ? t('chatAutoTick.labelAt', { time })
        : t('chatAutoTick.label');
    return (
      <ChatSystemMessage
        content={tickExpanded ? `${label}\n\n${autoTickBody(content)}` : label}
        expanded={tickExpanded}
        onToggle={toggleTick}
      />
    );
  }

  if (planTransition) {
    return (
      <PlanTransitionCard
        transition={planTransition}
        timestamp={timestamp}
        expanded={tickExpanded}
        onToggle={toggleTick}
      />
    );
  }

  // A card's pipeline block and universal plan-mode block ride along in the
  // prompt for the agent; show them as compact chips so the user's own
  // request stays clean and readable.
  const hasPlanBlock = extractPlanModeBlock(content) !== null;
  const showPlanBadge = hasPlanBlock || isNativePlanProcess;
  const withoutPlan = hasPlanBlock ? stripPlanModeBlock(content) : content;
  const block = extractPipelineBlock(withoutPlan);
  const withoutPipeline = block ? stripPipelineBlock(withoutPlan) : withoutPlan;
  const { blocks: browserBlocks, body } = splitBrowserContext(withoutPipeline);

  return (
    <ChatUserMessage
      content={body}
      expanded={expanded}
      onToggle={toggle}
      workspaceId={workspaceId}
      onEdit={canEdit ? handleEdit : undefined}
      onReset={canReset ? handleReset : undefined}
      isGreyed={isGreyed}
      timestamp={timestamp}
      renderMarkdown={({ content, workspaceId }) => {
        return (
          <>
            {isSteeredMidTurn && (
              <div className="mb-1.5 inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-200">
                <span>
                  ⚡{' '}
                  {t('tasks:conversation.steeredMidTurnBadge', {
                    defaultValue: 'Đã lái giữa lượt',
                  })}
                </span>
              </div>
            )}
            {showPlanBadge && (
              <div className="mb-1.5 inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-200">
                <span>📋 Chế độ Lên Plan · Xuất plan.md</span>
              </div>
            )}
            {body.trim() && (
              <AppChatMarkdown
                content={content}
                copyValue={body}
                workspaceId={workspaceId}
                sessionId={sessionId}
                className={undefined}
                maxWidth={undefined}
              />
            )}
            {browserBlocks.length > 0 && (
              <BrowserContextMessageCard blocks={browserBlocks} />
            )}
            {block && (
              <PipelineChip
                block={block}
                workspaceId={workspaceId}
                sessionId={sessionId}
              />
            )}
          </>
        );
      }}
    />
  );
}

function PlanTransitionCard({
  transition,
  timestamp,
  expanded,
  onToggle,
}: {
  transition: PlanTransitionInfo;
  timestamp: string | null;
  expanded: boolean;
  onToggle: () => void;
}) {
  const toneClass =
    transition.kind === 'approved'
      ? 'border-emerald-500/40 bg-emerald-500/10'
      : transition.kind === 'captain_replan'
        ? 'border-indigo-500/40 bg-indigo-500/10'
        : 'border-amber-500/40 bg-amber-500/10';
  const titleClass =
    transition.kind === 'approved'
      ? 'text-emerald-300'
      : transition.kind === 'captain_replan'
        ? 'text-indigo-200'
        : 'text-amber-200';
  const title =
    transition.kind === 'approved'
      ? '✓ Đã phê duyệt Plan · Triển khai code'
      : transition.kind === 'captain_replan'
        ? '🛡️ Captain yêu cầu rà & sửa Plan'
        : '↻ Yêu cầu Crew chỉnh lại Plan';
  const timeLabel = timestamp
    ? new Date(timestamp).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;

  return (
    <div className="py-2">
      <div
        className={cn(
          'rounded-xl border px-3.5 py-2.5 text-xs space-y-1.5',
          toneClass
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className={cn('font-semibold', titleClass)}>{title}</span>
            {timeLabel && (
              <span className="text-[11px] text-low">{timeLabel}</span>
            )}
          </div>
          <button
            type="button"
            onClick={onToggle}
            className="text-[11px] text-low hover:text-high underline shrink-0"
          >
            {expanded ? 'Ẩn chi tiết ▴' : 'Xem prompt hệ thống ⌄'}
          </button>
        </div>
        {transition.note && (
          <p className="text-xs text-high leading-relaxed whitespace-pre-wrap break-words">
            {transition.note}
          </p>
        )}
        {expanded && (
          <div className="mt-1.5 space-y-1.5 rounded-lg border border-border/70 bg-primary/70 p-2.5 text-[11px] text-low font-ibm-plex-mono whitespace-pre-wrap break-words max-h-56 overflow-y-auto">
            <div>{transition.instruction}</div>
            {transition.priorPlan && (
              <div className="border-t border-border/60 pt-1.5 opacity-85">
                {transition.priorPlan}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * User feedback entry for denied tool calls
 */
function UserFeedbackEntry({
  content,
  deniedTool,
  workspaceId,
  sessionId,
}: {
  content: string;
  deniedTool: string;
  workspaceId: string | undefined;
  sessionId: string | undefined;
}) {
  const { t } = useTranslation('common');

  if (
    content.includes('executor approval request cancelled') &&
    (deniedTool === 'ExitPlanMode' || deniedTool === 'codex.plan')
  ) {
    return null;
  }

  return (
    <div className="py-2">
      <div className="bg-background px-4 py-2 text-sm border-y border-dashed">
        <div
          className="text-xs mb-1 opacity-70"
          style={{ color: 'hsl(var(--destructive))' }}
        >
          {t(
            content.includes('executor approval request cancelled')
              ? 'conversation.approvalCancelled'
              : 'conversation.deniedByUser',
            { toolName: deniedTool }
          )}
        </div>
        <WYSIWYGEditor
          value={content}
          disabled
          className="whitespace-pre-wrap break-words flex flex-col gap-1 font-light py-3"
          workspaceId={workspaceId}
          sessionId={sessionId}
        />
      </div>
    </div>
  );
}

/**
 * User answered questions entry with expandable Q&A list
 */
function UserAnsweredQuestionsEntry({
  answers,
  expansionKey,
}: {
  answers: Extract<
    NormalizedEntry['entry_type'],
    { type: 'user_answered_questions' }
  >['answers'];
  expansionKey: string;
}) {
  const { t } = useTranslation('common');
  const [expanded, toggle] = usePersistedExpanded(
    `entry:${expansionKey}`,
    false
  );

  return (
    <div className="py-2">
      <div className="bg-background px-4 py-2 text-sm border-y border-dashed">
        <button
          onClick={() => toggle()}
          className="flex items-center gap-1 text-xs opacity-70 w-full cursor-pointer"
        >
          <CaretDownIcon
            className={cn(
              'size-3 transition-transform',
              !expanded && '-rotate-90'
            )}
          />
          <span>
            {t('askQuestion.answeredCount', { count: answers.length })}
          </span>
        </button>
        {expanded &&
          answers.map((qa, i) => (
            <div key={i} className="mt-2">
              <div className="font-semibold text-sm">{qa.question}</div>
              <div className="text-sm font-light">{qa.answer.join(', ')}</div>
            </div>
          ))}
      </div>
    </div>
  );
}

/**
 * Loading placeholder entry
 */
function LoadingEntry() {
  // The list footer shows a single "working…" line instead.
  return null;
}

function BackgroundTaskEntry({
  parsed,
  expansionKey,
  workspaceId,
  sessionId,
}: {
  parsed: ParsedBackgroundTaskAction;
  expansionKey: string;
  workspaceId: string | undefined;
  sessionId: string | undefined;
}) {
  const [expanded, toggle] = usePersistedExpanded(
    `tool:bg-task:${expansionKey}`,
    false
  );
  const entriesCtx = useEntriesOptional();
  const group = useMemo(() => {
    if (!entriesCtx) return null;
    return (
      extractBackgroundTaskGroups(entriesCtx.entries).get(parsed.taskKey) ??
      null
    );
  }, [entriesCtx, parsed.taskKey]);

  const tabId = `bg-task:${sessionId ?? workspaceId ?? parsed.taskKey}:${parsed.taskKey}`;
  useEffect(() => {
    if (!workspaceId || !group) return;
    const tabs =
      useWorkbenchInspectorStore.getState().tabsByWorkspace[workspaceId];
    if (!tabs?.some((t) => t.id === tabId)) return;
    useWorkbenchInspectorStore
      .getState()
      .updateInspectorTab(workspaceId, tabId, {
        title: group.shortId
          ? `⚡ Tiến trình #${group.shortId}`
          : '⚡ Tiến trình nền',
        bgTask: group,
      });
  }, [group, tabId, workspaceId]);

  const effectiveGroup = group ?? {
    taskKey: parsed.taskKey,
    shortId: parsed.shortId,
    targetKind: parsed.targetKind,
    sourceTool: parsed.sourceTool,
    latestState: parsed.taskState,
    pollCount:
      parsed.operation === 'status' || parsed.operation === 'list' ? 1 : 0,
    logPath: parsed.logPath,
    latestSummary: parsed.summaryLine,
    events: [
      {
        key: expansionKey,
        index: 0,
        chipLabel:
          parsed.operation === 'kill'
            ? '① Dừng tiến trình'
            : parsed.operation === 'send_input'
              ? '① Gửi input'
              : `① Poll #1 (${parsed.taskState.toUpperCase()})`,
        operation: parsed.operation,
        taskState: parsed.taskState,
        sourceTool: parsed.sourceTool,
        input: parsed.input,
        summaryLine: parsed.summaryLine,
        cleanOutput: parsed.cleanOutput,
        logPath: parsed.logPath,
      },
    ],
  };

  const handleOpenWorkbench = workspaceId
    ? () => {
        openInWorkbench(workspaceId, {
          type: 'bg_task',
          payload: effectiveGroup,
          activeEventKey: expansionKey,
          sessionId,
        });
      }
    : undefined;

  if (parsed.operation === 'kill') {
    const label = parsed.shortId
      ? parsed.targetKind === 'subagent'
        ? `Đã dừng Subagent nền #${parsed.shortId}`
        : `Đã dừng tiến trình nền #${parsed.shortId}`
      : 'Đã dừng tiến trình nền';
    return (
      <div className="my-1.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <StopIcon
              className="size-3.5 shrink-0 text-amber-300"
              weight="fill"
            />
            <span className="font-semibold text-high truncate">{label}</span>
            <span className="font-ibm-plex-mono text-[10px] text-amber-200/80 shrink-0">
              {parsed.sourceTool}
            </span>
          </div>
          {handleOpenWorkbench && (
            <button
              type="button"
              onClick={handleOpenWorkbench}
              className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25 transition-colors shrink-0"
            >
              Vòng đời →
            </button>
          )}
        </div>
      </div>
    );
  }

  if (parsed.operation === 'send_input') {
    return (
      <div className="my-1.5 rounded-md border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <PaperPlaneTiltIcon className="size-3.5 shrink-0 text-sky-300" />
            <span className="text-high font-medium truncate">
              Gửi input tới <code>#{parsed.shortId || 'task'}</code>:{' '}
              <code className="rounded bg-primary/70 px-1 py-0.5 font-ibm-plex-mono text-[11px] text-sky-200">
                {JSON.stringify(parsed.input ?? '')}
              </code>
            </span>
          </div>
          {handleOpenWorkbench && (
            <button
              type="button"
              onClick={handleOpenWorkbench}
              className="rounded border border-sky-500/35 bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25 transition-colors shrink-0"
            >
              Xem log →
            </button>
          )}
        </div>
      </div>
    );
  }

  const isDone = parsed.taskState === 'done';
  const isKilled = parsed.taskState === 'killed';
  const isFailed = parsed.taskState === 'failed';
  const pollCount = effectiveGroup.pollCount;

  return (
    <div
      className={cn(
        'my-1.5 rounded-md border px-3 py-2 text-xs',
        isDone
          ? 'border-emerald-500/35 bg-emerald-500/10'
          : isFailed
            ? 'border-error/40 bg-error/10'
            : isKilled
              ? 'border-amber-500/35 bg-amber-500/10'
              : 'border-sky-500/35 bg-sky-500/10'
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <TerminalWindowIcon
            className={cn(
              'size-4 shrink-0',
              isDone
                ? 'text-emerald-400'
                : isFailed
                  ? 'text-error'
                  : isKilled
                    ? 'text-amber-300'
                    : 'text-sky-400'
            )}
          />
          <span className="font-semibold text-high truncate">
            {parsed.operation === 'list'
              ? 'Danh sách tiến trình nền'
              : parsed.shortId
                ? `${parsed.targetKind === 'subagent' ? 'Subagent nền' : 'Tiến trình nền'} #${parsed.shortId}`
                : 'Tiến trình chạy nền'}
          </span>
          <span
            className={cn(
              'shrink-0 rounded-full border px-2 py-0.5 font-ibm-plex-mono text-[10px] font-medium',
              isDone
                ? 'border-emerald-500/35 bg-emerald-500/20 text-emerald-300'
                : isFailed
                  ? 'border-error/40 bg-error/20 text-error'
                  : isKilled
                    ? 'border-amber-500/35 bg-amber-500/20 text-amber-200'
                    : 'border-sky-500/35 bg-sky-500/20 text-sky-200'
            )}
          >
            {isDone
              ? 'Hoàn tất'
              : isFailed
                ? 'Thất bại'
                : isKilled
                  ? 'Đã dừng'
                  : 'Đang chạy'}
            {pollCount > 1 ? ` · Kiểm tra ×${pollCount}` : ''}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {handleOpenWorkbench && (
            <button
              type="button"
              onClick={handleOpenWorkbench}
              className="rounded border border-border bg-primary px-2 py-0.5 text-[11px] font-medium text-normal hover:text-high transition-colors"
            >
              Console Log →
            </button>
          )}
          <button
            type="button"
            onClick={() => toggle()}
            className="rounded border border-border bg-primary px-2 py-0.5 text-[11px] text-low hover:text-normal transition-colors"
          >
            {expanded ? 'Thu gọn' : 'Xem nhanh'}
          </button>
        </div>
      </div>

      {!expanded && parsed.summaryLine && (
        <div className="mt-1 truncate font-ibm-plex-mono text-[11px] text-normal">
          {parsed.summaryLine}
        </div>
      )}

      {expanded && (
        <pre className="mt-2 max-h-64 overflow-auto rounded border border-border/70 bg-primary/70 p-2 font-ibm-plex-mono text-[11px] leading-relaxed text-normal whitespace-pre-wrap break-words">
          {parsed.cleanOutput || parsed.summaryLine || '(Chưa có log output)'}
        </pre>
      )}
    </div>
  );
}

/**
 * Assistant message entry with expandable content
 */
function AssistantMessageEntry({
  author,
  content,
  workspaceId,
  sessionId,
}: {
  author?: React.ReactNode;
  content: string;
  workspaceId: string | undefined;
  sessionId: string | undefined;
}) {
  return (
    <TranscriptAnswer
      author={author}
      content={content}
      renderMarkdown={(visible, fullText) => (
        <AppChatMarkdown
          content={visible}
          copyValue={fullText}
          workspaceId={workspaceId}
          sessionId={sessionId}
          className={undefined}
          maxWidth={undefined}
        />
      )}
    />
  );
}

/**
 * Tool summary entry with collapsible content for multi-line summaries
 */
function ToolSummaryEntry({
  summary,
  expansionKey,
  status,
  content,
  toolName,
  command,
  actionType,
  workspaceId,
  sessionId,
  filePath,
}: {
  summary: string;
  expansionKey: string;
  status: ToolStatus;
  content: string;
  toolName: string;
  command: string | undefined;
  actionType: string;
  workspaceId?: string;
  sessionId?: string;
  filePath?: string;
}) {
  const [expanded, toggle] = usePersistedExpanded(
    `tool:${expansionKey}`,
    false
  );
  const { viewToolContentInPanel } = useLogsPanelActions();
  const { hasDiffPath } = useChangesViewActions();
  const textRef = useRef<HTMLSpanElement>(null);
  const [isTruncated, setIsTruncated] = useState(false);

  useLayoutEffect(() => {
    const el = textRef.current;
    if (el && !expanded) {
      setIsTruncated(el.scrollWidth > el.clientWidth);
    }
  }, [summary, expanded]);

  // Any tool with output can open the logs panel; file_read can open directly in Right Workbench
  const hasOutput = content && content.trim().length > 0;
  const canOpenFile = Boolean(
    actionType === 'file_read' && filePath && workspaceId
  );

  const handleViewContent = useCallback(() => {
    if (actionType === 'file_read' && filePath && workspaceId) {
      openInWorkbench(workspaceId, {
        type: 'file',
        path: filePath,
        sessionId,
        hasDiff: hasDiffPath(filePath),
      });
      return;
    }
    viewToolContentInPanel(toolName, content, command);
  }, [
    actionType,
    filePath,
    workspaceId,
    sessionId,
    hasDiffPath,
    viewToolContentInPanel,
    toolName,
    content,
    command,
  ]);

  return (
    <ChatToolSummary
      ref={textRef}
      summary={summary}
      expanded={expanded}
      onToggle={toggle}
      status={status}
      onViewContent={canOpenFile || hasOutput ? handleViewContent : undefined}
      toolName={toolName}
      isTruncated={isTruncated}
      actionType={actionType}
    />
  );
}

/**
 * Todo management entry with expandable list of todos
 */
function TodoManagementEntry({
  todos,
  expansionKey,
  workspaceId,
  sessionId,
}: {
  todos: TodoItem[];
  expansionKey: string;
  workspaceId?: string;
  sessionId?: string;
}) {
  const [expanded, toggle] = usePersistedExpanded(
    `todo:${expansionKey}`,
    todos.length <= 8
  );
  const entriesCtx = useEntriesOptional();
  const snapshots = useMemo(
    () => (entriesCtx ? extractTodoSnapshots(entriesCtx.entries) : []),
    [entriesCtx]
  );

  useEffect(() => {
    if (!workspaceId) return;
    const tabId = `todos:${sessionId ?? workspaceId}`;
    const tabs =
      useWorkbenchInspectorStore.getState().tabsByWorkspace[workspaceId];
    if (!tabs?.some((t) => t.id === tabId)) return;
    const total = todos.length;
    const completed = todos.filter((t) => {
      const s = t.status.toLowerCase();
      return s === 'completed' || s === 'done';
    }).length;
    useWorkbenchInspectorStore
      .getState()
      .updateInspectorTab(workspaceId, tabId, {
        title:
          total > 0 ? `Tiến độ (${completed}/${total})` : 'Tiến độ các bước',
        todos: {
          expansionKey,
          todos,
          snapshots,
          sessionId,
        },
      });
  }, [expansionKey, sessionId, snapshots, todos, workspaceId]);

  const handleOpenWorkbench = workspaceId
    ? () => {
        openInWorkbench(workspaceId, {
          type: 'todos',
          payload: {
            expansionKey,
            todos,
            snapshots,
            sessionId,
          },
        });
      }
    : undefined;

  return (
    <ChatTodoList
      todos={todos}
      expanded={expanded}
      onToggle={toggle}
      updateCount={snapshots.length}
      onOpenWorkbench={handleOpenWorkbench}
    />
  );
}

/**
 * Subagent/Task entry with expandable output
 */
function SubagentEntry({
  description,
  subagentType,
  result,
  steps,
  expansionKey,
  status,
  workspaceId,
  sessionId,
}: {
  description: string;
  subagentType: string | null | undefined;
  result: ToolResult | null | undefined;
  steps?: Array<{
    id: string;
    kind: string;
    label: string;
    target: string | null;
    status: string | null;
  }> | null;
  expansionKey: string;
  status: ToolStatus;
  workspaceId: string | undefined;
  sessionId: string | undefined;
}) {
  // Only auto-expand if there's a result to show
  const hasResult = Boolean(result?.value);
  const [expanded, toggle] = usePersistedExpanded(
    `subagent:${expansionKey}`,
    false
  );

  const normalizedStatus: 'running' | 'success' | 'failed' | 'timed_out' =
    status.status === 'success'
      ? 'success'
      : status.status === 'timed_out'
        ? 'timed_out'
        : status.status === 'failed' || status.status === 'denied'
          ? 'failed'
          : 'running';

  const resultContent = useMemo(() => {
    if (!result?.value) return null;
    if (typeof result.value === 'string') return result.value;
    return JSON.stringify(result.value, null, 2);
  }, [result]);

  useEffect(() => {
    if (!workspaceId) return;
    const tabId = `subagent:${expansionKey}`;
    const tabs =
      useWorkbenchInspectorStore.getState().tabsByWorkspace[workspaceId];
    if (!tabs?.some((t) => t.id === tabId)) return;
    useWorkbenchInspectorStore
      .getState()
      .updateInspectorTab(workspaceId, tabId, {
        subagent: {
          expansionKey,
          description,
          subagentType,
          status: normalizedStatus,
          steps,
          resultContent,
          sessionId,
        },
      });
  }, [
    description,
    expansionKey,
    normalizedStatus,
    resultContent,
    sessionId,
    steps,
    subagentType,
    workspaceId,
  ]);

  const handleInspect = workspaceId
    ? () => {
        openInWorkbench(workspaceId, {
          type: 'subagent',
          payload: {
            expansionKey,
            description,
            subagentType,
            status: normalizedStatus,
            steps,
            resultContent,
            sessionId,
          },
        });
      }
    : undefined;

  return (
    <ChatSubagentEntry
      description={description}
      subagentType={subagentType}
      result={result}
      steps={steps}
      expanded={expanded}
      onToggle={hasResult || Boolean(description) ? toggle : undefined}
      onInspect={handleInspect}
      status={status}
      workspaceId={workspaceId}
      renderMarkdown={({ content, workspaceId }) => (
        <AppChatMarkdown
          content={content}
          workspaceId={workspaceId}
          sessionId={sessionId}
          className={undefined}
          maxWidth={undefined}
        />
      )}
    />
  );
}

/**
 * System message entry with expandable content
 */
function SystemMessageEntry({
  content,
  expansionKey,
}: {
  content: string;
  expansionKey: string;
}) {
  const [expanded, toggle] = usePersistedExpanded(
    `system:${expansionKey}`,
    false
  );

  return (
    <ChatSystemMessage
      content={content}
      expanded={expanded}
      onToggle={toggle}
    />
  );
}

/**
 * Script entry with fix button for failed scripts
 */
function ScriptEntryWithFix({
  title,
  command,
  processId,
  exitCode,
  status,
  workspaceId,
  sessionId,
  repos,
}: {
  title: string;
  command?: string;
  processId: string;
  exitCode: number | null;
  status: ToolStatus;
  workspaceId: string | undefined;
  sessionId: string | undefined;
  repos: RepoWithTargetBranch[];
}) {
  const { viewProcessInPanel } = useLogsPanelActions();

  const reposRef = useRef(repos);
  reposRef.current = repos;

  const handleFix = useCallback(() => {
    const currentRepos = reposRef.current;
    if (!workspaceId || currentRepos.length === 0) return;

    // Determine script type based on title
    const scriptType: ScriptType =
      title === 'Setup Script'
        ? 'setup'
        : title === 'Cleanup Script'
          ? 'cleanup'
          : title === 'Archive Script'
            ? 'archive'
            : 'dev_server';

    ScriptFixerDialog.show({
      scriptType,
      repos: currentRepos,
      workspaceId,
      sessionId,
      initialRepoId: currentRepos.length === 1 ? currentRepos[0].id : undefined,
    });
  }, [title, workspaceId, sessionId]);

  // Only show fix button if we have the necessary context
  const canFix = workspaceId && repos.length > 0;

  return (
    <ChatScriptEntry
      title={title}
      command={command}
      processId={processId}
      exitCode={exitCode}
      status={status}
      onViewProcess={viewProcessInPanel}
      onFix={canFix ? handleFix : undefined}
    />
  );
}

/**
 * Error message entry with expandable content
 */
function ErrorMessageEntry({
  content,
  expansionKey,
}: {
  content: string;
  expansionKey: string;
}) {
  const [expanded, toggle] = usePersistedExpanded(
    `error:${expansionKey}`,
    false
  );
  const { t } = useTranslation('common');
  const appNavigation = useAppNavigation();
  const described = useMemo(() => describeAgentError(content), [content]);

  // Unknown errors without a provider message stay a plain one-line row.
  if (described.kind === 'generic' && !described.message) {
    return (
      <ChatErrorMessage
        content={content}
        expanded={expanded}
        onToggle={toggle}
      />
    );
  }

  const title =
    described.kind === 'generic'
      ? (described.message ?? '')
      : t(`chatErrors.${described.kind}.title`, {
          model: described.model ?? '?',
        });
  const hint =
    described.kind === 'generic'
      ? undefined
      : described.kind === 'budgetReserved' &&
          described.retryAfter !== undefined
        ? t('chatErrors.budgetReserved.delay', {
            seconds: described.retryAfter,
          })
        : t(`chatErrors.${described.kind}.hint`);

  return (
    <ChatErrorMessage
      content={content}
      expanded={expanded}
      onToggle={toggle}
      title={title}
      hint={hint}
      detailsLabel={t('chatErrors.details')}
      actions={
        described.action === 'router' ? (
          <button
            type="button"
            onClick={() => appNavigation.goToRouter()}
            className="rounded-sm border border-border px-2 py-0.5 text-xs text-normal hover:bg-secondary"
          >
            {t('chatErrors.openRouter')}
          </button>
        ) : undefined
      }
    />
  );
}

/**
 * Aggregated group entry for consecutive file_read, search, or web_fetch entries
 */
function AggregatedGroupEntry({
  group,
  workspaceId,
  sessionId,
}: {
  group: AggregatedPatchGroup;
  workspaceId: string | undefined;
  sessionId: string | undefined;
}) {
  const { viewToolContentInPanel } = useLogsPanelActions();
  const { hasDiffPath } = useChangesViewActions();
  // Inherit the expansion key from the FIRST constituent entry (not the
  // `agg:` key) so the persisted open/close state carries over when an
  // individual entry aggregates into a group (and back). A changing key here
  // resets the state to the default and collapses rows that were expanded —
  // the height swing is what made the viewport jump on workspace open.
  const firstEntryKey = group.entries[0]?.patchKey;
  const [expanded, toggle] = usePersistedExpanded(
    (firstEntryKey
      ? `tool:${firstEntryKey}`
      : `tool:${group.patchKey}`) as PersistKey,
    false
  );
  const [isHovered, setIsHovered] = useState(false);

  // Extract summary and status from each entry in the group
  const aggregatedEntries = useMemo(() => {
    return group.entries.map((patchEntry) => {
      if (patchEntry.type !== 'NORMALIZED_ENTRY') {
        return {
          summary: '',
          status: undefined,
          expansionKey: patchEntry.patchKey,
          content: '',
          toolName: '',
        };
      }

      const entryType = patchEntry.content.entry_type;
      if (entryType.type !== 'tool_use') {
        return {
          summary: '',
          status: undefined,
          expansionKey: patchEntry.patchKey,
          content: '',
          toolName: '',
        };
      }

      const { action_type, status, tool_name } = entryType;
      let summary = '';
      let content = patchEntry.content.content;
      let command: string | undefined;
      let filePath: string | undefined;
      if (action_type.action === 'file_read') {
        summary = action_type.path;
        filePath = action_type.path;
      } else if (action_type.action === 'search') {
        summary = action_type.query;
      } else if (action_type.action === 'web_fetch') {
        summary = action_type.url;
      } else if (action_type.action === 'command_run') {
        summary = action_type.command;
        command = action_type.command;
        content = action_type.result?.output ?? '';
      }

      return {
        summary,
        status,
        expansionKey: patchEntry.patchKey,
        content,
        toolName: tool_name,
        command,
        filePath,
      };
    });
  }, [group.entries]);

  const handleViewContent = useCallback(
    (index: number) => {
      const entry = aggregatedEntries[index];
      if (!entry) return;
      if (entry.filePath && workspaceId) {
        openInWorkbench(workspaceId, {
          type: 'file',
          path: entry.filePath,
          sessionId,
          hasDiff: hasDiffPath(entry.filePath),
        });
        return;
      }
      if (entry.content) {
        viewToolContentInPanel(entry.toolName, entry.content, entry.command);
      }
    },
    [
      aggregatedEntries,
      hasDiffPath,
      sessionId,
      viewToolContentInPanel,
      workspaceId,
    ]
  );

  const handleToggle = useCallback(() => {
    toggle();
  }, [toggle]);

  const handleHoverChange = useCallback((hovered: boolean) => {
    setIsHovered(hovered);
  }, []);

  // Get the label, icon, and unit based on aggregation type
  const getDisplayProps = () => {
    switch (group.aggregationType) {
      case 'file_read':
        return { label: 'Read', icon: FileTextIcon, unit: 'file' };
      case 'search':
        return { label: 'Search', icon: ListMagnifyingGlassIcon, unit: 'file' };
      case 'web_fetch':
        return { label: 'Fetched', icon: GlobeIcon, unit: 'URL' };
      case 'command_run_read':
        return { label: 'Read', icon: FileTextIcon, unit: 'command' };
      case 'command_run_search':
        return {
          label: 'Search',
          icon: ListMagnifyingGlassIcon,
          unit: 'command',
        };
      case 'command_run_edit':
        return { label: 'Edit', icon: PencilSimpleIcon, unit: 'command' };
      case 'command_run_fetch':
        return { label: 'Fetch', icon: GlobeIcon, unit: 'command' };
    }
  };
  const { label, icon, unit } = getDisplayProps();

  return (
    <ChatAggregatedToolEntries
      entries={aggregatedEntries}
      expanded={expanded}
      isHovered={isHovered}
      onToggle={handleToggle}
      onHoverChange={handleHoverChange}
      onViewContent={handleViewContent}
      label={label}
      icon={icon}
      unit={unit}
    />
  );
}

/**
 * Aggregated thinking group entry for thinking entries in previous turns
 */
function AggregatedThinkingGroupEntry({
  group,
  workspaceId,
  sessionId,
}: {
  group: AggregatedThinkingGroup;
  workspaceId: string | undefined;
  sessionId: string | undefined;
}) {
  const firstEntryKey = group.entries[0]?.patchKey;
  const [expanded, toggle] = usePersistedExpanded(
    (firstEntryKey
      ? `entry:${firstEntryKey}`
      : `entry:${group.patchKey}`) as PersistKey,
    false
  );
  const [isHovered, setIsHovered] = useState(false);

  // Extract thinking entries from the group
  const thinkingEntries = useMemo(() => {
    return group.entries
      .filter((entry) => entry.type === 'NORMALIZED_ENTRY')
      .map((entry) => ({
        content: entry.type === 'NORMALIZED_ENTRY' ? entry.content.content : '',
        expansionKey: entry.patchKey,
      }));
  }, [group.entries]);

  const handleToggle = useCallback(() => {
    toggle();
  }, [toggle]);

  const handleHoverChange = useCallback((hovered: boolean) => {
    setIsHovered(hovered);
  }, []);

  return (
    <ChatCollapsedThinking
      entries={thinkingEntries}
      expanded={expanded}
      isHovered={isHovered}
      onToggle={handleToggle}
      onHoverChange={handleHoverChange}
      workspaceId={workspaceId}
      renderMarkdown={({ content, workspaceId, className }) => (
        <AppChatMarkdown
          content={content}
          workspaceId={workspaceId}
          sessionId={sessionId}
          className={className}
          maxWidth={undefined}
        />
      )}
    />
  );
}

function AggregatedDiffGroupEntry({
  group,
  workspaceId,
  sessionId,
}: {
  group: AggregatedDiffGroup;
  workspaceId: string | undefined;
  sessionId: string | undefined;
}) {
  const { theme } = useTheme();
  const actualTheme = getActualTheme(theme);
  const { viewFileInChanges, hasDiffPath } = useChangesViewActions();
  // Inherit the expansion key from the first constituent entry so the open/
  // close state survives aggregation (same rationale as AggregatedGroupEntry).
  const firstEntryKey = group.entries[0]?.patchKey;
  const [expanded, toggle] = usePersistedExpanded(
    (firstEntryKey
      ? `diff:${firstEntryKey}`
      : `diff:${group.patchKey}`) as PersistKey,
    false
  );
  const [isHovered, setIsHovered] = useState(false);
  const FileIcon = useMemo(
    () => getFileIcon(group.filePath, actualTheme),
    [group.filePath, actualTheme]
  );
  const isVSCode = inIframe();

  // Extract change data and status from each entry
  const aggregatedDiffEntries = useMemo(() => {
    return group.entries.flatMap((patchEntry, entryIdx) => {
      if (patchEntry.type !== 'NORMALIZED_ENTRY') {
        return [];
      }

      const entryType = patchEntry.content.entry_type;
      if (entryType.type !== 'tool_use') {
        return [];
      }

      const { action_type, status } = entryType;
      if (action_type.action !== 'file_edit') {
        return [];
      }

      // Each file_edit entry can have multiple changes
      return action_type.changes.map((change, changeIdx) => ({
        change,
        status,
        expansionKey: `${patchEntry.patchKey}:${entryIdx}:${changeIdx}`,
      }));
    });
  }, [group.entries]);

  const handleToggle = useCallback(() => {
    toggle();
  }, [toggle]);

  const handleHoverChange = useCallback((hovered: boolean) => {
    setIsHovered(hovered);
  }, []);

  const handleOpenInChanges = useCallback(() => {
    if (workspaceId) {
      openInWorkbench(workspaceId, {
        type: 'file',
        path: group.filePath,
        sessionId,
        hasDiff: hasDiffPath(group.filePath),
      });
      return;
    }
    if (!hasDiffPath(group.filePath)) return;
    viewFileInChanges(group.filePath);
  }, [workspaceId, group.filePath, sessionId, hasDiffPath, viewFileInChanges]);
  const handleOpenInVSCode = useCallback((filePath: string) => {
    openFileInVSCode(filePath, { openAsDiff: false });
  }, []);

  return (
    <ChatAggregatedDiffEntries
      filePath={group.filePath}
      entries={aggregatedDiffEntries}
      expanded={expanded}
      isHovered={isHovered}
      onToggle={handleToggle}
      onHoverChange={handleHoverChange}
      onOpenInChanges={handleOpenInChanges}
      fileIcon={FileIcon}
      isVSCode={isVSCode}
      onOpenInVSCode={handleOpenInVSCode}
      renderDiffBody={({ diffContent }) =>
        diffContent ? <FileEntryDiffBody diffContent={diffContent} /> : null
      }
    />
  );
}

const radioClock = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const DisplayConversationEntrySpaced = (props: Props) => {
  const { isEntryGreyed } = useMessageEditContext();
  const isGreyed = isEntryGreyed(props.expansionKey);

  // Tight rhythm inside a turn; a new message from you opens with more air,
  // so turns read as sections.
  const startsTurn = props.entry?.entry_type.type === 'user_message';
  return (
    <div
      className={cn(
        'ship-row px-double',
        startsTurn ? 'pt-5 pb-1.5' : 'py-1',
        isGreyed && 'opacity-50 pointer-events-none'
      )}
    >
      <DisplayConversationEntry {...props} />
    </div>
  );
};

export default DisplayConversationEntrySpaced;
