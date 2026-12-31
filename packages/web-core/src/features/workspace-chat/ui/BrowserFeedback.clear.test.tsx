// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { BrowserIssues } from './BrowserFeedback';

const { bridge } = vi.hoisted(() => ({
  bridge: {
    browserIssues: vi.fn(),
    clearBrowserIssues: vi.fn(),
    onBrowserCommand: vi.fn(() => () => {}),
  },
}));
vi.mock('@vibe/ui/lib/platform', () => ({ getDesktopBridge: () => bridge }));
vi.mock('@/shared/stores/useBrowserTabsStore', () => ({
  useBrowserTabsStore: (selector: (state: unknown) => unknown) =>
    selector({
      activeTabIdByWorkspace: { w: 't' },
      tabsByWorkspace: { w: [{ id: 't', url: 'http://fake' }] },
    }),
}));
vi.mock('../model/store/useInspectModeStore', () => ({
  useInspectModeStore: (selector: (state: unknown) => unknown) =>
    selector({ byWorkspace: {} }),
}));
vi.mock('@vibe/ui/components/Tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));
it('keeps browser issues when clear fails and permits retry', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const pending = Promise.withResolvers<void>();
  bridge.browserIssues.mockResolvedValue([
    {
      id: 'fake',
      kind: 'console',
      title: 'fake issue',
      detail: '',
      response: '',
      count: 1,
    },
  ]);
  bridge.clearBrowserIssues
    .mockReset()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(undefined);
  try {
    await act(async () => root.render(<BrowserIssues workspace="w" />));
    await vi.waitFor(() =>
      expect(
        host.querySelector('[aria-label="Lỗi trình duyệt"]')
      ).not.toBeNull()
    );
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('[aria-label="Lỗi trình duyệt"]')!
        .click()
    );
    const clear = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Xoá tất cả'
    )!;
    await act(async () => {
      clear.click();
      clear.click();
    });
    expect(bridge.clearBrowserIssues).toHaveBeenCalledTimes(1);
    expect(clear.disabled).toBe(true);
    await act(async () => {
      pending.reject(new Error('fake'));
      await pending.promise.catch(() => {});
    });
    expect(clear.disabled).toBe(false);
    expect(document.body.textContent).toContain('fake issue');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      'Không xoá được sự cố'
    );
    await act(async () => clear.click());
    expect(bridge.clearBrowserIssues).toHaveBeenCalledTimes(2);
    await vi.waitFor(() =>
      expect(host.querySelector('[aria-label="Lỗi trình duyệt"]')).toBeNull()
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
