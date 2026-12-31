// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { expect, it, vi } from 'vitest';
import { AddPluginDialog } from './AddPluginDialog';

const { preview, install } = vi.hoisted(() => ({
  preview: vi.fn(),
  install: vi.fn(),
}));
vi.mock('./pluginsApi', () => ({
  pluginsApi: { preview, install },
  PluginConflictError: class extends Error {},
}));
vi.mock('./PluginDependencies', () => ({
  useDependencies: () => ({
    rows: [],
    needed: false,
    blocked: false,
    retry: vi.fn(),
  }),
  PluginDependencies: () => null,
}));
vi.mock('./DependencyProvider', () => ({ DependencyProvider: () => null }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it('keeps the dialog open during preview and does not send twice', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const pending = Promise.withResolvers<never>();
  const retry = Promise.withResolvers<never>();
  const close = vi.fn();
  preview
    .mockReset()
    .mockReturnValueOnce(pending.promise)
    .mockReturnValueOnce(retry.promise);
  try {
    await act(async () =>
      root.render(
        <HotkeysProvider>
          <AddPluginDialog
            open
            onClose={close}
            onInstalled={vi.fn()}
            initialSource="/fake/plugin"
          />
        </HotkeysProvider>
      )
    );
    const form = document.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    expect(preview).toHaveBeenCalledTimes(1);
    const cancel = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'settings.plugins.addDialog.cancel'
    )!;
    await act(async () => {
      cancel.click();
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
    });
    expect(cancel.disabled).toBe(true);
    expect(close).not.toHaveBeenCalled();
    await act(async () => {
      pending.reject(new Error('fixture failed'));
      await pending.promise.catch(() => {});
    });
    expect(document.body.textContent).toContain('fixture failed');
    expect(cancel.disabled).toBe(false);
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    expect(preview).toHaveBeenCalledTimes(2);
    await act(async () => {
      retry.reject(new Error('retry fixture'));
      await retry.promise.catch(() => {});
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('keeps the dialog open while installation is pending and permits retry', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const pending = Promise.withResolvers<never>();
  const retry = Promise.withResolvers<never>();
  const close = vi.fn();
  preview.mockReset().mockResolvedValue({
    name: 'fixture',
    version: '1',
    notes: [],
    skills: [],
    mcp: [],
    unsupported: [],
  });
  install
    .mockReset()
    .mockReturnValueOnce(pending.promise)
    .mockReturnValueOnce(retry.promise);
  try {
    await act(async () =>
      root.render(
        <HotkeysProvider>
          <AddPluginDialog
            open
            onClose={close}
            onInstalled={vi.fn()}
            initialSource="/fake/plugin"
          />
        </HotkeysProvider>
      )
    );
    const form = document.querySelector('form')!;
    await act(async () =>
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      )
    );
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'settings.plugins.addDialog.installTo'
    )!;
    expect(button.disabled).toBe(false);
    await act(async () => {
      button.click();
      button.click();
    });
    expect(install).toHaveBeenCalledTimes(1);
    const cancel = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'settings.plugins.addDialog.cancel'
    )!;
    await act(async () => {
      cancel.click();
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
    });
    expect(cancel.disabled).toBe(true);
    expect(close).not.toHaveBeenCalled();
    await act(async () => {
      pending.reject(new Error('install failed'));
      await pending.promise.catch(() => {});
    });
    expect(document.body.textContent).toContain('install failed');
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(install).toHaveBeenCalledTimes(2);
    await act(async () => {
      retry.reject(new Error('retry failed'));
      await retry.promise.catch(() => {});
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
