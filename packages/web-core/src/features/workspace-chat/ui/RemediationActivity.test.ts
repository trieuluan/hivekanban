import { describe, expect, it } from 'vitest';
import type { DecisionBrief } from './contextActions';
import {
  activeTurnLabel,
  scopeProposalDraft,
  canRenewOffline,
  offlineImageValid,
  grantLabel,
  localStatus,
  deriveDecisionSubmission,
  formatCompactCost,
  formatCompactTokens,
  formatHistoryTimestamp,
  localizedBrief,
  needsBrief,
  ownerPaused,
  parseSavedDecision,
  resolveActionBadge,
  resolveFindingKindLabel,
  resolveOfflineSetupStatus,
  resolveSeverityMeta,
  shouldCollapseScope,
} from './RemediationActivity';

const sampleBrief: DecisionBrief = {
  title: 'Yêu cầu SL cũ có thể ghi đè SL mới',
  severity: 'high',
  summary: 'Request PATCH đến trễ có thể kéo SL về 95.0.',
  options: [
    {
      id: 'hold',
      label: 'Giữ nguyên phạm vi, chờ bằng chứng broker',
      action: 'pause',
      recommended: false,
      summary: 'Khóa lượt sửa cho tới khi có tài liệu.',
      pros: '',
      cons: '',
      risk: '',
      scope: '',
    },
    {
      id: 'disable-trailing',
      label: 'Tạm tắt trailing PATCH trên luồng Exness lỗi',
      action: 'resume',
      recommended: true,
      summary: 'Chặn lùi SL nhưng giữ nguyên native SL.',
      pros: 'Chặn ngay nguy cơ lùi SL.',
      cons: 'Không tự kéo trailing SL.',
      risk: 'Thấp nếu đối soát in-flight.',
      scope: 'Chỉ tắt automated trailing PATCH trên luồng Exness bị ảnh hưởng.',
    },
  ],
};

describe('RemediationActivity formatters', () => {
  it('formats token counts compactly', () => {
    expect(formatCompactTokens(null)).toBe('—');
    expect(formatCompactTokens(0)).toBe('0');
    expect(formatCompactTokens(842)).toBe('842');
    expect(formatCompactTokens(1000)).toBe('1k');
    expect(formatCompactTokens(18420)).toBe('18.4k');
    expect(formatCompactTokens(1_250_000)).toBe('1.3M');
  });

  it('formats costs with appropriate precision', () => {
    expect(formatCompactCost(null)).toBe('—');
    expect(formatCompactCost(0)).toBe('$0');
    expect(formatCompactCost(0.0042)).toBe('$0.0042');
    expect(formatCompactCost(0.0143)).toBe('$0.014');
    expect(formatCompactCost(1.5)).toBe('$1.50');
  });

  it('formats UTC timestamps compactly and falls back safely', () => {
    expect(formatHistoryTimestamp('2026-12-13 15:04:12')).toBe('15:04 · 13/12');
    expect(formatHistoryTimestamp('2026-12-13T08:09:00Z')).toBe(
      '08:09 · 13/12'
    );
    expect(formatHistoryTimestamp('not-a-date')).toBe('not-a-date');
  });

  it('resolves known finding kinds and safely passes through unknown kinds', () => {
    expect(resolveFindingKindLabel('DESIGN_DECISION', true)).toBe(
      'Cần chốt thiết kế'
    );
    expect(resolveFindingKindLabel('DESIGN_DECISION', false)).toBe(
      'Design decision'
    );
    expect(resolveFindingKindLabel('UNKNOWN_KIND', true)).toBe('UNKNOWN_KIND');
  });

  it('requires a matching locale and explicit choice even with a recommendation', () => {
    const brief = { ...sampleBrief, locale: 'vi' as const };
    expect(localizedBrief({ brief }, true)).toBe(brief);
    expect(localizedBrief({ brief }, false)).toBeNull();
    expect(localizedBrief({ brief: sampleBrief }, true)).toBeNull();
    for (const selectedOptionId of ['', 'gone']) {
      expect(
        deriveDecisionSubmission({
          brief,
          selectedOptionId,
          customAction: 'resume',
          customNote: 'ignored',
          isCustomEdited: false,
        })
      ).toEqual({ action: '', note: '' });
    }
  });

  it('derives submission from selected option, custom override, or fallback', () => {
    expect(
      deriveDecisionSubmission({
        brief: sampleBrief,
        selectedOptionId: 'disable-trailing',
        customAction: 'resume',
        customNote: 'ignored when not custom edited',
        isCustomEdited: false,
      })
    ).toEqual({
      action: 'resume',
      note: 'Chỉ tắt automated trailing PATCH trên luồng Exness bị ảnh hưởng.',
    });

    expect(
      deriveDecisionSubmission({
        brief: sampleBrief,
        selectedOptionId: 'hold',
        customAction: 'pause',
        customNote: '',
        isCustomEdited: false,
      })
    ).toEqual({
      action: 'pause',
      note: 'Giữ nguyên phạm vi, chờ bằng chứng broker',
    });

    expect(
      deriveDecisionSubmission({
        brief: sampleBrief,
        selectedOptionId: 'disable-trailing',
        customAction: 'design',
        customNote: 'Chỉ khảo sát phương án fencing',
        isCustomEdited: true,
      })
    ).toEqual({
      action: 'design',
      note: 'Chỉ khảo sát phương án fencing',
    });

    expect(
      deriveDecisionSubmission({
        brief: null,
        selectedOptionId: '',
        customAction: 'resume',
        customNote: 'Only update tests',
        isCustomEdited: false,
      })
    ).toEqual({
      action: 'resume',
      note: 'Only update tests',
    });
  });

  it('maps severity and action badges in Vietnamese and English', () => {
    expect(resolveSeverityMeta('high', true).label).toBe('Rủi ro cao');
    expect(resolveSeverityMeta('low', false).label).toBe('Low risk');
    expect(resolveActionBadge('resume', true).label).toBe('Sửa 1 lượt');
    expect(resolveActionBadge('design', false).label).toBe('Read-only');
  });
});

