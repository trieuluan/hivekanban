import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteBatches, toggle, type Entry } from './bulk';

const file: Entry = {
  issue_id: 'a',
  path: 'run/test.png',
  created_at: '2026-12-12',
  size: 123,
};

describe('artifact selection', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('deduplicates overlapping card and run selections without conflating paths or revisions', () => {
    const other = { ...file, issue_id: 'b' };
    const selected = toggle(new Map(), [file, other, file], true);
    expect(selected.size).toBe(2);
    expect(
      toggle(selected, [{ ...file, created_at: 'later' }], false).size
    ).toBe(2);
    expect([...toggle(selected, [file], false).values()]).toEqual([other]);
    expect(selected.size).toBe(2);
  });
  it('reports only failed entries across batches', async () => {
    const files = Array.from({ length: 101 }, (_, i) => ({
      ...file,
      path: String(i),
    }));
    const request = vi.fn(async () =>
      Response.json({ success: true, data: [0] })
    );
    vi.stubGlobal('fetch', request);
    const progress = vi.fn();
    expect(await deleteBatches(files, progress)).toEqual([
      files[0],
      files[100],
    ]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(progress.mock.calls).toEqual([[100], [101]]);
  });
  it('stops on transport failure and marks all unconfirmed items', async () => {
    const request = vi.fn().mockRejectedValue(new Error());
    vi.stubGlobal('fetch', request);
    const files = Array(201).fill(file);
    expect(await deleteBatches(files, vi.fn())).toEqual(files);
    expect(request).toHaveBeenCalledTimes(1);
  });
});
