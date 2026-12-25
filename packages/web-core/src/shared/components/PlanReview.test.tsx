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
  MarkdownPreview: ({ content }: { content: string }) => <div>{content}</div>,
}));
vi.mock('@/shared/lib/api', () => ({
  kanbanApi: {
    planVersions: async (issue: string) =>
      issue === 'editing'
        ? [
            {
              version: 1,
              published_at: '2026-12-25',
              snapshot: { workspace: 'ws' },
            },
          ]
        : [],
    planVersion: async () => ({
      snapshot: { version: 1, workspace: 'ws', revision: 'rev' },
      markdown: '# Archived',
    }),
    planReview: async (issue: string) =>
      issue === 'editing'
        ? {
            snapshot: {
              workspace: 'ws',
              revision: '',
              execution: 'new',
              bases: [],
            },
            markdown: '',
            status: 'planning',
            planner_interrupted: true,
            recent_activity: [
              {
                actor: 'owner_ui',
                action: 'stop_requested',
                reason: 'workspace_stop',
                execution: 'new',
                occurred_at: '2026-12-25T00:00:00Z',
              },
            ],
            captain_note: 'Old endorsement',
            choices: [],
            planner: 'CODEX',
          }
        : {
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
            choices: [
              { label: 'Pick', required: true, options: ['One', 'Two'] },
            ],
          },
  },
}));

it('keeps compact Workbench controls separate from the Board dialog while sharing choices', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient();
  const launch = vi.fn();
  const openPlanMockup = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('hivekanbanDesktop', { isElectron: true, openPlanMockup });
  const openWorkbench = vi.fn();
  const show = (inline: boolean, issue = 'test') =>
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <PlanReview
            key={issue + String(inline)}
            issue={issue}
            label="Test"
            workspaceId="ws"
            vi
            openInitially={issue !== 'banner'}
            onWorkspaceReview={openWorkbench}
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
      expect(button('Mở mockup')).toBeTruthy();
    });
  try {
    show(false, 'banner');
    expect(button('Yêu cầu sửa')).toBeUndefined();
    act(() => button('Xem & Duyệt Plan').click());
    expect(openWorkbench).toHaveBeenCalledTimes(1);
    expect(host.querySelector('dialog')).toBeNull();
    show(true);
    await waitForReview();
    expect(host.querySelector('dialog')).toBeNull();
    expect(host.querySelector('textarea')).toBeNull();
    expect(button('Yêu cầu sửa')).toBeUndefined();
    expect(host.textContent).not.toContain('Kiểm tra Git Preflight');
    expect(host.querySelector('select[aria-label="Phiên bản"]')).toBeNull();
    expect(button('Duyệt & Chạy Codex').disabled).toBe(true);
    act(() => host.querySelector('input')!.click());
    expect(button('Duyệt & Chạy Codex').disabled).toBe(false);
    act(() => button('Mở mockup').click());
    expect(openPlanMockup).not.toHaveBeenCalled();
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
    expect(openPlanMockup).toHaveBeenCalledWith(
      expect.objectContaining({
        issue: 'test',
        revision: 'rev',
        html: '<p>test</p>',
        title: 'Mockup · Test · rev',
      })
    );
    expect(host.querySelector('iframe')).toBeNull();
    expect(host.querySelector('dialog > div')?.hasAttribute('hidden')).toBe(
      false
    );
    openPlanMockup.mockRejectedValueOnce(new Error('Window unavailable'));
    await act(async () => button('Mở mockup').click());
    expect(host.querySelector('iframe')?.getAttribute('sandbox')).toBe(
      'allow-scripts'
    );
    expect(launch).toHaveBeenCalledTimes(1);
    act(() => button('Về hộp duyệt').click());
    expect(host.querySelector('iframe')).toBeNull();
    expect(button('Phê duyệt & Chạy code').disabled).toBe(false);
    expect(host.querySelector('textarea')).toBeTruthy();
    expect(button('Yêu cầu sửa lại Plan').disabled).toBe(true);
    show(true, 'editing');
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
      expect(host.textContent).toContain('# Archived');
    });
    expect(host.textContent).toContain('Bản trước · Chỉ xem');
    expect(host.textContent).toContain('Lập Plan bị gián đoạn');
    expect(host.textContent).not.toContain('Đang lập Plan');
    expect(host.textContent).toContain('Chủ dự án · Yêu cầu dừng');
    expect(host.textContent).toContain('Lệnh dừng Workspace');
    expect(host.textContent).not.toContain('Old endorsement');
    expect(button('Duyệt & Chạy')).toBeUndefined();
  } finally {
    act(() => root.unmount());
    client.clear();
    HTMLDialogElement.prototype.showModal = original;
    vi.unstubAllGlobals();
  }
});
