// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { PlanReview } from './PlanReview';

vi.mock('@/shared/hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'dark' }),
}));
vi.mock('@/shared/components/MarkdownPreview', () => ({
  MarkdownPreview: () => null,
}));
vi.mock('@/shared/lib/api', () => ({
  kanbanApi: {
    planVersions: async () => [],
    planReview: async () => ({
      snapshot: {
        workspace: 'ws',
        revision: 'rev',
        execution: 'exec',
        bases: [],
      },
      markdown: '# Test',
      status: 'awaiting_approval',
      checkout: { state: 'ready' },
      planner: 'CODEX',
      legacy_mockup: '<p>test</p>',
      choices: [{ label: 'Pick', required: true, options: ['One', 'Two'] }],
    }),
  },
}));

it('keeps compact Workbench controls separate from the Board dialog while sharing choices', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient();
  const launch = vi.fn();
  const show = (inline: boolean) =>
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <PlanReview
            key={String(inline)}
            issue="test"
            label="Test"
            workspaceId="ws"
            vi
            openInitially
            inline={inline}
            onOpenMockup={launch}
          />
        </QueryClientProvider>
      )
    );
  const button = (text: string) =>
    Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(text)
    )!;
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = vi.fn();
  const waitForReview = () =>
    vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
      expect(host.querySelector('textarea')).toBeTruthy();
    });
  try {
    show(true);
    await waitForReview();
    expect(host.querySelector('dialog')).toBeNull();
    expect(host.textContent).not.toContain('Kiểm tra Git Preflight');
    expect(host.querySelector('select[aria-label="Phiên bản"]')).toBeNull();
    expect(button('Duyệt & Chạy Codex').disabled).toBe(true);
    act(() => host.querySelector('input')!.click());
    expect(button('Duyệt & Chạy Codex').disabled).toBe(false);
    act(() => button('Mở mockup').click());
    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({ html: '<p>test</p>', revision: 'rev' })
    );
    expect(host.querySelector('iframe')).toBeNull();
    act(() => button('Worktree sạch').click());
    expect(button('Auto')).toBeTruthy();
    show(false);
    await waitForReview();
    expect(host.querySelector('dialog')?.textContent).toContain(
      'Kiểm tra Git Preflight'
    );
    act(() => button('Mở mockup').click());
    expect(host.querySelector('iframe')?.getAttribute('sandbox')).toBe(
      'allow-scripts'
    );
    expect(launch).toHaveBeenCalledTimes(1);
    act(() => button('Về hộp duyệt').click());
    expect(host.querySelector('iframe')).toBeNull();
    expect(button('Phê duyệt & Chạy code').disabled).toBe(false);
    expect(host.querySelector('textarea')).toBeTruthy();
  } finally {
    act(() => root.unmount());
    client.clear();
    HTMLDialogElement.prototype.showModal = original;
    vi.unstubAllGlobals();
  }
});
