import { it, expect } from 'vitest';
import { completed, deliveryRoute, newRoutes } from './events';
it('only celebrates known open cards becoming done', () => {
  const done = { id: '1', ref: 'BOTT-164', done: true };
  const open = { ...done, done: false };
  const unknown = { ...done, done: null };
  for (const before of [[], [unknown], [done]])
    expect(completed(before, [done])).toEqual([]);
  expect(completed([open], [unknown])).toEqual([]);
  expect(completed([open], [done])).toEqual([done]);
});
it('routes handoffs by workspace identity and skips missing or same endpoints', () => {
  const actors = ['captain', 'b', 'a'].map((id) => ({ id }));
  const event = { from: 'a', to: 'b', name: 'BOTT-164' };
  expect(deliveryRoute(actors, event)).toMatchObject({ from: 2, to: 1 });
  for (const from of ['b', 'captain', 'gone'])
    expect(deliveryRoute(actors, { ...event, from })).toBeNull();
});

it('dispatches each accepted handoff once, even with reordered lots or batched events', () => {
  const seen = new Set<string>();
  const crew = ['captain', 'qa', 'design'].map((id) => ({ id }));
  const trip = { id: 'run1', name: 'BOTT-173', from: 'design', to: 'qa' };
  expect(newRoutes(crew.slice(0, 2), [trip], seen)).toEqual([]);
  expect(
    newRoutes(crew, [trip, trip, { ...trip, id: 'run2' }], seen)
  ).toHaveLength(2);
  expect(newRoutes([crew[0], crew[2], crew[1]], [trip], seen)).toEqual([]);
  expect(seen.size).toBe(1);
});
