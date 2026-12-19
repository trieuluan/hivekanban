import { rooms, edges } from './decks.json';
import type { Activity } from './activity';
export { rooms };
export type Assignments = Record<string, string>;
export type Rules = {
  names: Assignments;
  statuses: Assignments;
  tags: Assignments;
  cards: Assignments;
  crew: Assignments;
};
export const emptyRules = (): Rules => ({
  names: {},
  tags: {},
  statuses: {},
  cards: {},
  crew: {},
});
export const keyFor = (project: string) => 'hivedeck:orbit:v1:' + project;
export function readRules(project: string) {
  const result = emptyRules();
  try {
    const saved = JSON.parse(localStorage.getItem(keyFor(project)) || '{}');
    for (const k of Object.keys(result) as (keyof Rules)[]) {
      for (const [id, value] of Object.entries(saved?.[k] ?? {})) {
        if (
          typeof value === 'string' &&
          value.trim() &&
          (k === 'names' ? validRoom(id) : validRoom(value))
        )
          result[k][id] = value.slice(0, 40);
      }
    }
  } catch {
    return emptyRules();
  }
  return result;
}
const validRoom = (id: unknown): id is string =>
  typeof id === 'string' && rooms.some((r) => r.id === id);
const fixed: Partial<Record<Activity, string>> = {
  waiting: 'review',
  review: 'review',
  failed: 'incident',
  closed: 'archive',
  planning: 'planning',
};
function record(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}
export function resolveRoom(
  state: Activity,
  issue: string,
  workspace: string,
  meta: unknown,
  tagIds: string[],
  rules: Rules,
  statusId = ''
) {
  const result = (id: string, source: string) => ({ roomId: id, source });
  const locked = fixed[state];
  if (locked) return result(locked, 'Trạng thái');
  const assigned = rules.statuses[statusId];
  if (validRoom(assigned)) return result(assigned, 'Trạng thái card');
  const manual = rules.crew[workspace] || rules.cards[issue];
  if (validRoom(manual)) return result(manual, 'Thủ công');
  if (
    workspace &&
    (state === 'idle' || state === 'sleep' || state === 'offline')
  )
    return result('lounge', 'Trạng thái');
  const data = record(meta);
  const notes = record(data.delegation_notes);
  const orbit = record(data.orbit);
  for (const hint of [orbit, notes, data]) {
    if (hint.workspace_id && hint.workspace_id !== workspace) continue;
    const phase =
      hint.phase === 'implementation'
        ? 'engineering'
        : hint.phase === 'release'
          ? 'launch'
          : hint.phase;
    for (const value of [phase, hint.department, hint.specialization]) {
      if (validRoom(value) && value !== 'command')
        return result(value, 'Bàn giao');
    }
  }
  if (record(data.task_origin).mode === 'verification')
    return result('qa', 'Bàn giao');
  const id = [...tagIds]
    .sort()
    .map((t) => rules.tags[t])
    .find(validRoom);
  if (id) return result(id, 'Tag');
  return result(
    state === 'running' ? 'engineering' : workspace ? 'lounge' : '',
    'Mặc định'
  );
}
export function layout(mega: boolean, compact = false) {
  return rooms
    .filter((r) => mega || r.id === r.parentRoom)
    .map((r) => ({
      ...r,
      x: 920 + (r.u - r.v) * (mega ? 230 : compact ? 196 : 218),
      y:
        (mega ? 226 : compact ? 276 : 254) +
        (r.u + r.v) * (mega ? 118 : compact ? 102 : 112),
    }));
}
export function path(from: string, to: string, mega: boolean, compact = false) {
  const nodes = layout(mega, compact);
  const seen = new Set([from]);
  const queue = [[from]];
  for (const chain of queue) {
    const current = chain[chain.length - 1];
    if (current === to)
      return chain.slice(1).map((id) => nodes.find((n) => n.id === id)!);
    for (const [a, b] of edges) {
      const next = a === current ? b : b === current ? a : '';
      if (!seen.has(next) && nodes.some((n) => n.id === next)) {
        seen.add(next);
        queue.push([...chain, next]);
      }
    }
  }
  return [];
}
