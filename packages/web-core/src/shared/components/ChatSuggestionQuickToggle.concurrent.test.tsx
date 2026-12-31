// @vitest-environment jsdom
import { act, createContext } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Provider as NiceModalProvider } from '@ebay/nice-modal-react';
import { expect, it, vi } from 'vitest';
import { ChatSuggestionQuickToggle } from './ChatSuggestionQuickToggle';
import { UserSystemContext } from '@/shared/hooks/useUserSystem';
import { useUserSystemController } from '@/shared/hooks/useUserSystemController';
import type { Config, UserSystemInfo } from 'shared/types';
vi.mock('@/shared/lib/hmrContext', () => ({
  createHmrContext: (_key: string, initial: unknown) => createContext(initial),
}));
vi.mock('@/shared/dialogs/settings/SettingsDialog', () => ({
  SettingsDialog: { show: vi.fn() },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (s: string) => s }),
}));
it('does not overwrite one suggestion setting with another while saving', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const initial = {
    next_prompt: false,
    chat_suggestions: false,
    suggestion_provider: 'local',
  } as Config;
  let stored = initial;
  const pending = Promise.withResolvers<void>();
  const save = vi.fn(async (config: Config) => {
    if (config.next_prompt && !config.chat_suggestions) await pending.promise;
    stored = config;
    return config;
  });
  const load = async () => ({ config: stored }) as UserSystemInfo;
  const key = ['fixture'];
  function Harness() {
    const { value } = useUserSystemController({ queryKey: key, load, save });
    return (
      <UserSystemContext.Provider value={value}>
        <ChatSuggestionQuickToggle />
      </UserSystemContext.Provider>
    );
  }
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <NiceModalProvider>
            <Harness />
          </NiceModalProvider>
        </QueryClientProvider>
      )
    );
    await vi.waitFor(() => expect(host.querySelector('button')).not.toBeNull());
    await act(async () => host.querySelector('button')!.click());
    const first =
      document.querySelector<HTMLButtonElement>('#quick-next-prompt')!;
    const second = document.querySelector<HTMLButtonElement>(
      '#quick-chat-suggestions'
    )!;
    await act(async () => first.click());
    await act(async () => second.click());
    expect(save).toHaveBeenCalledTimes(1);
    expect(first.disabled).toBe(true);
    expect(second.disabled).toBe(true);
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    await vi.waitFor(() => expect(second.disabled).toBe(false));
    await act(async () => second.click());
    expect(save).toHaveBeenCalledTimes(2);
    expect(stored.next_prompt).toBe(true);
    expect(stored.chat_suggestions).toBe(true);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    save.mockRejectedValueOnce(new Error('fake failure'));
    await act(async () => first.click());
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('common:errors.generic')
    );
    await vi.waitFor(() =>
      expect(client.getQueryData<UserSystemInfo>(key)?.config.next_prompt).toBe(
        true
      )
    );
    await act(async () =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
    );
    await act(async () => host.querySelector('button')!.click());
    const retry =
      document.querySelector<HTMLButtonElement>('#quick-next-prompt')!;
    await act(async () => retry.click());
    expect(stored.next_prompt).toBe(false);
    expect(stored.chat_suggestions).toBe(true);
    log.mockRestore();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});
