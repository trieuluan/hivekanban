import { afterEach, it, vi, expect } from 'vitest';
import { preferredFollowUp, recordFollowUp, stageOf } from './ownerFollowUps';
afterEach(() => vi.unstubAllGlobals());
it('only recalls a repeated owner phrase at the matching stage, project and role', () => {
  const state = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => state.get(k),
    setItem: (k: string, v: string) => state.set(k, v),
  });
  const stage = stageOf('Đã sửa lỗi.\nTests passed');
  expect(stage).toBe('tested');
  const scope = 'crew:abc';
  recordFollowUp(scope, stage, 'commit/push');
  expect(preferredFollowUp(scope, stage)).toBe('');
  recordFollowUp(scope, stage, 'commit/push');
  expect(preferredFollowUp(scope, stage)).toBe('commit/push');
  expect(preferredFollowUp(scope, 'plan')).toBe('');
  expect(preferredFollowUp('captain:abc', stage)).toBe('');
  expect(preferredFollowUp('crew:def', stage)).toBe('');
  recordFollowUp(scope, stage, 'secret: never store me');
  expect(preferredFollowUp(scope, stage)).toBe('');
  expect([...state.values()].join()).not.toMatch(
    /secret|store me|commit\/push/
  );
});
it('does not suggest publishing changes after failure, restrictions or an existing push', () => {
  for (const line of [
    'Fixed, tests failed',
    'Đã sửa, chưa test',
    'Đã sửa, test đạt, không push',
    'Implemented. Tests passed. Pushed.',
  ])
    expect(stageOf(line)).not.toBe('tested');
});
it('ignores invalid local data and unavailable storage', () => {
  vi.stubGlobal('localStorage', {
    getItem: () => JSON.stringify(['deploy', 'deploy']),
  });
  expect(preferredFollowUp('crew:a', 'tested')).toBe('');
  expect(() => recordFollowUp('crew:a', 'tested', 'commit/push')).not.toThrow();
});
