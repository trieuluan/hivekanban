import { expect, it } from 'vitest';
import { BaseCodingAgent } from 'shared/types';
import { isAgentBypassed, liveCombo } from './hiveRouterRouting';

it('uses only a mapped live combo, even with a role-named alternative', () => {
  const combos = ['reviewer', 'custom-qa'];
  expect(liveCombo(combos, ' custom-qa ')).toBe('custom-qa');
  expect(liveCombo(combos, null)).toBeNull();
  expect(liveCombo(combos, 'deleted')).toBeNull();
  expect(liveCombo([], 'reviewer')).toBeNull();
});

it('keeps direct agents and bypassed headed variants out of routing', () => {
  expect(isAgentBypassed(BaseCodingAgent.ANTIGRAVITY, [])).toBe(true);
  expect(
    isAgentBypassed(BaseCodingAgent.CLAUDE_CODE_HEADED, [
      BaseCodingAgent.CLAUDE_CODE,
    ])
  ).toBe(true);
  expect(isAgentBypassed(BaseCodingAgent.CODEX, [])).toBe(false);
});
