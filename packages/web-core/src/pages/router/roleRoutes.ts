import type { ComboRole, RoleCombos } from 'shared/types';

export const ROLES: ComboRole[] = ['planner', 'coder', 'reviewer', 'fast'];
const validBackup = (name: string) => /^[a-zA-Z0-9_-]{1,64}$/.test(name);

export function backupFor(
  previous: string | null,
  saved: string | null,
  next: string | null
) {
  if (!next?.startsWith('auto/')) return null;
  const combo = previous?.startsWith('auto/') ? saved : previous;
  return combo && validBackup(combo) ? combo : null;
}
export function assignedAuto(roles: RoleCombos) {
  return ROLES.filter((role) => roles[role]?.startsWith('auto/')).length;
}

export type RouteDraft = Partial<
  Record<
    ComboRole,
    {
      route: string | null;
      backup: string | null;
    }
  >
>;

export function roleEdits(
  current: RoleCombos,
  saved: RoleCombos,
  draft: RouteDraft
) {
  const roles = { ...current };
  const auto_fallbacks = { ...saved };
  const changed = ROLES.filter((role) => {
    const edit = draft[role];
    if (!edit) return false;
    roles[role] = edit.route;
    auto_fallbacks[role] = edit.route?.startsWith('auto/') ? edit.backup : null;
    return (
      roles[role] !== current[role] || auto_fallbacks[role] !== saved[role]
    );
  });
  return { roles, auto_fallbacks, changed };
}

export function backupChoices(combos: readonly string[]) {
  return [...new Set(combos)].filter(validBackup);
}
