import { expect, it } from 'vitest';
import { byIssue, resultState } from './results';
import type { Run } from './model';

const run: Run = {
  id: 'a',
  project: 'p',
  card: 'A',
  status: 'completed',
  time: '',
  check: '',
  executor: '',
  verdict: 'unknown',
  revision: 0,
};
it('keeps the latest run first and separates projects', () => {
  const other = { ...run, project: 'other' };
  const earlier = { ...run, id: 'b' };
  expect(byIssue([run, other, earlier])).toEqual([[run, earlier], [other]]);
});
it('does not infer a verdict from completion or a raw observation', () => {
  expect(resultState(run)).toBe('Insufficient evidence');
  const observation = { revision: [], checks: [], reason: '' };
  expect(resultState({ ...run, observation })).toBe('Skipped');
  expect(
    resultState({ ...run, observation: { ...observation, state: 'blocked' } })
  ).toBe('Blocked');
  expect(
    resultState({
      ...run,
      observation: {
        ...observation,
        checks: [{ command: 'npm test', directory: '', state: 'passed' }],
        partial: true,
      },
    })
  ).toBe('Partial coverage');
  expect(resultState({ ...run, observation, revision: 2 })).toBe('Cleared');
  expect(
    resultState({ ...run, observation, revision: 1, verdict: 'pass' })
  ).toBe('pass');
});
