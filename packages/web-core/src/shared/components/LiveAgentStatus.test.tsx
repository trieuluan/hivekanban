// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import type { ComputerSession } from '@vibe/ui/lib/computerUse.d';
import { LiveAgentStatus } from './LiveAgentStatus';

vi.mock('@/shared/hooks/useTheme', () => ({}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/shared/lib/api', () => ({
  executionProcessesApi: { getDetails: async () => ({ observed_models: [] }) },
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