describe('activeTurnLabel', () => {
  it('distinguishes reserved setup from an execution', () => {
    const grant = { decision: 'resume: test', strategy: 'preflight' };
    expect(activeTurnLabel(grant, true)).toContain('Đã giữ lượt');
    expect(
      activeTurnLabel({ ...grant, strategy: 'preflight_blocked' }, false)
    ).toContain('Awaiting setup changes');
  });
  it('distinguishes design, ordinary work, review and idle findings', () => {
    const design = { decision: 'design: Read only' };
    expect(activeTurnLabel({ ...design, phase: 'running' }, true)).toBe(
      'Đang phân tích thiết kế'
    );
    expect(
      activeTurnLabel({ decision: 'resume: change', phase: 'running' }, false)
    ).toBe('In progress');
    expect(activeTurnLabel({ ...design, phase: 'reviewing' }, false)).toBe(
      'Awaiting Captain review'
    );
    expect(activeTurnLabel(design, true)).toBeNull();
    expect(activeTurnLabel({ ...design, captain_pending: true }, true)).toBe(
      'Chờ Thuyền trưởng phân tích'
    );
  });
});

it('distinguishes an owner pause from repeated evidence on older servers', () => {
  expect(ownerPaused({ paused: true, decision: 'pause: Wait' })).toBe(true);
  expect(ownerPaused({ paused: true, decision: 'design: Read only' })).toBe(
    false
  );
  expect(ownerPaused({ paused: true, decision: '' })).toBe(false);
  expect(ownerPaused({ paused: false, decision: 'resume: Implement' })).toBe(
    false
  );
});

it('parses saved decision mode prefixes and notes cleanly', () => {
  expect(
    parseSavedDecision(
      'pause: Giữ nguyên phạm vi cũ; chờ bằng chứng terminal/fencing.',
      true
    )
  ).toEqual({
    mode: 'pause',
    modeLabel: 'Tạm dừng',
    note: 'Giữ nguyên phạm vi cũ; chờ bằng chứng terminal/fencing.',
  });
  expect(parseSavedDecision('design: Compare fencing options', false)).toEqual({
    mode: 'design',
    modeLabel: 'Read-only',
    note: 'Compare fencing options',
  });
  expect(parseSavedDecision('resume: Fix affected path', true)).toEqual({
    mode: 'resume',
    modeLabel: 'Sửa 1 lượt',
    note: 'Fix affected path',
  });
  expect(parseSavedDecision('plain note', true)).toEqual({
    mode: null,
    modeLabel: '',
    note: 'plain note',
  });
});

it('separates granted, sent, reminded and inactive Captain states', () => {
  expect(grantLabel(0, true, true)).toContain('chờ gửi');
  expect(grantLabel(1, true, true)).toContain('chờ Crew');
  expect(grantLabel(2, true, false)).toContain('reminded');
  expect(grantLabel(0, false, false)).toContain('No automatic loop');
});

