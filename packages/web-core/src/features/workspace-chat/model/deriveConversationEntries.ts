import {
  BaseCodingAgent,
  NormalizedEntry,
  PatchType,
  TokenUsageInfo,
} from 'shared/types';

import {
  makeLoadingPatch,
  nextActionPatch,
} from '@/shared/hooks/useConversationHistory/constants';
import type {
  PatchTypeWithKey,
  ConversationTimelineSource,
  PromptUsage,
} from '@/shared/hooks/useConversationHistory/types';
import {
  deriveConversationTurns,
  type ConversationAgentTurn,
  type ConversationScriptTurn,
  type ConversationTurn,
} from './deriveConversationTurns';

export interface DerivedConversationEntriesResult {
  readonly entries: PatchTypeWithKey[];
  readonly hasRunningProcess: boolean;
  readonly hasSetupScriptRun: boolean;
  readonly hasCleanupScriptRun: boolean;
  readonly latestTokenUsageInfo: TokenUsageInfo | null;
  readonly runningActivity: {
    startedAt: number;
    lastEntryAt: number | null;
    heartbeatCount: number;
  } | null;
}

interface DeriveConversationEntriesParams {
  readonly source: import('@/shared/hooks/useConversationHistory/types').ConversationTimelineSource;
  readonly scriptOutputCache: Map<string, { count: number; output: string }>;
}

function patchWithKey(
  patch: PatchType,
  executionProcessId: string,
  index: number | 'user' | 'script'
): PatchTypeWithKey {
  return {
    ...patch,
    patchKey: `${executionProcessId}:${index}`,
    executionProcessId,
  };
}

function appendAgentTurnEntries(
  turn: ConversationAgentTurn,
  turnEntries: PatchTypeWithKey[]
) {
  if (turn.shouldEmitUserMessage && turn.prompt) {
    const userNormalizedEntry: NormalizedEntry = {
      entry_type: { type: 'user_message' },
      content: turn.prompt,
      timestamp: null,
    };

    turnEntries.push(
      patchWithKey(
        { type: 'NORMALIZED_ENTRY', content: userNormalizedEntry },
        turn.process.executionProcess.id,
        'user'
      )
    );
  }

  turnEntries.push(...turn.visibleEntries);
  // Keep native predictions out of the transcript. Only annotate the final
  // assistant reply from this same completed execution, never an earlier turn.
  if (turn.kind === 'agent_idle' && !turn.failedOrKilled) {
    const raw = turn.process.rawEntries;
    for (let i = raw.length - 1; i >= 0; i--) {
      const item = raw[i];
      if (item.type !== 'NORMALIZED_ENTRY') continue;
      const type = item.content.entry_type.type;
      if (
        type === 'assistant_message' ||
        type === 'user_message' ||
        type === 'tool_use'
      )
        break;
      if (type !== 'turn_complete') continue;
      const metadata = (
        item.content as { metadata?: { prompt_suggestion?: unknown } }
      ).metadata;
      const text = metadata?.prompt_suggestion;
      if (typeof text !== 'string' || !text || text.length > 4096) break;
      const index = turnEntries.findLastIndex(
        (e) =>
          e.type === 'NORMALIZED_ENTRY' &&
          e.content.entry_type.type === 'assistant_message'
      );
      if (
        index >= 0 &&
        turnEntries[index].executionProcessId === item.executionProcessId
      )
        turnEntries[index] = { ...turnEntries[index], nativeSuggestion: text };
      break;
    }
  }

  if (turn.shouldEmitLoading) {
    turnEntries.push(makeLoadingPatch(turn.process.executionProcess.id));
  }
}

