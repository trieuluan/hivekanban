import type { FlightState } from './projects';

type Point = { wx: number; wy: number; wz: number };
type Planet = Point & { worldRadius: number };
const tau = 2 * Math.PI;
export function progress(
  mode: FlightState,
  lane: number,
  time: number,
  elapsed: number
) {
  switch (mode) {
    case 'waiting':
      return time * 0.052 + (lane * 4) / 9;
    case 'review':
      return -time * 0.029 + (lane * 3) / 7;
    case 'running':
      return 0.5 - 0.5 * Math.cos(tau * (time * 0.064 + lane * 0.27 + 0.12));
    case 'completed':
      return Math.min(1, elapsed / 3.6);
    default:
      return (lane * 5 + (mode === 'failed' ? 1 : 0.5)) / 12;
  }
}

// Positions in Galaxy world coordinates. Shared rings have equal angular
// speeds, so two ships on one ring cannot overtake each other.
export function position(
  out: Point,
  mode: FlightState,
  lane: number,
  p: Planet,
  u: number
) {
  const angle = u * tau;
  if (mode === 'running' || mode === 'completed') {
    const distance = Math.hypot(p.wx, p.wz) || 1;
    const nx = p.wx / distance,
      nz = p.wz / distance;
    const returning = mode === 'completed';
    const side = (lane % 2 === 0 ? 1 : -1) * (1 + Math.floor(lane / 2));
    const bend = side * (16 + Math.sin(Math.PI * u) * 24);
    const along =
      66 + (distance - 66 - p.worldRadius * (returning ? 0.55 : 1.25)) * u;
    const offset = returning
      ? bend * (1 - u) + Math.sin(lane * 2.4) * u * p.worldRadius * 0.48
      : bend;
    out.wx = nx * along - nz * offset;
    out.wz = nz * along + nx * offset;
    out.wy =
      p.wy * u +
      (1 - u) * 12 +
      Math.sin(Math.PI * u) * (22 + side * 5) +
      (returning ? u * p.worldRadius * 0.74 : 0);
  } else {
    const review = mode === 'review',
      waiting = mode === 'waiting',
      failed = mode === 'failed';
    const ring = Math.floor(lane / (review ? 7 : waiting ? 9 : 12));
    const radius =
      (review ? 83 : waiting ? 116 : failed ? 76 : 96) +
      ring * (waiting ? 34 : 24);
    out.wx = Math.sin(angle) * radius;
    out.wz = Math.cos(angle) * radius;
    out.wy = (review ? 21 : waiting ? 6 : failed ? -16 : -25) + ring * 9;
  }
  return out;
}

// Ambient transports have no workspace, event or approval identity.
export function civilian(
  out: Point,
  a: Point,
  b: Point,
  u: number,
  lane: number
) {
  const dx = b.wx - a.wx,
    dz = b.wz - a.wz;
  const bend =
    ((lane % 2 ? -1 : 1) * Math.sin(Math.PI * u) * 75) /
    (Math.hypot(dx, dz) || 1);
  out.wx = a.wx + dx * u - dz * bend;
  out.wz = a.wz + dz * u + dx * bend;
  out.wy = a.wy + (b.wy - a.wy) * u - Math.sin(Math.PI * u) * (44 + lane * 12);
  return out;
}
