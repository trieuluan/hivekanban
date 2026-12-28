import { describe, expect, it } from 'vitest';
import { verificationStatus, selectable } from './verification';
import type { Repo } from './model';

const repo = (trustState: Repo['trustState']) =>
  ({ trustState, path: '/example' }) as Repo;
const active = { enabled: true, observation: null };
const trusted = [repo('trusted')];
describe('Crew verification', () => {
  it('follows the policy unless an explicit override wins', () => {
    expect(verificationStatus(active, trusted, true)).toBe('Verification on');
    expect(verificationStatus(active, trusted, false)).toBe('Verification off');
    expect(
      verificationStatus({ ...active, observation: true }, trusted, false)
    ).toBe('Verification on');
    expect(
      verificationStatus({ ...active, observation: false }, trusted, true)
    ).toBe('Verification off');
    expect(verificationStatus(active, trusted)).toBe('Unknown status');
  });
  it('distinguishes an explicit learning opt-out from an uninitialized project', () => {
    expect(
      verificationStatus(
        { enabled: false, learningConfigured: true },
        trusted,
        true
      )
    ).toBe('Local learning disabled');
    expect(
      verificationStatus(
        { enabled: false, learningConfigured: false },
        trusted,
        true
      )
    ).toBe('Verification on');
    expect(verificationStatus({ ...active, configured: true }, [], false)).toBe(
      'Project settings'
    );
  });
  it('separates missing permission, invalid checkouts and partial grants', () => {
    expect(verificationStatus(active, [], true)).toBe('No linked repository');
    expect(verificationStatus(active, [repo('no_git')], true)).toBe(
      'No Git repository'
    );
    expect(verificationStatus(active, [repo('pending')], true)).toBe(
      'Awaiting permission'
    );
    expect(verificationStatus(active, [repo('changed')], true)).toBe(
      'Reauthorize repository'
    );
    expect(
      verificationStatus(active, [...trusted, repo('pending')], true)
    ).toBe('Partially enabled');
    expect(
      ['no_git', 'unavailable', 'pending', 'changed', 'trusted'].map((state) =>
        selectable(repo(state as Repo['trustState']))
      )
    ).toEqual([false, false, true, true, true]);
  });
});
