import type { ArtifactFile } from './groups';

export type Entry = {
  issue_id: string;
  path: string;
  size: number;
  created_at: string;
};
export type Picks = Map<string, Entry>;
export function keyOf(file: Entry) {
  return JSON.stringify([file.issue_id, file.path, file.size, file.created_at]);
}
export function entries(issue_id: string, files: ArtifactFile[]) {
  return files.map(({ path, size, created_at }) => ({
    issue_id,
    path,
    size,
    created_at,
  }));
}
export function toggle(picks: Picks, items: Entry[], checked: boolean) {
  const next = new Map(picks);
  for (const item of items) {
    if (checked) next.set(keyOf(item), item);
    else next.delete(keyOf(item));
  }
  return next;
}

export async function deleteBatches(
  items: Entry[],
  progress: (n: number) => void
) {
  const failed: Entry[] = [];
  for (let start = 0; start < items.length; start += 100) {
    const batch = items.slice(start, start + 100);
    try {
      const response = await fetch('/api/artifacts/bulk-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(batch),
      });
      if (!response.ok) throw new Error();
      const body = await response.json();
      if (!body.success || !Array.isArray(body.data)) throw new Error();
      const errors = new Set<number>(body.data);
      failed.push(...batch.filter((_, i) => errors.has(i)));
    } catch {
      failed.push(...items.slice(start));
      break;
    }
    progress(start + batch.length);
  }
  return failed;
}
