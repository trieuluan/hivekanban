import { describe, it, expect } from 'vitest';
import { activity } from './activity';
describe('Orbit workspace projection', () => {
  it('keeps permission prompts above active work', () => {
    expect(
      activity(
        { isRunning: true, hasPendingApproval: true },
        undefined,
        'planning'
      )
    ).toBe('waiting');
  });
  it('distinguishes plan drafting, review and actual implementation', () => {
    expect(activity({ isRunning: true }, undefined, 'planning')).toBe(
      'planning'
    );
    expect(activity({}, undefined, 'captain_review')).toBe('review');
    expect(activity({}, undefined, 'awaiting_approval')).toBe('waiting');
    expect(activity({}, undefined, 'approved')).toBe('idle');
    expect(activity({ isRunning: true }, undefined, 'approved')).toBe(
      'running'
    );
  });
  it('does not replay old failures on terminal cards or hide a new execution', () => {
    expect(
      activity({ latestProcessStatus: 'failed' }, undefined, undefined, true)
    ).toBe('closed');
    expect(activity({ isRunning: true }, undefined, 'planning', true)).toBe(
      'running'
    );
  });
  it('represents sleeping, failed and blocked work', () => {
    expect(activity({ pendingWakeupAt: '2026-12-18' })).toBe('sleep');
    expect(activity({ latestProcessStatus: 'failed' })).toBe('failed');
    expect(activity(undefined, { continuation: 'blocked' })).toBe('failed');
  });
});
