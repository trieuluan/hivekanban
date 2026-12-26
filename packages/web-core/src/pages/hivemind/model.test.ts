import { describe, expect, it, vi } from 'vitest';
import {
  benchmarkOptions,
  replayModels,
  replayCost,
  replayVerdict,
  performanceBy,
  summarize,
  type Run,
} from './model';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';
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

it('flags paired regressions even when total pass counts match', () => {
  const a = { arm: 'A' as const, task: 'clamp', ms: 20, passed: true };
  const b = { ...a, arm: 'B' as const, passed: false };
  expect(summarize([{ ...a, passed: false }, b])).toBe('Neither passed');
  expect(summarize([a])).toBe('Incomplete');
  expect(summarize([a, a])).toBe('Incomplete');
  expect(summarize([a, { ...b, passed: true }])).toBe('Tie');
  expect(
    summarize([
      { ...a, passed: false },
      { ...b, passed: true },
    ])
  ).toBe('Improved on this suite');
  expect(
    summarize([
      a,
      b,
      { ...b, task: 'digits', passed: true },
      { ...a, task: 'digits', passed: false },
    ])
  ).toBe('Regression');
});

it('separates lifecycle status from verified project outcomes', () => {
  const a = {
    arm: 'A' as const,
    task: 'Verification',
    status: 'Passed',
    ms: 2,
    passed: true,
  };
  const b = { ...a, arm: 'B' as const };
  expect(replayVerdict([a, b])).toBe('Both passed');
  expect(replayVerdict([a, { ...b, passed: false, status: 'Exit 1' }])).toBe(
    'Regression'
  );
  expect(replayVerdict([{ ...a, passed: false }, b])).toBe('B passed');
  expect(
    replayVerdict([
      { ...a, task: 'Setup' },
      { ...b, task: 'Setup' },
    ])
  ).toBe('Scripts completed');
  expect(replayVerdict([{ ...a, passed: false }])).toBe('Failed');
});

it('distinguishes unknown, estimated and reported costs', () => {
  expect(replayCost(null, false)).toBe('—');
  expect(replayCost(0, false)).toBe('$0.0000');
  expect(replayCost(0.000001, true)).toBe('≈ <$0.0001');
  expect(replayCost(0.15368, true)).toBe('≈ $0.1537');
  expect(replayCost(0.15368, true, 'vi-VN')).toContain('0,1537');
});

it('treats an offline optional router separately from access errors', async () => {
  const request = vi.mocked(makeLocalApiRequest);
  request.mockResolvedValueOnce(
    Response.json(
      { success: false, message: 'HiveRouter is unavailable.' },
      { status: 400 }
    )
  );
  await expect(replayModels()).resolves.toBeNull();
  request.mockResolvedValueOnce(
    Response.json({ success: false, message: 'Access denied' }, { status: 403 })
  );
  await expect(replayModels()).rejects.toThrow('Access denied');
});

it('offers advertised policies first without inventing an Auto route', () => {
  expect(benchmarkOptions(['a/b', 'auto/fast', 'auto/balanced'])).toEqual({
    auto: ['auto/fast', 'auto/balanced'],
    direct: ['a/b'],
    preferred: 'auto/balanced',
  });
  expect(benchmarkOptions(['a/b']).preferred).toBe('');
  expect(benchmarkOptions(['auto/custom']).preferred).toBe('auto/custom');
});
