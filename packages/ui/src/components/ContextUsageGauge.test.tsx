import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ContextUsageGauge } from './ContextUsageGauge';
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('./Tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const context = { total_tokens: 190000, model_context_window: 1048576 };
it('distinguishes pending, zero and measured cache while streaming', () => {
  const ui = render(<ContextUsageGauge tokenUsageInfo={context} isRunning />);
  fireEvent.click(screen.getByRole('button'));
  expect(screen.getByText('Đang cập nhật…')).toBeTruthy();
  ui.rerender(
    <ContextUsageGauge
      tokenUsageInfo={{ ...context, input_tokens: 100, cache_read_tokens: 0 }}
      isRunning
    />,
  );
  expect(screen.getByText('0%')).toBeTruthy();
  ui.rerender(
    <ContextUsageGauge
      tokenUsageInfo={{
        ...context,
        input_tokens: 20,
        cache_read_tokens: 70,
        cache_creation_tokens: 10,
        output_tokens: 500,
      }}
      isRunning
    />,
  );
  expect(screen.getByText('70%')).toBeTruthy();
});
it('never combines live input with stale cached tokens or a different session', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { input_tokens: 25, cache_read_tokens: 75, categories: [] },
        }),
      })
      .mockImplementation(() => new Promise(() => {})),
  );
  const ui = render(
    <ContextUsageGauge sessionId="a" tokenUsageInfo={context} isRunning />,
  );
  await screen.findByRole('button');
  fireEvent.click(screen.getByRole('button'));
  expect(await screen.findByText('75%')).toBeTruthy();
  ui.rerender(
    <ContextUsageGauge
      sessionId="a"
      tokenUsageInfo={{ ...context, input_tokens: 25 }}
      isRunning
    />,
  );
  expect(screen.queryByText('75%')).toBeNull();
  ui.rerender(
    <ContextUsageGauge sessionId="b" tokenUsageInfo={context} isRunning />,
  );
  expect(screen.getByText('Đang cập nhật…')).toBeTruthy();
});
