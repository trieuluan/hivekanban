// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { useLiveTelemetry } from './useLiveTelemetry';

vi.mock('@/shared/lib/api', () => ({
  handleApiResponse: async () => ({}),
}));

function Observer() {
  useLiveTelemetry(true);
  return null;
}

it('shares one polling loop between late-mounted observers', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const fetch = vi.fn(async () => ({}));
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient();
  const root = createRoot(document.createElement('div'));
  const render = (both: boolean) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Observer />
          {both && <Observer />}
        </QueryClientProvider>
      )
    );
  try {
    await render(false);
    await act(() => vi.advanceTimersByTimeAsync(2500));
    await render(true);
    await act(() => vi.advanceTimersByTimeAsync(20000));
    // initial + one every 5s over 22.5s
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(6);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
