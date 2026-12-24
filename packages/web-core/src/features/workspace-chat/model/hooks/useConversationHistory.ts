import {
  BaseCodingAgent,
  ExecutionProcess,
  ExecutionProcessStatus,
  PatchType,
} from 'shared/types';
import { useExecutionProcessesContext } from '@/shared/hooks/useExecutionProcessesContext';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { streamJsonPatchEntries } from '@/shared/lib/streamJsonPatchEntries';
import type {
  AddEntryType,
  ConversationTimelineSource,
  ExecutionProcessStateStore,
  PatchTypeWithKey,
  PromptUsage,
  UseConversationHistoryParams,
} from '@/shared/hooks/useConversationHistory/types';

// Result type for the new UI's conversation history hook
export interface UseConversationHistoryResult {
  /** Whether the conversation only has a single coding agent turn (no follow-ups) */
  isFirstTurn: boolean;
  /** Whether background batches are still loading older history entries */
  isLoadingHistory: boolean;
  /** Whether older historic execution processes remain unloaded */
  hasMoreHistory: boolean;
  /** Load the next batch of older historic execution processes on demand */
  loadMoreHistory: () => Promise<void>;
}
import {
  MIN_INITIAL_ENTRIES,
  REMAINING_BATCH_SIZE,
} from '@/shared/hooks/useConversationHistory/constants';

const loadEntriesForHistoricExecutionProcess = (
  executionProcess: ExecutionProcess,
  signal?: AbortSignal,
  preview?: (entries: PatchTypeWithKey[]) => void
) => {
  let url = '';
  if (executionProcess.executor_action.typ.type === 'ScriptRequest') {
    url = `/api/execution-processes/${executionProcess.id}/raw-logs/ws`;
  } else {
    url = `/api/execution-processes/${executionProcess.id}/normalized-logs/ws`;
  }

  return new Promise<PatchTypeWithKey[]>((resolve) => {
    const mapEntries = (entries: PatchType[], ids?: readonly number[]) =>
      entries.map((entry, i) =>
        patchWithKey(entry, executionProcess.id, ids?.[i] ?? i)
      );
    let partial: PatchTypeWithKey[] = [];
    const abort = () => {
      controller.close();
      resolve([]);
    };
    const controller = streamJsonPatchEntries<PatchType>(url, {
      onEntries: preview
        ? (entries, ids) => {
            if (!entries.length || partial.length || signal?.aborted) return;
            partial = mapEntries(entries, ids);
            preview(partial);
          }
        : undefined,
      keyedEntries:
        executionProcess.executor_action.typ.type !== 'ScriptRequest',
      onFinished: (allEntries, ids) => {
        signal?.removeEventListener('abort', abort);
        controller.close();
        resolve(mapEntries(allEntries, ids));
      },
      onError: (err) => {
        console.warn(
          `Error loading entries for historic execution process ${executionProcess.id}`,
          err
        );
        signal?.removeEventListener('abort', abort);
        controller.close();
        resolve(partial);
      },
    });
    signal?.addEventListener('abort', abort, { once: true });
  });
};

const patchWithKey = (
  patch: PatchType,
  executionProcessId: string,
  index: number
) => {
  return {
    ...patch,
    patchKey: `${executionProcessId}:${index}`,
    executionProcessId,
  };
};

