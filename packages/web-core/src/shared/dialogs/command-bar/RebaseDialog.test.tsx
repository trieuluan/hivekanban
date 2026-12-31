// @vitest-environment jsdom
import { Provider as NiceModalProvider } from '@ebay/nice-modal-react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { expect, it, vi } from 'vitest';
import { RebaseDialog } from './RebaseDialog';

const api = vi.hoisted(() => ({ rebase: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/shared/hooks/GitOperationsContext', () => ({
  GitOperationsProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/shared/hooks/useGitOperations', () => ({
  useGitOperations: () => {
    const [pending, setPending] = useState(false);
    return {
      states: { rebasePending: pending },
      actions: {
        rebase: async () => {
          setPending(true);
          try {
            return await api.rebase();
          } finally {
            setPending(false);
          }
        },
      },
    };
  },
}));
vi.mock('@/shared/hooks/useWorkspaceRecord', () => ({
  useWorkspaceRecord: () => ({ data: { branch: 'fake' } }),
}));
vi.mock('@/shared/hooks/useWorkspaceContext', () => ({
  useWorkspaceContext: () => ({ workspaceId: 'fake' }),
}));
vi.mock('@/shared/hooks/useWorkspaces', () => ({
  useWorkspaces: () => ({ workspaces: [] }),
}));
vi.mock('@/shared/hooks/useRepoBranches', () => ({
  useRepoBranches: () => ({ data: [{ name: 'main' }] }),
}));
vi.mock('@/shared/hooks/useWorkspaceRepo', () => ({
  useWorkspaceRepo: () => ({ repos: [{ id: 'repo', target_branch: 'main' }] }),
  workspaceRepoKeys: { byWorkspace: (x: string) => [x] },
}));
vi.mock('@/shared/hooks/useBranchStatus', () => ({
  useBranchStatus: () => ({ data: [] }),
}));
vi.mock('@/shared/components/tasks/BranchSelector', () => ({
  default: () => null,
}));
vi.mock('@/shared/lib/api', () => ({ workspacesApi: {} }));
vi.mock('@/shared/dialogs/tasks/ResolveConflictsDialog', () => ({
  ResolveConflictsDialog: {},
}));
vi.mock('@vibe/ui/components/RebaseInProgressDialog', () => ({
  RebaseInProgressDialog: {},
}));

it('locks rebase while pending and permits retry after failure', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let reject!: (error: Error) => void;
  api.rebase
    .mockReturnValueOnce(
      new Promise((_, r) => {
        reject = r;
      })
    )
    .mockResolvedValueOnce(undefined);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = new QueryClient();
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <HotkeysProvider>
            <NiceModalProvider />
          </HotkeysProvider>
        </QueryClientProvider>
      )
    );
    await act(async () => {
      void RebaseDialog.show({ workspaceId: 'fake', repoId: 'repo' });
    });
    const submit = () =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="dialog"] button'
        ),
      ].find(
        (b) =>
          b.textContent?.includes('rebase.common.action') ||
          b.textContent?.includes('rebase.common.inProgress')
      )!;
    await act(async () => submit().click());
    expect(api.rebase).toHaveBeenCalledTimes(1);
    expect(submit().disabled).toBe(true);
    expect(
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="dialog"] button'
        ),
      ].find((b) => b.textContent === 'common:buttons.cancel')?.disabled
    ).toBe(true);
    expect(document.querySelector('[role="dialog"] .lucide-x')).toBeNull();
    await act(async () => {
      submit().click();
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    const overlay =
      document.querySelector('[role="dialog"]')!.parentElement!
        .firstElementChild!;
    await act(async () => {
      overlay.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0 })
      );
      overlay.dispatchEvent(
        new MouseEvent('pointerup', { bubbles: true, button: 0 })
      );
      overlay.dispatchEvent(
        new MouseEvent('click', { bubbles: true, button: 0 })
      );
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(api.rebase).toHaveBeenCalledTimes(1);
    await act(async () => reject(new Error('HTTP 500 fixture')));
    expect(document.body.textContent).toContain('HTTP 500 fixture');
    expect(submit().disabled).toBe(false);
    await act(async () => submit().click());
    expect(api.rebase).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});
