// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { expect, it, vi } from 'vitest';
import { ScriptFixerDialog } from './ScriptFixerDialog';

const { update, runSetup, hide, resolve } = vi.hoisted(() => ({
  update: vi.fn(),
  runSetup: vi.fn(),
  hide: vi.fn(),
  resolve: vi.fn(),
}));
vi.mock('@/shared/lib/api', () => ({
  repoApi: {
    getById: vi.fn().mockResolvedValue({ setup_script: 'old' }),
    update,
  },
  workspacesApi: { runSetupScript: runSetup },
}));
vi.mock('@/shared/hooks/useExecutionProcesses', () => ({
  useExecutionProcesses: () => ({ executionProcesses: [] }),
}));
vi.mock('@/shared/hooks/useLogStream', () => ({
  useLogStream: () => ({ logs: [], error: null }),
}));
vi.mock('@/shared/components/VirtualizedProcessLogs', () => ({
  VirtualizedProcessLogs: () => null,
}));
vi.mock('@ebay/nice-modal-react', () => ({
  create: (component: unknown) => component,
  useModal: () => ({ visible: true, hide, resolve }),
  show: vi.fn(),
  remove: vi.fn(),
  hide: vi.fn(),
}));
vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

it('does not duplicate save and test and displays a failed run result', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = new QueryClient();
  const pending = Promise.withResolvers<unknown>();
  update.mockReset().mockReturnValueOnce(pending.promise);
  runSetup
    .mockReset()
    .mockResolvedValue({ success: false, message: 'HTTP 500 synthetic' });
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <HotkeysProvider>
            <ScriptFixerDialog
              scriptType="setup"
              repos={[{ id: 'r', path: '/fake' } as never]}
              workspaceId="w"
            />
          </HotkeysProvider>
        </QueryClientProvider>
      );
    });
    const textarea = document.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        'value'
      )!.set!.call(textarea, 'new');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const save = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('scriptFixer.saveButton')
    )!;
    const test = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('scriptFixer.saveAndTestButton')
    )!;
    await act(async () => {
      test.click();
      save.click();
      test.click();
    });
    expect(update).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({});
      await pending.promise;
    });
    expect(runSetup).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('HTTP 500 synthetic');
    expect(test.disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});

it('blocks closing during save, shows a failure and permits retry', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = new QueryClient();
  const pending = Promise.withResolvers<unknown>();
  update
    .mockReset()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({});
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <HotkeysProvider>
            <ScriptFixerDialog
              scriptType="setup"
              repos={[{ id: 'r', path: '/fake' } as never]}
              workspaceId="w"
            />
          </HotkeysProvider>
        </QueryClientProvider>
      );
    });
    const textarea = document.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        'value'
      )!.set!.call(textarea, 'new');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const button = (text: string) =>
      [...document.querySelectorAll('button')].find((b) =>
        b.textContent?.includes(text)
      )!;
    const save = button('scriptFixer.saveButton');
    await act(async () => save.click());
    expect(update).toHaveBeenCalledTimes(1);
    expect(save.disabled).toBe(true);
    expect(button('common:buttons.close').disabled).toBe(true);
    expect(document.querySelector('button .lucide-x')).toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    const overlay =
      document.querySelector('[role=dialog]')!.previousElementSibling!;
    await act(async () => {
      overlay.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0 })
      );
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
      save.click();
    });
    expect(hide).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.reject(new Error('HTTP 500'));
      await pending.promise.catch(() => {});
    });
    expect(document.body.textContent).toContain('HTTP 500');
    expect(save.disabled).toBe(false);
    await act(async () => save.click());
    expect(update).toHaveBeenCalledTimes(2);
    expect(resolve).toHaveBeenCalledWith({ action: 'saved' });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});
