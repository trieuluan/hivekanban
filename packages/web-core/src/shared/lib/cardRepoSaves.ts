import type { CardRepo } from './cardRepos';

/** Card repo selections not yet confirmed by a fresh read from the server. */
const pending = new Map<string, { repos: CardRepo[]; done: Promise<void> }>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

export function subscribeCardRepoSaves(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const pendingCardRepos = (issueId: string) =>
  pending.get(issueId)?.repos;

/**
 * Writes for one card run in click order, each sending the full list, so the
 * last click wins. The optimistic value is dropped only after `refresh`, then
 * the server is the source of truth again. Rejects if the latest write fails.
 */
export function saveCardRepos(
  issueId: string,
  repos: CardRepo[],
  write: () => Promise<unknown>,
  refresh: () => Promise<unknown>
): Promise<void> {
  const previous = pending.get(issueId)?.done.catch(() => {});
  const done = (previous ?? Promise.resolve()).then(async () => {
    await write();
  });
  const entry = { repos, done };
  pending.set(issueId, entry);
  emit();

  const settle = async () => {
    if (pending.get(issueId) !== entry) return false;
    await refresh();
    if (pending.get(issueId) !== entry) return false;
    pending.delete(issueId);
    emit();
    return true;
  };
  return done.then(
    async () => void (await settle()),
    async (error) => {
      // A newer click replaces a failed write; only the latest one reports.
      if (await settle()) throw error;
    }
  );
}

/**
 * Wait for the card's writes. Returns the saved selection, or undefined when
 * nothing is in flight. Throws if the latest write failed.
 */
export async function flushCardRepos(issueId: string) {
  let entry = pending.get(issueId);
  while (entry) {
    try {
      await entry.done;
    } catch (error) {
      const newer = pending.get(issueId);
      if (!newer || newer === entry) throw error;
    }
    const latest = pending.get(issueId);
    if (!latest || latest === entry) return entry.repos;
    entry = latest;
  }
  return undefined;
}
