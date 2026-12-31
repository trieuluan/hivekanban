// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { expect, it, vi } from 'vitest';
import { ResolveConflictsDialog } from './ResolveConflictsDialog';

const { followUp, createSession, hide, resolve, selectSession, state } =
  vi.hoisted(() => ({
    state: { visible: true, workspaceId: 'w' },
    followUp: vi.fn(),
    createSession: vi.fn(),
    hide: vi.fn(),
    resolve: vi.fn(),
    selectSession: vi.fn(),
  }));
vi.mock('@/shared/lib/api', () => ({
  sessionsApi: { followUp, create: createSession },
}));
vi.mock('@/shared/hooks/useUserSystem', () => ({
  useUserSystem: () => ({
    profiles: null,
    config: { executor_profile: { executor: 'CLAUDE_CODE', variant: null } },
  }),
}));
vi.mock('@/shared/hooks/useWorkspaceContext', () => ({
  useWorkspaceContext: () => ({
    workspaceId: state.workspaceId,
    selectedSessionId: 's',
    selectedSession: { id: 's' },
    sessions: [],
    selectSession,
  }),
}));
vi.mock('@/shared/providers/HostIdProvider', () => ({ useHostId: () => null }));
vi.mock('@/shared/hooks/useExecutionProcesses', () => ({
  useExecutionProcesses: () => ({ executionProcesses: [] }),
}));
vi.mock('@/shared/components/tasks/AgentSelector', () => ({
  AgentSelector: () => null,
}));
vi.mock('@/shared/components/tasks/ConfigSelector', () => ({
  ConfigSelector: () => null,
}));
vi.mock('@ebay/nice-modal-react', () => ({
  create: (component: unknown) => component,
  useModal: () => ({ visible: state.visible, hide, resolve }),
  show: vi.fn(),
  remove: vi.fn(),
  hide: vi.fn(),
}));
vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

it.each(['close', 'workspace'])(
  'ignores creation completing after %s',
  async (change) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const client = new QueryClient();
    const pending = Promise.withResolvers<{ id: string }>();
    state.visible = true;
    state.workspaceId = 'w';
    createSession.mockReset().mockReturnValue(pending.promise);
    followUp.mockReset();
    resolve.mockReset();
    selectSession.mockReset();
    const render = () =>
      root.render(
        <QueryClientProvider client={client}>
          <HotkeysProvider>
            <ResolveConflictsDialog
              workspaceId={state.workspaceId}
              conflictOp={'rebase' as never}
              sourceBranch="a"
              targetBranch="b"
              conflictedFiles={[]}
            />
          </HotkeysProvider>
        </QueryClientProvider>
      );
    try {
      await act(async () => render());
      await act(async () =>
        document.querySelector<HTMLButtonElement>('[role="switch"]')!.click()
      );
      const submit = [...document.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('resolveConflicts.dialog.resolve')
      )!;
      await act(async () => submit.click());
      if (change === 'close') state.visible = false;
      else state.workspaceId = 'another';
      await act(async () => render());
      await act(async () => {
        pending.resolve({ id: 'late' });
        await pending.promise;
      });
      expect(followUp).not.toHaveBeenCalled();
      expect(selectSession).not.toHaveBeenCalled();
      expect(resolve).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      host.remove();
      client.clear();
      state.visible = true;
      state.workspaceId = 'w';
      vi.unstubAllGlobals();
    }
  }
);

it.each(['close', 'workspace'])(
  'ignores a follow-up completing after %s',
  async (change) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const client = new QueryClient();
    const pending = Promise.withResolvers<unknown>();
    state.visible = true;
    state.workspaceId = 'w';
    createSession.mockReset().mockResolvedValue({ id: 'new-session' });
    followUp.mockReset().mockReturnValue(pending.promise);
    selectSession.mockReset();
    resolve.mockReset();
    const render = () =>
      root.render(
        <QueryClientProvider client={client}>
          <HotkeysProvider>
            <ResolveConflictsDialog
              workspaceId={state.workspaceId}
              conflictOp={'rebase' as never}
              sourceBranch="a"
              targetBranch="b"
              conflictedFiles={[]}
            />
          </HotkeysProvider>
        </QueryClientProvider>
      );
    try {
      await act(async () => render());
      await act(async () =>
        document.querySelector<HTMLButtonElement>('[role="switch"]')!.click()
      );
      const submit = [...document.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('resolveConflicts.dialog.resolve')
      )!;
      await act(async () => submit.click());
      expect(followUp).toHaveBeenCalledTimes(1);
      if (change === 'close') state.visible = false;
      else state.workspaceId = 'another';
      await act(async () => render());
      await act(async () => {
        pending.resolve({});
        await pending.promise;
      });
      expect(selectSession).not.toHaveBeenCalled();
      expect(resolve).not.toHaveBeenCalled();
      expect(followUp).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => root.unmount());
      host.remove();
      client.clear();
      state.visible = true;
      state.workspaceId = 'w';
      vi.unstubAllGlobals();
    }
  }
);

