// @vitest-environment jsdom
import { act } from 'react';
import { BaseCodingAgent } from 'shared/types';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import type { ComputerSession } from '@vibe/ui/lib/computerUse.d';
import { LiveAgentStatus } from './LiveAgentStatus';

vi.mock('@/shared/hooks/useTheme', () => ({}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
const getDetails = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ observed_models: [] })
);
vi.mock('@/shared/lib/api', () => ({
  executionProcessesApi: { getDetails },
}));

it('subscribes only while open and rejects stale session data', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const pending = Promise.withResolvers<ComputerSession | null>();
  const session = vi.fn().mockReturnValueOnce(pending.promise);
  const show = vi.fn().mockResolvedValue(true);
  const unsubscribe = vi.fn();
  let notify: (id: string) => void = () => {};
  const onChange = vi.fn((fn: typeof notify) => {
    notify = fn;
    return unsubscribe;
  });
  vi.stubGlobal('hivekanbanDesktop', {
    isElectron: true,
    computerPip: { session, show, onChange },
  });
  const client = new QueryClient();
  const el = document.createElement('div');
  document.body.append(el);
  const root = createRoot(el);
  const clickCard = vi.fn();
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <div onClick={clickCard}>
            <LiveAgentStatus
              turn={{
                process_id: 'run',
                executor: null,
                started_at: new Date().toISOString(),
                phase: 'review',
              }}
            />
          </div>
        </QueryClientProvider>
      )
    );
    expect(onChange).not.toHaveBeenCalled();
    const trigger = el.querySelector('button')!;
    await act(async () => trigger.click());
    expect(session).toHaveBeenCalledWith('run');
    notify('unrelated');
    expect(session).toHaveBeenCalledTimes(1);
    session.mockResolvedValueOnce({
      id: 'new',
      name: 'Fixture',
      control: false,
    });
    await act(async () => notify('run'));
    await act(async () =>
      pending.resolve({ id: 'stale', name: 'Previous', control: true })
    );
    const dialog = document.querySelector('[role=dialog]')!;
    expect(dialog.textContent).toContain('Fixture');
    expect(dialog.textContent).toContain('computerUse.observe');
    expect(dialog.textContent).not.toContain('Previous');
    const action = dialog.querySelector('button')!;
    await act(async () => {
      trigger.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })
      );
    });
    expect(document.activeElement).toBe(action);
    await act(async () => action.click());
    expect(show).toHaveBeenCalledWith('run', 'new');
    expect(clickCard).not.toHaveBeenCalled();
    session.mockResolvedValueOnce(null);
    await act(async () => notify('run'));
    expect(dialog.textContent).not.toContain('Fixture');
    await act(async () => trigger.click());
    expect(unsubscribe).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    el.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});

it.each([
  ['captain', ['observed'], 'configured', 'liveTurn.modelobserved'],
  ['crew', [], 'native', 'liveTurn.configuredModelnative'],
  ['card', ['custom-r2'], null, 'liveTurn.model—'],
] as const)(
  'shows the best available model on demand for %s',
  async (surface, models, configured, expected) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const client = new QueryClient();
    const el = document.createElement('div');
    document.body.append(el);
    const root = createRoot(el);
    getDetails.mockClear().mockResolvedValueOnce({
      observed_models: models,
      configured_model: configured,
      hive_router: surface === 'card',
      combo: 'custom',
    });
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <LiveAgentStatus
              captain={surface === 'captain'}
              card={surface === 'card'}
              turn={{
                process_id: surface,
                executor: BaseCodingAgent.ANTIGRAVITY,
                started_at: new Date().toISOString(),
              }}
            />
          </QueryClientProvider>
        )
      );
      expect(getDetails).not.toHaveBeenCalled();
      await act(async () => el.querySelector('button')!.click());
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(document.querySelector('[role=dialog]')?.textContent).toContain(
        expected
      );
      expect(getDetails).toHaveBeenCalledExactlyOnceWith(surface);
    } finally {
      await act(async () => root.unmount());
      el.remove();
      client.clear();
      vi.unstubAllGlobals();
    }
  }
);

it('separates tool and model activity and only shows build hints on demand', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const client = new QueryClient();
  const el = document.createElement('div');
  document.body.append(el);
  const root = createRoot(el);
  const since = new Date().toISOString();
  const render = (state: 'waiting' | 'receiving' | 'finished') =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <LiveAgentStatus
            card
            turn={{
              process_id: 'qa',
              started_at: since,
              executor: BaseCodingAgent.CODEX,
              activity:
                state === 'waiting'
                  ? { kind: 'test', tool: 'Rust', since }
                  : null,
              inference:
                state === 'finished'
                  ? null
                  : { since, receiving: state === 'receiving' },
              build_hints: {
                rust_wrapper: 'disabled',
                cargo_target_override: false,
                go_cache_override: false,
                node_cache_override: false,
                python_cache_override: false,
              },
            }}
          />
        </QueryClientProvider>
      )
    );
  try {
    await render('waiting');
    expect(el.textContent).toContain('liveTurn.activity.test · Rust');
    expect(el.textContent).toContain('liveTurn.activity.model');
    expect(document.querySelector('[role=dialog]')).toBeNull();
    const trigger = el.querySelector('button')!;
    await act(async () => trigger.click());
    const text = document.querySelector('[role=dialog]')?.textContent;
    expect(text).toContain('liveTurn.cache.disabled');
    expect(text).toContain('liveTurn.cache.delegated');
    await act(async () => trigger.click());
    await render('receiving');
    expect(el.textContent).toContain('liveTurn.activity.receiving');
    expect(el.textContent).not.toContain('Rust');
    await render('finished');
    expect(el.textContent).not.toContain('liveTurn.activity.');
  } finally {
    await act(async () => root.unmount());
    el.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});

it.each([
  ['none', {}, null],
  [
    'activity',
    { activity: { kind: 'check' as const, tool: 'JS', since: '' } },
    'liveTurn.activity.check · JS',
  ],
  [
    'inference',
    { inference: { since: '', receiving: false } },
    'liveTurn.activity.model',
  ],
])('shows agent and current step on one line: %s', async (_, extra, text) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const client = new QueryClient();
  const el = document.createElement('div');
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <LiveAgentStatus
            line
            fallback="working"
            turn={{
              process_id: 'line',
              executor: BaseCodingAgent.CODEX,
              started_at: new Date().toISOString(),
              ...extra,
            }}
          />
        </QueryClientProvider>
      )
    );
    expect(el.textContent).toContain('Codex');
    expect(el.textContent).toContain('00:00');
    if (text) expect(el.textContent).toContain(text);
    else expect(el.textContent).not.toContain('liveTurn.activity.');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
