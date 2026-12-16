import { expect, it } from 'vitest';
import { attentionGroups, type AttentionCard } from './usePlanRuns';

function row(id: string, group: AttentionCard['group']) {
  return {
    attention: { id, simple_id: id, title: id, group, workspaces: [id] },
  };
}

it('keeps all reviews reachable and promotes pending Crew approvals exactly once', () => {
  const rows = {
    a: row('a', 'review'),
    b: row('b', 'review'),
    c: row('c', 'review'),
    d: row('d', 'review'),
    e: row('e', 'review'),
    f: row('f', 'suggestion'),
    g: row('g', null),
  };
  const groups = attentionGroups(rows, new Set(['a', 'g']));
  expect(groups.decision.map((c) => c.id)).toEqual(['a', 'g']);
  expect(groups.review.map((c) => c.id)).toEqual(['b', 'c', 'd', 'e']);
  expect(groups.suggestion.map((c) => c.id)).toEqual(['f']);
  expect(attentionGroups(rows, new Set()).decision).toEqual([]);
  expect(attentionGroups({}, new Set(['a']))).toEqual({
    decision: [],
    review: [],
    suggestion: [],
  });
});
