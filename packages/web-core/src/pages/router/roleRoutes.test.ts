import { expect, it } from 'vitest';
import { backupFor, assignedAuto } from './roleRoutes';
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
