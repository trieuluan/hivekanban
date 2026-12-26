import { describe, expect, it, vi } from 'vitest';
import { performanceBy, type Run } from './model';
vi.mock('@/shared/lib/localApiTransport', () => ({
  makeLocalApiRequest: vi.fn(),
}));
describe('HiveMind evidence', () => {
  it('counts independent cards and excludes unverified completions', () => {
    const run: Run = {
      executor: 'Claude',
      id: '1',
      project: 'A',
      card: 'ABC-1',
      status: 'completed',
      verdict: 'pass',
      check: 'pytest',
      revision: 1,
      time: '',
    };
    const runs = [
      run,
      { ...run, id: '2', verdict: 'fail' },
      { ...run, id: '3', project: 'B', verdict: 'fail' },
      { ...run, id: '4', card: 'ABC-2', verdict: 'unknown' },
    ];
    expect(performanceBy(runs, 'executor')).toEqual([
      { name: 'Claude', passed: 1, total: 2 },
    ]);
    expect(performanceBy(runs, 'check')[0].total).toBe(2);
  });
});
