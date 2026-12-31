// @vitest-environment jsdom
import { Provider as NiceModalProvider } from '@ebay/nice-modal-react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { expect, it, vi } from 'vitest';
import { ReleaseTagDialog } from './ReleaseTagDialog';

const api = vi.hoisted(() => ({
  createReleaseTag: vi.fn(),
  getReleasePreflight: vi.fn(),
}));
vi.mock('@/shared/lib/api', () => ({ repoApi: api }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it('locks release while pending, displays failure and permits retry', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  api.getReleasePreflight.mockResolvedValue({
    target_branch: 'main',
    existing_tags: [],
    suggested_tag: 'v1.0.0',
    has_remote: true,
    head_oid: 'abcdef123456',
    commits_ahead: 0,
  });
  let reject!: (error: Error) => void;
  api.createReleaseTag.mockReturnValueOnce(
    new Promise((_, r) => {
      reject = r;
    })
  );
  api.createReleaseTag.mockResolvedValueOnce({
    tag_name: 'v1.0.0',
    target_branch: 'main',
    head_oid: 'abcdef123456',
    remote_name: 'origin',
  });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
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
      void ReleaseTagDialog.show({ repoId: 'fake', repoName: 'fake' });
    });
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('Đóng & Push tag v1.0.0')
    );
    const button = () =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="dialog"] button'
        ),
      ].find((b) => b.textContent?.includes('Đóng & Push tag'))!;
    await act(async () => button().click());
    expect(api.createReleaseTag).toHaveBeenCalledTimes(1);
    expect(button().disabled).toBe(true);
    expect(
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="dialog"] button'
        ),
      ].find((b) => b.textContent === 'Huỷ')?.disabled
    ).toBe(true);
    expect(document.querySelector('[role="dialog"] .lucide-x')).toBeNull();
    await act(async () => {
      button().click();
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
    expect(api.createReleaseTag).toHaveBeenCalledTimes(1);
    await act(async () => reject(new Error('HTTP 500 fixture')));
    expect(document.body.textContent).toContain('HTTP 500 fixture');
    expect(button().disabled).toBe(false);
    expect(document.querySelector('[role="dialog"] .lucide-x')).not.toBeNull();
    await act(async () => button().click());
    expect(api.createReleaseTag).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});
