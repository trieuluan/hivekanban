// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { ContextDialog } from './ContextDialog';

const { action } = vi.hoisted(() => ({ action: vi.fn() }));
vi.mock('./contextActions', () => ({ contextAction: action }));
vi.mock('@/shared/components/AgentIcon', () => ({
  AgentIcon: () => null,
  getAgentName: (name: string) => name,
}));

it('starts only one action while a request is pending and retries after failure', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const showModal = Object.getOwnPropertyDescriptor(
    HTMLDialogElement.prototype,
    'showModal'
  );
  const close = Object.getOwnPropertyDescriptor(
    HTMLDialogElement.prototype,
    'close'
  );
  HTMLDialogElement.prototype.showModal = vi.fn();
  HTMLDialogElement.prototype.close = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const opener = document.body.appendChild(document.createElement('button'));
  const other = document.body.appendChild(document.createElement('button'));
  opener.focus();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const pending = Promise.withResolvers<unknown>();
  const complete = vi.fn();
  action.mockImplementation((_id, name) =>
    name === 'status'
      ? Promise.resolve({
          checkpoints: [],
          targets: [],
          executor: 'CODEX',
          automatic: false,
        })
      : pending.promise
  );
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ContextDialog
            id="fake"
            mode="compact"
            initialFocus=""
            close={vi.fn()}
            complete={complete}
          />
        </QueryClientProvider>
      )
    );
    await vi.waitFor(() =>
      expect(
        [...document.querySelectorAll('button')].find(
          (b) => b.textContent === 'Nén ngữ cảnh'
        )?.disabled
      ).toBe(false)
    );
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Nén ngữ cảnh'
    )!;
    await act(async () => {
      button.click();
      button.click();
    });
    expect(
      action.mock.calls.filter(([, name]) => name === 'compact')
    ).toHaveLength(1);
    await act(async () => {
      pending.reject(new Error('fixture failed'));
      await pending.promise.catch(() => {});
    });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      'fixture failed'
    );
    expect(button.disabled).toBe(false);
    expect(complete).not.toHaveBeenCalled();
    action.mockResolvedValueOnce({ engine: 'native', session_id: 'fixture' });
    await act(async () => button.click());
    expect(
      action.mock.calls.filter(([, name]) => name === 'compact')
    ).toHaveLength(2);
    expect(complete).toHaveBeenCalledTimes(1);
    button.focus();
    await act(async () => root.render(null));
    expect(document.activeElement).toBe(opener);
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ContextDialog
            id="fake"
            mode="compact"
            initialFocus=""
            close={vi.fn()}
            complete={complete}
          />
        </QueryClientProvider>
      )
    );
    other.focus();
    await act(async () => root.render(null));
    expect(document.activeElement).toBe(other);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    opener.remove();
    other.remove();
    client.clear();
    if (showModal)
      Object.defineProperty(
        HTMLDialogElement.prototype,
        'showModal',
        showModal
      );
    else
      delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>)
        .showModal;
    if (close)
      Object.defineProperty(HTMLDialogElement.prototype, 'close', close);
    else
      delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close;
    vi.unstubAllGlobals();
  }
});
