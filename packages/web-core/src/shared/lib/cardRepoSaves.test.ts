import { describe, expect, it, vi } from 'vitest';
import {
  flushCardRepos,
  pendingCardRepos,
  saveCardRepos,
} from './cardRepoSaves';

const pick = (id: string) => [{ repo_id: id, target_branch: '' }];
const deferred = () => {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
const tick = () => new Promise((r) => setTimeout(r));
const fresh = () => Promise.resolve();

describe('card repo saves', () => {
  it('writes in click order and keeps the last value until refreshed', async () => {
    const first = deferred();
    const refreshed = deferred();
    const second = vi.fn(fresh);
    const a = saveCardRepos('o', pick('a'), () => first.promise, fresh);
    const b = saveCardRepos('o', pick('b'), second, () => refreshed.promise);
    await tick();
    expect(second).not.toHaveBeenCalled();
    first.resolve();
    await a;
    await tick();
    expect(second).toHaveBeenCalled();
    expect(pendingCardRepos('o')).toEqual(pick('b'));
    refreshed.resolve();
    await b;
    expect(pendingCardRepos('o')).toBeUndefined();
  });

  it('ignores a failed write that a newer click replaced', async () => {
    const first = deferred();
    const a = saveCardRepos('f', pick('a'), () => first.promise, fresh);
    const b = saveCardRepos('f', pick('b'), fresh, fresh);
    const run = flushCardRepos('f');
    first.reject(new Error('boom'));
    await expect(a).resolves.toBeUndefined();
    await expect(run).resolves.toEqual(pick('b'));
    await b;
  });

  it('keeps waiting when a click replaces a write that then fails', async () => {
    const first = deferred();
    const a = saveCardRepos('g', pick('a'), () => first.promise, fresh);
    const run = flushCardRepos('g');
    const b = saveCardRepos('g', pick('b'), fresh, fresh);
    first.reject(new Error('boom'));
    await expect(run).resolves.toEqual(pick('b'));
    await Promise.all([a, b]);
  });

  it('blocks a run when the latest write fails', async () => {
    const write = deferred();
    const save = saveCardRepos('x', pick('a'), () => write.promise, fresh);
    const run = flushCardRepos('x');
    write.reject(new Error('boom'));
    await expect(run).rejects.toThrow('boom');
    await expect(save).rejects.toThrow('boom');
    expect(pendingCardRepos('x')).toBeUndefined();
  });

  it('has nothing to wait for without pending writes', async () => {
    await expect(flushCardRepos('none')).resolves.toBeUndefined();
  });
});
