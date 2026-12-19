import { layout, path } from './departments';
import { edges } from './decks.json';
import type { Activity } from './activity';

type Point = { x: number; y: number };
export type Seat = Point & {
  room: string;
  state: Activity;
  captain: boolean;
  solo: boolean;
};
type Stop = Point & { id?: string; wait?: number };
export function startMotion(seat: Seat, id: string) {
  const seed = Array.from(id).reduce(
    (n, c) => (n * 31 + c.charCodeAt(0)) >>> 0,
    0
  );
  return {
    x: seat.x,
    y: seat.y,
    node: seat.room,
    seat,
    seed,
    route: [] as Stop[],
    cooldown: seat.captain ? 2.1 : 1.4 + ((seed * 23) % 97) / 10,
    wait: 0,
    facing: 1,
    walking: false,
    turn: 0,
  };
}
export type Motion = ReturnType<typeof startMotion>;
export function redirect(
  m: Motion,
  seat: Seat,
  mega: boolean,
  compact: boolean
) {
  const prev = m.seat;
  m.seat = seat;
  if (
    prev.x === seat.x &&
    prev.y === seat.y &&
    prev.room === seat.room &&
    prev.state === seat.state &&
    prev.solo === seat.solo
  )
    return;
  m.wait = 0;
  // Finish the current bridge before changing course, even on a rapid reassignment.
  const next = m.route[0]?.id ? m.route[0] : undefined;
  const from = next?.id ?? m.node;
  const via = path(from, seat.room, mega, compact);
  m.route = [...(next ? [next] : []), ...via, seat];
  m.cooldown = 4 + (m.seed % 7);
}
function wander(m: Motion, mega: boolean, compact: boolean, demo: boolean) {
  const { x, y, captain, solo, state, room } = m.seat;
  m.cooldown = 8 + ((m.seed + m.turn * 7) % 12);
  m.turn++;
  const side = (m.turn + m.seed) % 2 ? 1 : -1;
  if (!captain && (state === 'idle' || (demo && state === 'running'))) {
    const neighbors = layout(mega, compact).filter((r) =>
      edges.some(
        ([a, b]) => (a === room && b === r.id) || (b === room && a === r.id)
      )
    );
    const visit = neighbors[(m.seed + m.turn) % neighbors.length];
    if (visit) {
      m.route = [
        visit,
        { x: visit.x + side * 26, y: visit.y - 11, wait: 1.8 },
        visit,
        { x, y, id: room },
      ];
      return;
    }
  }
  if (!solo || !['running', 'idle', 'planning', 'review'].includes(state))
    return;
  const dx = captain ? 50 : 29;
  m.route = [
    { x: x + side * dx, y: y - dx * 0.48, wait: 1.6 },
    { x, y },
  ];
}
export function advance(
  m: Motion,
  dt: number,
  mega: boolean,
  compact: boolean,
  demo: boolean
) {
  if (m.wait > 0) {
    m.wait -= dt;
    return;
  }
  if (!m.route.length) {
    m.cooldown -= dt;
    if (m.cooldown > 0) return;
    wander(m, mega, compact, demo);
  }
  const dest = m.route[0];
  if (!dest) return;
  const dx = dest.x - m.x,
    dy = dest.y - m.y;
  const distance = Math.hypot(dx, dy);
  if (Math.abs(dx) > 1.5) m.facing = Math.sign(dx);
  const speed = m.seat.captain ? 94 : 108 + (m.seed % 5) * 7;
  const step = dt * Math.max(speed, m.route.length > 3 ? 185 : 0);
  if (distance > step) {
    m.walking = true;
    m.x += (step * dx) / distance;
    m.y += (step * dy) / distance;
  } else {
    m.x = dest.x;
    m.y = dest.y;
    m.wait = dest.wait ?? 0;
    if (dest.id) m.node = dest.id;
    m.route.shift();
    m.walking = !!m.route.length && !m.wait;
  }
}
