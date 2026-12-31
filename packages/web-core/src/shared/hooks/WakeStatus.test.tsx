// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useWakeStatus } from './useWakeStatus';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';

vi.mock('@/shared/lib/localApiTransport', () => ({
  makeLocalApiRequest: vi.fn(),
}));

function Turn() {
  return <span>{useWakeStatus() ?? 'active'}</span>;
}

it('shares read-only wake checks and retries after a temporary outage', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const el = document.createElement('div');
  const root = createRoot(el);
  const probe = vi.mocked(makeLocalApiRequest);
  probe
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json({ data: { state: 'running' } }));
  try {
    act(() =>
      root.render(
        <>
          <Turn />
          <Turn />
        </>
      )
    );
    act(() => {
      window.dispatchEvent(new Event('hivedeck-suspend'));
    });
    expect(el.textContent).toBe('sleepingsleeping');
    vi.setSystemTime(Date.now() + 8 * 3600000);
    await act(async () => {
      window.dispatchEvent(new Event('hivedeck-resume'));
    });
    expect(el.textContent).toBe('recoveringrecovering');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(el.textContent).toBe('activeactive');
    expect(
      probe.mock.calls.map(([url, init]) => [url, init?.method ?? 'GET'])
    ).toEqual([
      ['/api/router/status', 'GET'],
      ['/api/router/status', 'GET'],
    ]);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
