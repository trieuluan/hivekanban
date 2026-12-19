import { expect, it } from 'vitest';
import { collection, needsReview } from './collection';
import { destinations } from './dispatch';
import { facilities } from './signals';
const actor = {
  id: 'w',
  state: 'waiting' as const,
  roomId: 'qa',
  name: 'Crew',
  signalsReady: true,
  finished: true,
};
it('keeps the approval route on core for all layouts', () => {
  for (const n of [4, 12, 30]) {
    const sites = destinations([], n);
    expect(sites.get('approval')).toBe(sites.get('core'));
    expect(sites.get('core')).toBe(n + 2 + facilities.length);
  }
});
it('ignores stale plan decisions and unrelated workspaces', () => {
  expect(needsReview(actor)).toBe(true);
  expect(needsReview({ ...actor, signalsReady: false })).toBeFalsy();
  expect(needsReview({ ...actor, decisionTarget: false })).toBeFalsy();
});
it('scopes files to project cards and requires workspace evidence for handoff', () => {
  const file = {
    path: 'w/a',
    name: 'a',
    mime: 'text/plain',
    size: 1,
    execution_id: 'e',
    created_at: '2026',
  };
  const data = { other: [file], card: [file, { ...file, path: 'x/a' }] };
  const record = {
    issue: { id: 'card', simple_id: 'A', title: 'task' },
    members: [actor],
    done: true,
  };
  expect(collection([record], data).map((f) => f.delivered)).toEqual([
    true,
    false,
  ]);
  expect(
    collection([{ ...record, done: false }], data).some((f) => f.delivered)
  ).toBe(false);
});
