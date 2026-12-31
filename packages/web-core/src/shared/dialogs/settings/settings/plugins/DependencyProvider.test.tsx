// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { expect, it, vi } from 'vitest';
import { DependencyProvider } from './DependencyProvider';
vi.mock('./pluginsApi', () => ({
  pluginsApi: { list: async () => [{ name: 'fixture', asset_hash: 'abc' }] },
}));
vi.mock('./PluginScopeEditor', () => ({
  PluginScopeEditor: () => 'Scope ready',
}));
vi.mock('./PluginDetail', () => ({ PluginDetail: () => 'Detail ready' }));
vi.mock('./PluginDependencies', () => ({
  PluginDependencies: () => null,
  useDependencies: () => ({ needed: false }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (s: string) => s }),
}));
it('renders both dependency sections without duplicate keys', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <HotkeysProvider>
          <DependencyProvider name="fixture" close={() => {}} />
        </HotkeysProvider>
      )
    );
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('Scope ready');
      expect(document.body.textContent).toContain('Detail ready');
    });
    expect(
      error.mock.calls.some((args) => String(args[0]).includes('same key'))
    ).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    error.mockRestore();
    vi.unstubAllGlobals();
  }
});
