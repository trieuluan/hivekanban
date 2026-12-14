import { expect, it } from 'vitest';
import { readTaskOrigin } from './taskOrigin';
const origin = {
  source_issue_id: 'a',
  source_key: 'A-1',
  source_branch: 'feature',
  repo_id: 'r',
  revision: 'b'.repeat(40),
  mode: 'verification',
};
it('distinguishes snapshots, independent work and unrelated metadata', () => {
  expect(readTaskOrigin({ task_origin: origin })?.verification).toBe(true);
  expect(
    readTaskOrigin({ task_origin: { ...origin, mode: 'follow_up' } })
      ?.verification
  ).toBe(false);
  expect(
    readTaskOrigin({ task_origin: { ...origin, revision: 'main' } })
  ).toBeNull();
  expect(readTaskOrigin({ related: 'a' })).toBeNull();
});
