// @vitest-environment jsdom
import { Provider as NiceModalProvider } from '@ebay/nice-modal-react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { expect, it, vi } from 'vitest';
import { CreateIssueDialog } from './CreateIssueDialog';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/shared/hooks/useOperations', () => ({
  usePreset: () => ({ data: null }),
}));
vi.mock('@/shared/hooks/useUserSystem', () => ({
  useUserSystem: () => ({ profiles: [] }),
}));
vi.mock('@/shared/stores/useUiPreferencesStore', () => ({
  useShowAdvanced: () => [false],
}));
vi.mock('@/pages/kanban/PipelineSection', () => ({
  PipelineSection: () => null,
}));
vi.mock('@/shared/components/CardRepoPicker', () => ({
  CardRepoPicker: () => null,
}));
vi.mock('./CreateIssueLinkedSections', () => ({
  CreateIssueLinkedSections: () => null,
}));

it('locks creation while pending and permits retry after failure', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) =>
    setTimeout(fn, 0)
  );
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  let reject!: (error: Error) => void;
  const create = vi
    .fn()
    .mockReturnValueOnce(
      new Promise((_, r) => {
        reject = r;
      })
    )
    .mockResolvedValueOnce('fake-issue');
  const result = vi.fn();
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
      void CreateIssueDialog.show({
        projectId: 'fake',
        statuses: [{ id: 'todo', name: 'Todo' }],
        defaultStatusId: 'todo',
        priorities: [],
        onCreate: create,
        onUpdate: vi.fn(),
      }).then(result);
    });
    const input = document.querySelector<HTMLInputElement>(
      '[aria-label="createIssueDialog.titlePlaceholder"]'
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value'
      )!.set!.call(input, 'Fake issue');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submit = () =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="dialog"] button'
        ),
      ].find((b) => b.textContent?.includes('createIssueDialog.save'))!;
    await act(async () => {
      submit().click();
      submit().click();
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(submit().disabled).toBe(true);
    expect(
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="dialog"] button'
        ),
      ].find((b) => b.textContent === 'createIssueDialog.cancel')?.disabled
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
    expect(result).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
    await act(async () => reject(new Error('HTTP 500 fixture')));
    expect(document.body.textContent).toContain('HTTP 500 fixture');
    expect(submit().disabled).toBe(false);
    await act(async () => submit().click());
    expect(create).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
