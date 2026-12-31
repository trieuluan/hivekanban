// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { expect, it, vi } from 'vitest';
import { PluginsSettingsSection } from './PluginsSettingsSection';
const { upgrade, setEnabled, list, plugin } = vi.hoisted(() => ({
  upgrade: vi.fn(),
  setEnabled: vi.fn(),
  list: vi.fn(),
  plugin: {
    name: 'fixture',
    source: 'repository',
    version: '1',
    enabled: true,
    skills: [],
    mcp: [],
    dependencies: [],
    notes: [],
    unsupported: [],
    secret_status: [],
  },
}));
vi.mock('./plugins/pluginsApi', () => ({
  pluginsApi: {
    list: list.mockResolvedValue([plugin]),
    setEnabled,
    compatibility: vi.fn().mockResolvedValue([]),
    updateInfo: vi
      .fn()
      .mockResolvedValue({ label: '2', tag: 'v2', hash: 'fake' }),
    upgrade,
  },
}));
vi.mock('./plugins/PluginDependencies', () => ({
  PluginDependencies: () => null,
  useDependencies: () => ({
    rows: [],
    needed: false,
    blocked: false,
    retry: vi.fn(),
  }),
}));
vi.mock('./plugins/AddPluginDialog', () => ({
  AddPluginDialog: () => null,
  siblingSource: () => '',
}));
vi.mock('./plugins/ImportFromCli', () => ({ ImportFromCli: () => null }));
vi.mock('./plugins/MarketplaceCatalog', () => ({
  MarketplaceCatalog: () => null,
}));
vi.mock('./plugins/PluginAvatar', () => ({ PluginAvatar: () => null }));
vi.mock('./plugins/PluginDetail', () => ({ PluginDetail: () => null }));
vi.mock('./plugins/PluginHeader', () => ({ PluginHeader: () => null }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (s: string) => s }),
}));
it('permits another plugin to toggle while the first toggle is pending', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const pending = Promise.withResolvers<void>();
  list.mockResolvedValue([plugin, { ...plugin, name: 'second' }]);
  setEnabled
    .mockReset()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue(undefined);
  try {
    await act(async () =>
      root.render(
        <HotkeysProvider>
          <PluginsSettingsSection />
        </HotkeysProvider>
      )
    );
    await vi.waitFor(() =>
      expect(host.querySelectorAll('[role="switch"]')).toHaveLength(2)
    );
    const [first, second] = [
      ...host.querySelectorAll<HTMLButtonElement>('[role="switch"]'),
    ];
    await act(async () => first!.click());
    expect(first!.disabled).toBe(true);
    expect(second!.disabled).toBe(false);
    await act(async () => second!.click());
    expect(setEnabled).toHaveBeenCalledWith('second', false);
  } finally {
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    await act(async () => root.unmount());
    host.remove();
    list.mockResolvedValue([plugin]);
    vi.unstubAllGlobals();
  }
});

it('does not submit plugin update twice and permits retry after failure', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const pending = Promise.withResolvers<never>();
  upgrade
    .mockReset()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ version: '2' });
  try {
    await act(async () =>
      root.render(
        <HotkeysProvider>
          <PluginsSettingsSection />
        </HotkeysProvider>
      )
    );
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        'settings.plugins.listUpgrade'
      )
    );
    const select = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'settings.plugins.listUpgrade'
    )!;
    await act(async () => select.click());
    const apply = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'settings.plugins.upgrade'
    )!;
    await act(async () => {
      apply.click();
      apply.click();
    });
    expect(upgrade).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.reject(new Error('fixture failed'));
      await pending.promise.catch(() => {});
    });
    expect(document.body.textContent).toContain('fixture failed');
    expect(apply.disabled).toBe(false);
    await act(async () => apply.click());
    expect(upgrade).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
