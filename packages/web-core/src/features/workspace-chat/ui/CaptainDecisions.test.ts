import type { RequestRow } from '@/shared/hooks/useCaptainInbox';
import { describe, expect, it } from 'vitest';
import type { Finding } from '@/shared/lib/captainDecision';
import {
  inboxWaitingKeys,
  visibleInCaptainChat,
  shortcutExampleForWaiting,
  shouldAutoExpandInbox,
  summarizePassiveInbox,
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

describe('Captain chat visibility', () => {
  const pause: Partial<Finding> = {
    kind: 'EXTERNAL_LIMIT',
    paused: true,
    decision: 'pause: separate review',
    owner_paused: true,
    coordination: 'owner_paused',
  };
  it('hides an explicit Owner pause, including older servers, but keeps system stops', () => {
    expect(visibleInCaptainChat(makeRow('BOTT-132', pause))).toBe(false);
    expect(
      visibleInCaptainChat(
        makeRow('A', { paused: true, decision: 'pause: later' })
      )
    ).toBe(false);
    expect(
      visibleInCaptainChat(makeRow('B', { paused: true, local_stopped: true }))
    ).toBe(true);
    expect(
      visibleInCaptainChat(makeRow('C', { ...pause, owner_paused: false }))
    ).toBe(true);
  });
  it.each<Partial<Finding>>([
    { waiting: true, paused: true },
    { coordination: 'awaiting_owner' },
    { authority: 'owner' },
    { can_inspect: true, inspection_plan: { type: 'postgres' } },
    { can_inspect: false, inspection_plan: { type: 'image' } },
    {
      waiting: true,
      can_inspect: true,
      inspection_plan: { type: 'container' },
    },
  ])(
    'shows and expands an Owner request even with a pause flag %o',
    (flags) => {
      const rows = [
        makeRow('BOTT-132', pause),
        makeRow('BOTT-128', { ...pause, ...flags }, 'b'),
      ].filter(visibleInCaptainChat);
      expect(rows.map((row) => row.simple_id)).toEqual(['BOTT-128']);
      const keys = inboxWaitingKeys(rows);
      expect(keys).toHaveLength(1);
      expect(shouldAutoExpandInbox([], keys)).toBe(true);
      expect(summarizePassiveInbox(rows, true, true).label).toBeNull();
    }
  );
  it.each<Partial<Finding>>([
    { phase: 'running' },
    { grant_once: true },
    { retry_at: 'later' },
    { captain_pending: true },
    { inspection: { id: 'a', started: 0, state: 'running' } },
  ])('keeps activity visible without creating approval rights %o', (flags) => {
    const row = makeRow('A', { ...pause, ...flags });
    expect(visibleInCaptainChat(row)).toBe(true);
    expect(inboxWaitingKeys([row])).toEqual([]);
  });
});

it('distinguishes an evidence wait from active Crew work', () => {
  const row = makeRow('T', {
    coordination: 'awaiting_evidence',
    owner_paused: false,
    waiting: false,
    authority: 'automatic',
  });
  expect(summarizePassiveInbox([row], false, true).label).toBe(
    '1 chờ bằng chứng'
  );
});