export const useConversationHistory = ({
  onTimelineUpdated,
  scopeKey,
}: UseConversationHistoryParams): UseConversationHistoryResult => {
  const { executionProcessesVisible: executionProcessesRaw, isLoading } =
    useExecutionProcessesContext();
  const executionProcesses = useRef<ExecutionProcess[]>(executionProcessesRaw);
  const displayedExecutionProcesses = useRef<ExecutionProcessStateStore>({});
  const promptUsage = useRef<PromptUsage[]>([]);
  const loadedInitialEntries = useRef(false);
  const emittedEmptyInitialRef = useRef(false);
  const streams = useRef(new Map<string, AbortController>());
  const onTimelineUpdatedRef = useRef<
    UseConversationHistoryParams['onTimelineUpdated'] | null
  >(null);
  const previousStatusMapRef = useRef<Map<string, ExecutionProcessStatus>>(
    new Map()
  );
  const [isLoadingHistoryState, setIsLoadingHistory] = useState(false);
  const [hasMoreHistoryState, setHasMoreHistory] = useState(false);
  const loadingMoreRef = useRef(false);

  const computeHasMoreHistory = useCallback(() => {
    const processes = executionProcesses.current ?? [];
    const current = displayedExecutionProcesses.current;
    return processes.some(
      (p) => p.status !== ExecutionProcessStatus.running && !current[p.id]
    );
  }, []);

  // Derive whether this is the first turn (no follow-up processes exist)
  const isFirstTurn = useMemo(() => {
    const codingAgentProcessCount = executionProcessesRaw.filter(
      (ep) =>
        ep.executor_action.typ.type === 'CodingAgentInitialRequest' ||
        ep.executor_action.typ.type === 'CodingAgentFollowUpRequest'
    ).length;
    return codingAgentProcessCount <= 1;
  }, [executionProcessesRaw]);

  const mergeIntoDisplayed = (
    mutator: (state: ExecutionProcessStateStore) => void
  ) => {
    const state = displayedExecutionProcesses.current;
    mutator(state);
  };

  // The hook owns transport, loading, and reconciliation.
  // It emits a source model that later derivation layers can transform further.

  const buildTimelineSource = useCallback(
    (
      executionProcessState: ExecutionProcessStateStore
    ): ConversationTimelineSource => ({
      executionProcessState,
      liveExecutionProcesses: executionProcesses.current,
      promptUsage: promptUsage.current,
    }),
    []
  );

  useEffect(() => {
    onTimelineUpdatedRef.current = onTimelineUpdated;
  }, [onTimelineUpdated]);

  // Keep executionProcesses up to date
  useEffect(() => {
    executionProcesses.current = executionProcessesRaw.filter(
      (ep) =>
        ep.run_reason === 'setupscript' ||
        ep.run_reason === 'cleanupscript' ||
        ep.run_reason === 'archivescript' ||
        ep.run_reason === 'codingagent'
    );
  }, [executionProcessesRaw]);

  const flattenEntries = (
    executionProcessState: ExecutionProcessStateStore
  ): PatchTypeWithKey[] => {
    return Object.values(executionProcessState)
      .filter(
        (p) =>
          p.executionProcess.executor_action.typ.type ===
            'CodingAgentFollowUpRequest' ||
          p.executionProcess.executor_action.typ.type ===
            'CodingAgentInitialRequest' ||
          p.executionProcess.executor_action.typ.type === 'ReviewRequest'
      )
      .sort(
        (a, b) =>
          new Date(
            a.executionProcess.created_at as unknown as string
          ).getTime() -
          new Date(b.executionProcess.created_at as unknown as string).getTime()
      )
      .flatMap((p) => p.entries);
  };

  const getActiveAgentProcesses = (): ExecutionProcess[] => {
    return (
      executionProcesses?.current.filter(
        (p) =>
          p.status === ExecutionProcessStatus.running &&
          p.run_reason !== 'devserver'
      ) ?? []
    );
  };

  const emitEntries = useCallback(
    (
      executionProcessState: ExecutionProcessStateStore,
      addEntryType: AddEntryType,
      loading: boolean
    ) => {
      const timelineSource = buildTimelineSource(executionProcessState);
      let modifiedAddEntryType = addEntryType;

      const latestEntry = Object.values(executionProcessState)
        .sort(
          (a, b) =>
            new Date(
              a.executionProcess.created_at as unknown as string
            ).getTime() -
            new Date(
              b.executionProcess.created_at as unknown as string
            ).getTime()
        )
        .flatMap((processState) => processState.entries)
        .at(-1);

      if (
        latestEntry?.type === 'NORMALIZED_ENTRY' &&
        latestEntry.content.entry_type.type === 'tool_use' &&
        latestEntry.content.entry_type.tool_name === 'ExitPlanMode'
      ) {
        modifiedAddEntryType = 'plan';
      }

      onTimelineUpdatedRef.current?.(
        timelineSource,
        modifiedAddEntryType,
        loading
      );
    },
    [buildTimelineSource]
  );

  // This emits its own events as they are streamed
  const loadRunningAndEmit = useCallback(
    (
      executionProcess: ExecutionProcess,
      signal: AbortSignal
    ): Promise<void> => {
      return new Promise((resolve, reject) => {
        let url = '';
        if (executionProcess.executor_action.typ.type === 'ScriptRequest') {
          url = `/api/execution-processes/${executionProcess.id}/raw-logs/ws`;
        } else {
          url = `/api/execution-processes/${executionProcess.id}/normalized-logs/ws`;
        }
        const controller = streamJsonPatchEntries<PatchType>(url, {
          keyedEntries:
            executionProcess.executor_action.typ.type !== 'ScriptRequest',
          onEntries(entries, ids) {
            if (signal.aborted) return;
            const patchesWithKey = entries.map((entry, index) =>
              patchWithKey(entry, executionProcess.id, ids?.[index] ?? index)
            );
            mergeIntoDisplayed((state) => {
              state[executionProcess.id] = {
                executionProcess,
                entries: patchesWithKey,
              };
            });
            emitEntries(displayedExecutionProcesses.current, 'running', false);
          },
          onFinished: () => {
            signal.removeEventListener('abort', abort);
            if (signal.aborted) return;
            emitEntries(displayedExecutionProcesses.current, 'running', false);
            controller.close();
            resolve();
          },
          onError: () => {
            signal.removeEventListener('abort', abort);
            controller.close();
            reject();
          },
        });
        function abort() {
          controller.close();
          resolve();
        }
        signal.addEventListener('abort', abort, { once: true });
      });
    },
    [emitEntries]
  );

  // Sometimes it can take a few seconds for the stream to start, wrap the loadRunningAndEmit method
  const loadRunningAndEmitWithBackoff = useCallback(
    async (executionProcess: ExecutionProcess, signal: AbortSignal) => {
      for (let i = 0; i < 20 && !signal.aborted; i++) {
        try {
          await loadRunningAndEmit(executionProcess, signal);
          break;
        } catch (_) {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    },
    [loadRunningAndEmit]
  );

  const loadHistoricEntries = useCallback(
    async (
      signal: AbortSignal,
      maxEntries?: number
    ): Promise<ExecutionProcessStateStore> => {
      let firstPaint = true;
      const localDisplayedExecutionProcesses: ExecutionProcessStateStore = {};

      if (!executionProcesses?.current) return localDisplayedExecutionProcesses;

      for (const executionProcess of [
        ...executionProcesses.current,
      ].reverse()) {
        if (executionProcess.status === ExecutionProcessStatus.running)
          continue;

        if (signal.aborted) break;
        const previewTurn =
          firstPaint && executionProcess.run_reason === 'codingagent';
        const entries = await loadEntriesForHistoricExecutionProcess(
          executionProcess,
          signal,
          previewTurn
            ? (partial) => {
                // Don't block the first visible turn on Finished or older sockets.
                firstPaint = false;
                emitEntries(
                  {
                    ...displayedExecutionProcesses.current,
                    ...localDisplayedExecutionProcesses,
                    [executionProcess.id]: {
                      executionProcess,
                      entries: partial,
                    },
                  },
                  'initial',
                  false
                );
              }
            : undefined
        );
        if (signal.aborted) break;

        localDisplayedExecutionProcesses[executionProcess.id] = {
          executionProcess,
          entries,
        };

        if (previewTurn && entries.length) {
          firstPaint = false;
          emitEntries(
            {
              ...displayedExecutionProcesses.current,
              ...localDisplayedExecutionProcesses,
            },
            'initial',
            false
          );
        }
        if (
          maxEntries != null &&
          flattenEntries(localDisplayedExecutionProcesses).length > maxEntries
        ) {
          break;
        }
      }

      return localDisplayedExecutionProcesses;
    },
    [executionProcesses, emitEntries]
  );

  const loadRemainingEntriesInBatches = useCallback(
    async (batchSize: number): Promise<boolean> => {
      if (!executionProcesses?.current) return false;

      const target = displayedExecutionProcesses.current;
      let anyUpdated = false;
      let addedEntriesCount = 0;
      for (const executionProcess of [
        ...executionProcesses.current,
      ].reverse()) {
        const current = displayedExecutionProcesses.current;
        if (
          current[executionProcess.id] ||
          executionProcess.status === ExecutionProcessStatus.running
        )
          continue;

        const entries =
          await loadEntriesForHistoricExecutionProcess(executionProcess);
        if (target !== displayedExecutionProcesses.current) return false;
        if (
          !executionProcesses.current.some((p) => p.id === executionProcess.id)
        )
          continue;

        mergeIntoDisplayed((state) => {
          state[executionProcess.id] = {
            executionProcess,
            entries,
          };
        });

        anyUpdated = true;
        addedEntriesCount += entries.length;
        if (addedEntriesCount >= batchSize) {
          break;
        }
      }
      return anyUpdated;
    },
    [executionProcesses]
  );

  // Only fetch the lightweight ledger if the timeline omits older AGY turns.
  const usageSession = hasMoreHistoryState
    ? executionProcessesRaw.findLast((p) => {
        const action = p.executor_action.typ;
        return (
          action.type !== 'ScriptRequest' &&
          action.executor_config?.executor === BaseCodingAgent.ANTIGRAVITY
        );
      })?.session_id
    : undefined;
  useEffect(() => {
    if (!usageSession) return;
    const controller = new AbortController();
    void fetch(
      `/api/sessions/${encodeURIComponent(usageSession)}/prompt-usage`,
      { signal: controller.signal }
    )
      .then(async (response) => {
        if (!response.ok) return;
        const result: { data?: PromptUsage[] } = await response.json();
        if (controller.signal.aborted || !Array.isArray(result.data)) return;
        promptUsage.current = result.data;
        emitEntries(displayedExecutionProcesses.current, 'historic', false);
      })
      .catch(() => {
        /* Loaded snapshots remain available during reconnect. */
      });
    return () => controller.abort();
  }, [usageSession, emitEntries]);

  const loadMoreHistory = useCallback(async () => {
    if (loadingMoreRef.current || !loadedInitialEntries.current) return;
    if (!computeHasMoreHistory()) {
      setHasMoreHistory(false);
      return;
    }

    loadingMoreRef.current = true;
    setIsLoadingHistory(true);
    try {
      const updated = await loadRemainingEntriesInBatches(REMAINING_BATCH_SIZE);
      loadingMoreRef.current = false;
      setIsLoadingHistory(false);
      setHasMoreHistory(computeHasMoreHistory());
      if (updated) {
        emitEntries(displayedExecutionProcesses.current, 'historic', false);
      }
    } finally {
      if (loadingMoreRef.current) {
        loadingMoreRef.current = false;
        setIsLoadingHistory(false);
        setHasMoreHistory(computeHasMoreHistory());
      }
    }
  }, [computeHasMoreHistory, emitEntries, loadRemainingEntriesInBatches]);

  const ensureProcessVisible = useCallback((p: ExecutionProcess) => {
    mergeIntoDisplayed((state) => {
      if (!state[p.id]) {
        state[p.id] = {
          executionProcess: {
            id: p.id,
            session_id: p.session_id,
            created_at: p.created_at,
            updated_at: p.updated_at,
            executor_action: p.executor_action,
          },
          entries: [],
        };
      }
    });
  }, []);

  const idListKey = useMemo(
    () => executionProcessesRaw?.map((p) => p.id).join(','),
    [executionProcessesRaw]
  );

  const idStatusKey = useMemo(
    () => executionProcessesRaw?.map((p) => `${p.id}:${p.status}`).join(','),
    [executionProcessesRaw]
  );

  // Clean up entries for processes that have been removed (e.g., after reset)
  useEffect(() => {
    if (isLoading) return;
    const visibleProcessIds = new Set(executionProcessesRaw.map((p) => p.id));
    const displayedIds = Object.keys(displayedExecutionProcesses.current);
    let changed = false;

    for (const id of displayedIds) {
      if (!visibleProcessIds.has(id)) {
        delete displayedExecutionProcesses.current[id];
        changed = true;
      }
    }

    if (changed) {
      emitEntries(displayedExecutionProcesses.current, 'historic', false);
    }
  }, [idListKey, executionProcessesRaw, emitEntries, isLoading]);

  useEffect(() => {
    displayedExecutionProcesses.current = {};
    promptUsage.current = [];
    loadedInitialEntries.current = false;
    emittedEmptyInitialRef.current = false;
    loadingMoreRef.current = false;
    const activeStreams = streams.current;
    previousStatusMapRef.current.clear();
    setIsLoadingHistory(false);
    setHasMoreHistory(false);
    emitEntries(displayedExecutionProcesses.current, 'initial', true);
    return () => {
      for (const controller of activeStreams.values()) controller.abort();
      activeStreams.clear();
    };
  }, [scopeKey, emitEntries]);

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      if (loadedInitialEntries.current) return;

      if (isLoading) return;

      if (executionProcesses.current.length === 0) {
        if (emittedEmptyInitialRef.current) return;
        emittedEmptyInitialRef.current = true;
        setHasMoreHistory(false);
        emitEntries(displayedExecutionProcesses.current, 'initial', false);
        return;
      }

      emittedEmptyInitialRef.current = false;

      const allInitialEntries = await loadHistoricEntries(
        controller.signal,
        MIN_INITIAL_ENTRIES
      );
      if (controller.signal.aborted) return;
      loadedInitialEntries.current = true;
      mergeIntoDisplayed((state) => {
        Object.assign(state, allInitialEntries);
      });
      setHasMoreHistory(computeHasMoreHistory());
      emitEntries(displayedExecutionProcesses.current, 'initial', false);
    })();
    return () => {
      controller.abort();
    };
  }, [
    scopeKey,
    idListKey,
    isLoading,
    loadHistoricEntries,
    computeHasMoreHistory,
    emitEntries,
  ]); // include idListKey so new processes trigger reload

  useEffect(() => {
    const activeProcesses = getActiveAgentProcesses();
    const activeIds = new Set(activeProcesses.map((p) => p.id));
    for (const [id, controller] of streams.current) {
      if (!activeIds.has(id)) {
        controller.abort();
        streams.current.delete(id);
      }
    }

    for (const activeProcess of activeProcesses) {
      if (
        !displayedExecutionProcesses.current[activeProcess.id] ||
        previousStatusMapRef.current.get(activeProcess.id) !==
          ExecutionProcessStatus.running
      ) {
        const runningOrInitial =
          Object.keys(displayedExecutionProcesses.current).length > 0
            ? 'running'
            : 'initial';
        ensureProcessVisible(activeProcess);
        emitEntries(
          displayedExecutionProcesses.current,
          runningOrInitial,
          false
        );
      }

      if (
        activeProcess.status === ExecutionProcessStatus.running &&
        !streams.current.has(activeProcess.id)
      ) {
        const controller = new AbortController();
        streams.current.set(activeProcess.id, controller);
        loadRunningAndEmitWithBackoff(activeProcess, controller.signal).finally(
          () => {
            if (streams.current.get(activeProcess.id) === controller)
              streams.current.delete(activeProcess.id);
          }
        );
      }
    }
  }, [
    scopeKey,
    idStatusKey,
    emitEntries,
    ensureProcessVisible,
    loadRunningAndEmitWithBackoff,
  ]);

  useEffect(() => {
    const previous = previousStatusMapRef.current;
    const current = executionProcesses.current;
    previousStatusMapRef.current = new Map(
      current.map((p) => [p.id, p.status])
    );
    const finished = current.filter(
      (p) =>
        p.status !== ExecutionProcessStatus.running &&
        (previous.get(p.id) === ExecutionProcessStatus.running ||
          (!previous.has(p.id) && loadedInitialEntries.current))
    );
    if (!finished.length) return;
    const displayed = displayedExecutionProcesses.current;
    // A terminal process may have no logs or an unavailable history socket.
    // Publish its committed state before doing any asynchronous log work.
    for (const process of finished) ensureProcessVisible(process);
    emitEntries(displayed, 'running', false);
    void (async () => {
      for (const process of finished) {
        const original = displayed[process.id];
        const entries = await loadEntriesForHistoricExecutionProcess(process);
        if (displayed !== displayedExecutionProcesses.current) return;
        if (
          !entries.length ||
          !original ||
          displayed[process.id] !== original ||
          previousStatusMapRef.current.get(process.id) !== process.status
        )
          continue;
        displayed[process.id] = {
          executionProcess: process,
          entries,
        };
        emitEntries(displayed, 'running', false);
      }
    })();
  }, [scopeKey, idStatusKey, ensureProcessVisible, emitEntries]);

  return {
    isFirstTurn,
    isLoadingHistory: isLoadingHistoryState,
    hasMoreHistory: hasMoreHistoryState,
    loadMoreHistory,
  };
};
