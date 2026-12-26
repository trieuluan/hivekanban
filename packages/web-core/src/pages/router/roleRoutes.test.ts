import { expect, it } from 'vitest';
import {
  backupFor,
  assignedAuto,
  roleEdits,
  backupChoices,
} from './roleRoutes';
it('keeps custom combo names across policy changes without conflating fast and auto/fast', () => {
  expect(backupFor('custom-fast', null, 'auto/fast')).toBe('custom-fast');
  expect(backupFor('auto/fast', 'custom-fast', 'auto/best')).toBe(
    'custom-fast'
  );
  expect(backupFor('auto/fast', 'custom-fast', 'fast')).toBeNull();
  expect(backupFor(null, null, 'auto/fast')).toBeNull();
  expect(backupFor('auto/free', 'auto/fast', 'auto/best')).toBeNull();
  expect(
    assignedAuto({
      fast: 'fast',
      planner: null,
      reviewer: 'custom-fast',
      coder: 'auto/fast',
    })
  ).toBe(1);
});

const roles = {
  planner: 'auto/best',
  coder: 'auto/balanced',
  reviewer: 'auto/best',
  fast: 'low-cost',
};
const saved = {
  planner: 'custom',
  coder: 'dev',
  reviewer: 'quality',
  fast: null,
};
it('persists backup-only edits and explicit opt-out independently per role', () => {
  const updated = roleEdits(roles, saved, {
    planner: { route: 'auto/best', backup: null },
    coder: { route: 'auto/balanced', backup: 'custom' },
  });
  expect(updated.changed).toEqual(['planner', 'coder']);
  expect(updated.roles).toEqual(roles);
  expect(updated.auto_fallbacks).toEqual({
    ...saved,
    planner: null,
    coder: 'custom',
  });
  expect(
    backupFor(roles.planner, updated.auto_fallbacks.planner, 'auto/fast')
  ).toBeNull();
  expect(saved.planner).toBe('custom');
});
it('tracks one change for route and backup, clears backups on direct routes and supports cancel', () => {
  expect(roleEdits(roles, saved, {}).changed).toEqual([]);
  const updated = roleEdits(roles, saved, {
    fast: { route: 'auto/fast', backup: 'low-cost' },
    coder: { route: 'dev', backup: 'custom' },
  });
  expect(updated.changed).toEqual(['coder', 'fast']);
  expect(updated.auto_fallbacks).toEqual({
    ...saved,
    fast: 'low-cost',
    coder: null,
  });
});
it('only offers distinct combo names accepted by the fallback protocol', () => {
  expect(
    backupChoices([
      'qa-2',
      'auto/fast',
      'team_1',
      'qa-2',
      'invalid name',
      'x'.repeat(65),
    ])
  ).toEqual(['qa-2', 'team_1']);
  expect(backupChoices([])).toEqual([]);
});
