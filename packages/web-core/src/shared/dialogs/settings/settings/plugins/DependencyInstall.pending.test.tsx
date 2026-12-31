// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { expect, it, vi } from 'vitest';
import { DependencyInstall } from './DependencyInstall';

const api = vi.hoisted(() => ({ plan: vi.fn(), installSystem: vi.fn() }));
vi.mock('./pluginsApi', () => ({ pluginsApi: api }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it('starts only one install and unlocks after a failure', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const rootNode = document.body.appendChild(document.createElement('div'));
  const root = createRoot(rootNode);
  const pending = Promise.withResolvers<void>();
  const done = vi.fn();
  api.plan.mockResolvedValue({
    commands: ['fake command'],
    manual: [],
    platform: 'test',
  });
  api.installSystem
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(undefined);
  try {
    await act(async () =>
      root.render(
        <HotkeysProvider>
          <DependencyInstall items={[]} done={done} />
        </HotkeysProvider>
      )
    );
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        'settings.plugins.deps.accept'
      )
    );
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'settings.plugins.deps.accept'
    )!;
    await act(async () => {
      button.click();
      button.click();
    });
    expect(api.installSystem).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.reject(new Error('fixture failed'));
      await pending.promise.catch(() => {});
    });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      'fixture failed'
    );
    expect(done).not.toHaveBeenCalled();
    const retry = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'settings.plugins.deps.retry'
    )!;
    await act(async () => retry.click());
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        'settings.plugins.deps.accept'
      )
    );
    const accept = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'settings.plugins.deps.accept'
    )!;
    await act(async () => accept.click());
    expect(api.installSystem).toHaveBeenCalledTimes(2);
    expect(done).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    rootNode.remove();
    vi.unstubAllGlobals();
  }
});
