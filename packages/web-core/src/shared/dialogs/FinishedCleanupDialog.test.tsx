// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { FinishedCleanupDialog } from './FinishedCleanupDialog';

const { cleanup, confirm } = vi.hoisted(() => ({
  cleanup: vi.fn(),
  confirm: vi.fn(),
}));
vi.mock('@/shared/lib/api', () => ({
  workspacesApi: { cleanupFinished: cleanup },
}));
vi.mock('@vibe/ui/components/ConfirmDialog', () => ({
  ConfirmDialog: { show: confirm },
}));
vi.mock('@ebay/nice-modal-react', () => ({
  create: (component: unknown) => component,
  useModal: () => ({ visible: true }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@vibe/ui/components/KeyboardDialog', () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DialogTitle: 'h2',
  DialogDescription: 'p',
}));

it('requires confirmation, preserves review on cancel and counts only verified deletions', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const client = new QueryClient();
  const el = document.createElement('div');
  const root = createRoot(el);
  const rows = ['ready', 'ready', 'external'].map((reason, i) => ({
    issue_key: 'TEST-' + i,
    workspace_id: String(i),
    status: 'Done',
    branch: 'branch-' + i,
    size_kib: 1024,
    managed_servers: 0,
    reason,
    holders: i === 2 ? [[123, 'editor']] : [],
  }));
  cleanup.mockResolvedValueOnce({ details: rows }).mockResolvedValueOnce({
    details: [{ ...rows[0], reason: 'deleted', size_kib: null }],
  });
  confirm.mockResolvedValueOnce('canceled').mockResolvedValueOnce('confirmed');
  const click = async (name: string) => {
    const btn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(name)
    );
    expect(btn).toBeDefined();
    await act(async () => {
      btn!.click();
    });
  };
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <FinishedCleanupDialog projectId="test" projectName="Example" />
        </QueryClientProvider>
      )
    );
    await act(async () => {
      // Let React Query deliver its batched notification.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(cleanup).toHaveBeenCalledWith(
      expect.objectContaining({ dry_run: true })
    );
    await click('TEST-2');
    await click('cleanup.next');
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'destructive' })
    );
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain('editor');
    expect(el.textContent).toContain('2 MiB');
    await click('cleanup.next');
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(cleanup).toHaveBeenLastCalledWith({
      project_id: 'test',
      workspace_ids: ['0', '1'],
      dry_run: false,
      details: true,
    });
    expect(el.textContent).toContain('cleanup.groups.changed');
    expect(el.textContent).toContain('1 MiB');
    expect(el.textContent).not.toContain('cleanup.next');
  } finally {
    act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});
