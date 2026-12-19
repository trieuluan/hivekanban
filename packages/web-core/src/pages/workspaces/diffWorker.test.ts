import { afterEach, expect, it, vi } from 'vitest';
import { WorkerPoolManager } from '@pierre/diffs/worker';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('cancels a diff pool closed before its themes resolve', async () => {
  vi.stubGlobal('requestAnimationFrame', () => 1);
  const workerFactory = vi.fn((): Worker => {
    throw new Error('A closed panel should not start a worker');
  });
  const pool = new WorkerPoolManager(
    { workerFactory, poolSize: 1 },
    { theme: { dark: 'github-dark', light: 'github-light' }, langs: [] }
  );
  const pending = pool.initialize();
  pool.terminate();
  await expect(pending).resolves.toBeUndefined();
  expect(workerFactory).not.toHaveBeenCalled();
  expect(pool.isInitialized()).toBe(false);
});
