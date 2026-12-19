import { expect, it } from 'vitest';
import { officePage } from './Arrival';
import { districts, shipVariant, type Ship } from './projects';

it('resolves the workspace page without treating Captain or a missing crew as an office', () => {
  const ids = ['captain', ...Array.from({ length: 61 }, (_, i) => String(i))];
  expect(officePage(ids, 'captain')).toBeUndefined();
  expect(officePage(ids, 'unknown')).toBeUndefined();
  expect([0, 29, 30, 59, 60].map((i) => officePage(ids, String(i)))).toEqual([
    0, 0, 1, 1, 2,
  ]);
});
it('keeps hulls stable between status changes', () => {
  expect(
    ['BOTT-173', 'BOTT-174', 'BOTT-175'].map((ref) => shipVariant(ref, 'x'))
  ).toEqual([2, 0, 1]);
  expect(shipVariant('XYZ', 'ws')).toBeLessThan(3);
});
it('limits districts per planet but keeps mixed signals', () => {
  const ship = (project: string, mode: Ship['mode'], id: string): Ship => ({
    project,
    mode,
    id,
    lane: 0,
    name: id,
    title: id,
    running: mode === 'running',
    waiting: mode === 'waiting',
    variant: 0,
  });
  const group = districts([
    ...Array.from({ length: 50 }, (_, i) => ship('a', 'running', String(i))),
    ship('b', 'review', 'b'),
    ship('a', 'waiting', 'w'),
    ship('a', 'failed', 'f'),
  ]);
  expect(group.get('a')?.map((s) => s.id)).toEqual(['0', 'w', 'f']);
  expect(group.get('b')?.map((s) => s.id)).toEqual(['b']);
});
