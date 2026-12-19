import { it, expect } from 'vitest';
import {
  defaultTarget,
  canRoute,
  parseOrder,
  orderForSession,
} from './commands';
const m = {
  id: 'a',
  ref: 'BOTT-164',
  title: 'test',
  status: 'Todo',
  ready: true,
  members: ['one', 'two'].map((id) => ({ id, name: id, busy: false })),
};
it('binds the typed crew number to the card and preserves notes', () => {
  expect(parseOrder('/giao bott-164 2 kiểm thử', [m])).toEqual({
    mission: 'a',
    target: 'two',
    note: 'kiểm thử',
    source: '',
  });
  for (const text of [
    '/giao BOTT-164 3',
    '/giao BOTT-16 new',
    '/giao BOTT-164 0',
  ])
    expect(parseOrder(text, [m])).toBeUndefined();
});
it('rejects invalidated assignments, cross-card transfers and missing Captain', () => {
  expect(canRoute(m, 'two', 'one', true)).toBe(true);
  expect(canRoute(m, 'new', '', false)).toBe(true);
  for (const [to, from] of [
    ['one', 'one'],
    ['two', 'gone'],
    ['gone', ''],
    ['captain', ''],
  ])
    expect(canRoute(m, to, from, false)).toBe(false);
  expect(canRoute({ ...m, ready: false }, 'new', '', true)).toBe(false);
  expect(canRoute({ ...m, members: [] }, 'two', '', true)).toBe(false);
  expect(canRoute(undefined, 'new', '', true)).toBe(false);
});

it('reuses even a busy workspace instead of forking', () => {
  expect(defaultTarget({ ...m, members: [] })).toBe('new');
  const busy = { ...m.members[0], busy: true };
  expect(defaultTarget({ ...m, members: [busy] })).toBe('one');
  expect(defaultTarget({ ...m, members: [busy, m.members[1]] })).toBe('two');
});

it('keeps BOTT-172 handoff drafts scoped to the selected card and exact recipient', () => {
  const order = { mission: '172', target: 'qa', source: 'dev', note: 'Check' };
  expect(orderForSession(order, 'qa', 'cap', '172')).toBe(order);
  expect(orderForSession(order, 'cap', 'cap', '172')).toBeUndefined();
  expect(orderForSession(order, 'qa', 'cap', 'other')).toBeUndefined();
  expect(
    orderForSession({ ...order, target: 'captain' }, 'cap', 'cap', '172')
  ).toBeDefined();
  expect(
    orderForSession({ ...order, target: 'captain' }, 'cap', 'newCap', '172')
  ).toBeUndefined();
  expect(
    orderForSession({ ...order, target: 'new' }, 'new', 'cap', '172')
  ).toBeUndefined();
});
