// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { GuideDialogShell } from './GuideDialogShell';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it('focuses the guide and restores its opener after Escape', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const close = vi.fn();
  const render = (open: boolean) =>
    act(async () => {
      root.render(
        <>
          <button>Open guide</button>
          {open && (
            <GuideDialogShell
              topics={[{ id: 'intro', title: 'Welcome', content: 'Hello' }]}
              closeLabel="Close"
              onClose={close}
            />
          )}
        </>
      );
    });

  try {
    await render(false);
    const opener = host.querySelector('button')!;
    opener.focus();
    await render(true);
    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog?.querySelector('h2')?.textContent).toBe('Welcome');
    expect(dialog?.contains(document.activeElement)).toBe(true);
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
    });
    expect(close).toHaveBeenCalledOnce();
    await render(false);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.activeElement).toBe(opener);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
