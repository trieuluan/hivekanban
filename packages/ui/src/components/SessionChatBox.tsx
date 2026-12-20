import {
  type ChangeEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  type Icon,
  PaperclipIcon,
  CheckIcon,
  ClockIcon,
  XIcon,
  PlusIcon,
  SpinnerIcon,
  ChatCircleIcon,
  TrashIcon,
  WarningIcon,
  ArrowUpIcon,
  ArrowsOutIcon,
  GithubLogoIcon,
  PencilSimpleIcon,
  SquareIcon,
  DotsThreeIcon,
  LightningIcon,
  PlayIcon,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { SendMessageShortcut } from 'shared/types';
import { getModifierKey } from '../lib/platform';
import { cn } from '../lib/cn';
import { ChatBoxBase, VisualVariant, type DropzoneProps } from './ChatBoxBase';
import { PulsingDot } from './PulsingDot';
import { type EditorProps, type ExecutorProps } from './CreateChatBox';
import type { AskUserQuestionItem, QuestionAnswer } from 'shared/types';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTriggerButton,
} from './Dropdown';
import { PrimaryButton } from './PrimaryButton';
import type { LocalAttachmentMetadata } from './WorkspaceContext';
import { ToolbarDropdown, ToolbarIconButton } from './Toolbar';
import { ContextUsageGauge, type ContextUsageInfo } from './ContextUsageGauge';
import { MiniHexBeacon } from './ChatTodoList';
import { TodoProgressPopup, type TodoProgressItem } from './TodoProgressPopup';
import { AskUserQuestionBanner } from './AskUserQuestionBanner';
import {
  PendingApprovalTray,
  type PendingApprovalTrayProps,
} from './PendingApprovalTray';
export type { GitActionApprovalInfo } from './PendingApprovalTray';
import {
  TurnNavigationPopup,
  type TurnNavigationItem,
} from './TurnNavigationPopup';
import { ChatSettingsPopover } from './ChatSettingsPopover';
import { type AgentActivity } from './AgentActivityIndicator';

// Status enum - single source of truth for execution state
export type ExecutionStatus =
  | 'idle'
  | 'sending'
  | 'running'
  | 'queued'
  | 'stopping'
  | 'queue-loading'
  | 'edit'
  // Headed mid-turn: compose is unlocked to queue; Stop uses the existing execution stop.
  // Headed-idle reuses 'idle' with onSend routed to live send-input.
  | 'headed-busy';

interface QueueTrayItem {
  id: string;
  message: string;
}

export interface QueueTrayProps {
  items: QueueTrayItem[];
  steerMode?: 'native_mid_turn' | 'soft_interrupt_resume';
  steeringItemId?: string | null;
  onSteerItem: (itemId: string) => void;
  onEditItem: (itemId: string) => void;
  onRemoveItem: (itemId: string) => void;
  onClearAll: () => void;
}
interface ActionsProps {
  onSend: () => void;
  onQueue: () => void;
  onCancelQueue: () => void;
  onStop: () => void;
  onPasteFiles: (files: File[]) => void;
}

export interface SessionOption<TExecutor extends string = string> {
  id: string;
  name?: string | null;
  created_at: string | Date;
  executor?: TExecutor | string | null;
}

interface SessionProps<TExecutor extends string = string> {
  sessions: SessionOption<TExecutor>[];
  selectedSessionId?: string;
  onSelectSession: (sessionId: string) => void;
  isNewSessionMode?: boolean;
  onNewSession?: () => void;
  onRenameSession?: (sessionId: string, currentName: string) => void;
}

export interface SessionToolbarActionItem {
  id: string;
  icon: Icon;
  label: string;
  tooltip?: string;
  onClick: () => void;
  disabled?: boolean;
}

interface ToolbarActionsProps {
  items: SessionToolbarActionItem[];
}

interface StatsProps {
  filesChanged?: number;
  linesAdded?: number;
  linesRemoved?: number;
  hasConflicts?: boolean;
  conflictedFilesCount?: number;
  onResolveConflicts?: () => void;
}

interface EditModeProps {
  isActive: boolean;
  onSubmitEdit: () => void;
  onCancel: () => void;
  isSubmitting: boolean;
}

interface AskQuestionBannerProps {
  questions: AskUserQuestionItem[];
  onSubmitAnswers: (answers: QuestionAnswer[]) => void;
  isSubmitting: boolean;
  isTimedOut: boolean;
  error?: string | null;
}

interface ReviewCommentsProps {
  /** Number of review comments */
  count: number;
  /** Preview markdown of the comments */
  previewMarkdown: string;
  /** Clear all comments */
  onClear: () => void;
}

export interface SessionChatBoxEditorRenderProps<
  TExecutor extends string = string,
