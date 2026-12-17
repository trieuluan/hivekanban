import { describe, expect, it } from 'vitest';
import { changedColumns, sameGroups, flipDelta } from './cardLayout';

describe('flipDelta', () => {
  it('returns the offset from the old position to the new one', () => {
    expect(flipDelta({ x: 300, y: 40 }, { x: 0, y: 120 })).toEqual({
      x: 300,
      y: -80,
    });
  });

  it('skips new cards, sub-pixel moves and huge jumps', () => {
    expect(flipDelta(undefined, { x: 0, y: 0 })).toBeNull();
    expect(flipDelta({ x: 10, y: 10 }, { x: 10.4, y: 10 })).toBeNull();
    expect(flipDelta({ x: 0, y: 0 }, { x: 9000, y: 0 })).toBeNull();
  });
});

describe('board layout changes', () => {
  const before = [
    { id: 'run', issueIds: ['142', '143'] },
    { id: 'review', issueIds: ['144'] },
    { id: 'done', issueIds: [] },
  ];
  it('ignores refreshes, scroll-only renders and column navigation', () => {
    expect(changedColumns(before, structuredClone(before))).toEqual([]);
    expect(changedColumns(before, before.slice(1))).toEqual([]);
    expect(changedColumns(before, [...before].reverse())).toEqual([]);
  });
  it('isolates moves and reorders to affected columns', () => {
    expect(
      changedColumns(before, [
        { id: 'run', issueIds: ['143'] },
        { id: 'review', issueIds: ['142', '144'] },
        before[2],
      ])
    ).toEqual(['run', 'review']);
    expect(
      changedColumns(before, [
        { id: 'run', issueIds: ['143', '142'] },
        ...before.slice(1),
      ])
    ).toEqual(['run']);
  });
  it('keeps identical grouped state without swallowing order or status changes', () => {
    const a = { run: ['142', '143'], done: [] };
    expect(sameGroups(a, structuredClone(a))).toBe(true);
    expect(sameGroups(a, { ...a, run: ['143', '142'] })).toBe(false);
    expect(sameGroups(a, { run: a.run, review: [] })).toBe(false);
    expect(sameGroups(a, { run: a.run })).toBe(false);
  });
});
