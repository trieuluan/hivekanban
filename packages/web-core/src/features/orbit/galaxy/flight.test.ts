import { expect, it } from 'vitest';
import { galaxyCloudPhase, stationCloudPhase } from './flight';
it('keeps the view clear until late approach AND full viewport coverage', () => {
  expect(galaxyCloudPhase(0.69, 1.3)).toBe(0);
  expect(galaxyCloudPhase(0.9, 0.99)).toBe(0);
  expect(galaxyCloudPhase(0.8, 1)).toBeGreaterThan(0);
});
it('meets at the same cloud phase in either direction and clears before landing', () => {
  expect(galaxyCloudPhase(1, 1.1)).toBeCloseTo(stationCloudPhase(0));
  expect(stationCloudPhase(0.7)).toBeGreaterThan(1);
});
