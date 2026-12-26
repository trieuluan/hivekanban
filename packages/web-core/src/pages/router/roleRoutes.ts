import type { ComboRole, RoleCombos } from 'shared/types';

export const ROLES: ComboRole[] = ['planner', 'coder', 'reviewer', 'fast'];
export function backupFor(
  previous: string | null,
  saved: string | null,
  next: string | null
) {
  if (!next?.startsWith('auto/')) return null;
  const combo = previous?.startsWith('auto/') ? saved : previous;
  return combo && /^[a-zA-Z0-9_-]{1,64}$/.test(combo) ? combo : null;
}
export function assignedAuto(roles: RoleCombos) {
  return ROLES.filter((role) => roles[role]?.startsWith('auto/')).length;
}
