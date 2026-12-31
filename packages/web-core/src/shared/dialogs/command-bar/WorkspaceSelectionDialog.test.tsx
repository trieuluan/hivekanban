// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider as NiceModalProvider } from '@ebay/nice-modal-react';
import { expect, it, vi } from 'vitest';
import { WorkspaceSelectionDialog } from './WorkspaceSelectionDialog';

const { link } = vi.hoisted(() => ({ link: vi.fn() }));
vi.mock('@/shared/lib/api', () => ({
  workspacesApi: { linkToIssue: link },
  ApiError: class ApiError extends Error {},
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback || key,
  }),
}));
vi.mock('@/shared/hooks/useWorkspaceContext', () => ({
  useWorkspaceContext: () => ({
    activeWorkspaces: [
      { id: 'workspace-1', name: 'Synthetic workspace', branch: 'test' },
    ],
    archivedWorkspaces: [],
  }),
}));
vi.mock('@/shared/hooks/useWorkspacesContext', () => ({
  useWorkspacesContext: () => ({
    getWorkspacesForIssue: () => [],
    workspaces: [],
  }),
}));
vi.mock('@/shared/hooks/useProjectContext', () => ({
  useProjectContext: () => ({ getIssue: () => null }),
}));
vi.mock('@/shared/hooks/useProjectWorkspaceCreateDraft', () => ({
  useProjectWorkspaceCreateDraft: () => ({
    openWorkspaceCreateFromState: vi.fn(),
  }),
}));
vi.mock('@/shared/providers/remote/ProjectProvider', () => ({
  ProjectProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/shared/providers/remote/WorkspacesProvider', () => ({
  WorkspacesProvider: ({ children }: { children: React.ReactNode }) => children,
}));

it('keeps the workspace picker usable after linking fails', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const scrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = vi.fn();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const pending = Promise.withResolvers<void>();
  link
    .mockReset()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(undefined);
  try {
    await act(async () =>
      root.render(
        <NiceModalProvider>
          <button>Open</button>
        </NiceModalProvider>
      )
    );
    const opener = host.querySelector('button')!;
    opener.focus();
    await act(async () => {
      void WorkspaceSelectionDialog.show({
        projectId: 'project-1',
        issueId: 'issue-1',
      });
    });
    const workspace = document.querySelector(
      '[cmdk-item][data-value*="workspace-1"]'
    ) as HTMLElement;
    expect(workspace).toBeTruthy();
    await act(async () => {
      workspace.click();
    });
    expect(link).toHaveBeenCalledTimes(1);
    expect(link).toHaveBeenCalledWith('workspace-1', 'project-1', 'issue-1');
    await act(async () => {
      workspace.click();
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
    });
    expect(link).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      pending.reject(new Error('Synthetic HTTP 500'));
      await pending.promise.catch(() => {});
    });
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('Synthetic HTTP 500')
    );
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(2);
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
    });
    await vi.waitFor(() =>
      expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.activeElement?.getAttribute('cmdk-input')).not.toBeNull();
    const retry = document.querySelector(
      '[cmdk-item][data-value*="workspace-1"]'
    ) as HTMLElement;
    await act(async () => {
      retry.click();
    });
    expect(link).toHaveBeenCalledTimes(2);
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Element.prototype.scrollIntoView = scrollIntoView;
    vi.unstubAllGlobals();
  }
});
