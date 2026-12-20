import { describe, expect, it } from 'vitest';
import { BaseCodingAgent, type TokenUsageInfo } from 'shared/types';
import type { ConversationTimelineSource } from '@/shared/hooks/useConversationHistory/types';
import type { ConversationAgentTurn } from './deriveConversationTurns';
import { sessionUsage } from './deriveConversationEntries';

function turn(
  id: string,
  counters: Partial<TokenUsageInfo>,
  session = 'A',
  executor = BaseCodingAgent.ANTIGRAVITY
) {
  return {
    kind: 'agent_running',
    process: {
      executionProcess: {
        id,
        session_id: session,
        executor_action: {
          typ: {
            type: 'CodingAgentFollowUpRequest',
            executor_config: { executor },
          },
        },
      },
    },
    latestTokenUsageInfo: {
      total_tokens: 71937,
      model_context_window: 1048576,
      ...counters,
    },
  } as ConversationAgentTurn;
}

describe('AGY usage from the conversation timeline', () => {
  const first = turn('1', {
    input_tokens: 143390,
    output_tokens: 13125,
    cache_read_tokens: 197585,
    cache_creation_tokens: 0,
  });
  const next = turn('2', {
    total_tokens: 73031,
    input_tokens: 3983,
    output_tokens: 97,
    cache_read_tokens: 68951,
    cache_creation_tokens: 0,
  });
  it('preserves the previous counters until the resumed prompt reports its own', () => {
    expect(
      sessionUsage([first, turn('2', { total_tokens: 72000 })])
    ).toMatchObject({
      total_tokens: 72000,
      input_tokens: 143390,
      cache_read_tokens: 197585,
    });
  });
  it('counts each execution once across replay, while context stays at the latest value', () => {
    expect(
      sessionUsage([
        first,
        turn('2', { input_tokens: 1, cache_read_tokens: 1 }),
        next,
        next,
      ])
    ).toMatchObject({
      total_tokens: 73031,
      input_tokens: 147373,
      output_tokens: 13222,
      cache_read_tokens: 266536,
    });
  });
  it('restores unloaded prompts without counting dropped, duplicate or stale rows', () => {
    const source = {
      executionProcessState: {},
      liveExecutionProcesses: ['1', '2'].map((id) => ({ id, session_id: 'A' })),
      promptUsage: ['1', '2', 'dropped'].map((execution_id) => ({
        execution_id,
        ...first.latestTokenUsageInfo,
      })),
    } as ConversationTimelineSource;
    expect(sessionUsage([next], source)).toEqual(sessionUsage([first, next]));
    expect(sessionUsage([first, next], source)).toEqual(
      sessionUsage([first, next])
    );
  });
  it('does not mix sessions or add cumulative Codex counters', () => {
    expect(
      sessionUsage([first, turn('2', {}, 'B')])?.input_tokens
    ).toBeUndefined();
    const codex = turn(
      '3',
      { input_tokens: 50, cache_read_tokens: 25 },
      'A',
      BaseCodingAgent.CODEX
    );
    expect(sessionUsage([first, next, codex])).toEqual(
      codex.latestTokenUsageInfo
    );
  });
});
