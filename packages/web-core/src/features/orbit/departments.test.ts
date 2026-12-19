import { it, expect } from 'vitest';
import { emptyRules, keyFor, resolveRoom, layout, path } from './departments';
import type { Activity } from './activity';
it('routes BOTT-164 by status, individual pin, card, assignment and tag id', () => {
  const rules = emptyRules();
  rules.tags['tag-id'] = 'design';
  const assign = (state: Activity, meta: unknown = {}) =>
    resolveRoom(state, 'BOTT-164', 'agy', meta, ['tag-id'], rules).roomId;
  const meta = {
    delegation_notes: { phase: 'implementation', department: 'design' },
  };
  expect(assign('running')).toBe('design');
  expect(assign('running', meta)).toBe('engineering');
  expect(
    assign('running', { delegation_notes: { department: 'research' } })
  ).toBe('research');
  expect(
    assign('running', { orbit: { workspace_id: 'other', department: 'qa' } })
  ).toBe('design');
  rules.cards['BOTT-164'] = 'wing-launch';
  expect(assign('running', meta)).toBe('wing-launch');
  rules.crew.agy = 'qa';
  expect(assign('running', meta)).toBe('qa');
  expect(assign('planning')).toBe('planning');
  expect(assign('failed')).toBe('incident');
  expect(assign('waiting')).toBe('review');
  expect(assign('closed')).toBe('archive');
  expect(keyFor('bot-trading')).not.toBe(keyFor('hivedeck'));
});
it('ignores prose and invalid hints, and uses deterministic tag priority', () => {
  const r = emptyRules();
  const m = { department: '<script>', description: 'QA', title: 'deploy' };
  expect(resolveRoom('running', 'x', 'w', m, [], r).roomId).toBe('engineering');
  r.tags = { a: 'launch', b: 'design' };
  expect(resolveRoom('running', 'x', 'w', m, ['b', 'a'], r).roomId).toBe(
    'launch'
  );
  expect(resolveRoom('idle', 'x', 'w', m, ['b'], r).roomId).toBe('lounge');
});
it.each([true, false])('connects every occupied deck, expanded=%s', (mega) => {
  const nodes = layout(mega);
  expect(nodes.length).toBe(mega ? 17 : 11);
  for (const a of nodes)
    for (const b of nodes)
      if (a !== b) expect(path(a.id, b.id, mega).at(-1)?.id).toBe(b.id);
});

it('uses configured status IDs for execution stages without inferring from text', () => {
  const rules = emptyRules();
  rules.statuses['column-id'] = 'qa';
  rules.cards.i = 'engineering';
  expect(
    resolveRoom('running', 'i', 'w', {}, [], rules, 'column-id').roomId
  ).toBe('qa');
  expect(
    resolveRoom('failed', 'i', 'w', {}, [], rules, 'column-id').roomId
  ).toBe('incident');
});

it('keeps the compact station routes aligned with its artwork', () => {
  const command = layout(false, true).find((r) => r.id === 'command');
  expect(command).toMatchObject({ x: 920, y: 276 });
  expect(path('planning', 'command', false, true).at(-1)).toEqual(command);
});
