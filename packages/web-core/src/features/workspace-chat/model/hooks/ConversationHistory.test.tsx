// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { Workspace, PatchType } from 'shared/types';
import type { StreamOptions } from '@/shared/lib/streamJsonPatchEntries';
import { useConversationHistory } from './useConversationHistory';

const { open, processes } = vi.hoisted(() => ({
  open: vi.fn(),
  processes: ['old', 'recent'].map((id) => ({
    id,
    run_reason: 'codingagent',
    status: 'completed',
    executor_action: { typ: { type: 'CodingAgentInitialRequest' } },
  })),
}));
vi.mock('@/shared/hooks/useExecutionProcessesContext', () => ({
  useExecutionProcessesContext: () => ({
    executionProcessesVisible: processes,
    isLoading: false,
  }),
}));
vi.mock('@/shared/lib/streamJsonPatchEntries', () => ({
  streamJsonPatchEntries: open,
}));

it('shows the latest turn before older logs finish and drops stale sockets when switching sessions', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const sockets: {
    options: StreamOptions<PatchType>;
    close: ReturnType<typeof vi.fn>;
  }[] = [];
  open.mockImplementation((_url, options) => {
    const s = { options, close: vi.fn() };
    sockets.push(s);
    return s;
  });
  const update = vi.fn();
  const root = createRoot(document.createElement('div'));
  function Probe({ scope }: { scope: string }) {
    useConversationHistory({
      scopeKey: scope,
      attempt: {} as Workspace,
      onTimelineUpdated: update,
    });
    return null;
  }
  try {
    await act(async () => root.render(<Probe scope="a" />));
    const entry = { type: 'STDOUT', content: 'latest' } as PatchType;
    await act(async () => sockets[0].options.onEntries?.([entry], [42]));
    expect(
      update.mock.lastCall?.[0].executionProcessState.recent.entries[0].patchKey
    ).toBe('recent:42');
    expect(update.mock.lastCall?.[2]).toBe(false);
    await act(async () => sockets[0].options.onFinished?.([entry], [42]));
    expect(sockets.length).toBe(2);
    await act(async () => root.render(<Probe scope="b" />));
    expect(sockets[1].close).toHaveBeenCalled();
    update.mockClear();
    await act(async () => sockets[1].options.onFinished?.([entry]));
    expect(update).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
