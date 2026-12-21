// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { Session } from 'shared/types';
import { sessionsApi } from '@/shared/lib/api';
import {
  syncCaptainSession,
  useWorkspaceSessions,
} from './useWorkspaceSessions';
import { workspaceSessionKeys } from './workspaceSessionKeys';

vi.mock('@/shared/lib/api', () => ({
  sessionsApi: { getByWorkspace: vi.fn() },
}));
vi.mock('@/shared/providers/HostIdProvider', () => ({ useHostId: () => null }));

const session = (id: string, executor = 'ANTIGRAVITY') =>
  ({ id, executor }) as Session;
const fetchSessions = vi.mocked(sessionsApi.getByWorkspace);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function setup(workspace: string) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const root = createRoot(document.createElement('div'));
  const views: Record<string, ReturnType<typeof useWorkspaceSessions>> = {};
  const key = workspaceSessionKeys.byWorkspace(workspace);
  function Chat({ name }: { name: string }) {
    views[name] = useWorkspaceSessions(workspace, {
      selectCachedOnMount: name === 'board',
    });
    return null;
  }
  return {
    views,
    cache: (rows: Session[]) => client.setQueryData(key, rows),
    mount: () =>
      act(() => {
        root.render(
          <QueryClientProvider client={client}>
            <Chat name="board" />
            <Chat name="spaces" />
          </QueryClientProvider>
        );
      }),
    launch: async (id: string, rows: Session[]) => {
      fetchSessions.mockResolvedValueOnce(rows);
      await act(async () => {
        await syncCaptainSession(client, null, workspace, id);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
    close: () => {
      act(() => root.unmount());
      client.clear();
    },
  };
}

it('resumes, switches executor, and follows New Session in both views without polling overriding history', async () => {
  const { views, mount, cache, launch, close } = setup('captain');
  const agy = session('agy'),
    history = session('old'),
    codex = session('codex', 'CODEX'),
    fresh = session('fresh', 'CODEX');
  cache([agy, history]);
  mount();
  try {
    for (const view of Object.values(views))
      act(() => view.selectSession(history.id));
    await launch(agy.id, [agy, history]);
    for (const view of Object.values(views))
      expect(view.selectedSession).toEqual(agy);
    await launch(codex.id, [agy, codex, history]);
    for (const view of Object.values(views))
      expect(view.selectedSession).toEqual(codex);
    await launch(fresh.id, [codex, fresh, agy, history]);
    for (const view of Object.values(views))
      expect(view.selectedSession).toEqual(fresh);
    act(() => views.board.selectSession(history.id));
    await act(async () => {
      cache([fresh, codex, agy, history]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(views.board.selectedSessionId).toBe(history.id);
    expect(views.spaces.selectedSessionId).toBe(fresh.id);
  } finally {
    close();
  }
});

it('replaces an initial fetch that predates the spawn', async () => {
  const { views, mount, launch, close } = setup('loading');
  fetchSessions.mockReturnValueOnce(new Promise(() => {}));
  mount();
  try {
    await launch('new', [session('old'), session('new')]);
    expect(views.board.selectedSessionId).toBe('new');
    expect(views.spaces.selectedSessionId).toBe('new');
  } finally {
    close();
  }
});

it('follows a launch before mount and lets a later manual choice supersede a pending switch', async () => {
  const { views, mount, cache, launch, close } = setup('late');
  const old = session('old');
  const target = session('target', 'CODEX');
  const next = session('next', 'CODEX');
  await launch(target.id, [old, target]);
  fetchSessions.mockReset();
  cache([old, target]);
  mount();
  try {
    expect(views.board.selectedSessionId).toBe(target.id);
    expect(views.spaces.selectedSessionId).toBe(target.id);
    await launch(next.id, [old, target]);
    act(() => views.board.selectSession(old.id));
    await act(async () => {
      cache([next, old, target]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(views.board.selectedSessionId).toBe(old.id);
  } finally {
    close();
  }
});