> {
  focusKey: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  onCmdEnter: () => void;
  disabled: boolean;
  repoIds?: string[];
  executor: TExecutor | null;
  onPasteFiles: (files: File[]) => void;
  localAttachments?: LocalAttachmentMetadata[];
}

interface SessionChatBoxProps<TExecutor extends string = string> {
  status: ExecutionStatus;
  editor: EditorProps;
  renderEditor: (
    props: SessionChatBoxEditorRenderProps<TExecutor>
  ) => ReactNode;
  actions: ActionsProps;
  session: SessionProps<TExecutor>;
  stats?: StatsProps;
  editMode?: EditModeProps;
  pendingApprovalTray?: PendingApprovalTrayProps;
  radioRole?: 'Captain' | 'Crew';
  renderApproval?: (tray: ReactNode) => ReactNode;
  askQuestionBanner?: AskQuestionBannerProps;
  reviewComments?: ReviewCommentsProps;
  toolbarActions?: ToolbarActionsProps;
  modelSelector?: ReactNode;
  suggestionControl?: ReactNode;
  error?: string | null;
  /** The chat is with a project's captain (not a coding agent). */
  isCaptain?: boolean;
  repoIds?: string[];
  agent?: TExecutor | null;
  executor?: ExecutorProps<TExecutor>;
  formatExecutorLabel?: (executor: TExecutor) => string;
  emptyExecutorLabel?: string;
  renderAgentIcon?: (
    executor: TExecutor | string | null | undefined,
    className?: string
  ) => ReactNode;
  formatSessionDate?: (createdAt: string | Date) => string;
  /** Run timing of the active agent process; drives elapsed/stale display. */
  activity?: AgentActivity | null;
  todos?: TodoProgressItem[];
  inProgressTodo?: TodoProgressItem | null;
  onOpenTodosWorkbench?: () => void;
  localAttachments?: LocalAttachmentMetadata[];
  onPrCommentClick?: () => void;
  workspaceChanges?: ReactNode;
  browserIssues?: ReactNode;
  onViewCode?: () => void;
  viewFilesLabel?: string;
  onOpenWorkspace?: () => void;
  onScrollToPreviousMessage?: () => void;
  userMessageTurns?: TurnNavigationItem[];
  onScrollToUserMessage?: (patchKey: string) => void;
  getActiveTurnPatchKey?: () => string | null;
  tokenUsageInfo?: ContextUsageInfo | null;
  supportsContextUsage?: boolean;
  onContextAction?: (mode: 'compact' | 'handoff' | 'history') => void;
  fallbackModel?: string | null;
  workspaceMcpControl?: ReactNode;
  isCompacting?: boolean;
  contextPercent?: number;
  sendShortcut?: SendMessageShortcut;
  dropzone?: DropzoneProps;
  /**
   * Disable all content-insertion affordances (attachment paperclip + dropzone).
   * Used by headed-live (interactive) sessions where input is plain tmux typing
   * and files cannot be uploaded. Default false.
   */
  disableContentInsert?: boolean;
  /**
   * Whether to show the animated (shimmering) border around the message box
   * while working. Default true. A subtle pulsating dot is always shown while
   * working regardless of this flag.
   */
  animateRunningOutline?: boolean;
  /** Soft-lock composer when this workspace is a base for active child workspaces. */
  composerLocked?: boolean;
  composerLockBanner?: ReactNode;
  /** Optional contextual tray rendered flush inside the top of the composer card. */
  topBanner?: ReactNode;
  /** Multi-message FIFO queue tray with per-item live steering controls. */
  queueTray?: QueueTrayProps;
  chatSettingsSummary?: {
    label?: string;
    leadingIcon?: ReactNode;
    modeBadge?: ReactNode;
  };
}

