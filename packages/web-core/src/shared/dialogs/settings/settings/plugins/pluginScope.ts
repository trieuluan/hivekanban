import type { ScopePatch } from './pluginsApi';

export type Scope = { roles: string[]; boards: string[]; enabled: boolean };
export type Draft = Scope & { custom: boolean };

export function startDraft(scope: Scope): Draft {
  return {
    roles: scope.roles,
    boards: scope.boards,
    enabled: scope.enabled,
    custom: scope.boards.length > 0,
  };
}

export function sameSet(a: string[], b: string[]) {
  return a.length === b.length && a.every((value) => b.includes(value));
}

// [] means unrestricted on the wire. Never serialize an incomplete selection.
export function scopePatch(original: Scope, draft: Draft): ScopePatch | null {
  if (!draft.roles.length || (draft.custom && !draft.boards.length))
    return null;
  const patch: ScopePatch = {};
  const boards = draft.custom ? draft.boards : [];
  if (!sameSet(original.boards, boards)) patch.boards = boards;
  if (!sameSet(original.roles, draft.roles)) patch.roles = draft.roles;
  if (original.enabled !== draft.enabled) patch.enabled = draft.enabled;
  return patch;
}

export function boardOptions(
  boards: { id: string; name: string }[],
  selected: string[]
) {
  const names = new Map(boards.map((b) => [b.id, b.name]));
  // Keep IDs that are missing from the current project list visible and removable.
  for (const id of selected) if (!names.has(id)) names.set(id, id);
  return [...names].map(([id, name]) => ({ id, name }));
}
