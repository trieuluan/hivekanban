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
  expect(preferredFollowUp(scope, stage)).toBe('publishChanges');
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
it('requires evidence before advancing through the conversation', () => {
  expect(stageOf('Nguyên nhân: cache cũ')).toBe('diagnosed');
  expect(stageOf('Đề xuất: đổi cache')).toBe('proposal');
  expect(stageOf('Kế hoạch: sửa cache. Nghiệm thu: cache đúng')).toBe('plan');
  expect(stageOf('Đã sửa cache')).toBe('changed');
  expect(stageOf('Tests passed', 'test lại nhé', 'Đã sửa cache')).toBe(
    'tested'
  );
  expect(stageOf('Tests passed', 'test lại nhé')).not.toBe('tested');
  expect(stageOf('Tests passed. Lint failed')).toBe('failure');
  expect(stageOf('Đã commit và push')).toBe('finished');
  expect(stageOf('Not implemented. Tests passed')).not.toBe('tested');
});