function appendScriptTurnEntries(
  turn: ConversationScriptTurn,
  turnEntries: PatchTypeWithKey[],
  scriptOutputCache: Map<string, { count: number; output: string }>
) {
  for (const process of turn.processes) {
    const processId = process.process.executionProcess.id;
    const entryCount = process.process.rawEntries.length;
    const cachedOutput = scriptOutputCache.get(processId);
    const output =
      cachedOutput && cachedOutput.count === entryCount
        ? cachedOutput.output
        : process.process.rawEntries.map((entry) => entry.content).join('\n');

    scriptOutputCache.set(processId, {
      count: entryCount,
      output,
    });

    const scriptAction = process.process.executionProcess.executor_action.typ;
    if (scriptAction.type !== 'ScriptRequest') {
      continue;
    }

    const toolNormalizedEntry: NormalizedEntry = {
      entry_type: {
        type: 'tool_use',
        tool_name: process.toolName,
        action_type: {
          action: 'command_run',
          command: scriptAction.script,
          result: {
            output,
            exit_status: process.exitStatus,
          },
          category: 'other',
        },
        status: process.toolStatus,
      },
      content: process.toolName,
      timestamp: null,
    };

    turnEntries.push(
      patchWithKey(
        { type: 'NORMALIZED_ENTRY', content: toolNormalizedEntry },
        processId,
        'script'
      )
    );

    if (
      process.shouldEmitInitialPromptAfterSetup &&
      process.initialPromptAfterSetup
    ) {
      turnEntries.push(
        patchWithKey(
          {
            type: 'NORMALIZED_ENTRY',
            content: {
              entry_type: { type: 'user_message' },
              content: process.initialPromptAfterSetup,
              timestamp: null,
            },
          },
          processId,
          'user'
        )
      );
    }
  }
}

function isAgentTurn(turn: ConversationTurn): turn is ConversationAgentTurn {
  return (
    turn.kind === 'agent_idle' ||
    turn.kind === 'agent_running' ||
    turn.kind === 'agent_pending_approval' ||
    turn.kind === 'agent_failed'
  );
}

function extractRunningAgentActivity(
  process: ConversationAgentTurn['process']
): {
  startedAt: number;
  lastEntryAt: number | null;
  heartbeatCount: number;
} | null {
  const procStart = Date.parse(
    process.liveExecutionProcess?.started_at ??
      process.executionProcess.created_at
  );
  const rawEntries = process.rawEntries;

  let lastTurnCompleteIdx = -1;
  let maxEntryTs: number | null = null;
  let firstCurrentTurnEntryTs: number | null = null;
  let heartbeatCount = 0;

  for (let i = rawEntries.length - 1; i >= 0; i -= 1) {
    const entry = rawEntries[i];
    if (entry.type !== 'NORMALIZED_ENTRY') continue;
    if (entry.content.entry_type.type === 'turn_complete') {
      lastTurnCompleteIdx = i;
      break;
    }
  }

  for (let i = 0; i < rawEntries.length; i += 1) {
    const entry = rawEntries[i];
    if (entry.type !== 'NORMALIZED_ENTRY') continue;
    const entryType = entry.content.entry_type;
    if (entryType.type === 'heartbeat') {
      heartbeatCount = Math.max(heartbeatCount, entryType.count);
    }
    if (!entry.content.timestamp) continue;
    const ts = Date.parse(entry.content.timestamp);
    if (Number.isNaN(ts)) continue;
    maxEntryTs = maxEntryTs === null ? ts : Math.max(maxEntryTs, ts);
    if (
      i > lastTurnCompleteIdx &&
      entryType.type !== 'heartbeat' &&
      entryType.type !== 'token_usage_info' &&
      firstCurrentTurnEntryTs === null
    ) {
      firstCurrentTurnEntryTs = ts;
    }
  }

  const startedAt =
    lastTurnCompleteIdx >= 0
      ? (firstCurrentTurnEntryTs ??
        (!Number.isNaN(procStart) ? procStart : null))
      : !Number.isNaN(procStart)
        ? procStart
        : firstCurrentTurnEntryTs;

  if (startedAt === null) {
    return null;
  }

  return {
    startedAt,
    lastEntryAt: maxEntryTs,
    heartbeatCount,
  };
}