describe('decision preparation', () => {
  const waiting = {
    code: 'example',
    kind: 'EXTERNAL_LIMIT',
    baseline: '',
    evidence: 'waiting',
    decision: '',
    version: 1,
    attempts: 0,
    limit: 0,
    waiting: true,
    grant_once: false,
    paused: false,
  };
  it('prepares only waiting decisions missing the requested language', () => {
    expect(needsBrief(waiting, true)).toBe(true);
    expect(needsBrief({ ...waiting, captain_pending: true }, true)).toBe(false);
    const localized = {
      ...waiting,
      brief: { ...sampleBrief, locale: 'vi' as const },
    };
    expect(needsBrief(localized, true)).toBe(false);
    expect(needsBrief(localized, false)).toBe(true);
    expect(needsBrief({ ...waiting, owner_paused: true }, true)).toBe(false);
    expect(needsBrief({ ...waiting, grant_once: true }, true)).toBe(false);
    expect(needsBrief({ ...waiting, phase: 'reviewing' }, true)).toBe(false);
    expect(needsBrief({ ...waiting, waiting: false }, true)).toBe(false);
  });
});

it('keeps stalled local work passive and distinguishes it from budget exhaustion', () => {
  const stopped = {
    local_remaining: 1,
    local_stopped: true,
    decision: 'resume: offline',
    paused: true,
    owner_paused: false,
  };
  expect(ownerPaused(stopped)).toBe(true);
  expect(localStatus(stopped, true)).toContain('Chưa có tiến triển');
  expect(localStatus({ ...stopped, local_remaining: 0 }, false)).toContain(
    'limit'
  );
  expect(localStatus({ local_remaining: 2 }, true)).toContain('2/3');
  expect(localStatus({}, true)).toBe('');
});

it('uses the approved budget and localizes recovery without requesting another decision', () => {
  const f = { local_remaining: 1, recovery_limit: 2, strategy: 'switch' };
  expect(localStatus(f, true)).toContain('Chuyển agent');
  expect(localStatus(f, false)).toContain('1/2');
  expect(localStatus({ ...f, strategy: 'fresh' }, false)).toContain(
    'Fresh context'
  );
  expect(
    activeTurnLabel(
      {
        phase: 'reviewing',
        decision: 'resume: offline',
        retry_at: '2026-12-14 00:00:00',
      },
      true
    )
  ).toContain('Chờ điều kiện');
});

it('distinguishes read-only investigation from an exhausted investigation', () => {
  expect(
    activeTurnLabel(
      { decision: 'resume: check', strategy: 'investigating' },
      false
    )
  ).toBe('Captain investigating read-only');
  expect(
    activeTurnLabel(
      { decision: 'resume: check', strategy: 'investigation_blocked' },
      false
    )
  ).toBe('Repeated check stopped');
});

it('shows the bounded exit and wake condition for a stopped investigation', () => {
  const stopped = {
    local_stopped: true,
    strategy: 'investigation_blocked',
    resolution: {
      cause: 'isolation',
      next_step: 'Check mount',
      wake_when: 'source restored',
    },
  };
  expect(localStatus(stopped, true)).toBe(
    'Check mount · Tiếp tục khi source restored'
  );
  expect(localStatus(stopped, false)).toContain('Resume when source restored');
});

it('accepts only an immutable local SHA-256 image ID for offline setup', () => {
  const id = 'sha256:' + 'a'.repeat(64);
  expect(offlineImageValid(' ' + id + ' ')).toBe(true);
  for (const value of [
    'latest',
    'repo@' + id,
    '--pull=always',
    id.slice(1),
    id + ' --network=host',
    '',
  ])
    expect(offlineImageValid(value)).toBe(false);
});

it('collapses long or multi-line change scope contracts', () => {
  expect(shouldCollapseScope('')).toBe(false);
  expect(shouldCollapseScope('   \n  ')).toBe(false);
  expect(shouldCollapseScope('Chỉ tắt automated trailing PATCH.')).toBe(false);
  expect(shouldCollapseScope('a\nb\nc\nd')).toBe(false);
  expect(shouldCollapseScope('a\nb\nc\nd\ne')).toBe(true);
  expect(shouldCollapseScope('x'.repeat(241))).toBe(true);
});

