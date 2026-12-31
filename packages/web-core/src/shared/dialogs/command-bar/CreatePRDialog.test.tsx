// @vitest-environment jsdom
import { Provider as NiceModalProvider } from '@ebay/nice-modal-react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { expect, it, vi } from 'vitest';
import { CreatePRDialog } from './CreatePRDialog';

const api = vi.hoisted(() => ({
  createPR: vi.fn(),
  getFirstUserMessage: vi.fn(),
}));
vi.mock('@/shared/lib/api', () => ({ workspacesApi: api }));
vi.mock('@/shared/hooks/useUserSystem', () => ({
  useUserSystem: () => ({ config: {}, environment: {} }),
}));
vi.mock('@/shared/hooks/useRepoBranches', () => ({
  useRepoBranches: () => ({ data: [] }),
}));
vi.mock('@/shared/components/tasks/BranchSelector', () => ({
  default: () => null,
}));
vi.mock('@/shared/dialogs/auth/GhCliSetupDialog', () => ({
  GhCliSetupDialog: {},
  mapGhCliErrorToUi: vi.fn(),
  GhCliHelpInstructions: () => null,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it('recovers from a rejected create PR request and permits retry', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  api.createPR.mockReset();
  api.getFirstUserMessage.mockResolvedValue('Synthetic title');
  let fail!: (error: Error) => void;
  api.createPR.mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = reject;
    })
  );
  api.createPR.mockResolvedValueOnce({ success: true, data: 'fake' });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <HotkeysProvider>
          <NiceModalProvider />
        </HotkeysProvider>
      )
    );
    await act(async () => {
      void CreatePRDialog.show({
        attempt: { id: 'fake' } as never,
        repoId: 'fake',
      });
    });
    await vi.waitFor(() =>
      expect(
        (document.querySelector('#pr-title') as HTMLInputElement)?.value
      ).toContain('Synthetic')
    );
    const submit = () =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="dialog"] button'
        ),
      ].find(
        (b) =>
          b.textContent?.includes('createPrDialog.createButton') ||
          b.textContent?.includes('createPrDialog.creating')
      )!;
    await act(async () => submit().click());
    await act(async () => fail(new Error('Network fixture')));
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('Network fixture')
    );
    expect(submit().disabled).toBe(false);
    await act(async () => submit().click());
    expect(api.createPR).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('locks create PR while pending and allows retry after HTTP 500', async () => {
  api.createPR.mockReset();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  api.getFirstUserMessage.mockResolvedValue('Synthetic title');
  let fail!: (result: { success: false; message: string }) => void;
  api.createPR.mockReturnValueOnce(
    new Promise((resolve) => {
      fail = resolve;
    })
  );
  api.createPR.mockResolvedValueOnce({ success: true, data: 'fake' });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <HotkeysProvider>
          <NiceModalProvider />
        </HotkeysProvider>
      )
    );
    await act(async () => {
      void CreatePRDialog.show({
        attempt: { id: 'fake' } as never,
        repoId: 'fake',
      });
    });
    await vi.waitFor(() =>
      expect(
        (document.querySelector('#pr-title') as HTMLInputElement)?.value
      ).toContain('Synthetic')
    );
    const submit = () =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="dialog"] button'
        ),
      ].find(
        (b) =>
          b.textContent?.includes('createPrDialog.createButton') ||
          b.textContent?.includes('createPrDialog.creating')
      )!;
    await act(async () => submit().click());
    expect(api.createPR).toHaveBeenCalledTimes(1);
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
    expect(api.createPR).toHaveBeenCalledTimes(1);
    await act(async () =>
      fail({ success: false, message: 'HTTP 500 fixture' })
    );
    expect(document.body.textContent).toContain('HTTP 500 fixture');
    expect(submit().disabled).toBe(false);
    await act(async () => submit().click());
    expect(api.createPR).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
