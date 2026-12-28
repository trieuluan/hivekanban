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
    />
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
    />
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
      .mockImplementation(() => new Promise(() => {}))
  );
  const ui = render(
    <ContextUsageGauge sessionId="a" tokenUsageInfo={context} isRunning />
  );
  await screen.findByRole('button');
  fireEvent.click(screen.getByRole('button'));
  expect(await screen.findByText('75%')).toBeTruthy();
  ui.rerender(
    <ContextUsageGauge
      sessionId="a"
      tokenUsageInfo={{ ...context, input_tokens: 25 }}
      isRunning
    />
  );
  expect(screen.queryByText('75%')).toBeNull();
  ui.rerender(
    <ContextUsageGauge sessionId="b" tokenUsageInfo={context} isRunning />
  );
  expect(screen.getByText('Đang cập nhật…')).toBeTruthy();
});
it('keeps provider and nested model separate and distinguishes a configured backup from a used one', async () => {
  const data = {
    upstream: '9router',
    model: 'edge/vendor/model-one',
    requested_model: 'auto/best~night-shift',
    model_context_window: 400000,
    categories: [],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ success: true, data: { ...data } }),
    }))
  );
  const ui = render(
    <ContextUsageGauge sessionId="route" tokenUsageInfo={context} />
  );
  fireEvent.click(screen.getByRole('button'));
  expect(await screen.findByText('vendor/model-one')).toBeTruthy();
  expect(screen.getByText('via HiveRouter')).toBeTruthy();
  expect(screen.getByText('edge · auto/best')).toBeTruthy();
  expect(screen.getByText('contextUsage.backup · night-shift')).toBeTruthy();
  expect(screen.getByTitle('400000')).toBeTruthy();
  Object.assign(data, {
    model: 'other/model-two',
    fallback_combo: 'night-shift',
    fallback_reason: 'credits_exhausted',
    previous_model: data.model,
    model_context_window: null,
  });
  ui.rerender(
    <ContextUsageGauge
      sessionId="route"
      tokenUsageInfo={{ ...context, total_tokens: 192000 }}
    />
  );
  expect(await screen.findByText('model-two')).toBeTruthy();
  expect(
    screen.getByText('contextUsage.fallbackReasons.credits_exhausted')
  ).toBeTruthy();
  expect(
    screen.getByText('contextUsage.usingBackup · night-shift')
  ).toBeTruthy();
  expect(
    screen.getByText('contextUsage.switchedFrom · edge/vendor/model-one')
  ).toBeTruthy();
  expect(screen.queryByTitle('400000')).toBeNull();
  expect(screen.getByRole('button', { expanded: true }).textContent).toBe('—');
});
it('does not present a legacy Auto alias as a resolved model or reuse its window', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          upstream: '9router',
          model: 'auto/best~saved',
          model_context_window: 200000,
          categories: [],
        },
      }),
    }))
  );
  render(<ContextUsageGauge sessionId="legacy" tokenUsageInfo={context} />);
  fireEvent.click(screen.getByRole('button'));
  expect(await screen.findByText('contextUsage.unresolved')).toBeTruthy();
  expect(screen.getByText('auto/best')).toBeTruthy();
  expect(screen.queryByTitle('200000')).toBeNull();
});
it.each(['in_flight_budget_exhausted', 'unsupported_model'])(
  'shows %s without a backup combo',
  async (reason) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            upstream: '9router',
            model: 'vendor/model-two',
            fallback_reason: reason,
            categories: [],
          },
        }),
      }))
    );
    render(<ContextUsageGauge sessionId={reason} tokenUsageInfo={context} />);
    fireEvent.click(screen.getByRole('button'));
    expect(
      await screen.findByText(`contextUsage.fallbackReasons.${reason}`)
    ).toBeTruthy();
  }
);

it('keeps the main context and cache separate from helper and CLI totals', async () => {
  const data = {
    upstream: '9router',
    model: 'edge/primary',
    requested_model: 'auto/large',
    categories: [],
    payload_tokens: 100,
    model_context_window: 1000,
    input_tokens: 75,
    cache_read_tokens: 25,
    auxiliary: {
      requested_model: 'auto/small~spare',
      model: 'edge/helper',
      requests: 4,
      input_tokens: 321,
      output_tokens: 21,
    },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ success: true, data }),
    }))
  );
  render(
    <ContextUsageGauge
      sessionId="routed"
      tokenUsageInfo={{ ...context, input_tokens: 500, cache_read_tokens: 500 }}
    />
  );
  fireEvent.click(screen.getByRole('button'));
  expect(await screen.findByText('primary')).toBeTruthy();
  expect(screen.getByText('edge/helper')).toBeTruthy();
  expect(screen.getByText('auto/small · 321 in · 21 out')).toBeTruthy();
  expect(screen.getByText('25%')).toBeTruthy();
  expect(screen.getByRole('button', { expanded: true }).textContent).toBe(
    '10%'
  );
});

it('does not present missing helper metering as a free call', async () => {
  const data = {
    upstream: '9router',
    model: 'edge/primary',
    payload_tokens: 80,
    model_context_window: 1000,
    categories: [],
    auxiliary: {
      requested_model: 'helper',
      model: 'vendor/helper',
      requests: 1,
      missing_usage: 1,
      input_tokens: 0,
      output_tokens: 0,
    },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ success: true, data }),
    }))
  );
  render(<ContextUsageGauge sessionId="partial" tokenUsageInfo={context} />);
  fireEvent.click(screen.getByRole('button'));
  expect(await screen.findByText(/contextUsage.unknownTokens/)).toBeTruthy();
  expect(screen.queryByText(/0 in · 0 out/)).toBeNull();
});
