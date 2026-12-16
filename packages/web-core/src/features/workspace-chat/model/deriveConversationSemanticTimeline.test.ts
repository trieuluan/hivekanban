import { describe, it, expect } from 'vitest';
import { ExecutionProcessStatus, type ExecutionProcess } from 'shared/types';
import type {
  ConversationTimelineSource,
  PatchTypeWithKey,
} from '@/shared/hooks/useConversationHistory/types';
import { deriveConversationEntries } from './deriveConversationEntries';
import { deriveConversationSemanticTimeline } from './deriveConversationSemanticTimeline';

function makeExecutionProcess(id: string): ExecutionProcess {
  return {
    id,
    session_id: 'session-1',
    run_reason: 'codingagent',
    executor_action: {
      typ: {
        type: 'CodingAgentInitialRequest',
        prompt: 'Initial task prompt',
        executor_config: { executor: 'CLAUDE_CODE' },
        working_dir: null,
        interactive: null,
      },
      next_action: null,
    },
    status: ExecutionProcessStatus.running,
    exit_code: null,
    dropped: false,
    started_at: '2026-12-09T00:00:00Z',
    completed_at: null,
    created_at: '2026-12-09T00:00:00Z',
    updated_at: '2026-12-09T00:00:00Z',
  } as unknown as ExecutionProcess;
}

function makeUserEntry(
  patchKey: string,
  content: string,
  steer?: boolean
): PatchTypeWithKey {
  return {
    type: 'NORMALIZED_ENTRY',
    patchKey,
    executionProcessId: 'proc-1',
    content: {
      entry_type: { type: 'user_message' },
      content,
      timestamp: null,
      ...(steer !== undefined ? { metadata: { steer } } : {}),
    },
  } as PatchTypeWithKey;
}

describe('deriveConversationSemanticTimeline', () => {
  it('keeps mid-turn steered user messages visible while filtering non-steered user messages', () => {
    const process = makeExecutionProcess('proc-1');
    const source: ConversationTimelineSource = {
      executionProcessState: {
        'proc-1': {
          executionProcess: process,
          entries: [
            makeUserEntry('proc-1:0', 'Initial task prompt'),
            makeUserEntry('proc-1:1', 'Focus on tests now', true),
          ],
        },
      },
      liveExecutionProcesses: [process],
    };

    const result = deriveConversationSemanticTimeline(source);
    expect(result.processes).toHaveLength(1);
    const visible = result.processes[0].visibleEntries;
    expect(visible).toHaveLength(1);
    expect(visible[0].patchKey).toBe('proc-1:1');
    if (visible[0].type === 'NORMALIZED_ENTRY') {
      expect(visible[0].content.content).toBe('Focus on tests now');
    }
  });
});

describe('execution status without logs', () => {
  it.each([
    ExecutionProcessStatus.completed,
    ExecutionProcessStatus.failed,
    ExecutionProcessStatus.killed,
  ])(
    'uses live %s even if the transcript still has a running entry',
    (status) => {
      const process = makeExecutionProcess('id');
      const source: ConversationTimelineSource = {
        executionProcessState: {
          id: { executionProcess: process, entries: [] },
        },
        liveExecutionProcesses: [{ ...process, status }],
      };
      const result = deriveConversationSemanticTimeline(source);
      expect(result.processes[0].isRunning).toBe(false);
    }
  );
});

it('hides the wait footer between headed turns without ending the process', () => {
  const process = makeExecutionProcess('proc-1');
  const entries: PatchTypeWithKey[] = [];
  const derive = () =>
    deriveConversationEntries({
      source: {
        executionProcessState: {
          'proc-1': { executionProcess: process, entries },
        },
        liveExecutionProcesses: [process],
      },
      scriptOutputCache: new Map(),
    });
  expect(derive().hasRunningProcess).toBe(true);
  for (const type of ['turn_complete', 'heartbeat']) {
    entries.push({
      type: 'NORMALIZED_ENTRY',
      patchKey: type,
      executionProcessId: process.id,
      content: { entry_type: { type }, content: '', timestamp: null },
    } as PatchTypeWithKey);
  }
  expect(derive().hasRunningProcess).toBe(false);
  expect(derive().runningActivity).toBeNull();
  entries.push(makeUserEntry('proc-1:3', 'another turn'));
  expect(derive().hasRunningProcess).toBe(true);
});

it('forwards a native suggestion only on the completed reply without rendering a new message', () => {
  const process = makeExecutionProcess('proc-1');
  const entries: PatchTypeWithKey[] = [
    {
      type: 'NORMALIZED_ENTRY',
      executionProcessId: process.id,
      patchKey: 'reply',
      content: {
        timestamp: null,
        entry_type: { type: 'assistant_message' },
        content: 'Finished.',
      },
    },
    {
      type: 'NORMALIZED_ENTRY',
      executionProcessId: process.id,
      patchKey: 'hidden',
      content: {
        timestamp: null,
        entry_type: { type: 'turn_complete' },
        content: '',
        ...{ metadata: { prompt_suggestion: 'Check coverage' } },
      },
    },
  ];
  const derive = (status: ExecutionProcessStatus) =>
    deriveConversationEntries({
      source: {
        executionProcessState: {
          'proc-1': { executionProcess: process, entries },
        },
        liveExecutionProcesses: [{ ...process, status }],
      },
      scriptOutputCache: new Map(),
    }).entries;
  expect(
    derive(ExecutionProcessStatus.running).some((e) => e.nativeSuggestion)
  ).toBe(false);
  expect(
    derive(ExecutionProcessStatus.failed).some((e) => e.nativeSuggestion)
  ).toBe(false);
  const completed = derive(ExecutionProcessStatus.completed);
  expect(completed.some((e) => e.patchKey === 'hidden')).toBe(false);
  expect(completed.find((e) => e.patchKey === 'reply')?.nativeSuggestion).toBe(
    'Check coverage'
  );
  expect(entries[0].nativeSuggestion).toBeUndefined();
});
