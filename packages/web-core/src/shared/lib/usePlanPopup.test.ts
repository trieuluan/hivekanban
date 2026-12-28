import { describe, expect, it } from 'vitest';
import { reviewKey } from './usePlanPopup';

describe('plan review notification', () => {
  const card = (status: string, version = 1, execution = 'run') => ({
    id: 'issue',
    extension_metadata: {
      plan_workflow: {
        enabled: true,
        status,
        snapshot: { workspace: 'ws', revision: 'hash', execution, version },
      },
    },
  });
  it('waits for owner review with a bound snapshot', () => {
    for (const status of ['planning', 'captain_review', 'approved'])
      expect(reviewKey(card(status))).toBeNull();
    expect(reviewKey(card('awaiting_approval', 1, ''))).toBeNull();
    expect(
      reviewKey({ ...card('awaiting_approval'), completed_at: 'done' })
    ).toBeNull();
  });
  it('separates re-plans even if the content is the same', () => {
    const key = reviewKey(card('awaiting_approval'));
    expect(key).toBeTruthy();
    expect(key).toBe(reviewKey(card('awaiting_approval')));
    expect(key).not.toBe(reviewKey(card('awaiting_approval', 2)));
    expect(key).not.toBe(reviewKey(card('awaiting_approval', 1, 'other')));
  });
});
