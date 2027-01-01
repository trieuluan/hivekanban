// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { StatusExtras } from './StatusExtras';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

async function text(props: Partial<ComponentProps<typeof StatusExtras>>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const el = document.createElement('div');
  const root = createRoot(el);
  await act(async () =>
    root.render(
      <StatusExtras
        crew
        hasStep={false}
        toolRunning={false}
        runningToolLabel={null}
        activeTurnFocus={null}
        backgroundWaitMessage={null}
        backgroundWait={null}
        isWaitingForModel={false}
        {...props}
      >
        fallback
      </StatusExtras>
    )
  );
  const result = el.textContent;
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  return result;
}

const running = { toolRunning: true, runningToolLabel: 'pnpm test' };
const waiting = { activeTurnFocus: 'focus', isWaitingForModel: true };

it('drops generic labels only when telemetry names the step', async () => {
  expect(await text({ ...running, hasStep: true })).toBe('pnpm test');
  expect(await text(running)).toBe(
    'conversation.runningCommandInlinepnpm test'
  );
  expect(await text({ ...waiting, hasStep: true })).toBe('focus');
  expect(await text(waiting)).toContain('conversation.waitingForModel');
});

it('leaves the captain fallback alone', async () => {
  expect(await text({ crew: false })).toBe('fallback');
  expect(await text({})).toBe('');
});
