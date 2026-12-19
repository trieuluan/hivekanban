import { describe, expect, it } from 'vitest';
import { civilian, position, progress } from './lanes';
const planet = { wx: 186, wy: 0, wz: 0, worldRadius: 30 };
const origin = () => ({ wx: 0, wy: 0, wz: 0 });
function at(mode: Parameters<typeof progress>[0], lane: number, t: number) {
  return position(origin(), mode, lane, planet, progress(mode, lane, t, t));
}
describe('Galaxy lanes', () => {
  it('keeps waiting and review ships moving with distinct evenly spaced berths', () => {
    for (const mode of ['review', 'waiting'] as const) {
      expect(at(mode, 0, 0)).not.toEqual(at(mode, 0, 2));
      for (let t = 0; t < 30; t += 2) {
        const xyz = Array.from({ length: 20 }, (_, i) => at(mode, i, t));
        xyz.forEach((p, i) =>
          xyz
            .slice(i + 1)
            .forEach((q) =>
              expect(
                Math.hypot(p.wx - q.wx, p.wy - q.wy, p.wz - q.wz)
              ).toBeGreaterThan(20)
            )
        );
      }
    }
  });
  it('separates outbound lanes and returns completed ships to the planet', () => {
    const paths = Array.from(
      { length: 6 },
      (_, i) => position(origin(), 'running', i, planet, 0.5).wz
    );
    expect(new Set(paths).size).toBe(6);
    expect(at('completed', 0, 4)).toEqual(at('completed', 0, 9));
    expect(at('completed', 0, 4).wx).toBeGreaterThan(156);
    for (const state of ['failed', 'idle'] as const)
      expect(at(state, 0, 0)).toEqual(at(state, 0, 1));
  });
  it('moves civilian traffic between real planets', () => {
    const other = { wx: 1, wy: 2, wz: 3 };
    expect(civilian(origin(), planet, other, 0, 1).wx).toBeCloseTo(planet.wx);
    expect(civilian(origin(), planet, other, 1, 1).wx).toBeCloseTo(other.wx);
  });
});
