import { LiveAgentStatus } from '@/shared/components/LiveAgentStatus';
import {
  processTurn,
  withTelemetry,
  type LiveTurn,
} from '@/shared/components/liveTurn';
import { useLiveTelemetry } from '@/shared/hooks/useLiveTelemetry';
import { useExecutionProcessesContext } from '@/shared/hooks/useExecutionProcessesContext';
import { CrewReports, CrewLiveBar } from './CrewBrowser';
import { CrewTranscript } from './crewTranscript';
import { parseBackgroundWait } from '@vibe/ui/lib/backgroundWait';
import {
  forwardRef,
  useContext,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type WheelEvent,
} from 'react';
import { LighthouseIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';

import {
  findPreviousUserMessageIndex,
  type ConversationRow,
} from '../model/conversation-row-model';
import { deriveConversationEntries } from '../model/deriveConversationEntries';
import { deriveConversationTimeline } from '../model/deriveConversationTimeline';
import { useConversationVirtualizer } from '../model/useConversationVirtualizer';
import { useScrollCommandExecutor } from '../model/useScrollCommandExecutor';

import { StatusExtras } from './StatusExtras';
import DisplayConversationEntry from './DisplayConversationEntry';
import { ApprovalFormProvider } from '@/shared/hooks/ApprovalForm';
import { OutgoingMessage } from './OutgoingMessage';
import { useEntriesActions } from '../model/contexts/EntriesContext';
import {
  useResetProcess,
  type UseResetProcessResult,
} from '../model/hooks/useResetProcess';
import type {
  AddEntryType,
  ConversationTimelineSource,
  DisplayEntry,
} from '@/shared/hooks/useConversationHistory/types';
import {
  isAggregatedGroup,
  isAggregatedDiffGroup,
  isAggregatedThinkingGroup,
  isAggregatedWorkGroup,
  type AggregatedWorkGroup,
} from '@/shared/hooks/useConversationHistory/types';
import { ChatWorkGroup } from '@vibe/ui/components/ChatWorkGroup';
import {
  usePersistedExpanded,
  type PersistKey,
} from '@/shared/stores/useUiPreferencesStore';
import { useConversationHistory } from '../model/hooks/useConversationHistory';
import { summarizeWork, WORK_KIND_ORDER } from '../model/summarizeWork';
import { getRunningToolLabel, withoutLoading } from '../model/runningTool';
import {
  extractWorkGroupFocus,
  getActiveTurnFocus,
} from '@/shared/lib/focusStatus';
import { useSetTokenUsageInfo } from '../model/contexts/EntriesContext';
import type { WorkspaceWithSession } from '@/shared/types/attempt';
import type { RepoWithTargetBranch } from 'shared/types';
import {
  AgentActivityIndicator,
  isStale,
  type AgentActivity,
} from '@vibe/ui/components/AgentActivityIndicator';
import { HexBeaconIndicator } from '@vibe/ui/components/HexBeaconIndicator';
import { ChatScriptPlaceholder } from '@vibe/ui/components/ChatScriptPlaceholder';
import { ScriptFixerDialog } from '@/shared/dialogs/scripts/ScriptFixerDialog';

interface ConversationListProps {
  attempt: WorkspaceWithSession;
  repos?: RepoWithTargetBranch[];
  onAtBottomChange?: (atBottom: boolean) => void;
  onNewMessages?: () => void;
  sessionScopeId?: string;
}

export interface ConversationListHandle {
  scrollToPreviousUserMessage: () => void;
  scrollToBottom: (behavior?: 'auto' | 'smooth') => void;
  adjustScrollBy: (delta: number) => void;
  getScrollElement: () => HTMLDivElement | null;
  scrollToEntryByPatchKey: (patchKey: string) => void;
  getVisibleUserMessagePatchKey: () => string | null;
}

const ALWAYS_UNVIRTUALIZED_TAIL_ROWS = 32;
const WAITING_FOR_MODEL_MS = 30_000;

/** A run of steps between two agent messages, folded to one line. */
function WorkGroupRow({
  group,
  attempt,
  resetAction,
  repos,
}: {
  group: AggregatedWorkGroup;
  attempt: WorkspaceWithSession;
  resetAction: UseResetProcessResult;
  repos: RepoWithTargetBranch[];
}) {
  const { t } = useTranslation('tasks');
  const [expanded, toggle] = usePersistedExpanded(
    `work:${group.patchKey}` as PersistKey,
    false
  );
  const focus = extractWorkGroupFocus(group.entries);
  const counts = summarizeWork(group.entries);
  const parts = WORK_KIND_ORDER.filter((kind) => counts[kind]).map((kind) =>
    t(`conversation.work.kind.${kind}`, { count: counts[kind] })
  );
  const rawLabel = parts.length
    ? parts.join(', ')
    : focus
      ? ''
      : t('conversation.work.worked');
  const label = rawLabel
    ? rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1)
    : '';
  return (
    <ChatWorkGroup
      className="hd-work"
      focus={focus}
      label={label}
      expanded={expanded}
      onToggle={() => toggle()}
    >
      {expanded &&
        group.entries.map((inner) => (
          <div key={inner.patchKey}>
            {renderRowContent(inner, attempt, resetAction, repos)}
          </div>
        ))}
    </ChatWorkGroup>
  );
}

