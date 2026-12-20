import { describe, expect, it } from 'vitest';
import { BaseCodingAgent, type ExecutorProfile } from 'shared/types';
import { captainProfile, profileModel } from './captainProfile';

describe('Captain launch settings', () => {
  const saved = { executor: BaseCodingAgent.CLAUDE_CODE, variant: 'CAPTAIN' };
  it('keeps one-time choices separate from the stored profile', () => {
    expect(captainProfile(saved, BaseCodingAgent.CODEX)).toEqual({
      executor: BaseCodingAgent.CODEX,
      variant: 'DEFAULT',
    });
    expect(captainProfile(saved, saved.executor)).toEqual(saved);
    expect(captainProfile(null, saved.executor).variant).toBe('DEFAULT');
  });
  it('reads the model from the selected variant and leaves CLI defaults unset', () => {
    const profiles = {
      CLAUDE_CODE: {
        DEFAULT: { CLAUDE_CODE: {} },
        CAPTAIN: { CLAUDE_CODE: { model: 'opus' } },
      } as ExecutorProfile,
    };
    expect(profileModel(profiles, saved)).toBe('opus');
    expect(profileModel(profiles, { ...saved, variant: null })).toBeNull();
    expect(profileModel(profiles, { ...saved, variant: 'DELETED' })).toBeNull();
  });
});
