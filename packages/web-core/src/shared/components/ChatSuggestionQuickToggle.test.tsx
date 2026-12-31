// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider as NiceModalProvider } from '@ebay/nice-modal-react';
import { expect, it, vi } from 'vitest';
import { ChatSuggestionQuickToggle } from './ChatSuggestionQuickToggle';
const { save } = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock('@/shared/hooks/useUserSystem', () => ({
  useUserSystem: () => ({
    config: {
      next_prompt: false,
      chat_suggestions: false,
      suggestion_provider: 'local',
    },
    updateAndSaveConfig: save,
  }),
}));
vi.mock('@/shared/dialogs/settings/SettingsDialog', () => ({
  SettingsDialog: { show: vi.fn() },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (s: string) => s }),
}));
it('shows a save failure and permits retry', async () => {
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
  save.mockReset().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  try {
    await act(async () =>
      root.render(
        <NiceModalProvider>
          <ChatSuggestionQuickToggle />
        </NiceModalProvider>
      )
    );
    await act(async () => host.querySelector('button')!.click());
    const toggle =
      document.querySelector<HTMLButtonElement>('#quick-next-prompt')!;
    await act(async () => toggle.click());
    expect(save).toHaveBeenCalledWith({ next_prompt: true });
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
        'common:errors.generic'
      )
    );
    await act(async () =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
    );
    await act(async () => host.querySelector('button')!.click());
    await act(async () =>
      document.querySelector<HTMLButtonElement>('#quick-next-prompt')!.click()
    );
    expect(save).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