// AGY reports counters per prompt. Read only the latest snapshot of each
// execution, so reconnecting or replaying the timeline cannot add it twice.
// Other executors (e.g. Codex) can already report session-wide totals.
export function sessionUsage(
  turns: readonly ConversationTurn[],
  source?: ConversationTimelineSource
): TokenUsageInfo | null {
  let latest: TokenUsageInfo | null = null;
  let session: string | undefined;
  let agy = false;
  const snapshots = new Map<string, Omit<PromptUsage, 'execution_id'>>();
  for (const turn of turns) {
    if (!isAgentTurn(turn)) continue;
    const process = turn.process.executionProcess;
    if (session !== process.session_id) {
      session = process.session_id;
      snapshots.clear();
      latest = null;
    }
    const action = process.executor_action.typ;
    const usage = turn.latestTokenUsageInfo;
    if (!usage) continue;
    latest = usage;
    agy =
      action.type !== 'ScriptRequest' &&
      action.executor_config?.executor === BaseCodingAgent.ANTIGRAVITY;
    if (agy && usage.input_tokens != null) snapshots.set(process.id, usage);
  }
  if (!latest || !agy) return latest;
  if (source?.promptUsage?.length) {
    const visible = new Set(
      source.liveExecutionProcesses
        .filter((p) => p.session_id === session)
        .map((p) => p.id)
    );
    for (const row of source.promptUsage) {
      if (visible.has(row.execution_id) && !snapshots.has(row.execution_id))
        snapshots.set(row.execution_id, row);
    }
  }
  if (!snapshots.size) return latest;
  const totals = {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_creation_tokens: 0,
  };
  let cacheKnown = true;
  for (const usage of snapshots.values()) {
    totals.input_tokens += usage.input_tokens ?? 0;
    totals.output_tokens += usage.output_tokens ?? 0;
    totals.cache_read_tokens += usage.cache_read_tokens ?? 0;
    totals.cache_creation_tokens += usage.cache_creation_tokens ?? 0;
    cacheKnown &&= usage.cache_read_tokens != null;
  }
  return {
    ...latest,
    ...totals,
    cache_read_tokens: cacheKnown ? totals.cache_read_tokens : null,
  };
}

// This stage serializes already-derived turn meaning into visible conversation entries.
export function deriveConversationEntries({
  source,
  scriptOutputCache,
}: DeriveConversationEntriesParams): DerivedConversationEntriesResult {
  const conversationTurns = deriveConversationTurns(source);

  let hasPendingApproval = false;
  let hasIdleInteractiveSession = false;
  let hasRunningProcess = false;
  let lastProcessFailedOrKilled = false;
  let needsSetup = false;
  let setupHelpText: string | undefined;
  const latestTokenUsageInfo = sessionUsage(conversationTurns.turns, source);
  let hasSetupScriptRun = false;
  let hasCleanupScriptRun = false;
  let runningActivity: {
    startedAt: number;
    lastEntryAt: number | null;
    heartbeatCount: number;
  } | null = null;

  const entries = conversationTurns.turns.flatMap((turn, index) => {
    const turnEntries: PatchTypeWithKey[] = [];

    if (isAgentTurn(turn)) {
      if (turn.kind === 'agent_pending_approval') {
        hasPendingApproval = true;
      }

      if (turn.kind === 'agent_running') {
        // A headed process stays alive between turns. Use the same signal
        // as its loading row and composer without ending the session.
        if (turn.shouldEmitLoading) {
          hasRunningProcess = true;
          runningActivity = extractRunningAgentActivity(turn.process);
        } else {
          hasIdleInteractiveSession = true;
        }
      }

      if (
        turn.kind === 'agent_failed' &&
        index === conversationTurns.turns.length - 1
      ) {
        lastProcessFailedOrKilled = true;
        if (turn.needsSetup) {
          needsSetup = true;
          setupHelpText = turn.setupHelpText;
        }
      }

      appendAgentTurnEntries(turn, turnEntries);
      return turnEntries;
    }

    if (turn.kind === 'setup_script') {
      hasSetupScriptRun = true;
    } else if (turn.kind === 'cleanup_script') {
      hasCleanupScriptRun = true;
    }

    const runningScript = turn.processes.find(
      (process) => process.process.isRunning
    );
    if (runningScript) {
      hasRunningProcess = true;
      if (runningActivity === null) {
        const scriptStart = Date.parse(
          runningScript.process.liveExecutionProcess?.started_at ??
            runningScript.process.executionProcess.created_at
        );
        if (!Number.isNaN(scriptStart)) {
          runningActivity = {
            startedAt: scriptStart,
            lastEntryAt: null,
            heartbeatCount: 0,
          };
        }
      }
    }

    if (
      turn.processes.some((process) => process.process.failedOrKilled) &&
      index === conversationTurns.turns.length - 1
    ) {
      lastProcessFailedOrKilled = true;
    }

    appendScriptTurnEntries(turn, turnEntries, scriptOutputCache);
    return turnEntries;
  });

  if (!hasRunningProcess && !hasPendingApproval && !hasIdleInteractiveSession) {
    entries.push(
      nextActionPatch(
        lastProcessFailedOrKilled,
        conversationTurns.turns.length,
        needsSetup,
        setupHelpText
      )
    );
  }

  return {
    entries,
    hasRunningProcess,
    hasSetupScriptRun,
    hasCleanupScriptRun,
    latestTokenUsageInfo,
    runningActivity: hasRunningProcess ? runningActivity : null,
  };
}
