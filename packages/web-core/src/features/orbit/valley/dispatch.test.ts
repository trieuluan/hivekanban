import { expect, it } from 'vitest';
import type { Actor } from '../activity';
import { transfers } from './signals';
import {
  address,
  destinations,
  owner,
  livery,
  enqueue,
  Traffic,
  type Freight,
} from './dispatch';

it('dispatches three briefs concurrently and keeps destinations by workspace ID', () => {
  const actors: Actor[] = ['captain', 'a', 'b', 'c'].map((id, i) => ({
    id,
    name: id,
    roomId: 'design',
    captain: !i,
    state: 'running',
  }));
  const jobs = transfers([], actors).map((j) => address(j, actors)!);
  expect(jobs.map(owner)).toEqual(['a', 'b', 'c']);
  const next = destinations([actors[0], actors[3], actors[1]], 4);
  expect(jobs.map((j) => next.get(j.to))).toEqual([2, undefined, 1]);
  for (const job of jobs) expect(livery(owner(job))).toMatch(/^#[0-9a-f]{6}$/);
  expect(address({ from: 1, to: 1, name: 'loop' }, actors)).toBeUndefined();
});
it('coalesces visits and preserves explicit handoff order for the sending workspace', () => {
  const queue: Freight[] = [];
  const visit = { from: 'a', to: 'library', facility: 'library', name: 'read' };
  enqueue(queue, visit);
  enqueue(queue, visit);
  for (const to of ['b', 'c'])
    enqueue(queue, { from: 'a', to, name: to, direct: true });
  expect(queue.map(owner)).toEqual(['a', 'a', 'a']);
  expect(queue.map((j) => j.to)).toEqual(['b', 'c', 'library']);
});
type Car = Parameters<Traffic['enter']>[0];
function car(path: Car['path'], offset = 66): Car {
  return { path, index: 0, axis: 0, offset, len: 100 };
}
it('honours lights and prevents simultaneous entry into a crossing', () => {
  const t = new Traffic(),
    cross = { junction: true };
  const a = car([{}, cross]),
    b = car([{}, cross]);
  expect(t.step(a, 5, 2)).toBe(0);
  expect(a.waiting).toBe(true);
  expect(t.step(a, 10, 2)).toBe(2);
  expect(t.step(b, 10, 2)).toBe(0);
  t.remove(a);
  expect(t.step(b, 10, 2)).toBe(2);
});
it('keeps a headway and leaves the junction clear if the exit is backed up', () => {
  const t = new Traffic(),
    cross = { junction: true },
    end = {};
  const lead = car([cross, end], 40),
    rear = car([cross, end], 6),
    incoming = car([{}, cross, end]);
  t.enter(lead);
  expect(t.step(rear, 0, 5)).toBe(1);
  expect(t.step(incoming, 0, 2)).toBe(0);
  lead.offset = 61;
  expect(t.step(incoming, 0, 2)).toBe(2);
});
it('allows the dock occupant to pull out before accepting another truck', () => {
  const t = new Traffic(),
    dock = { dock: true },
    road = { junction: false };
  const first = car([road, dock], 69),
    second = car([{}, road, dock], 75);
  expect(t.step(first, 0, 1)).toBe(1);
  expect(t.step(second, 0, 1)).toBe(0);
  t.release(first);
  expect(t.step(second, 0, 1)).toBe(1);
});
