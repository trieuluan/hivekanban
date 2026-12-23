import { describe, it, expect } from 'vitest';
import { boundPosition, actionLabel } from './crewLiveModel';
describe('Crew PiP', () => {
  it('keeps the title and resize grip reachable after resizing', () => {
    for (const [w, h] of [
      [1440, 860],
      [740, 390],
      [380, 300],
    ]) {
      const p = boundPosition({ left: 1800, top: 1080, width: 800 }, w, h);
      expect(p.left + p.width).toBeLessThanOrEqual(w);
      expect(p.top + p.width / 1.6 + 72).toBeLessThanOrEqual(h);
      expect(p.left).toBeGreaterThanOrEqual(0);
    }
  });
  it('limits small widths and negative drag offsets', () => {
    expect(
      boundPosition({ left: -50, top: -70, width: 10 }, 1024, 768)
    ).toEqual({ left: 6, top: 6, width: 270 });
  });
  it('uses action names without exposing tool arguments', () => {
    expect(actionLabel('Click')).toBe('Nhấp chuột');
    expect(actionLabel('unknown')).toBe('Quan sát trang');
  });
});
