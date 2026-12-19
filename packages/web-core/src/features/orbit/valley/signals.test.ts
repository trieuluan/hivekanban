import { describe, it, expect } from 'vitest';
import { building, transfers, tripLabel, visits } from './signals';
import type { Actor } from '../activity';
const captain: Actor = {
  id: 'captain',
  name: 'Captain',
  state: 'idle',
  roomId: 'command',
  captain: true,
};
const crew: Actor = {
  id: 'a',
  name: 'BOTT-164',
  state: 'running',
  roomId: 'engineering',
};
describe('Valley Works', () => {
  it('maps roles from routing data', () => {
    expect(
      [
        captain,
        crew,
        { ...crew, roomId: 'wing-design' },
        { ...crew, roomId: 'review' },
      ].map(building)
    ).toEqual([0, 2, 1, 3]);
  });
  it('does not replay unchanged activity or invent a return on an unknown status', () => {
    const initial = [captain, crew];
    expect(transfers([], initial)).toEqual([
      { from: 0, to: 1, name: crew.name },
    ]);
    expect(transfers(initial, initial)).toEqual([]);
    expect(
      transfers(initial, [captain, { ...crew, state: 'unknown' }])
    ).toEqual([]);
    expect(transfers(initial, [captain, { ...crew, state: 'review' }])).toEqual(
      [{ from: 1, to: 0, name: crew.name }]
    );
  });
});

it('labels the direct route once without removing unrelated card references', () => {
  expect(tripLabel('BOTT-175', 'BOTT-175 · Dev', 'BOTT-175 · QA')).toBe(
    'BOTT-175 · Dev → QA'
  );
  expect(tripLabel('A', 'AB · Design', 'Dev')).toBe('A · AB · Design → Dev');
});

it('routes actual memory, artifact and verification once per event', () => {
  const seen = new Set<string>();
  const events = (['library', 'archive', 'qa'] as const).map((facility) => ({
    facility,
    workspace: crew.id,
    id: facility,
  }));
  const actors = [captain, { ...crew, visits: events }];
  expect(visits(actors, 6, seen).map((e) => e.to)).toEqual([6, 7, 8]);
  expect(visits(actors, 6, seen)).toEqual([]);
  expect(
    visits([captain, { ...crew, id: 'other', visits: events }], 6, new Set())
  ).toEqual([]);
});
it('routes approval, error and report only on a changed state', () => {
  const initial = [captain, crew];
  const to = (state: Actor['state'], completedAt?: string) =>
    transfers(initial, [captain, { ...crew, state, completedAt }], 6);
  expect(to('waiting')[0]).toMatchObject({ from: 1, to: 9 });
  expect(to('failed')[0]).toMatchObject({ from: 1, to: 0 });
  expect(to('idle')).toEqual([]);
  expect(to('idle', '2026-12-18T01:00:00Z')[0]).toMatchObject({
    from: 1,
    to: 0,
  });
  expect(transfers([captain, { ...crew, state: 'planning' }], initial)).toEqual(
    []
  );
});

it('ignores hydration and does not send every sibling to the approval center', () => {
  const waiting = { ...crew, state: 'waiting' as const };
  expect(
    transfers([captain, { ...crew, signalsReady: false }], [captain, waiting])
  ).toEqual([]);
  expect(
    transfers([captain, crew], [captain, { ...waiting, decisionTarget: false }])
  ).toEqual([]);
});

it('does not transport historical reports on hydration', () => {
  const idle = { ...crew, state: 'idle' as const };
  const done = { ...idle, completedAt: '2026-12-18T01:00:00Z' };
  expect(transfers([captain, idle], [captain, done])).toEqual([]);
});
