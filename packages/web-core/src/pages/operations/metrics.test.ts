import { describe, it, expect } from 'vitest';
import type { Measurement, Run } from '@/shared/hooks/useOperations';
import {
  defaultRun,
  formatDurationSeconds,
  summarize,
  timelineEvents,
} from './metrics';

const sample: Measurement = {
  hour: 0,
  source: 'proxy',
  model: null,
  runs: 1,
  measured: 1,
  priced: 0,
  input: 3,
  output: 4,
  cost: null,
  cache_write: null,
};
const run: Run = {
  id: 'one',
  workspace: 'w',
  seq: 1,
  retired: true,
  captain: false,
  start: '2026-12-10T02:00:00Z',
  end: '2026-12-10T02:01:00Z',
  status: 'completed',
  items: [{ criterion: 'test', detail: 'ok', state: 'verified' }],
};
describe('operations projections', () => {
  it('keeps missing cost separate from zero and groups by source and alias', () => {
    const m = summarize([
      sample,
      { ...sample, hour: 23, cost: 0, priced: 1, cache_write: 5 },
      { ...sample, source: 'cli', model: 'alias' },
      { ...sample, source: null, measured: 0, input: null, output: null },
    ]);
    expect([m.runs, m.known, m.priced, m.measured]).toEqual([4, 1, 1, 3]);
    expect(m.rows.map((x) => x.cost)).toEqual([0, null, null]);
    expect(m.hours).toHaveLength(24);
    expect(m.hours[0].input).toBe(3);
    expect(m.hours[23].output).toBe(8);
    expect(m.totalInput).toBe(9);
    expect(m.totalOutput).toBe(12);
    expect(m.totalCacheWrite).toBe(5);
    expect(m.totalCost).toBe(0);
    expect(sample.input).toBe(3);
  });

  it('returns null totalCost when no runs are priced', () => {
    const m = summarize([
      sample,
      { ...sample, hour: 1, cost: null, priced: 0 },
    ]);
    expect(m.totalCost).toBeNull();
    expect(m.totalInput).toBe(6);
    expect(m.totalOutput).toBe(8);
  });

  it('prefers current scope even before the first criterion arrives', () => {
    const fresh = { ...run, id: 'new', retired: false, items: [], end: null };
    expect(defaultRun([run, fresh])).toBe(fresh);
    expect(defaultRun([])).toBeUndefined();
    expect(defaultRun([run])?.retired).toBe(true);
  });
  it('sorts events of overlapping sessions without inventing an exit', () => {
    const events = timelineEvents([
      run,
      { ...run, start: '2026-12-10T02:00:30Z', end: null },
    ]);
    expect(events.map((e) => e.time)).toEqual([
      run.end,
      '2026-12-10T02:00:30Z',
      run.start,
    ]);
  });

  it('formats run durations cleanly in Vietnamese', () => {
    expect(formatDurationSeconds('2026-12-10T02:00:00Z', null)).toBe(
      'Đang chạy'
    );
    expect(
      formatDurationSeconds('2026-12-10T02:00:00Z', '2026-12-10T02:00:45Z')
    ).toBe('45 giây');
    expect(
      formatDurationSeconds('2026-12-10T02:00:00Z', '2026-12-10T02:07:32Z')
    ).toBe('7 phút 32 giây');
    expect(
      formatDurationSeconds('2026-12-10T02:00:00Z', '2026-12-10T03:12:00Z')
    ).toBe('1 giờ 12 phút');
  });
});

it('counts a fallback execution once and separates partial estimates from billing', () => {
  const m = summarize([
    {
      ...sample,
      execution: 'x',
      model: 'a',
      billed: 0.02,
      cost: 0.03,
      priced: 1,
      cache_read: 9,
      requests: 2,
      priced_requests: 2,
    },
    { ...sample, execution: 'x', model: 'b', requests: 1 },
    { ...sample, execution: 'y', model: 'a', cost: 0, priced: 1 },
  ]);
  expect([m.runs, m.priced, m.requests, m.pricedRequests]).toEqual([
    2, 1, 3, 2,
  ]);
  expect([m.billed, m.totalCost, m.totalCacheRead]).toEqual([0.02, 0.03, 9]);
  expect(m.rows).toHaveLength(2);
});
