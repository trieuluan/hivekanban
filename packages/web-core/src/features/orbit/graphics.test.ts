import { describe, it, expect } from 'vitest';
import { frameInterval } from './graphics';
describe('Orbit frame budget', () => {
  it('reduces motion after 30 seconds and recovers on input', () => {
    expect(frameInterval(false, false, 29999, 'balanced', 0)).toBe(1000 / 30);
    expect(frameInterval(false, false, 30000, 'balanced', 0)).toBe(1000 / 15);
    expect(frameInterval(false, false, 31000, 'balanced', 30999)).toBe(
      1000 / 30
    );
  });
  it('keeps the camera and active rooms responsive', () => {
    expect(frameInterval(false, true, 40000, 'balanced', 0)).toBe(1000 / 60);
    expect(frameInterval(true, false, 40000, 'balanced', 0)).toBe(1000 / 60);
  });
  it('caps eco and allows smooth overviews', () => {
    expect(frameInterval(true, true, 0, 'eco', 0)).toBe(1000 / 30);
    expect(frameInterval(false, false, 0, 'smooth', 0)).toBe(1000 / 60);
    expect(frameInterval(false, false, 31000, 'smooth', 0)).toBe(1000 / 15);
  });
});