function defaultExecutorLabel(executor: string) {
  return executor
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function defaultFormatSessionDate(createdAt: string | Date) {
  const date = createdAt instanceof Date ? createdAt : new Date(createdAt);
  if (Number.isNaN(date.getTime())) {
    return String(createdAt);
  }

  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * Full-featured chat box for session mode.
 * Supports queue, stop, attach, feedback mode, stats, and session switching.
 */
export function SessionChatBox<TExecutor extends string = string>({
  status,
  editor,
  renderEditor,
  actions,
  session,
  stats,
  editMode,
  pendingApprovalTray,
  radioRole,
  renderApproval,
  askQuestionBanner,
  reviewComments,
  toolbarActions,
  modelSelector,
  suggestionControl,
  error,
  repoIds,
  agent,
  executor,
  formatExecutorLabel = defaultExecutorLabel,
  emptyExecutorLabel = 'Select Executor',
  renderAgentIcon,
  formatSessionDate = defaultFormatSessionDate,
  todos,
  inProgressTodo,
  onOpenTodosWorkbench,
  localAttachments,
  onPrCommentClick,
  workspaceChanges,
  browserIssues,
  onViewCode,
  viewFilesLabel,
  onOpenWorkspace,
  onScrollToPreviousMessage,
  userMessageTurns,
  onScrollToUserMessage,
  getActiveTurnPatchKey,
  tokenUsageInfo,
  supportsContextUsage,
  onContextAction,
  fallbackModel,
  workspaceMcpControl,
  isCompacting = false,
  contextPercent,
  sendShortcut = 'ModifierEnter',
  dropzone,
  composerLocked = false,
  composerLockBanner,
  topBanner,
  queueTray,
  disableContentInsert = false,
  animateRunningOutline = true,
  isCaptain = false,
  chatSettingsSummary,
}: SessionChatBoxProps<TExecutor>) {
  const { t, i18n } = useTranslation('tasks');
  const isVietnamese = (i18n.resolvedLanguage ?? i18n.language).startsWith(
    'vi'
  );
  const sendIconLabel = t('conversation.actions.send');
  const sendKeys =
    sendShortcut === 'Enter' ? 'Enter' : `${getModifierKey()}+Enter`;
  const sendTitle = `${sendIconLabel} · ${t('conversation.composer.sendHint', {
    shortcut: sendKeys,
    defaultValue: isVietnamese
      ? '{{shortcut}} để gửi · Shift+Enter xuống dòng'
      : '{{shortcut}} to send · Shift+Enter for a new line',
  })}`;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [todoPopupOpen, setTodoPopupOpen] = useState(false);

  const wasCompactingRef = useRef(false);
  const preCompactPercentRef = useRef<number | undefined>(undefined);
  const latestContextPercentRef = useRef<number | undefined>(contextPercent);
  latestContextPercentRef.current = contextPercent;
  const [compactElapsedSec, setCompactElapsedSec] = useState(0);
  const [compactDoneFrom, setCompactDoneFrom] = useState<number | null>(null);

  useEffect(() => {
    if (isCompacting) {
      if (!wasCompactingRef.current) {
        preCompactPercentRef.current = latestContextPercentRef.current;
        setCompactElapsedSec(0);
        setCompactDoneFrom(null);
      }
      wasCompactingRef.current = true;
      const startedAt = Date.now();
      const timer = window.setInterval(() => {
        setCompactElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
      }, 1000);
      return () => window.clearInterval(timer);
    }

    if (wasCompactingRef.current) {
      wasCompactingRef.current = false;
      setCompactDoneFrom(preCompactPercentRef.current ?? -1);
      const hideTimer = window.setTimeout(() => {
        setCompactDoneFrom(null);
      }, 5000);
      return () => window.clearTimeout(hideTimer);
    }
  }, [isCompacting]);

  const formatCompactElapsed = (totalSec: number) => {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  // Only edit mode swaps composer focusKey / action buttons; approvals and
  // AskUserQuestion stay self-contained in their own trays above the composer.
  const isInEditMode = editMode?.isActive ?? false;
  const focusKey = isInEditMode ? 'edit' : 'normal';

  const isDisabled = Boolean(
    composerLocked ||
      status === 'sending' ||
      status === 'stopping' ||
      editMode?.isSubmitting
  );
  const isQueued = status === 'queued';
  const isRunning =
    status === 'running' ||
    isQueued ||
    status === 'queue-loading' ||
    status === 'headed-busy';
  // Keep the composer unlocked while Captain or Crew is running so the owner
  // can draft & enqueue follow-up messages at any time without interruption.
  const isComposerDisabled = isDisabled;
  const hasContent =
    editor.value.trim().length > 0 || (reviewComments?.count ?? 0) > 0;
  const canSend = hasContent && !isDisabled && status !== 'queue-loading';
  const areContentInsertActionsDisabled = isDisabled || disableContentInsert;
  const isActivelyWorking =
    status === 'running' ||
    status === 'queued' ||
    status === 'queue-loading' ||
    status === 'sending';
  const showRunningAnimation =
    (isActivelyWorking || status === 'headed-busy') &&
    editor.value.trim().length === 0;
  const showRunningOutline =
    isActivelyWorking &&
    editor.value.trim().length === 0 &&
    animateRunningOutline;

  const placeholder = isInEditMode
    ? 'Edit your message...'
    : radioRole && isVietnamese
      ? `Nhắn ${radioRole}${isRunning ? ' (xếp hàng)' : ''}…`
      : isRunning
        ? isCaptain
          ? t('conversation.composer.runningCaptainPlaceholder', {
              defaultValue: isVietnamese
                ? 'Nhắn thuyền trưởng (xếp hàng)…'
                : 'Queue a message for the captain…',
            })
          : t('conversation.composer.runningAgentPlaceholder', {
              defaultValue: isVietnamese
                ? 'Nhắn agent (xếp hàng)…'
                : 'Queue a message…',
            })
        : isCaptain
          ? t('conversation.composer.placeholder', {
              defaultValue: isVietnamese
                ? 'Nhắn thuyền trưởng…'
                : 'Message the captain…',
            })
          : t('conversation.composer.agentPlaceholder', {
              defaultValue: isVietnamese ? 'Nhắn agent…' : 'Message the agent…',
            });

  // Cmd+Enter / Enter handler (never hijacked by pending approvals/questions)
  const handleCmdEnter = () => {
    if (isComposerDisabled) return;
    if (isInEditMode && canSend) {
      editMode?.onSubmitEdit();
    } else if (isRunning && canSend) {
      actions.onQueue();
    } else if (status === 'idle' && canSend) {
      actions.onSend();
    }
  };

  // File input handlers
  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length > 0) {
      actions.onPasteFiles(files);
    }
    e.target.value = '';
  };

  const handleAttachClick = () => {
    fileInputRef.current?.click();
  };

  const {
    sessions,
    selectedSessionId,
    onSelectSession,
    isNewSessionMode,
    onNewSession,
    onRenameSession,
  } = session;
  const isLatestSelected =
    sessions.length > 0 && selectedSessionId === sessions[0].id;
  const selectedSessionObj = sessions.find((s) => s.id === selectedSessionId);
  const sessionLabel = isNewSessionMode
    ? t('conversation.sessions.newSession')
    : selectedSessionObj?.name
      ? selectedSessionObj.name
      : isLatestSelected
        ? t('conversation.sessions.latest')
        : t('conversation.sessions.previous');

  // Stats
  const filesChanged = stats?.filesChanged ?? 0;
  const linesAdded = stats?.linesAdded;
  const linesRemoved = stats?.linesRemoved;

  // Render action buttons based on status
  const stopButton = (
    <button
      type="button"
      onClick={actions.onStop}
      disabled={status === 'stopping'}
      aria-label={t('conversation.actions.stop')}
      title={t('conversation.actions.stop')}
      className="ship-stop flex size-8 items-center justify-center rounded-full border border-border bg-primary text-high hover:border-error hover:text-error focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50 disabled:cursor-not-allowed"
    >
      <SquareIcon aria-hidden="true" className="size-3" weight="fill" />
    </button>
  );
  const sendButton = (disabled: boolean) => (
    <button
      type="button"
      onClick={actions.onSend}
      disabled={disabled}
      aria-label={sendIconLabel}
      title={sendTitle}
      className="ship-send flex size-8 items-center justify-center rounded-full bg-brand text-on-brand hover:bg-brand-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-40"
    >
      <ArrowUpIcon aria-hidden="true" className="size-4" weight="bold" />
    </button>
  );

  const renderActionButtons = () => {
    // Edit mode
    if (isInEditMode) {
      return (
        <>
          <PrimaryButton
            variant="secondary"
            onClick={editMode?.onCancel}
            value={t('conversation.actions.cancel')}
          />
          <PrimaryButton
            onClick={editMode?.onSubmitEdit}
            disabled={!canSend || editMode?.isSubmitting}
            actionIcon={editMode?.isSubmitting ? 'spinner' : undefined}
            value={t('conversation.retry')}
          />
        </>
      );
    }

    switch (status) {
      case 'idle':
        return sendButton(!canSend);

      case 'sending':
        return (
          <>
            {stopButton}
            {sendButton(true)}
          </>
        );

      case 'running':
      case 'queued':
      case 'queue-loading':
      case 'headed-busy':
        // Queue-first while running: typing swaps the Stop button for the Send
        // button (enqueues FIFO; users click ⚡ inside the Queue Tray to steer).
        if (hasContent) {
          return (
            <button
              type="button"
              onClick={actions.onQueue}
              disabled={!canSend}
              aria-label={t('conversation.actions.queue')}
              title={`${t('conversation.actions.queue')} · ${sendKeys}`}
              className="ship-send flex size-8 items-center justify-center rounded-full bg-brand text-on-brand hover:bg-brand-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-40"
            >
              {status === 'queue-loading' ? (
                <SpinnerIcon
                  aria-hidden="true"
                  className="size-4 animate-spin"
                />
              ) : (
                <ArrowUpIcon
                  aria-hidden="true"
                  className="size-4"
                  weight="bold"
                />
              )}
            </button>
          );
        }
        return stopButton;

      case 'stopping':
        return stopButton;
      case 'edit':
        return null;
    }
  };

  // Banner content
  const renderBanner = () => {
    const banners: ReactNode[] = [];

    // Base workspace soft-lock banner
    if (composerLockBanner) {
      banners.push(<div key="base-workspace-guard">{composerLockBanner}</div>);
    }

    // Contextual composer tray (e.g. /learn saved Project Memory confirmation)
    if (topBanner) {
      banners.push(<div key="top-banner">{topBanner}</div>);
    }

    // Review comments banner
    if (reviewComments && reviewComments.count > 0) {
      banners.push(
        <div
          key="review-comments"
          className="bg-accent/5 border-b px-double py-base flex items-center gap-base"
        >
          <ChatCircleIcon className="h-4 w-4 text-brand flex-shrink-0" />
          <span className="text-sm text-normal flex-1">
            {t('conversation.reviewComments.count', {
              count: reviewComments.count,
            })}
          </span>
          <button
            onClick={reviewComments.onClear}
            className="text-low hover:text-normal transition-colors p-1 -m-1"
            title={t('conversation.actions.clearReviewComments')}
          >
            <TrashIcon className="h-4 w-4" />
          </button>
        </div>
      );
    }

    // Compacting banner
    if (isCompacting) {
      const prePct = preCompactPercentRef.current ?? contextPercent;
      banners.push(
        <div
          key="compacting"
          className="bg-brand/10 border-b border-brand/25 px-double py-2 flex items-center gap-2.5"
        >
          <SpinnerIcon className="size-icon-sm text-brand animate-spin shrink-0" />
          <span className="text-xs font-medium text-brand whitespace-nowrap">
            Đang thu gọn context…
          </span>
          {typeof prePct === 'number' && (
            <span className="text-xs text-brand/75 whitespace-nowrap">
              ({prePct}% → đang tóm tắt)
            </span>
          )}
          <div className="relative flex-1 h-1.5 rounded-full bg-brand/20 overflow-hidden">
            <div className="h-full w-1/3 rounded-full bg-brand animate-compact-indeterminate" />
          </div>
          <span className="text-xs font-mono text-brand/90 tabular-nums shrink-0">
            {formatCompactElapsed(compactElapsedSec)}
          </span>
        </div>
      );
    } else if (compactDoneFrom !== null) {
      const hasDrop =
        compactDoneFrom >= 0 &&
        typeof contextPercent === 'number' &&
        contextPercent < compactDoneFrom;
      banners.push(
        <div
          key="compact-done"
          className="bg-success/10 border-b border-success/25 px-double py-2 flex items-center justify-between gap-2.5"
        >
          <span className="inline-flex items-center gap-2 text-xs font-medium text-success">
            <CheckIcon className="size-icon-sm shrink-0" weight="bold" />
            Đã thu gọn context
          </span>
          <span className="text-xs font-mono text-success/90 tabular-nums shrink-0">
            {hasDrop
              ? `${compactDoneFrom}% → ${contextPercent}% (−${compactDoneFrom - contextPercent!}%)`
              : 'Hoàn tất'}
          </span>
        </div>
      );
    }

    // Multi-message FIFO Queue Tray (also preserved on idle after Stop/Fail)
    if (queueTray && queueTray.items.length > 0) {
      const count = queueTray.items.length;
      const isSoftInterrupt = queueTray.steerMode === 'soft_interrupt_resume';
      banners.push(
        <div
          key="queued-tray"
          className="border-b border-border/70 bg-secondary/70 text-xs"
        >
          <div className="flex items-center justify-between gap-2 px-double py-1.5 text-low">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
              <ClockIcon className="size-3.5 shrink-0" />
              <span className="truncate">
                {isRunning
                  ? t('conversation.queueTray.runningSummary', {
                      count,
                      defaultValue: isVietnamese
                        ? 'Hàng đợi ({{count}}) — tự chạy FIFO khi hết lượt, hoặc bấm ⚡ để lái ngay'
                        : 'Queue ({{count}}) — runs FIFO when turn finishes, or click ⚡ to steer now',
                    })
                  : t('conversation.queueTray.idleSummary', {
                      count,
                      defaultValue: isVietnamese
                        ? 'Hàng đợi được giữ lại ({{count}}) — bấm Chạy ngay để tiếp tục'
                        : 'Preserved queue ({{count}}) — click Run now to continue',
                    })}
              </span>
            </span>
            <button
              type="button"
              onClick={queueTray.onClearAll}
              className="shrink-0 text-[11px] text-low transition-colors hover:text-error"
            >
              {t('conversation.actions.cancelQueue')}
            </button>
          </div>
          <div className="max-h-36 divide-y divide-border/50 overflow-y-auto border-t border-border/50">
            {queueTray.items.map((item, idx) => {
              const isSteeringThis = queueTray.steeringItemId === item.id;
              const isAnySteering = Boolean(queueTray.steeringItemId);
              const preview =
                item.message
                  .replace(/<!--[\s\S]*?-->/g, '')
                  .replace(/!\[[^\]]*\]\([^)]*\)/g, '[ảnh]')
                  .trim() || item.message.trim();
              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 px-double py-1.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="shrink-0 font-mono text-[11px] text-low">
                      #{idx + 1}
                    </span>
                    <span className="truncate text-high" title={preview}>
                      {preview}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={isAnySteering}
                      onClick={() => queueTray.onSteerItem(item.id)}
                      title={
                        isRunning
                          ? isSoftInterrupt
                            ? t(
                                'conversation.queueTray.interruptAndSteerHint',
                                {
                                  defaultValue: isVietnamese
                                    ? 'Ngắt nhẹ bước hiện tại và chạy ngay chỉ dẫn này'
                                    : 'Soft-interrupt current step and resume immediately with this message',
                                }
                              )
                            : t('conversation.queueTray.steerNowHint', {
                                defaultValue: isVietnamese
                                  ? 'Bơm thẳng vào lượt đang chạy ngay lập tức'
                                  : 'Inject directly into the active turn now',
                              })
                          : t('conversation.queueTray.runNowHint', {
                              defaultValue: isVietnamese
                                ? 'Chạy ngay tin nhắn này'
                                : 'Run this queued message now',
                            })
                      }
                      className={cn(
                        'inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                        isRunning
                          ? 'border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                          : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                      )}
                    >
                      {isSteeringThis ? (
                        <SpinnerIcon className="size-3 animate-spin" />
                      ) : isRunning ? (
                        <LightningIcon className="size-3" weight="fill" />
                      ) : (
                        <PlayIcon className="size-3" weight="fill" />
                      )}
                      <span>
                        {isRunning
                          ? isSoftInterrupt
                            ? t('conversation.queueTray.interruptAndSteer', {
                                defaultValue: isVietnamese
                                  ? 'Ngắt & Lái'
                                  : 'Interrupt & Steer',
                              })
                            : t('conversation.queueTray.steerNow', {
                                defaultValue: isVietnamese
                                  ? 'Lái ngay'
                                  : 'Steer now',
                              })
                          : t('conversation.queueTray.runNow', {
                              defaultValue: isVietnamese
                                ? 'Chạy ngay'
                                : 'Run now',
                            })}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={isAnySteering}
                      onClick={() => queueTray.onEditItem(item.id)}
                      aria-label={t('conversation.actions.edit')}
                      title={t('conversation.actions.edit')}
                      className="inline-flex size-6 items-center justify-center rounded border border-border/70 bg-primary text-low transition-colors hover:text-high disabled:opacity-50"
                    >
                      <PencilSimpleIcon className="size-3" />
                    </button>
                    <button
                      type="button"
                      disabled={isAnySteering}
                      onClick={() => queueTray.onRemoveItem(item.id)}
                      aria-label={t('conversation.actions.cancel')}
                      title={t('conversation.actions.cancel')}
                      className="inline-flex size-6 items-center justify-center rounded border border-border/70 bg-primary text-low transition-colors hover:border-error/40 hover:text-error disabled:opacity-50"
                    >
                      <XIcon className="size-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    // Decoupled pending tool / plan / git approval tray
    if (pendingApprovalTray) {
      const tray = (
        <PendingApprovalTray
          key={
            renderApproval
              ? pendingApprovalTray.approvalId
              : 'pending-approval-tray'
          }
          {...pendingApprovalTray}
        />
      );
      banners.push(renderApproval ? renderApproval(tray) : tray);
    }

    // Self-contained AskUserQuestion banner
    if (askQuestionBanner) {
      banners.push(
        <AskUserQuestionBanner
          key="ask-question"
          questions={askQuestionBanner.questions}
          onSubmitAnswers={askQuestionBanner.onSubmitAnswers}
          isSubmitting={askQuestionBanner.isSubmitting}
          isTimedOut={askQuestionBanner.isTimedOut}
          error={askQuestionBanner.error ?? null}
        />
      );
    }

    return banners.length > 0 ? <>{banners}</> : null;
  };

  // Combine errors
  const displayError = error;

  // Determine visual variant
  const getVisualVariant = () => {
    if (isInEditMode) return VisualVariant.EDIT;
    return VisualVariant.NORMAL;
  };

  return (
    <ChatBoxBase
      editor={renderEditor({
        focusKey,
        placeholder,
        value: editor.value,
        onChange: editor.onChange,
        onCmdEnter: handleCmdEnter,
        disabled: isComposerDisabled,
        repoIds,
        executor: agent || executor?.selected || null,
        onPasteFiles: actions.onPasteFiles,
        localAttachments,
      })}
      error={displayError}
      banner={renderBanner()}
      visualVariant={getVisualVariant()}
      isRunning={showRunningOutline}
      dropzone={disableContentInsert ? undefined : dropzone}
      headerLeft={
        <>
          {browserIssues}
          {workspaceChanges}
          {/* Existing session mode: show in-progress todo when running, otherwise file stats */}
          {!isNewSessionMode && (
            <>
              {isRunning && inProgressTodo ? (
                <button
                  type="button"
                  onClick={() => setTodoPopupOpen(true)}
                  className="inline-flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 text-xs text-high hover:bg-secondary/70 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand"
                  title={inProgressTodo.content}
                >
                  <MiniHexBeacon className="size-3.5 shrink-0" />
                  <span className="truncate">{inProgressTodo.content}</span>
                </button>
              ) : (
                <>
                  {stats?.hasConflicts && (
                    <button
                      type="button"
                      className="flex items-center gap-1 text-warning text-sm min-w-0 cursor-pointer hover:underline"
                      title={t('conversation.approval.conflictWarning')}
                      onClick={stats.onResolveConflicts}
                    >
                      <WarningIcon className="size-icon-sm flex-shrink-0" />
                      <span className="truncate">
                        {t('conversation.approval.conflicts', {
                          count: stats.conflictedFilesCount,
                        })}
                      </span>
                    </button>
                  )}
                  {onOpenWorkspace ? (
                    <button
                      type="button"
                      onClick={onOpenWorkspace}
                      title={t('common:ui.openWorkspace')}
                      className="hd-open-workspace inline-flex min-w-0 items-center gap-1 rounded border border-border/70 bg-secondary/80 px-2 py-0.5 text-2xs font-medium text-normal transition-colors hover:bg-panel hover:text-high focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    >
                      <ArrowsOutIcon className="size-icon-xs shrink-0 text-brand" />
                      <span className="truncate">
                        {t('common:ui.openWorkspace')}
                      </span>
                    </button>
                  ) : workspaceChanges ? null : onViewCode ? (
                    <PrimaryButton
                      variant="tertiary"
                      onClick={onViewCode}
                      className="min-w-0"
                    >
                      {viewFilesLabel ? (
                        <span className="text-sm whitespace-nowrap truncate text-sky-300">
                          {viewFilesLabel}
                        </span>
                      ) : (
                        <span className="text-sm space-x-half whitespace-nowrap truncate">
                          <span>
                            {t('diff.filesChanged', { count: filesChanged })}
                          </span>
                          {(linesAdded !== undefined ||
                            linesRemoved !== undefined) && (
                            <span className="space-x-half">
                              {linesAdded !== undefined && (
                                <span className="text-success">
                                  +{linesAdded}
                                </span>
                              )}
                              {linesRemoved !== undefined && (
                                <span className="text-error">
                                  -{linesRemoved}
                                </span>
                              )}
                            </span>
                          )}
                        </span>
                      )}
                    </PrimaryButton>
                  ) : viewFilesLabel ? (
                    <span className="text-sm text-sky-300/90 whitespace-nowrap truncate min-w-0">
                      {viewFilesLabel}
                    </span>
                  ) : (
                    <span className="text-sm text-low space-x-half whitespace-nowrap truncate min-w-0">
                      <span>
                        {t('diff.filesChanged', { count: filesChanged })}
                      </span>
                      {(linesAdded !== undefined ||
                        linesRemoved !== undefined) && (
                        <span className="space-x-half">
                          {linesAdded !== undefined && (
                            <span className="text-success">+{linesAdded}</span>
                          )}
                          {linesRemoved !== undefined && (
                            <span className="text-error">-{linesRemoved}</span>
                          )}
                        </span>
                      )}
                    </span>
                  )}
                </>
              )}
            </>
          )}
        </>
      }
      headerRight={
        <>
          {/* Turn navigation + Agent icon for existing session mode */}
          {!isNewSessionMode && (
            <>
              {onScrollToPreviousMessage && (
                <TurnNavigationPopup
                  turns={userMessageTurns ?? []}
                  onNavigateToTurn={onScrollToUserMessage ?? (() => {})}
                  getActiveTurnPatchKey={getActiveTurnPatchKey}
                >
                  <ToolbarIconButton
                    icon={ArrowUpIcon}
                    title={t('conversation.actions.scrollToPreviousMessage')}
                    aria-label={t(
                      'conversation.actions.scrollToPreviousMessage'
                    )}
                    onClick={onScrollToPreviousMessage}
                  />
                </TurnNavigationPopup>
              )}
              {renderAgentIcon?.(agent, 'size-icon-xl')}
            </>
          )}
          {/* Todo progress popup - always rendered, disabled when no todos */}
          <TodoProgressPopup
            todos={todos ?? []}
            open={todoPopupOpen}
            onOpenChange={setTodoPopupOpen}
            onOpenWorkbench={onOpenTodosWorkbench}
          />
          {(supportsContextUsage || onContextAction) && (
            <ContextUsageGauge
              isRunning={isRunning}
              tokenUsageInfo={tokenUsageInfo}
              sessionId={selectedSessionId}
              fallbackModel={fallbackModel}
              onCompact={onContextAction}
            />
          )}
          {workspaceMcpControl}
          <ToolbarDropdown
            label={sessionLabel}
            disabled={isInEditMode}
            className="min-w-0 max-w-[120px]"
          >
            {/* New Session option */}
            <DropdownMenuItem
              icon={isNewSessionMode ? CheckIcon : PlusIcon}
              onClick={() => onNewSession?.()}
            >
              {t('conversation.sessions.newSession')}
            </DropdownMenuItem>
            {sessions.length > 0 && <DropdownMenuSeparator />}
            {sessions.length > 0 ? (
              <>
                <DropdownMenuLabel>
                  {t('conversation.sessions.label')}
                </DropdownMenuLabel>
                {sessions.map((s, index) => (
                  <DropdownMenuItem
                    key={s.id}
                    icon={
                      !isNewSessionMode && s.id === selectedSessionId
                        ? CheckIcon
                        : undefined
                    }
                    onClick={() => onSelectSession(s.id)}
                  >
                    <span className="flex items-center gap-1.5 max-w-[200px]">
                      {renderAgentIcon?.(
                        s.executor ?? null,
                        'size-icon shrink-0'
                      )}
                      <span className="truncate">
                        {s.name
                          ? s.name
                          : index === 0
                            ? t('conversation.sessions.latest')
                            : formatSessionDate(s.created_at)}
                      </span>
                    </span>
                  </DropdownMenuItem>
                ))}
              </>
            ) : (
              <DropdownMenuItem disabled>
                {t('conversation.sessions.noPreviousSessions')}
              </DropdownMenuItem>
            )}
            {onRenameSession && selectedSessionId && !isNewSessionMode && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  icon={PencilSimpleIcon}
                  onClick={() =>
                    onRenameSession(
                      selectedSessionId,
                      selectedSessionObj?.name ?? ''
                    )
                  }
                >
                  {t('conversation.sessions.rename')}
                </DropdownMenuItem>
              </>
            )}
          </ToolbarDropdown>
        </>
      }
      footerLeft={
        <>
          {showRunningAnimation && <PulsingDot className="self-center" />}
          <ChatSettingsPopover
            disabled={isComposerDisabled || isRunning}
            summaryLabel={chatSettingsSummary?.label}
            leadingIcon={chatSettingsSummary?.leadingIcon}
            modeBadge={chatSettingsSummary?.modeBadge}
            executorHeader={
              isNewSessionMode && (renderAgentIcon || executor) ? (
                <div className="flex items-center gap-1.5 min-w-0">
                  {renderAgentIcon?.(agent, 'size-icon-sm')}
                  {executor && (
                    <ToolbarDropdown
                      label={
                        executor.selected
                          ? formatExecutorLabel(executor.selected)
                          : emptyExecutorLabel
                      }
                      disabled={isComposerDisabled || isRunning}
                    >
                      <DropdownMenuLabel>
                        {t('conversation.executors')}
                      </DropdownMenuLabel>
                      {executor.options.map((exec) => (
                        <DropdownMenuItem
                          key={exec}
                          icon={
                            executor.selected === exec ? CheckIcon : undefined
                          }
                          onClick={() => executor.onChange(exec)}
                        >
                          {formatExecutorLabel(exec)}
                        </DropdownMenuItem>
                      ))}
                    </ToolbarDropdown>
                  )}
                </div>
              ) : undefined
            }
          >
            {modelSelector}
          </ChatSettingsPopover>
          <ToolbarIconButton
            icon={PaperclipIcon}
            aria-label={t('tasks:taskFormDialog.attachFile')}
            title={t('tasks:taskFormDialog.attachFile')}
            onClick={handleAttachClick}
            disabled={areContentInsertActionsDisabled}
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={handleFileInputChange}
          />
          {Boolean(onPrCommentClick || toolbarActions?.items.length) && (
            <DropdownMenu>
              <DropdownMenuTriggerButton
                size="sm"
                icon={DotsThreeIcon}
                aria-label={t('common:ui.moreActions')}
                title={t('common:ui.moreActions')}
                showCaret={false}
                className="size-8 justify-center px-0"
              />
              <DropdownMenuContent align="start">
                {onPrCommentClick && (
                  <DropdownMenuItem
                    icon={GithubLogoIcon}
                    disabled={areContentInsertActionsDisabled}
                    onClick={onPrCommentClick}
                  >
                    {t('common:ui.addPrComments')}
                  </DropdownMenuItem>
                )}
                {toolbarActions?.items.map((item) => (
                  <DropdownMenuItem
                    key={item.id}
                    icon={item.icon}
                    disabled={
                      isComposerDisabled || isRunning || Boolean(item.disabled)
                    }
                    onClick={item.onClick}
                  >
                    {item.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {suggestionControl}
        </>
      }
      footerRight={renderActionButtons()}
      className="ship-composer focus-within:border-low"
    />
  );
}
