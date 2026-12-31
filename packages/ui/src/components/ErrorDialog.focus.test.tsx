// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from '@ebay/nice-modal-react';
import { expect, it, vi } from 'vitest';
import { ErrorDialog } from './ErrorDialog';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it.each([false, true])(
  'restores requested focus unless another dialog is active (%s)',
  async (otherOpen) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.body.appendChild(document.createElement('div'));
    const target = document.body.appendChild(document.createElement('button'));
    const root = createRoot(host);
    let other: HTMLDivElement | undefined;
    try {
      await act(async () => root.render(<Provider />));
      await act(async () => {
        void ErrorDialog.show({
          title: 'Error',
          message: 'failure',
          returnFocus: () => target,
        });
      });
      await vi.waitFor(() =>
        expect(document.body.textContent).toContain('failure')
      );
      let otherButton: HTMLButtonElement | undefined;
      if (otherOpen) {
        other = document.body.appendChild(document.createElement('div'));
        other.setAttribute('role', 'dialog');
        otherButton = other.appendChild(document.createElement('button'));
        otherButton.focus();
      }
      await act(async () => {
        ErrorDialog.hide();
      });
      if (otherOpen) {
        await act(
          async () => new Promise((resolve) => setTimeout(resolve, 50))
        );
        expect(document.activeElement).not.toBe(target);
      } else {
        await vi.waitFor(() => expect(document.activeElement).toBe(target));
      }
    } finally {
      await act(async () => root.unmount());
      other?.remove();
      target.remove();
      host.remove();
      vi.unstubAllGlobals();
    }
  }
);