function renderRowContent(
  entry: DisplayEntry,
  attempt: WorkspaceWithSession,
  resetAction: UseResetProcessResult,
  repos: RepoWithTargetBranch[]
): React.ReactNode {
  if (isAggregatedWorkGroup(entry)) {
    return (
      <div className="ship-row px-double py-1">
        <WorkGroupRow
          group={entry}
          attempt={attempt}
          resetAction={resetAction}
          repos={repos}
        />
      </div>
    );
  }

  if (isAggregatedGroup(entry)) {
    return (
      <DisplayConversationEntry
        expansionKey={entry.patchKey}
        aggregatedGroup={entry}
        aggregatedDiffGroup={null}
        aggregatedThinkingGroup={null}
        entry={null}
        executionProcessId={entry.executionProcessId}
        workspaceWithSession={attempt}
        resetAction={resetAction}
        repos={repos}
      />
    );
  }

  if (isAggregatedDiffGroup(entry)) {
    return (
      <DisplayConversationEntry
        expansionKey={entry.patchKey}
        aggregatedGroup={null}
        aggregatedDiffGroup={entry}
        aggregatedThinkingGroup={null}
        entry={null}
        executionProcessId={entry.executionProcessId}
        workspaceWithSession={attempt}
        resetAction={resetAction}
        repos={repos}
      />
    );
  }

  if (isAggregatedThinkingGroup(entry)) {
    return (
      <DisplayConversationEntry
        expansionKey={entry.patchKey}
        aggregatedGroup={null}
        aggregatedDiffGroup={null}
        aggregatedThinkingGroup={entry}
        entry={null}
        executionProcessId={entry.executionProcessId}
        workspaceWithSession={attempt}
        resetAction={resetAction}
        repos={repos}
      />
    );
  }

  if (entry.type === 'STDOUT') {
    return <p>{entry.content}</p>;
  }
  if (entry.type === 'STDERR') {
    return <p>{entry.content}</p>;
  }

  if (entry.type === 'NORMALIZED_ENTRY') {
    return (
      <DisplayConversationEntry
        expansionKey={entry.patchKey}
        entry={entry.content}
        aggregatedGroup={null}
        aggregatedDiffGroup={null}
        aggregatedThinkingGroup={null}
        executionProcessId={entry.executionProcessId}
        workspaceWithSession={attempt}
        resetAction={resetAction}
        repos={repos}
      />
    );
  }

  return null;
}

function useRunningTurn(sessionId?: string) {
  const { executionProcessesVisible } = useExecutionProcessesContext();
  return processTurn(
    executionProcessesVisible.find(
      (p) =>
        p.session_id === sessionId &&
        p.status === 'running' &&
        p.run_reason === 'codingagent'
    )
  );
}

function ConversationStatus({
  turn,
  captain,
  details,
}: {
  turn?: LiveTurn;
  captain: boolean;
  details?: (string | null)[];
}) {
  const { t } = useTranslation('tasks');
  const fallback = captain
    ? t('captain.listening')
    : t('conversation.agentWorking');
  return turn ? (
    <LiveAgentStatus
      key={turn.process_id}
      turn={turn}
      captain={captain}
      line={!captain}
      details={details}
      fallback={fallback}
    />
  ) : (
    <span className="truncate">{fallback}</span>
  );
}

export const ConversationList = forwardRef<
  ConversationListHandle,
  ConversationListProps
