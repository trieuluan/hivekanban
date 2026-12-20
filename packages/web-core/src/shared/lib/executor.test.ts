import { describe, expect, it } from 'vitest';
import { BaseCodingAgent, PermissionPolicy } from 'shared/types';
import { implementationDefaults } from './executor';

describe('manual plan approvals', () => {
  it.each(Object.values(BaseCodingAgent))(
    'keeps %s and clears planner overrides',
    (executor) => {
      const planner = {
        executor,
        variant: 'PLAN',
        permission_policy: PermissionPolicy.PLAN,
        model_id: 'planner',
        agent_id: 'design',
        reasoning_id: 'high',
      };
      expect(implementationDefaults(planner)).toEqual({
        executor,
        variant: 'DEFAULT',
        permission_policy: PermissionPolicy.AUTO,
      });
      expect(planner.variant).toBe('PLAN');
    }
  );
  it('preserves supervised execution on a custom profile', () => {
    expect(
      implementationDefaults({
        executor: BaseCodingAgent.CODEX,
        variant: 'DESIGN',
        model_id: 'old',
        permission_policy: PermissionPolicy.SUPERVISED,
      })
    ).toEqual({
      executor: BaseCodingAgent.CODEX,
      variant: 'DEFAULT',
      permission_policy: PermissionPolicy.SUPERVISED,
    });
  });
});
