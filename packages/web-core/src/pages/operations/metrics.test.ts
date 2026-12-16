import { describe, it, expect } from 'vitest';
import type { Measurement, Run } from '@/shared/hooks/useOperations';
import { defaultRun, summarize, timelineEvents } from './metrics';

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
      { ...sample, hour: 23, cost: 0, priced: 1 },
      { ...sample, source: 'cli', model: 'alias' },
      { ...sample, source: null, measured: 0, input: null, output: null },
    ]);
    expect([m.runs, m.known, m.priced, m.measured]).toEqual([4, 1, 1, 3]);
    expect(m.rows.map((x) => x.cost)).toEqual([0, null, null]);
    expect(m.hours).toHaveLength(24);
    expect(m.hours[0].input).toBe(3);
    expect(m.hours[23].output).toBe(8);
    expect(sample.input).toBe(3);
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
});