it('discards cached sessions when closed or the workspace changes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = new QueryClient();
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  state.visible = true;
  state.workspaceId = 'w';
  createSession
    .mockReset()
    .mockResolvedValueOnce({ id: 'one' })
    .mockResolvedValueOnce({ id: 'two' })
    .mockResolvedValueOnce({ id: 'three' });
  followUp.mockReset().mockRejectedValue(new Error('HTTP 500'));
  const render = () =>
    root.render(
      <QueryClientProvider client={client}>
        <HotkeysProvider>
          <ResolveConflictsDialog
            workspaceId={state.workspaceId}
            conflictOp={'rebase' as never}
            sourceBranch="a"
            targetBranch="b"
            conflictedFiles={[]}
          />
        </HotkeysProvider>
      </QueryClientProvider>
    );
  try {
    await act(async () => render());
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[role="switch"]')!.click()
    );
    const submit = () =>
      [...document.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('resolveConflicts.dialog.resolve')
      )!;
    await act(async () => submit().click());
    state.visible = false;
    await act(async () => render());
    state.visible = true;
    await act(async () => render());
    await act(async () => submit().click());
    state.workspaceId = 'another';
    await act(async () => render());
    await act(async () => submit().click());
    expect(createSession.mock.calls.map(([args]) => args.workspace_id)).toEqual(
      ['w', 'w', 'another']
    );
    expect(followUp.mock.calls.map(([id]) => id)).toEqual([
      'one',
      'two',
      'three',
    ]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    state.visible = true;
    state.workspaceId = 'w';
    error.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('reuses the newly created session when follow-up fails and is retried', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = new QueryClient();
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  createSession.mockReset().mockResolvedValue({ id: 'new-session' });
  followUp
    .mockReset()
    .mockRejectedValueOnce(new Error('HTTP 500'))
    .mockResolvedValueOnce({});
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <HotkeysProvider>
            <ResolveConflictsDialog
              workspaceId="w"
              conflictOp={'rebase' as never}
              sourceBranch="a"
              targetBranch="b"
              conflictedFiles={[]}
            />
          </HotkeysProvider>
        </QueryClientProvider>
      )
    );
    const toggle =
      document.querySelector<HTMLButtonElement>('[role="switch"]')!;
    await act(async () => toggle.click());
    const submit = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('resolveConflicts.dialog.resolve')
    )!;
    await act(async () => submit.click());
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(followUp).toHaveBeenCalledWith('new-session', expect.anything());
    expect(document.body.textContent).toContain(
      'Failed to start conflict resolution'
    );
    await act(async () => submit.click());
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(followUp).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    error.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('blocks dismissal while submitting, displays failure and retries', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = new QueryClient();
  const pending = Promise.withResolvers<unknown>();
  followUp
    .mockReset()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({});
  resolve.mockReset();
  hide.mockReset();
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <HotkeysProvider>
            <ResolveConflictsDialog
              workspaceId="w"
              conflictOp={'rebase' as never}
              sourceBranch="a"
              targetBranch="b"
              conflictedFiles={[]}
            />
          </HotkeysProvider>
        </QueryClientProvider>
      );
    });
    const button = (text: string) =>
      [...document.querySelectorAll('button')].find((b) =>
        b.textContent?.includes(text)
      )!;
    const submit = button('resolveConflicts.dialog.resolve');
    await act(async () => {
      submit.click();
      submit.click();
    });
    expect(followUp).toHaveBeenCalledTimes(1);
    expect(submit.disabled).toBe(true);
    expect(button('common:buttons.cancel').disabled).toBe(true);
    const newSession =
      document.querySelector<HTMLButtonElement>('[role="switch"]')!;
    await act(async () => newSession.click());
    expect(newSession.disabled).toBe(true);
    expect(newSession.getAttribute('aria-checked')).toBe('false');
    expect(document.querySelector('button .lucide-x')).toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    const overlay =
      document.querySelector('[role=dialog]')!.previousElementSibling!;
    await act(async () => {
      overlay.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0 })
      );
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
      submit.click();
    });
    expect(hide).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(followUp).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.reject(new Error('HTTP 500'));
      await pending.promise.catch(() => {});
    });
    expect(document.body.textContent).toContain(
      'Failed to start conflict resolution. Please try again.'
    );
    expect(submit.disabled).toBe(false);
    await act(async () => submit.click());
    expect(followUp).toHaveBeenCalledTimes(2);
    expect(resolve).toHaveBeenCalledWith({
      action: 'resolved',
      sessionId: undefined,
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    error.mockRestore();
    vi.unstubAllGlobals();
  }
});
