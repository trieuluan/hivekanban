import { describe, expect, it } from 'vitest';
import type { Finding } from './contextActions';
import {
  inboxWaitingKeys,
  shortcutExampleForWaiting,
  shouldAutoExpandInbox,
  summarizePassiveInbox,
  type RequestRow,
} from './CaptainDecisions';
import { decisionIntent } from './decisionIntent';

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    code: 'exness-trailing-late-patch',
    kind: 'DESIGN_DECISION',
    baseline: '',
    evidence: 'test evidence',
    decision: '',
    version: 1,
    attempts: 1,
    limit: 0,
    waiting: false,
    grant_once: false,
    paused: false,
    ...overrides,
  };
}

function makeRow(
  simpleId: string,
  overrides: Partial<Finding> = {},
  issue = 'issue-1'
): RequestRow {
  return {
    id: 'session-1',
    issue,
    simple_id: simpleId,
    finding: makeFinding(overrides),
    captain_loop: true,
  };
}

describe('CaptainDecisions inbox helpers', () => {
  it('counts an inspection proposal as pending only once and outside paused work', () => {
    const row = makeRow(
      'BOTT-130',
      {
        code: 'probe',
        version: 3,
        waiting: false,
        can_inspect: true,
        inspection_plan: { type: 'image' },
      },
      'i1'
    );
    expect(inboxWaitingKeys([row])).toEqual(['i1:probe:3']);
    expect(summarizePassiveInbox([row], true, true).label).toBeNull();
  });
  it('tracks waiting keys and only auto-expands when an unseen version arrives', () => {
    const waiting1 = [
      makeRow('BOTT-128', { waiting: true, code: 'a', version: 1 }, 'i1'),
    ];
    const keys1 = inboxWaitingKeys(waiting1);
    expect(keys1).toEqual(['i1:a:1']);
    expect(shouldAutoExpandInbox([], keys1)).toBe(true);

    // Same version seen before keeps user collapse intact
    expect(shouldAutoExpandInbox(keys1, keys1)).toBe(false);

    // Version bump triggers auto-expand again
    const keys2 = inboxWaitingKeys([
      makeRow('BOTT-128', { waiting: true, code: 'a', version: 2 }, 'i1'),
    ]);
    expect(shouldAutoExpandInbox(keys1, keys2)).toBe(true);

    // Empty waiting list never auto-expands
    expect(shouldAutoExpandInbox(keys1, [])).toBe(false);
  });

  it('summarizes passive active and paused rows cleanly with or without waiting items', () => {
    expect(summarizePassiveInbox([], false, true)).toEqual({
      activeCount: 0,
      pausedCount: 0,
      label: null,
    });

    const mixed = [
      makeRow('BOTT-128', { waiting: true }),
      makeRow('BOTT-127', { waiting: false, phase: 'running' }, 'i2'),
      makeRow(
        'BOTT-126',
        {
          waiting: false,
          owner_paused: true,
          paused: true,
          decision: 'pause: wait',
        },
        'i3'
      ),
    ];

    expect(summarizePassiveInbox(mixed, true, true)).toEqual({
      activeCount: 1,
      pausedCount: 1,
      label: '+1 đang xử lý · 1 tạm dừng',
    });

    expect(summarizePassiveInbox(mixed, false, true)).toEqual({
      activeCount: 1,
      pausedCount: 1,
      label: '1 đang xử lý · 1 tạm dừng',
    });

    expect(summarizePassiveInbox(mixed, false, false)).toEqual({
      activeCount: 1,
      pausedCount: 1,
      label: '1 active · 1 paused',
    });
  });

  it('generates valid chat shortcut examples parsed by decisionIntent', () => {
    const viSingle = shortcutExampleForWaiting('BOTT-128', true, 0, true);
    expect(viSingle).toBe('duyệt PA 1');
    expect(decisionIntent(viSingle)).toEqual({ card: undefined, index: 0 });

    const viMulti = shortcutExampleForWaiting('BOTT-128', false, 1, true);
    expect(viMulti).toBe('duyệt PA 2 BOTT-128');
    expect(decisionIntent(viMulti)).toEqual({ card: 'BOTT-128', index: 1 });

    const enSingle = shortcutExampleForWaiting('BOTT-128', true, -1, false);
    expect(enSingle).toBe('approve option 1');
    expect(decisionIntent(enSingle)).toEqual({ card: undefined, index: 0 });

    const enMulti = shortcutExampleForWaiting('BOTT-128', false, 2, false);
    expect(enMulti).toBe('approve option 3 BOTT-128');
    expect(decisionIntent(enMulti)).toEqual({ card: 'BOTT-128', index: 2 });
  });
});

it('does not count scheduled or parked reviews as running', () => {
  const scheduled = makeRow('BOTT-128', {
    phase: 'reviewing',
    retry_at: '2026-12-14 07:42:18',
  });
  const parked = makeRow('BOTT-129', {
    phase: 'reviewing',
    strategy: 'investigation_blocked',
    local_stopped: true,
  });
  expect(summarizePassiveInbox([scheduled, parked], false, true)).toEqual({
    activeCount: 0,
    pausedCount: 1,
    label: '1 đã hẹn kiểm tra · 1 tạm dừng',
  });
});

it('counts only confirmed Crew processes as dispatched', () => {
  const rows = ['dispatch', 'dispatching', 'dispatched', 'preflight'].map(
    (coordination, i) =>
      makeRow('TASK-' + i, {
        coordination: coordination as Finding['coordination'],
      })
  );
  expect(summarizePassiveInbox(rows, false, true).label).toBe(
    '1 đã giao Crew · 3 đang xử lý'
  );
});