>(function ConversationList(
  {
    attempt,
    repos: reposProp = [],
    onAtBottomChange,
    onNewMessages,
    sessionScopeId,
  },
  ref
) {
  const { t } = useTranslation('common');
  const repos = reposProp;
  const resetAction = useResetProcess(attempt.id, attempt.session?.id);
  const conversationScopeKey = `${attempt.id}:${sessionScopeId ?? attempt.session?.id ?? 'new'}`;
  const [conversationRows, setConversationRows] = useState<ConversationRow[]>(
    []
  );
  const [dataVersion, setDataVersion] = useState(0);
  const [prependLayoutTick, setPrependLayoutTick] = useState(0);
  const [loading, setLoading] = useState(true);
  const [hasSetupScriptRun, setHasSetupScriptRun] = useState(false);
  const [hasCleanupScriptRun, setHasCleanupScriptRun] = useState(false);
  const [hasRunningProcess, setHasRunningProcess] = useState(false);
  const [runningActivityBase, setRunningActivityBase] = useState<{
    startedAt: number;
    lastEntryAt: number | null;
    heartbeatCount: number;
  } | null>(null);
  const [observedActivityAt, setObservedActivityAt] = useState<number | null>(
    null
  );
  const [backgroundWaitMessage, setBackgroundWaitMessage] = useState<
    string | null
  >(null);
  const lastSettledTailStartIndexRef = useRef<number | null>(null);
  const { setEntries, reset } = useEntriesActions();
  const setTokenUsageInfo = useSetTokenUsageInfo();
  const scriptOutputCacheRef = useRef<
    Map<string, { count: number; output: string }>
  >(new Map());
  const scrollOnEntriesChangedRef = useRef<
    ((addType: AddEntryType, isInitialLoad: boolean) => void) | null
  >(null);
  const pendingUpdateRef = useRef<{
    source: ConversationTimelineSource;
    addType: AddEntryType;
    loading: boolean;
    isInitialLoad: boolean;
    hasHistoricPrepend: boolean;
  } | null>(null);
  // rAF throttle: at most one state update per animation frame.
  // Replaces the previous 100ms trailing debounce which never fired during
  // continuous streaming (upstream rAF in streamJsonPatchEntries reset the
  // timer every ~16ms). TanStack Virtual has no internal batching — unlike
  // Virtuoso — so we need to drive renders explicitly via React state.
  // rAF naturally limits updates to the display refresh rate (~60fps) while
  // ensuring every frame reflects the latest data.
  const rafIdRef = useRef<number | null>(null);
  const planRevealSpacerRef = useRef<HTMLDivElement | null>(null);
  const pendingInteractionAnchorRef = useRef<{
    element: HTMLElement;
    top: number;
  } | null>(null);
  const pendingInteractionAnchorFrameRef = useRef<number | null>(null);
  const pendingInteractionAnchorDeadlineRef = useRef(0);

  // Use ref to access current repos without causing callback recreation
  const reposRef = useRef(repos);
  reposRef.current = repos;

  // Check if any repo has setup or cleanup scripts configured
  const hasSetupScript = repos.some((repo) => repo.setup_script);
  const hasCleanupScript = repos.some((repo) => repo.cleanup_script);

  // Handlers to open script fixer dialog for setup/cleanup scripts
  const handleConfigureSetup = useCallback(() => {
    const currentRepos = reposRef.current;
    if (currentRepos.length === 0) return;

    ScriptFixerDialog.show({
      scriptType: 'setup',
      repos: currentRepos,
      workspaceId: attempt.id,
      sessionId: attempt.session?.id,
    });
  }, [attempt.id, attempt.session?.id]);

  const handleConfigureCleanup = useCallback(() => {
    const currentRepos = reposRef.current;
    if (currentRepos.length === 0) return;

    ScriptFixerDialog.show({
      scriptType: 'cleanup',
      repos: currentRepos,
      workspaceId: attempt.id,
      sessionId: attempt.session?.id,
    });
  }, [attempt.id, attempt.session?.id]);

  // Determine if configure buttons should be shown
  const canConfigure = repos.length > 0;

  useEffect(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    pendingUpdateRef.current = null;
    pendingPrependAnchorRef.current = null;
    lastHistoryLoadFinishedAtRef.current = 0;
    scriptOutputCacheRef.current.clear();
    if (planRevealSpacerRef.current) {
      planRevealSpacerRef.current.style.height = '0px';
    }
    setLoading(true);
    setHasSetupScriptRun(false);
    setHasCleanupScriptRun(false);
    setHasRunningProcess(false);
    setRunningActivityBase(null);
    setObservedActivityAt(null);
    setBackgroundWaitMessage(null);
    prevRowsRef.current = [];
    prevEntriesRef.current = [];
    setConversationRows([]);
    setDataVersion(0);
    lastSettledTailStartIndexRef.current = null;
    reset();
  }, [conversationScopeKey, reset]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
      }
    };
  }, []);

  // ---- TanStack Virtual plumbing ----
  const tanstackScrollRef = useRef<HTMLDivElement | null>(null);
  const virtualizedListRef = useRef<HTMLDivElement | null>(null);
  const unvirtualizedTailRef = useRef<HTMLDivElement | null>(null);
  const pendingPrependAnchorRef = useRef<{
    semanticKey: string;
    offsetFromTop: number;
    jumpPasses: number;
    measuredPasses: number;
  } | null>(null);
  const lastHistoryLoadFinishedAtRef = useRef(0);

  const captureTopVisibleRowAnchor = useCallback((scrollEl: HTMLDivElement) => {
    const containerTop = scrollEl.getBoundingClientRect().top;
    const rowNodes = scrollEl.querySelectorAll<HTMLElement>(
      '[data-row-index][data-semantic-key]'
    );
    let fallbackNode: HTMLElement | null = null;
    for (const node of rowNodes) {
      if (!fallbackNode) fallbackNode = node;
      const rect = node.getBoundingClientRect();
      if (rect.bottom > containerTop + 4) {
        const semanticKey = node.dataset.semanticKey;
        if (semanticKey) {
          return {
            semanticKey,
            offsetFromTop: rect.top - containerTop,
          };
        }
      }
    }
    if (fallbackNode?.dataset.semanticKey) {
      return {
        semanticKey: fallbackNode.dataset.semanticKey,
        offsetFromTop: fallbackNode.getBoundingClientRect().top - containerTop,
      };
    }
    return null;
  }, []);

  const clearPendingInteractionAnchor = useCallback(() => {
    if (pendingInteractionAnchorFrameRef.current !== null) {
      cancelAnimationFrame(pendingInteractionAnchorFrameRef.current);
      pendingInteractionAnchorFrameRef.current = null;
    }
    pendingInteractionAnchorDeadlineRef.current = 0;
    pendingInteractionAnchorRef.current = null;
  }, []);

  const programmaticScrollDeadlineRef = useRef(0);

  const shouldSuppressInteractionDrivenSizeAdjustment = useCallback(
    () =>
      performance.now() < programmaticScrollDeadlineRef.current ||
      pendingPrependAnchorRef.current !== null ||
      (pendingInteractionAnchorRef.current !== null &&
        performance.now() < pendingInteractionAnchorDeadlineRef.current),
    []
  );

  const flushPendingUpdate = () => {
    rafIdRef.current = null;
    const pending = pendingUpdateRef.current;
    if (!pending) return;
    pendingUpdateRef.current = null;

    const derivedEntries = deriveConversationEntries({
      source: pending.source,
      scriptOutputCache: scriptOutputCacheRef.current,
    });

    setHasSetupScriptRun(derivedEntries.hasSetupScriptRun);
    setHasCleanupScriptRun(derivedEntries.hasCleanupScriptRun);
    setHasRunningProcess(derivedEntries.hasRunningProcess);
    setRunningActivityBase(derivedEntries.runningActivity);
    if (derivedEntries.hasRunningProcess && pending.addType !== 'historic') {
      setObservedActivityAt(Date.now());
    }
    setTokenUsageInfo(derivedEntries.latestTokenUsageInfo);

    const derivedTimeline = deriveConversationTimeline(
      derivedEntries.entries,
      prevEntriesRef.current,
      prevRowsRef.current,
      { collapseLastTurn: !derivedEntries.hasRunningProcess }
    );
    setBackgroundWaitMessage(derivedTimeline.backgroundWaitMessage);

    const isHistoricPrepend =
      pending.hasHistoricPrepend && !pending.isInitialLoad;

    const firstPrevKey = prevRowsRef.current[0]?.semanticKey;
    const shiftedFirstPrevIndex =
      firstPrevKey != null && prevRowsRef.current.length > 0
        ? derivedTimeline.rows.findIndex((r) => r.semanticKey === firstPrevKey)
        : -1;
    const prependedRowCount =
      shiftedFirstPrevIndex > 0 ? shiftedFirstPrevIndex : 0;

    if (
      prependedRowCount > 0 &&
      lastSettledTailStartIndexRef.current !== null
    ) {
      lastSettledTailStartIndexRef.current += prependedRowCount;
    }

    // History prepends and streaming patches are not new messages.
    if (
      !loading &&
      pending.addType === 'running' &&
      !isHistoricPrepend &&
      prependedRowCount === 0 &&
      derivedTimeline.displayEntries.length > prevEntriesRef.current.length &&
      !conversationVirtualizer.isAtBottom
    ) {
      onNewMessages?.();
    }

    if (
      (isHistoricPrepend || prependedRowCount > 0) &&
      !pending.isInitialLoad &&
      tanstackScrollRef.current
    ) {
      conversationVirtualizer.releaseBottomLock();
      const captured = captureTopVisibleRowAnchor(tanstackScrollRef.current);
      if (captured) {
        pendingPrependAnchorRef.current = {
          ...captured,
          jumpPasses: 0,
          measuredPasses: 0,
        };
      }
      lastHistoryLoadFinishedAtRef.current = performance.now();
    }

    prevEntriesRef.current = derivedTimeline.displayEntries;
    prevRowsRef.current = derivedTimeline.rows;

    setConversationRows(derivedTimeline.rows);
    setDataVersion((current) => current + 1);
    setEntries(derivedEntries.entries);

    if (
      pending.isInitialLoad ||
      (!isHistoricPrepend && prependedRowCount === 0)
    ) {
      scrollOnEntriesChangedRef.current?.(
        pending.addType,
        pending.isInitialLoad
      );
    }

    if (loading) {
      setLoading(pending.loading);
    }
  };

  const onTimelineUpdated = (
    source: ConversationTimelineSource,
    addType: AddEntryType,
    newLoading: boolean
  ) => {
    const prevPending = pendingUpdateRef.current;
    const resolvedAddType: AddEntryType =
      prevPending?.addType === 'initial'
        ? 'initial'
        : addType === 'historic' || prevPending?.hasHistoricPrepend
          ? 'historic'
          : addType;
    pendingUpdateRef.current = {
      source,
      addType: resolvedAddType,
      loading: newLoading,
      isInitialLoad:
        (prevPending?.isInitialLoad ?? false) || addType === 'initial',
      hasHistoricPrepend:
        (prevPending?.hasHistoricPrepend ?? false) || addType === 'historic',
    };

    if (addType === 'historic' && !pendingUpdateRef.current.isInitialLoad) {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      flushPendingUpdate();
      return;
    }

    if (rafIdRef.current === null) {
      rafIdRef.current = requestAnimationFrame(flushPendingUpdate);
    }
  };

  const { isFirstTurn, isLoadingHistory, hasMoreHistory, loadMoreHistory } =
    useConversationHistory({
      attempt,
      onTimelineUpdated,
      scopeKey: conversationScopeKey,
    });

  const prevEntriesRef = useRef<DisplayEntry[]>([]);
  const prevRowsRef = useRef<ConversationRow[]>([]);

  const hasActiveStreamingTurn = useMemo(
    () =>
      hasRunningProcess ||
      conversationRows.some((row) => row.rowFamily === 'loading'),
    [conversationRows, hasRunningProcess]
  );

  const candidateFirstUnvirtualizedRowIndex = useMemo(() => {
    const firstTailRowIndex = Math.max(
      conversationRows.length - ALWAYS_UNVIRTUALIZED_TAIL_ROWS,
      0
    );

    if (!hasActiveStreamingTurn) {
      return firstTailRowIndex;
    }

    for (let index = conversationRows.length - 1; index >= 0; index -= 1) {
      if (conversationRows[index]?.isUserMessage) {
        return Math.min(index, firstTailRowIndex);
      }
    }

    return firstTailRowIndex;
  }, [conversationRows, hasActiveStreamingTurn]);

  const streamingFirstUnvirtualizedRowIndex = useMemo(() => {
    const lastSettledTailStartIndex = lastSettledTailStartIndexRef.current;
    if (lastSettledTailStartIndex == null) {
      return candidateFirstUnvirtualizedRowIndex;
    }

    return Math.min(
      lastSettledTailStartIndex,
      candidateFirstUnvirtualizedRowIndex
    );
  }, [candidateFirstUnvirtualizedRowIndex]);

  useEffect(() => {
    if (!hasActiveStreamingTurn) {
      lastSettledTailStartIndexRef.current =
        candidateFirstUnvirtualizedRowIndex;
    }
  }, [candidateFirstUnvirtualizedRowIndex, hasActiveStreamingTurn]);

  const firstUnvirtualizedRowIndex = hasActiveStreamingTurn
    ? streamingFirstUnvirtualizedRowIndex
    : candidateFirstUnvirtualizedRowIndex;

  const virtualizedRows = useMemo(
    () => conversationRows.slice(0, firstUnvirtualizedRowIndex),
    [conversationRows, firstUnvirtualizedRowIndex]
  );

  const unvirtualizedTailRows = useMemo(
    () => conversationRows.slice(firstUnvirtualizedRowIndex),
    [conversationRows, firstUnvirtualizedRowIndex]
  );

  const conversationVirtualizer = useConversationVirtualizer({
    rows: virtualizedRows,
    totalRowCount: conversationRows.length,
    scrollContainerRef: tanstackScrollRef,
    listContainerRef: virtualizedListRef,
    tailContainerRef: unvirtualizedTailRef,
    onAtBottomChange,
    shouldSuppressSizeAdjustment: shouldSuppressInteractionDrivenSizeAdjustment,
  });

  const { virtualItems, totalSize, measureElement } = conversationVirtualizer;

  const runInteractionAnchorCorrection = useCallback(() => {
    pendingInteractionAnchorFrameRef.current = null;

    const anchor = pendingInteractionAnchorRef.current;
    const activeScrollContainer = tanstackScrollRef.current;
    if (!anchor || !activeScrollContainer || !anchor.element.isConnected) {
      clearPendingInteractionAnchor();
      return;
    }

    const currentTop = anchor.element.getBoundingClientRect().top;
    const delta = currentTop - anchor.top;
    if (Math.abs(delta) >= 0.5) {
      conversationVirtualizer.setScrollTopImmediate(
        activeScrollContainer.scrollTop + delta
      );
    }

    if (performance.now() < pendingInteractionAnchorDeadlineRef.current) {
      pendingInteractionAnchorFrameRef.current = requestAnimationFrame(
        runInteractionAnchorCorrection
      );
      return;
    }

    clearPendingInteractionAnchor();
  }, [clearPendingInteractionAnchor, conversationVirtualizer]);

  const handleConversationClickCapture = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const trigger = target.closest<HTMLElement>(
        'button, summary, [role="button"], [data-scroll-anchor-target]'
      );
      if (!trigger || trigger.closest('[data-scroll-anchor-ignore]')) return;

      const scrollContainer = tanstackScrollRef.current;
      if (!scrollContainer || !scrollContainer.contains(trigger)) return;

      clearPendingInteractionAnchor();
      pendingInteractionAnchorRef.current = {
        element: trigger,
        top: trigger.getBoundingClientRect().top,
      };

      pendingInteractionAnchorDeadlineRef.current = performance.now() + 250;
      pendingInteractionAnchorFrameRef.current = requestAnimationFrame(
        runInteractionAnchorCorrection
      );
    },
    [clearPendingInteractionAnchor, runInteractionAnchorCorrection]
  );

  useLayoutEffect(() => {
    const anchor = pendingPrependAnchorRef.current;
    const scrollEl = tanstackScrollRef.current;
    if (!anchor || !scrollEl) return;

    const rowNodes = scrollEl.querySelectorAll<HTMLElement>(
      '[data-row-index][data-semantic-key]'
    );
    let anchorNode: HTMLElement | null = null;
    for (const node of rowNodes) {
      if (node.dataset.semanticKey === anchor.semanticKey) {
        anchorNode = node;
        break;
      }
    }

    if (!anchorNode) {
      const anchorIndex = conversationRows.findIndex(
        (row) => row.semanticKey === anchor.semanticKey
      );
      if (
        anchorIndex < 0 ||
        anchorIndex >= virtualizedRows.length ||
        anchor.jumpPasses >= 3
      ) {
        pendingPrependAnchorRef.current = null;
        return;
      }

      const rowStart =
        conversationVirtualizer.getRowStartOffset(anchorIndex) ?? 0;
      const listOffsetTop = virtualizedListRef.current?.offsetTop ?? 0;
      const targetScrollTop = Math.max(
        0,
        listOffsetTop + rowStart - anchor.offsetFromTop
      );
      anchor.jumpPasses += 1;
      conversationVirtualizer.setScrollTopImmediate(targetScrollTop);
      setPrependLayoutTick((tick) => tick + 1);
      return;
    }

    const containerTop = scrollEl.getBoundingClientRect().top;
    const currentOffset = anchorNode.getBoundingClientRect().top - containerTop;
    const delta = currentOffset - anchor.offsetFromTop;
    if (Math.abs(delta) >= 0.5) {
      conversationVirtualizer.setScrollTopImmediate(scrollEl.scrollTop + delta);
    }

    if (
      anchor.measuredPasses < 6 &&
      (anchor.measuredPasses < 2 ||
        Math.abs(delta) >= 0.5 ||
        conversationVirtualizer.hasPendingMeasurements())
    ) {
      anchor.measuredPasses += 1;
      setPrependLayoutTick((tick) => tick + 1);
      return;
    }

    pendingPrependAnchorRef.current = null;
  }, [
    conversationRows,
    conversationVirtualizer,
    dataVersion,
    prependLayoutTick,
    virtualItems,
    virtualizedRows.length,
  ]);

  // NOTE: Do NOT call conversationVirtualizer.virtualizer.measure() when
  // firstUnvirtualizedRowIndex changes. measure() wipes ALL cached item sizes,
  // triggering a massive re-measurement storm and multi-second jitter.
  // TanStack Virtual handles count changes automatically via getItemKey.

  const scrollToAbsoluteIndex = useCallback(
    (
      index: number,
      align: 'start' | 'center' | 'end' = 'start',
      behavior: 'auto' | 'smooth' = 'smooth'
    ): boolean => {
      if (index < 0 || index >= conversationRows.length) return false;

      const scrollEl = tanstackScrollRef.current;
      if (!scrollEl) return false;

      const targetNode = scrollEl.querySelector<HTMLElement>(
        `[data-row-index="${index}"]`
      );

      if (targetNode) {
        let top = targetNode.offsetTop;

        if (align === 'center') {
          top =
            targetNode.offsetTop -
            scrollEl.clientHeight / 2 +
            targetNode.offsetHeight / 2;
        } else if (align === 'end') {
          top =
            targetNode.offsetTop -
            scrollEl.clientHeight +
            targetNode.offsetHeight;
        }

        const requestedTop = Math.max(0, top);
        let maxScrollable = scrollEl.scrollHeight - scrollEl.clientHeight;
        const deficit = requestedTop - maxScrollable;

        if (deficit > 1 && align === 'start' && planRevealSpacerRef.current) {
          conversationVirtualizer.releaseBottomLock();
          planRevealSpacerRef.current.style.height = `${Math.ceil(deficit)}px`;
          maxScrollable = scrollEl.scrollHeight - scrollEl.clientHeight;
        }

        scrollEl.scrollTo({
          top: Math.min(requestedTop, maxScrollable),
          behavior,
        });
        return true;
      }

      if (index < virtualizedRows.length) {
        conversationVirtualizer.scrollToIndex(index, { align, behavior });
        return true;
      }

      return false;
    },
    [conversationRows.length, conversationVirtualizer, virtualizedRows.length]
  );

  const scrollToBottomAndClearSpacer = useCallback(
    (behavior?: 'auto' | 'smooth') => {
      if (planRevealSpacerRef.current) {
        planRevealSpacerRef.current.style.height = '0px';
      }
      conversationVirtualizer.scrollToBottom(behavior);
    },
    [conversationVirtualizer]
  );

  const handleLoadOlderMessages = useCallback(() => {
    if (!hasMoreHistory || isLoadingHistory || loading) return;
    conversationVirtualizer.releaseBottomLock();
    void loadMoreHistory();
  }, [
    conversationVirtualizer,
    hasMoreHistory,
    isLoadingHistory,
    loadMoreHistory,
    loading,
  ]);

  const handleScrollContainerWheel = useCallback(
    (event: WheelEvent<HTMLDivElement>) => {
      if (event.deltaY >= 0 || !hasMoreHistory || isLoadingHistory || loading) {
        return;
      }
      if (performance.now() - lastHistoryLoadFinishedAtRef.current < 220) {
        return;
      }
      const scrollEl = tanstackScrollRef.current;
      if (scrollEl && scrollEl.scrollTop <= 32) {
        handleLoadOlderMessages();
      }
    },
    [handleLoadOlderMessages, hasMoreHistory, isLoadingHistory, loading]
  );

  const scrollExecutor = useScrollCommandExecutor({
    virtualizer: conversationVirtualizer.virtualizer,
    itemCount: conversationRows.length,
    dataVersion,
    checkIsAtBottom: conversationVirtualizer.checkIsAtBottom,
    scrollToBottom: scrollToBottomAndClearSpacer,
    scrollToAbsoluteIndex,
  });
  scrollOnEntriesChangedRef.current = scrollExecutor.onEntriesChanged;

  // Nothing new for a while during a run: usually the model (or the router
  // retrying a rate limit) hasn't answered yet. Say so instead of "working" —
  // unless a command is still running, which is the agent working, not the
  // model being slow.
  const runningToolLabel = useMemo(() => {
    const entries = conversationRows.map((row) => row.entry);
    // Captain chat keeps its current status behaviour.
    return getRunningToolLabel(
      attempt.kind === 'orchestrator' ? entries : withoutLoading(entries)
    );
  }, [conversationRows, attempt.kind]);
  const toolRunning = runningToolLabel !== null;
  const [isWaitingForModel, setIsWaitingForModel] = useState(false);
  useEffect(() => {
    setIsWaitingForModel(false);
    if (!hasRunningProcess || toolRunning) return;
    const timer = window.setTimeout(
      () => setIsWaitingForModel(true),
      WAITING_FOR_MODEL_MS
    );
    return () => window.clearTimeout(timer);
  }, [hasRunningProcess, toolRunning, dataVersion]);

  const runningActivity = useMemo<AgentActivity | null>(() => {
    if (!hasRunningProcess || !runningActivityBase) return null;
    let lastActivityAt =
      runningActivityBase.lastEntryAt ?? runningActivityBase.startedAt;
    if (observedActivityAt !== null && observedActivityAt > lastActivityAt) {
      lastActivityAt = observedActivityAt;
    }
    return {
      startedAt: runningActivityBase.startedAt,
      lastActivityAt: Math.max(lastActivityAt, runningActivityBase.startedAt),
    };
  }, [hasRunningProcess, runningActivityBase, observedActivityAt]);

  const backgroundWait = parseBackgroundWait(backgroundWaitMessage);

  // Determine if there are entries to show placeholders
  const hasEntries = conversationRows.length > 0;

  // Show placeholders only if script not configured AND not already run AND
  // first turn. A captain has no repo checkout, so scripts don't apply.
  const isCaptain = attempt.kind === 'orchestrator';
  const activeTurnFocus = useMemo(
    () =>
      isCaptain
        ? null
        : getActiveTurnFocus(conversationRows.map((row) => row.entry)),
    [conversationRows, isCaptain]
  );
  const runningTurn = useRunningTurn(attempt.session?.id);
  const telemetry = useLiveTelemetry(!isCaptain && !!runningTurn);
  const turn =
    runningTurn &&
    withTelemetry(
      runningTurn,
      telemetry.isError ? undefined : telemetry.data?.[attempt.id]
    );
  // A crew row always leads with the turn; the rest follows it.
  const crewTurn = isCaptain ? undefined : turn;
  const hasStep = !!(crewTurn?.activity || crewTurn?.inference);
  const radio = !!useContext(CrewTranscript);
  const showSetupPlaceholder =
    !isCaptain && !hasSetupScript && !hasSetupScriptRun && hasEntries;
  const showCleanupPlaceholder =
    !isCaptain &&
    !hasCleanupScript &&
    !hasCleanupScriptRun &&
    !hasRunningProcess &&
    hasEntries &&
    isFirstTurn;

  // Expose scroll functionality via ref — delegates to TanStack Virtual
  const scrollToPreviousUserMessage = useCallback(() => {
    conversationVirtualizer.releaseBottomLock();

    const scrollEl = tanstackScrollRef.current;
    if (!scrollEl || conversationRows.length === 0) return;

    const containerTop = scrollEl.getBoundingClientRect().top;
    const rowNodes = Array.from(
      scrollEl.querySelectorAll<HTMLElement>('[data-row-index]')
    );

    let firstVisibleIndex = conversationRows.length - 1;

    for (const node of rowNodes) {
      const rect = node.getBoundingClientRect();
      if (rect.bottom <= containerTop + 1) continue;
      const indexAttr = node.dataset.rowIndex;
      if (!indexAttr) continue;
      const parsedIndex = Number.parseInt(indexAttr, 10);
      if (!Number.isFinite(parsedIndex)) continue;
      firstVisibleIndex = parsedIndex;
      break;
    }

    const targetIndex = findPreviousUserMessageIndex(
      conversationRows,
      firstVisibleIndex
    );

    if (targetIndex < 0) return;

    programmaticScrollDeadlineRef.current = performance.now() + 1000;

    let attempts = 0;
    const maxAttempts = 6;

    const correctScroll = () => {
      if (attempts >= maxAttempts) return;
      attempts++;

      programmaticScrollDeadlineRef.current = performance.now() + 500;

      const node = scrollEl.querySelector<HTMLElement>(
        `[data-row-index="${targetIndex}"]`
      );
      if (!node) {
        if (attempts === 1) {
          conversationVirtualizer.scrollToIndex(targetIndex, {
            align: 'start',
            behavior: 'auto',
          });
        }
        requestAnimationFrame(correctScroll);
        return;
      }

      const nodeRect = node.getBoundingClientRect();
      const contRect = scrollEl.getBoundingClientRect();
      const delta = nodeRect.top - contRect.top;

      if (Math.abs(delta) < 2) return;

      scrollEl.scrollTop += delta;
      requestAnimationFrame(correctScroll);
    };

    correctScroll();
  }, [conversationRows, conversationVirtualizer]);

  useImperativeHandle(
    ref,
    () => ({
      scrollToPreviousUserMessage: () => {
        scrollToPreviousUserMessage();
      },
      scrollToBottom: (behavior = 'smooth') => {
        scrollToBottomAndClearSpacer(behavior);
      },
      adjustScrollBy: (delta) => {
        if (Math.abs(delta) < 0.5) return;
        const scrollElement = tanstackScrollRef.current;
        if (!scrollElement) return;
        conversationVirtualizer.setScrollTopImmediate(
          scrollElement.scrollTop + delta
        );
      },
      getScrollElement: () => tanstackScrollRef.current,
      scrollToEntryByPatchKey: (patchKey: string) => {
        const targetIndex = conversationRows.findIndex(
          (row) => row.entry.patchKey === patchKey
        );
        if (targetIndex < 0) return;

        const scrollEl = tanstackScrollRef.current;
        if (!scrollEl) return;

        conversationVirtualizer.releaseBottomLock();
        programmaticScrollDeadlineRef.current = performance.now() + 1000;

        // Initial scroll via scrollToAbsoluteIndex which handles both
        // virtualized and unvirtualized (tail) rows correctly.
        scrollToAbsoluteIndex(targetIndex, 'start', 'auto');

        // Correction loop: after the virtualizer lays out the target
        // row, its actual size may differ from the estimate, so we
        // iteratively adjust until the row is at the container top.
        let attempts = 0;
        const maxAttempts = 5;

        const correctScroll = () => {
          if (attempts >= maxAttempts) return;
          attempts++;

          programmaticScrollDeadlineRef.current = performance.now() + 500;

          const node = scrollEl.querySelector<HTMLElement>(
            `[data-row-index="${targetIndex}"]`
          );
          if (!node) {
            requestAnimationFrame(correctScroll);
            return;
          }

          const nodeRect = node.getBoundingClientRect();
          const contRect = scrollEl.getBoundingClientRect();
          const delta = nodeRect.top - contRect.top;

          if (Math.abs(delta) < 2) return;

          scrollEl.scrollTop += delta;
          requestAnimationFrame(correctScroll);
        };

        requestAnimationFrame(correctScroll);
      },
      getVisibleUserMessagePatchKey: () => {
        const scrollEl = tanstackScrollRef.current;
        if (!scrollEl || conversationRows.length === 0) return null;

        const containerTop = scrollEl.getBoundingClientRect().top;
        const rowNodes = Array.from(
          scrollEl.querySelectorAll<HTMLElement>('[data-row-index]')
        );

        let firstVisibleIndex = conversationRows.length - 1;

        for (const node of rowNodes) {
          const rect = node.getBoundingClientRect();
          if (rect.bottom <= containerTop + 1) continue;
          const indexAttr = node.dataset.rowIndex;
          if (!indexAttr) continue;
          const parsedIndex = Number.parseInt(indexAttr, 10);
          if (!Number.isFinite(parsedIndex)) continue;
          firstVisibleIndex = parsedIndex;
          break;
        }

        // Find the nearest user message at or before the first visible index
        for (let i = firstVisibleIndex; i >= 0; i--) {
          if (conversationRows[i].isUserMessage) {
            return conversationRows[i].entry.patchKey;
          }
        }
        return null;
      },
    }),
    [
      conversationRows,
      conversationVirtualizer,
      scrollToAbsoluteIndex,
      scrollToBottomAndClearSpacer,
      scrollToPreviousUserMessage,
    ]
  );

  const showLoader = loading && conversationRows.length === 0;
  const showEmptyState =
    !loading && !hasRunningProcess && conversationRows.length === 0;

  useEffect(() => {
    return () => {
      clearPendingInteractionAnchor();
    };
  }, [clearPendingInteractionAnchor]);

  return (
    <ApprovalFormProvider>
      <div className="relative flex flex-col h-full overflow-hidden">
        {showLoader && (
          <div
            className="absolute inset-0 z-10 flex flex-col gap-4 px-double pt-8"
            role="status"
            aria-label={t('states.loading')}
          >
            <div className="flex items-center gap-2">
              <div className="size-8 animate-pulse rounded-full bg-foreground/10" />
              <div className="h-3 w-32 animate-pulse rounded-full bg-foreground/[0.08]" />
            </div>
            <div className="ml-auto h-10 w-3/4 animate-pulse rounded-lg bg-foreground/[0.07]" />
            <div className="h-16 w-4/5 animate-pulse rounded-lg bg-foreground/[0.06]" />
            <div className="h-12 w-2/3 animate-pulse rounded-lg bg-foreground/[0.05]" />
          </div>
        )}
        <div
          ref={tanstackScrollRef}
          className="relative min-h-0 flex-1 overflow-y-auto scrollbar-none"
          style={{ overflowAnchor: 'none', contain: 'strict' }}
          onClickCapture={handleConversationClickCapture}
          onWheel={handleScrollContainerWheel}
        >
          <div className="pt-2">
            {showSetupPlaceholder && (
              <div className="my-base px-double">
                <RadioScript radio={radio} configurable={canConfigure}>
                  <ChatScriptPlaceholder
                    type="setup"
                    onConfigure={
                      canConfigure ? handleConfigureSetup : undefined
                    }
                  />
                </RadioScript>
              </div>
            )}
          </div>

          {(hasMoreHistory || isLoadingHistory) && !showLoader && (
            <div className="flex h-10 items-center justify-center px-double">
              {isLoadingHistory ? (
                <span className="text-xs text-low animate-pulse">
                  {t('conversation.loadingEarlierMessages', {
                    defaultValue: 'Đang tải tin nhắn cũ...',
                  })}
                </span>
              ) : (
                <button
                  type="button"
                  data-scroll-anchor-ignore
                  onClick={handleLoadOlderMessages}
                  className="rounded-full border border-border bg-secondary/40 px-3 py-1 text-xs text-low transition-colors hover:bg-secondary hover:text-normal"
                >
                  {t('conversation.loadEarlierMessages', {
                    defaultValue: 'Tải thêm tin nhắn cũ',
                  })}
                </button>
              )}
            </div>
          )}

          {showEmptyState && (
            <div className="flex min-h-full items-center justify-center px-double py-12">
              <div className="mx-auto flex max-w-md flex-col items-center gap-2 text-center">
                <div className="relative mb-2 flex size-14 items-center justify-center rounded-full border border-brand/25 bg-brand/[0.08] text-brand">
                  <span className="absolute inset-0 animate-ping rounded-full border border-brand/20 motion-reduce:animate-none" />
                  <LighthouseIcon
                    className="relative size-7"
                    weight="duotone"
                  />
                </div>
                <p className="text-sm font-medium text-normal">
                  {t('conversation.emptyTitle', {
                    defaultValue: 'What would you like to build?',
                  })}
                </p>
                <p className="text-sm text-low">
                  {t('conversation.emptyDescription')}
                </p>
              </div>
            </div>
          )}

          {virtualizedRows.length > 0 && (
            <div
              ref={virtualizedListRef}
              style={{
                height: `${totalSize}px`,
                width: '100%',
                position: 'relative',
              }}
            >
              {virtualItems.map((virtualItem) => {
                const row = virtualizedRows[virtualItem.index];
                if (!row) return null;
                return (
                  <div
                    key={row.semanticKey}
                    data-index={virtualItem.index}
                    data-row-index={virtualItem.index}
                    data-semantic-key={row.semanticKey}
                    ref={measureElement}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${virtualItem.start}px)`,
                    }}
                  >
                    {renderRowContent(row.entry, attempt, resetAction, repos)}
                  </div>
                );
              })}
            </div>
          )}

          <div ref={unvirtualizedTailRef}>
            {unvirtualizedTailRows.map((row, tailIndex) => {
              const rowIndex = firstUnvirtualizedRowIndex + tailIndex;
              return (
                <div
                  key={row.semanticKey}
                  data-row-index={rowIndex}
                  data-semantic-key={row.semanticKey}
                >
                  {renderRowContent(row.entry, attempt, resetAction, repos)}
                </div>
              );
            })}
          </div>

          {/* Plan-reveal spacer: provides extra scroll room so plan-reveal
              can align the plan entry to the top of the viewport. Height is set
              imperatively in scrollToAbsoluteIndex and cleared on scrollToBottom. */}
          <div ref={planRevealSpacerRef} style={{ height: 0 }} />

          <OutgoingMessage
            sessionId={attempt.session?.id}
            scroll={scrollToBottomAndClearSpacer}
          />
          {(hasEntries || hasRunningProcess) && (
            <div
              className="@container flex h-10 items-center gap-1.5 px-double text-[13px] text-low"
              role="status"
            >
              {hasRunningProcess && (
                <div className="flex min-w-0 max-w-full items-center gap-1.5">
                  <HexBeaconIndicator
                    heartbeatCount={runningActivityBase?.heartbeatCount ?? 0}
                    stale={
                      runningActivity
                        ? isStale(runningActivity, Date.now())
                        : false
                    }
                  />
                  {/* Fixed two-line budget: tools toggling must not move it. */}
                  <div
                    className={`flex min-w-0 ${hasStep ? 'items-center gap-1.5 [&>button]:max-w-full [&>button]:shrink-0' : 'flex-col @[640px]:flex-row @[640px]:items-center @[640px]:gap-1.5'}`}
                  >
                    {crewTurn && (
                      <ConversationStatus
                        turn={crewTurn}
                        captain={false}
                        details={[
                          activeTurnFocus,
                          runningToolLabel,
                          backgroundWaitMessage,
                        ]}
                      />
                    )}
                    {/* ponytail: under 480px the step wins; the rest is in the popover. */}
                    <div
                      className={`min-w-0 items-center gap-1.5 empty:hidden ${hasStep ? 'hidden shrink-[100] @[480px]:flex' : 'flex'}`}
                    >
                      <StatusExtras
                        crew={!!crewTurn}
                        hasStep={hasStep}
                        toolRunning={toolRunning}
                        runningToolLabel={runningToolLabel}
                        activeTurnFocus={activeTurnFocus}
                        backgroundWaitMessage={backgroundWaitMessage}
                        backgroundWait={backgroundWait}
                        isWaitingForModel={isWaitingForModel}
                      >
                        <ConversationStatus turn={turn} captain={isCaptain} />
                      </StatusExtras>
                    </div>
                  </div>
                  {runningActivity && (
                    <AgentActivityIndicator
                      activity={runningActivity}
                      compact
                      hideElapsed={!!crewTurn}
                      className="shrink-0"
                    />
                  )}
                </div>
              )}
            </div>
          )}

          {/* Footer placeholder */}
          <div className="pb-2">
            {showCleanupPlaceholder && (
              <div className="my-base px-double">
                <RadioScript radio={radio} configurable={canConfigure}>
                  <ChatScriptPlaceholder
                    type="cleanup"
                    onConfigure={
                      canConfigure ? handleConfigureCleanup : undefined
                    }
                  />
                </RadioScript>
              </div>
            )}
          </div>
        </div>
        <CrewReports key={attempt.id} workspace={attempt.id} />
        <CrewLiveBar workspace={attempt.id} />
      </div>
    </ApprovalFormProvider>
  );
});

export default ConversationList;

function RadioScript({
  radio,
  configurable,
  children,
}: {
  radio: boolean;
  configurable: boolean;
  children: React.ReactNode;
}) {
  if (!radio) return <>{children}</>;
  if (!configurable) return null;
  return (
    <details className="lf-log">
      <summary>Cấu hình script</summary>
      {children}
    </details>
  );
}
