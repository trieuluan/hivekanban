// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Provider as NiceModalProvider } from '@ebay/nice-modal-react';
import { expect, it, vi } from 'vitest';
import { InReviewApprovalPopup } from './InReviewApprovalPopup';
const { approve } = vi.hoisted(() => ({ approve: vi.fn() }));
vi.mock('@/shared/lib/api', () => ({
  kanbanApi: { approveIssue: approve },
  workspacesApi: {},
}));
vi.mock('@/shared/hooks/useWorkspaceRepo', () => ({
  useWorkspaceRepo: () => ({ repos: [], selectedRepoId: null }),
}));
vi.mock('@/shared/hooks/useBranchStatus', () => ({
  useBranchStatus: () => ({ data: [] }),
}));
vi.mock('@/shared/hooks/useMerge', () => ({
  useMerge: () => ({ isPending: false }),
}));
vi.mock('@/shared/hooks/usePush', () => ({
  usePush: () => ({ isPending: false }),
}));
vi.mock('@/shared/hooks/useRebase', () => ({
  useRebase: () => ({ isPending: false }),
}));
vi.mock('@/shared/lib/electric/collections', () => ({
  refreshShapeSource: vi.fn().mockResolvedValue(undefined),
  PROJECT_ISSUES_SHAPE: 'fake',
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (s: string) => s }),
}));
it('submits one approval while pending', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = new QueryClient();
  const pending = Promise.withResolvers<void>();
  approve
    .mockReset()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(undefined);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <NiceModalProvider>
            <InReviewApprovalPopup
              issue={
                {
                  id: 'fake',
                  approval_scope: null,
                  approval_owner: null,
                  metadata: {},
                } as never
              }
              projectId="fake"
              workspaceId="fake"
              branch="fake"
              hasCodeChanges={false}
            />
          </NiceModalProvider>
        </QueryClientProvider>
      )
    );
    const button = host.querySelector('button')!;
    await act(async () => {
      button.click();
      button.click();
    });
    expect(approve).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.reject(new Error('fixture failure'));
      await pending.promise.catch(() => {});
    });
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('fixture failure')
    );
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
    });
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(approve).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});
