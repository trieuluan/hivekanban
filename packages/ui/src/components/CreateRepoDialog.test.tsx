// @vitest-environment jsdom
import NiceModal from '@ebay/nice-modal-react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { expect, it, vi } from 'vitest';
import { CreateRepoDialog } from './CreateRepoDialog';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it('keeps a pending submission open and allows retry after an error', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  let fail!: (error: Error) => void;
  const pending = new Promise<void>((_, reject) => {
    fail = reject;
  });
  const onCreateRepo = vi.fn().mockReturnValueOnce(pending);
  const result = vi.fn();

  try {
    await act(async () => {
      root.render(
        <HotkeysProvider>
          <NiceModal.Provider />
        </HotkeysProvider>
      );
    });
    await act(async () => {
      void CreateRepoDialog.show({ onCreateRepo }).then(result);
    });
    const field = document.querySelector<HTMLInputElement>(
      '[role="dialog"] input'
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value'
      )!.set!.call(field, 'fixture');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submit = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((button) => button.textContent?.includes('createRepository'))!;
    await act(async () => submit.click());
    await act(async () => {
      submit.click();
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
    });
    expect(onCreateRepo).toHaveBeenCalledTimes(1);
    expect(result).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();

    await act(async () => fail(new Error('Fixture failure')));
    expect(document.body.textContent).toContain('Fixture failure');
    await act(async () => submit.click());
    expect(onCreateRepo).toHaveBeenCalledTimes(2);
    expect(result).toHaveBeenCalledWith({ action: 'created' });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
