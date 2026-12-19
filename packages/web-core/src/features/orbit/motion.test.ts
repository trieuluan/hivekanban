import { it, expect } from 'vitest';
import { advance, redirect, startMotion, type Seat } from './motion';
import { layout } from './departments';
const desk = (room: string, state: Seat['state'] = 'running'): Seat => {
  const { x, y } = layout(false).find((r) => r.id === room)!;
  return { x, y, room, state, solo: true, captain: false };
};
it('walks across connected rooms and re-routes without snapping', () => {
  const m = startMotion(desk('planning'), 'crew');
  redirect(m, desk('qa'), false, false);
  expect(m.route[0].id).toBe('engineering');
  advance(m, 0.03, false, false, false);
  const before = m.x;
  redirect(m, desk('design'), false, false);
  expect(m.x).toBe(before);
  expect(m.route[0].id).toBe('engineering');
  for (let i = 0; i < 300; i++) advance(m, 0.03, false, false, false);
  expect(m.node).toBe('design');
});
it('returns from an idle visit without changing the assignment', () => {
  const m = startMotion(desk('lounge', 'idle'), 'crew');
  m.cooldown = 0;
  advance(m, 0.03, false, false, false);
  expect(m.walking).toBe(true);
  for (let i = 0; i < 260; i++) advance(m, 0.03, false, false, false);
  expect(m.node).toBe('lounge');
  expect(m.seat.room).toBe('lounge');
});
it.each([
  'waiting',
  'failed',
  'sleep',
  'unknown',
  'offline',
  'closed',
] as const)('keeps %s at the desk', (state) => {
  const m = startMotion(desk('qa', state), 'crew');
  advance(m, 20, false, false, true);
  expect(m.route).toHaveLength(0);
});
