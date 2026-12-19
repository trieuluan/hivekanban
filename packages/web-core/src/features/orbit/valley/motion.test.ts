import { describe, expect, it } from 'vitest';
import { nextFrame } from '../graphics';
import { laneOffset, routeWidth } from './motion';

describe('freight motion', () => {
  it('keeps every moving route readable at city zoom and emphasizes the tracked truck', () => {
    for (const zoom of [0.35, 1, 2.25]) {
      for (const part of ['empty', 'run', 'return']) {
        const width = routeWidth(part, zoom, false);
        expect(width * zoom).toBeGreaterThanOrEqual(2.5);
        expect(routeWidth(part, zoom, true)).toBeGreaterThan(width);
      }
      for (const part of ['park', 'load', 'drop', 'received'])
        expect(routeWidth(part, zoom, true)).toBe(0);
    }
  });
  const street = [0, 93, 186, 279].map((a) => ({ a, b: 0 }));
  it('keeps the lane through straight intersections', () => {
    expect(laneOffset(street, 0, 93, 93)).toBe(8);
    expect(laneOffset(street, 1, 0, 93)).toBe(8);
    expect(laneOffset(street, 1, 93, 93)).toBe(8);
  });
  it('eases into a turn and stays centered at docks', () => {
    const path = [...street, { a: 279, b: 93 }, { a: 279, b: 133, dock: true }];
    expect(laneOffset(path, 2, 79, 93)).toBe(4);
    expect(laneOffset(path, 2, 93, 93)).toBe(0);
    expect(laneOffset(path, 3, 0, 93)).toBe(0);
    expect(laneOffset(path, 4, 20, 40)).toBe(0);
  });
  it('schedules 60 draws per second on 60 and 120 Hz displays without catch-up bursts', () => {
    for (const hz of [60, 120]) {
      let due = 0,
        frames = 0;
      for (let i = 0; i < hz; i++) {
        const now = (i * 1000) / hz;
        if (now + 1 < due) continue;
        due = nextFrame(now, due, 1000 / 60);
        frames++;
      }
      expect(frames).toBe(60);
    }
    expect(nextFrame(500, 100, 16)).toBe(516);
  });
});