it('resolves offline setup status badges and expiry cleanly in vi and en', () => {
  const base = {
    image: 'sha256:' + 'b'.repeat(64),
    revision: 'b71c89908e123456',
    reason: 'Probe log',
  };
  expect(
    resolveOfflineSetupStatus(
      { ...base, state: 'verified', expires: 2000 },
      1500,
      true
    )
  ).toMatchObject({ stateKey: 'verified', badgeLabel: 'Kiểm tra đạt' });

  expect(
    resolveOfflineSetupStatus(
      { ...base, state: 'verified', expires: 1500 },
      1500,
      false
    )
  ).toMatchObject({ stateKey: 'expired', badgeLabel: 'Expired' });

  expect(
    resolveOfflineSetupStatus({ ...base, state: 'failed' }, 1500, true)
  ).toMatchObject({ stateKey: 'failed', badgeLabel: 'Thất bại' });

  expect(
    resolveOfflineSetupStatus({ ...base, state: 'claimed' }, 1500, false)
  ).toMatchObject({ stateKey: 'claimed', badgeLabel: 'Slot claimed' });
});

it('only offers renewal for a resolved investigation in the bound session', () => {
  const f = {
    can_renew_offline: true,
    phase: 'reviewing' as const,
    strategy: 'investigation_blocked',
    grant_session: 'crew',
    grant_once: false,
    waiting: false,
    paused: false,
    kind: 'EXTERNAL_LIMIT',
    decision: 'resume: fixture',
    baseline: '',
    code: 'fixture',
    evidence: 'done',
    attempts: 1,
    limit: 1,
    version: 10,
    resolution: {
      cause: 'setup',
      next_step: 'wait for workers',
      wake_when: 'worker count verified',
      offline_review: {
        path: 'compose.yaml',
        question: 'Check mount declaration',
        blob: 'a'.repeat(40),
      },
    },
  };
  expect(canRenewOffline(f, 'crew')).toBe(true);
  expect(canRenewOffline(f, 'other')).toBe(false);
  expect(canRenewOffline({ ...f, paused: true }, 'crew')).toBe(false);
  expect(
    canRenewOffline(
      { ...f, resolution: { ...f.resolution, offline_review: null } },
      'crew'
    )
  ).toBe(false);
  expect(
    localStatus({ ...f, offline_hold: 'AWAITING_NEW_EVIDENCE' }, true)
  ).toContain('worker count verified');
  for (const patch of [
    { can_renew_offline: false },
    { grant_once: true },
    { phase: 'running' as const },
    { captain_pending: true },
    { strategy: 'preflight_blocked' },
    { resolution: undefined },
  ]) {
    expect(canRenewOffline({ ...f, ...patch }, 'crew')).toBe(false);
  }
});

it('distinguishes a closed local turn from a new scope awaiting approval', () => {
  const closed = {
    local_stopped: true,
    local_remaining: 0,
    can_propose_scope: true,
  };
  expect(localStatus(closed, true)).toContain('Có thể đề xuất phạm vi mới');
  expect(localStatus({ ...closed, can_propose_scope: false }, false)).toBe(
    'Local turn limit reached'
  );
  expect(
    localStatus(
      { ...closed, local_stopped: false, local_remaining: null },
      false
    )
  ).toBe('');
});

it('distinguishes external alternatives, unavailable tools and actual launches', () => {
  expect(
    localStatus(
      {
        local_stopped: true,
        can_propose_scope: true,
        strategy: 'external_blocked',
      },
      true
    )
  ).toContain('Chờ điều kiện ngoài');
  expect(
    localStatus({ coordination: 'missing_tool', local_stopped: true }, true)
  ).toContain('Thiếu công cụ');
  expect(
    activeTurnLabel(
      {
        decision: 'resume: test',
        coordination: 'dispatching',
        phase: 'running',
      },
      true
    )
  ).toBe('Đang giao Crew');
  expect(
    activeTurnLabel(
      {
        decision: 'resume: test',
        coordination: 'dispatched',
        phase: 'running',
      },
      true
    )
  ).toBe('Đã giao Crew');
});

it('drafts a versioned proposal with no execution', () => {
  for (const vi of [true, false]) {
    const draft = scopeProposalDraft('BOTT-130', 8, vi);
    expect(draft).toContain('BOTT-130 v8');
    expect(draft).toContain('can_propose_scope=true');
    expect(draft).toContain('waiting=true');
    expect(draft).toContain(vi ? 'Không thực thi' : 'Do not execute');
  }
});
