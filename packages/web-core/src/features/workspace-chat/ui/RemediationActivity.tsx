import { RuntimeInspection, inspectionLabel } from './RuntimeInspection';
import { activityKey } from './useRemediationActivity';
import { type ReactNode, useState } from 'react';
import {
  queryOptions,
  useQueries,
  useQueryClient,
} from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  ArrowRightIcon,
  ArrowsClockwiseIcon,
  CaretRightIcon,
  CheckCircleIcon,
  CheckIcon,
  PauseCircleIcon,
  StarIcon,
} from '@phosphor-icons/react';
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@vibe/ui/components/KeyboardDialog';
import type {
  DecisionAction,
  DecisionBrief,
  DecisionOption,
  Finding,
  RemediationStatus,
} from './contextActions';
import { cn } from '@/shared/lib/utils';

const kinds: Record<string, [string, string]> = {
  CAPTAIN_REVIEW: ['Phân tích kỹ thuật', 'Technical review'],
  EXTERNAL_LIMIT: ['Giới hạn bên ngoài', 'External limit'],
  DESIGN_DECISION: ['Cần chốt thiết kế', 'Design decision'],
  FIXABLE_BUG: ['Lỗi có thể sửa', 'Fixable bug'],
  EVIDENCE_GAP: ['Thiếu bằng chứng', 'Evidence gap'],
};

function useCopy() {
  const { i18n } = useTranslation();
  const vi = (i18n.resolvedLanguage ?? i18n.language).startsWith('vi');
  return {
    vi,
    t: (vn: string, en: string) => (vi ? vn : en),
  };
}

export function resolveFindingKindLabel(kind: string, vi: boolean): string {
  const pair = kinds[kind];
  if (pair) return vi ? pair[0] : pair[1];
  return kind;
}

export function formatCompactTokens(tokens: number | null): string {
  if (tokens == null || !Number.isFinite(tokens)) return '—';
  if (tokens < 1000) return String(Math.round(tokens));
  if (tokens < 1_000_000) {
    return `${(tokens / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

export function formatCompactCost(cost: number | null): string {
  if (cost == null || !Number.isFinite(cost)) return '—';
  if (cost === 0) return '$0';
  if (cost < 0.01) return '$' + cost.toFixed(4);
  if (cost < 1) return '$' + cost.toFixed(3);
  return '$' + cost.toFixed(2);
}

export function formatHistoryTimestamp(raw: string): string {
  const trimmed = raw.trim();
  const isoCandidate = trimmed.includes('T')
    ? trimmed
    : trimmed.replace(' ', 'T');
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(isoCandidate)
    ? isoCandidate
    : `${isoCandidate}Z`;
  const ms = Date.parse(normalized);
  if (Number.isNaN(ms)) return trimmed.slice(0, 16);
  const date = new Date(ms);
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const mo = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${hh}:${mm} · ${dd}/${mo}`;
}

export function optionLabels(brief: DecisionBrief) {
  return brief.options.map((opt, i) => `${i + 1}. ${opt.label}`).join(' · ');
}

/** Compact single-line numbered options for narrow cards and inbox rows. */
export function BriefOptionPreview({
  options,
  vi,
  className,
}: {
  options: DecisionOption[];
  vi: boolean;
  className?: string;
}) {
  if (!options.length) return null;
  return (
    <div className={cn('space-y-1', className)}>
      {options.map((opt, i) => {
        const badge = resolveActionBadge(opt.action, vi);
        return (
          <div
            key={opt.id}
            className="flex items-center gap-1.5 rounded-md border border-border/70 bg-primary/70 px-2 py-1 text-2xs"
          >
            <span
              className={cn(
                'inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 font-ibm-plex-mono text-micro font-bold tabular-nums leading-none',
                opt.recommended
                  ? 'bg-brand text-on-brand'
                  : 'border border-border bg-panel text-normal'
              )}
            >
              <span>{i + 1}</span>
              {opt.recommended && <StarIcon size={9} weight="fill" />}
            </span>
            <span className="min-w-0 flex-1 truncate text-normal">
              {opt.label}
            </span>
            <span
              className={cn(
                'shrink-0 rounded-full border px-1.5 py-0.5 text-micro font-medium leading-none',
                badge.className
              )}
            >
              {badge.label}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function localizedBrief(f: Pick<Finding, 'brief'>, vi: boolean) {
  return f.brief?.locale === (vi ? 'vi' : 'en') && f.brief.options.length
    ? f.brief
    : null;
}

export function deriveDecisionSubmission(args: {
  brief?: DecisionBrief | null;
  selectedOptionId: string;
  customAction: string;
  customNote: string;
  isCustomEdited: boolean;
}): { action: string; note: string } {
  const { brief, selectedOptionId, customAction, customNote, isCustomEdited } =
    args;
  if (brief && brief.options.length > 0 && !isCustomEdited) {
    const selected = brief.options.find((opt) => opt.id === selectedOptionId);
    if (!selected) return { action: '', note: '' };
    return {
      action: selected.action,
      note: selected.scope.trim() || selected.label.trim(),
    };
  }
  return {
    action: customAction,
    note: customNote,
  };
}

export function resolveSeverityMeta(
  severity: string | undefined,
  vi: boolean
): {
  label: string;
  dotClass: string;
  pillClass: string;
  inlineTextClass: string;
} {
  const normalized = (severity ?? 'medium').toLowerCase();
  if (normalized === 'high') {
    return {
      label: vi ? 'Rủi ro cao' : 'High risk',
      dotClass: 'bg-error',
      pillClass: 'border-error/35 bg-error/10 text-error',
      inlineTextClass: 'text-error',
    };
  }
  if (normalized === 'low') {
    return {
      label: vi ? 'Rủi ro thấp' : 'Low risk',
      dotClass: 'bg-success',
      pillClass: 'border-success/35 bg-success/10 text-success',
      inlineTextClass: 'text-success',
    };
  }
  return {
    label: vi ? 'Rủi ro trung bình' : 'Medium risk',
    dotClass: 'bg-warning',
    pillClass: 'border-warning/35 bg-warning/10 text-warning',
    inlineTextClass: 'text-warning',
  };
}

export function resolveActionBadge(
  action: string,
  vi: boolean
): { label: string; className: string } {
  if (action === 'resume') {
    return {
      label: vi ? 'Sửa 1 lượt' : '1 bounded edit',
      className: 'border-brand/40 bg-primary text-brand',
    };
  }
  if (action === 'design') {
    return {
      label: vi ? 'Chỉ đọc' : 'Read-only',
      className: 'border-border bg-primary text-normal',
    };
  }
  return {
    label: vi ? 'Tạm dừng' : 'Pause',
    className: 'border-border bg-primary text-low',
  };
}

export function parseSavedDecision(
  raw: string,
  vi: boolean
): { mode: DecisionAction | null; modeLabel: string; note: string } {
  const trimmed = raw.trim();
  const match = /^(pause|design|resume):\s*([\s\S]*)$/.exec(trimmed);
  if (!match) {
    return { mode: null, modeLabel: '', note: trimmed };
  }
  const mode = match[1] as DecisionAction;
  const note = match[2].trim();
  const modeLabel =
    mode === 'pause'
      ? vi
        ? 'Tạm dừng'
        : 'Paused'
      : mode === 'design'
        ? vi
          ? 'Chỉ đọc'
          : 'Read-only'
        : vi
          ? 'Sửa 1 lượt'
          : '1 bounded edit';
  return { mode, modeLabel, note };
}

export function canRenewOffline(f: Finding, id: string) {
  return (
    f.can_renew_offline === true &&
    f.phase === 'reviewing' &&
    f.strategy === 'investigation_blocked' &&
    f.grant_session === id &&
    !f.grant_once &&
    !f.captain_pending &&
    !f.paused &&
    !f.offline_hold &&
    !!f.resolution?.offline_review?.blob
  );
}

export function ownerPaused(
  f: Pick<Finding, 'owner_paused' | 'paused' | 'decision' | 'local_stopped'>
) {
  if (f.local_stopped) return true;
  return f.owner_paused ?? (f.paused && f.decision.startsWith('pause:'));
}

export function recoveryLabel(step: string | null | undefined, vi: boolean) {
  const labels: Record<string, [string, string]> = {
    fresh: ['Đổi cách làm · Ngữ cảnh mới', 'New approach · Fresh context'],
    independent: ['Đánh giá độc lập', 'Independent assessment'],
    switch: ['Chuyển agent', 'Switch agent'],
    clean_workspace: ['Workspace sạch', 'Clean workspace'],
    blocked: ['Chưa tiến triển', 'No progress'],
    quota: ['Agent hết hạn mức', 'Agent quota exhausted'],
    workspace_broken: ['Lỗi workspace', 'Checkout failure'],
    waiting_external: [
      'Chờ điều kiện bên ngoài',
      'Waiting for external conditions',
    ],
    environment_ready: ['Môi trường sẵn sàng', 'Environment ready'],
    change_ready: ['Đã có thay đổi', 'Change ready'],
    test_advanced: ['Kiểm thử có tiến triển', 'Tests advanced'],
    PASS: ['Đã xác minh', 'Verified'],
  };
  return labels[step ?? '']?.[vi ? 0 : 1] ?? '';
}

export function localStatus(
  f: Pick<
    Finding,
    | 'local_remaining'
    | 'coordination'
    | 'can_propose_scope'
    | 'local_stopped'
    | 'recovery_limit'
    | 'offline_hold'
    | 'resolution'
    | 'strategy'
    | 'retry_at'
  >,
  vi: boolean
) {
  if (f.offline_hold && f.resolution)
    return (
      (vi ? 'Chờ bằng chứng mới · ' : 'Awaiting new evidence · ') +
      f.resolution.wake_when
    );
  if (f.coordination === 'missing_tool')
    return vi
      ? 'Thiếu công cụ kiểm tra · Chờ bằng chứng mới'
      : 'Inspection tool unavailable · Awaiting evidence';
  if (f.coordination === 'owner_paused')
    return vi ? 'Bạn đã tạm dừng' : 'Paused by you';
  if (
    f.can_propose_scope &&
    f.local_stopped &&
    f.strategy === 'external_blocked'
  )
    return vi
      ? 'Chờ điều kiện ngoài · Có thể đề xuất phạm vi mới'
      : 'External wait · New scope can be proposed';
  if (f.local_stopped && f.can_propose_scope)
    return vi
      ? 'Lượt đã đóng · Có thể đề xuất phạm vi mới'
      : 'Turn closed · New scope can be proposed';
  if (f.resolution && f.local_stopped)
    return [
      f.resolution.next_step,
      (vi ? 'Tiếp tục khi ' : 'Resume when ') + f.resolution.wake_when,
    ].join(' · ');
  const n = f.local_remaining;
  if (f.strategy === 'investigation_blocked')
    return vi ? 'Đã dừng kiểm tra lặp' : 'Repeated check stopped';
  if (f.strategy === 'investigating')
    return vi ? 'Captain kiểm tra chỉ đọc' : 'Captain investigating read-only';
  if (f.strategy === 'preflight' || f.strategy === 'preflight_blocked')
    return setupLabel(f.strategy, vi);
  if (f.strategy === 'external_blocked')
    return vi
      ? 'Đã dừng · Điều kiện bên ngoài chưa đáp ứng'
      : 'Stopped · External dependency unavailable';
  if (f.retry_at) return recoveryLabel('waiting_external', vi);
  if (n == null) return '';
  const limit = f.recovery_limit ?? 3;
  if (f.local_stopped)
    return n === 0
      ? vi
        ? `Đã hết ${limit} lượt local`
        : 'Local turn limit reached'
      : vi
        ? 'Đã dừng · Chưa có tiến triển mới'
        : 'Stopped · No verified progress';
  return [
    recoveryLabel(f.strategy, vi),
    vi ? `Local · còn ${n}/${limit} lượt` : `Local · ${n}/${limit} turns left`,
  ]
    .filter(Boolean)
    .join(' · ');
}

function PausedFinding({
  f,
  simpleId,
  change,
}: {
  f: Finding;
  simpleId?: string | null;
  change: () => void;
}) {
  const { vi, t } = useCopy();
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const parsed = parseSavedDecision(f.decision, vi);
  const displayNote =
    parsed.note ||
    t(
      'Tạm dừng đến khi có thông tin mới.',
      'Paused until new evidence arrives.'
    );
  const kindLabel =
    f.kind === 'DESIGN_DECISION'
      ? t('Quyết định thiết kế', 'Design decision')
      : resolveFindingKindLabel(f.kind, vi);
  const brief = localizedBrief(f, vi);
  const timeChip = f.decision_at
    ? new Date(f.decision_at.replace(' ', 'T') + 'Z').toLocaleString(
        vi ? 'vi-VN' : 'en-GB',
        { dateStyle: 'short', timeStyle: 'short' }
      )
    : `${f.attempts} ${t('lượt', 'runs')}`;

  return (
    <div className="rounded-lg border border-warning/25 bg-panel/55 px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5 text-2xs font-semibold text-warning">
          <PauseCircleIcon size={13} weight="fill" className="shrink-0" />
          <span className="truncate">
            {f.local_stopped
              ? localStatus(f, vi)
              : t('Tạm dừng theo Owner', 'Paused by owner')}
          </span>
        </span>
        <span
          className="shrink-0 whitespace-nowrap rounded bg-primary/70 px-1.5 py-0.5 font-ibm-plex-mono text-2xs tabular-nums text-low"
          title={f.decision_at ?? undefined}
        >
          {timeChip}
        </span>
      </div>

      {brief ? (
        <>
          <p className="mt-1.5 line-clamp-2 font-semibold leading-snug text-high">
            {brief.title}
          </p>
          <p className="mt-0.5 truncate text-2xs text-low" title={f.code}>
            {simpleId ? `${simpleId} · ` : ''}
            {kindLabel} · <span className="font-ibm-plex-mono">{f.code}</span>
          </p>
        </>
      ) : (
        <>
          <p className="mt-1.5 truncate font-semibold leading-snug text-high">
            {simpleId ? `${simpleId} · ` : ''}
            {kindLabel}
          </p>
          <p
            className="mt-0.5 truncate font-ibm-plex-mono text-2xs text-low"
            title={f.code}
          >
            {f.code}
          </p>
        </>
      )}

      <div className="mt-2 rounded-md border border-border/70 bg-primary/70 px-2 py-1.5">
        <p
          className={cn(
            'break-words text-2xs leading-relaxed text-normal',
            !evidenceOpen && 'line-clamp-3'
          )}
        >
          {displayNote}
        </p>
      </div>

      <div className="mt-2 flex items-center justify-between gap-2 border-t border-border/60 pt-1.5">
        <button
          type="button"
          aria-expanded={evidenceOpen}
          onClick={() => setEvidenceOpen((prev) => !prev)}
          className="-ml-1 inline-flex items-center gap-1 rounded px-1 py-0.5 text-2xs font-medium text-low transition-colors hover:bg-primary/60 hover:text-high"
        >
          <CaretRightIcon
            size={11}
            className={cn(
              'shrink-0 transition-transform duration-150',
              evidenceOpen && 'rotate-90'
            )}
          />
          <span>{t('Bằng chứng', 'Evidence')}</span>
        </button>

        <button
          type="button"
          onClick={change}
          className="group -mr-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs font-semibold text-brand transition-colors hover:bg-brand/10 hover:text-brand-hover"
        >
          <span>
            {f.can_renew_offline && f.resolution?.offline_review?.blob
              ? t('Gia hạn offline', 'Renew offline')
              : t('Thay đổi quyết định', 'Change decision')}
          </span>
          <ArrowRightIcon
            size={12}
            className="shrink-0 transition-transform group-hover:translate-x-0.5"
          />
        </button>
      </div>

      {evidenceOpen && (
        <pre className="mt-1.5 max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/60 bg-primary p-2 font-ibm-plex-mono text-2xs leading-relaxed text-low">
          {f.evidence}
        </pre>
      )}
    </div>
  );
}

function setupLabel(strategy: string, vi: boolean) {
  if (strategy === 'preflight_blocked')
    return vi
      ? 'Chờ thay đổi môi trường · Đã giữ lượt'
      : 'Awaiting setup changes · Turn reserved';
  return vi
    ? 'Kiểm tra môi trường · Đã giữ lượt'
    : 'Checking setup · Turn reserved';
}

export function activeTurnLabel(
  f: Pick<
    Finding,
    | 'coordination'
    | 'phase'
    | 'decision'
    | 'captain_pending'
    | 'retry_at'
    | 'strategy'
  >,
  vi: boolean
) {
  if (f.coordination === 'dispatched')
    return vi ? 'Đã giao Crew' : 'Crew running';
  if (f.coordination === 'dispatching')
    return vi ? 'Đang giao Crew' : 'Launching Crew';
  if (f.coordination === 'dispatch')
    return vi ? 'Đã duyệt · Chưa giao Crew' : 'Approved · Awaiting dispatch';
  if (f.strategy === 'investigation_blocked')
    return vi ? 'Đã dừng kiểm tra lặp' : 'Repeated check stopped';
  if (f.strategy === 'investigating')
    return vi ? 'Captain kiểm tra chỉ đọc' : 'Captain investigating read-only';
  if (f.strategy === 'preflight' || f.strategy === 'preflight_blocked')
    return setupLabel(f.strategy, vi);
  if (f.retry_at) return recoveryLabel('waiting_external', vi);
  if (f.captain_pending)
    return vi ? 'Chờ Thuyền trưởng phân tích' : 'Awaiting Captain analysis';
  if (f.phase === 'reviewing')
    return vi ? 'Chờ Thuyền trưởng đánh giá' : 'Awaiting Captain review';
  if (f.phase !== 'running') return null;
  if (f.decision.startsWith('design:'))
    return vi ? 'Đang phân tích thiết kế' : 'Analyzing design';
  return vi ? 'Đang thực hiện' : 'In progress';
}

export function grantLabel(
  count: number,
  loop: boolean | undefined,
  vi: boolean
) {
  if (loop === false)
    return vi
      ? 'Chưa có vòng chạy tự động. Kiểm tra Thuyền trưởng.'
      : 'No automatic loop. Check your Captain.';
  if (count >= 2)
    return vi
      ? 'Đã nhắc Thuyền trưởng, Crew chưa chạy'
      : 'Captain reminded, Crew has not started';
  if (count === 1)
    return vi
      ? 'Đã gửi Thuyền trưởng, chờ Crew chạy'
      : 'Sent to Captain, waiting for Crew';
  return vi
    ? 'Đã cấp lượt, chờ gửi Thuyền trưởng'
    : 'Granted, awaiting Captain notification';
}

export function RemediationActivity({
  id,
  state,
}: {
  id: string;
  state: RemediationStatus;
}) {
  const { vi, t } = useCopy();
  const pending = state.items.filter((f) => needsBrief(f, vi));
  const queries = useQueries({
    queries: pending.map((f) => briefQuery(id, f, vi)),
  });
  const prepared = new Map(pending.map((f, i) => [f.code, queries[i]]));
  const presentation = (f: Finding) =>
    decisionView(f, vi, prepared.get(f.code));
  const [selected, select] = useState<Finding>();
  const current = state.items.find(
    (f) =>
      (!f.phase || canRenewOffline(f, id)) &&
      f.code === selected?.code &&
      f.version === selected.version
  );
  const latestSameCode = selected
    ? state.items.find(
        (f) =>
          (!f.phase || canRenewOffline(f, id)) &&
          f.code === selected.code &&
          f.version !== selected.version
      )
    : undefined;
  const [historyOpen, setHistoryOpen] = useState(false);

  const hasWaiting = state.items.some(
    (f) => !f.phase && !ownerPaused(f) && f.waiting
  );
  const hasOwnerPaused = state.items.some(ownerPaused);
  const hasActivePhase = state.items.some(
    (f) => !ownerPaused(f) && !f.retry_at && Boolean(activeTurnLabel(f, vi))
  );
  const metrics: {
    key: string;
    label: string;
    value: string;
    title?: string;
    dim?: boolean;
  }[] = [
    { key: 'runs', label: t('Lượt', 'Runs'), value: String(state.runs) },
    {
      key: 'measured',
      label: t('Đã đo', 'Measured'),
      value: `${state.measured}/${state.runs}`,
    },
    {
      key: 'tokens',
      label: t('Token', 'Tokens'),
      value: formatCompactTokens(state.input),
      title: state.input?.toLocaleString(),
      dim: state.input == null,
    },
    {
      key: 'cost',
      label: t('Chi phí', 'Cost'),
      value: formatCompactCost(state.cost),
      title: state.cost != null ? `$${state.cost.toFixed(4)}` : undefined,
      dim: state.cost == null,
    },
  ];

  return (
    <section className="my-2 space-y-2 px-1 text-xs text-normal">
      <div className="flex items-center gap-1.5">
        {hasOwnerPaused && !hasWaiting && !hasActivePhase ? (
          <PauseCircleIcon
            size={14}
            weight="fill"
            className="shrink-0 text-warning"
          />
        ) : (
          <ArrowsClockwiseIcon
            size={14}
            className={cn(
              'shrink-0',
              hasWaiting
                ? 'text-brand'
                : hasActivePhase
                  ? 'text-success'
                  : 'text-low'
            )}
          />
        )}
        <span className="mr-auto font-medium text-high">
          {t('Lượt sửa trên thẻ', 'Card remediation')}
        </span>
        {state.items.length === 0 && state.runs > 0 ? (
          <span className="text-success">{t('Đã giải quyết', 'Resolved')}</span>
        ) : hasWaiting ? (
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-brand/35 bg-brand/10 px-2 py-0.5 text-2xs font-medium text-brand">
            <span className="size-1.5 rounded-full bg-brand" />
            {t('Chờ duyệt', 'Owner needed')}
          </span>
        ) : hasActivePhase ? (
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-success/35 bg-success/10 px-2 py-0.5 text-2xs font-medium text-success">
            <span className="size-1.5 rounded-full bg-success" />
            {t('Đang xử lý', 'Active')}
          </span>
        ) : state.items.some((f) => f.retry_at && !ownerPaused(f)) ? (
          <span className="text-low">{t('Đã hẹn kiểm tra', 'Scheduled')}</span>
        ) : hasOwnerPaused ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-warning/35 bg-warning/10 px-2 py-0.5 text-2xs font-medium text-warning">
            <PauseCircleIcon size={11} weight="fill" />
            {t('Tạm dừng', 'Paused')}
          </span>
        ) : (
          <span className="shrink-0 font-ibm-plex-mono text-2xs tabular-nums text-low">
            {state.runs} {t('lượt', 'runs')}
          </span>
        )}
      </div>

      {state.crew_usage && (
        <details className="text-xs text-low space-y-1">
          <summary className="cursor-pointer">
            {t('Token và kiểm tra môi trường', 'Tokens and setup checks')}
          </summary>
          <p>
            {t(
              'Theo thẻ, chỉ tính lượt Captain gắn riêng với thẻ này.',
              'Per card, including only Captain turns attributed to this card.'
            )}
          </p>
          {(
            [
              ['Crew', state.crew_usage],
              ['Captain', state.captain_usage],
            ] as const
          ).map(
            ([name, m]) =>
              m && (
                <p key={name} className="tabular-nums">
                  {name} ·{' '}
                  {m.measured ? (
                    <>
                      {t('vào', 'in')} {formatCompactTokens(m.input)} ·{' '}
                      {t('ra', 'out')} {formatCompactTokens(m.output)} · cache{' '}
                      {t('đọc/ghi', 'read/write')}{' '}
                      {formatCompactTokens(m.cache_read)} /{' '}
                      {formatCompactTokens(m.cache_write)} ·{' '}
                      {formatCompactCost(m.cost)}
                      {m.executions != null && m.measured < m.executions && (
                        <span className="text-warning">
                          {' '}
                          · {t('Đã đo', 'Measured')} {m.measured}/{m.executions}
                        </span>
                      )}
                    </>
                  ) : (
                    t('Chưa có số liệu', 'Unmeasured')
                  )}
                </p>
              )
          )}
          <p>
            {t(
              '24 giờ qua, loại trừ cache đọc. Captain tính toàn workspace.',
              'Last 24h, excluding cache reads. Captain covers the entire workspace.'
            )}
          </p>
          {Object.entries(state.budget ?? {}).map(([role, [used, limit]]) => (
            <span
              key={role}
              className={
                limit > 0 && used !== null && used >= limit
                  ? 'text-warning mr-3'
                  : 'mr-3'
              }
            >
              {role} {formatCompactTokens(used)} /{' '}
              {limit ? formatCompactTokens(limit) : '∞'}
            </span>
          ))}
          {state.items.map(
            (f) =>
              f.setup_checks && (
                <div key={f.code} className="break-words">
                  {f.code}
                  {Object.entries(f.setup_checks).map(([key, value]) => (
                    <p key={key}>
                      {key} · {value}
                    </p>
                  ))}
                </div>
              )
          )}
        </details>
      )}
      {state.items.length > 0 && (
        <div className="space-y-1.5">
          {state.items.map((f) => {
            const active = activeTurnLabel(f, vi);
            if (
              active &&
              !f.can_inspect &&
              !f.inspection &&
              !canRenewOffline(f, id)
            ) {
              const kindLabel = resolveFindingKindLabel(f.kind, vi);
              return (
                <div
                  key={f.code}
                  role="status"
                  className="rounded-lg border border-border bg-panel/60 px-2.5 py-2"
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5 font-semibold text-high">
                      <ArrowsClockwiseIcon
                        size={14}
                        className={cn(
                          'shrink-0',
                          f.phase === 'running'
                            ? 'motion-safe:animate-spin text-success'
                            : 'text-low'
                        )}
                      />
                      <span className="truncate">{active}</span>
                    </span>
                    <span className="shrink-0 whitespace-nowrap rounded bg-primary/70 px-1.5 py-0.5 font-ibm-plex-mono text-2xs tabular-nums text-low">
                      {f.attempts} {t('lượt', 'runs')}
                    </span>
                  </span>
                  <span className="mt-1 block truncate text-2xs text-low">
                    {state.simple_id ? `${state.simple_id} · ` : ''}
                    {kindLabel} ·{' '}
                    <span className="font-ibm-plex-mono">{f.code}</span>
                  </span>
                  {f.resolution && (f.local_stopped || f.offline_hold) && (
                    <span className="mt-1 block break-words text-xs text-normal">
                      {localStatus(f, vi)}
                    </span>
                  )}
                  {f.tried_approaches?.length &&
                  (f.strategy === 'investigating' ||
                    f.strategy?.startsWith('preflight') ||
                    f.strategy === 'investigation_blocked') ? (
                    <details className="mt-1 text-xs text-low">
                      <summary className="cursor-pointer">
                        {t('Cách đã thử', 'Methods tried')} ·{' '}
                        {f.tried_approaches.length} ·{' '}
                        {t('Còn lại', 'Remaining')} {f.checks_remaining}
                      </summary>
                      <ul className="list-disc pl-4 break-words">
                        {f.tried_approaches.map((method) => (
                          <li key={method}>{method}</li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                  {f.retry_at ? (
                    <span className="mt-1 block text-2xs text-low">
                      {t('Kiểm tra lại từ', 'Recheck from')}{' '}
                      {formatHistoryTimestamp(f.retry_at)}
                    </span>
                  ) : (
                    f.recovery && (
                      <span className="mt-1 block text-2xs text-brand">
                        {localStatus(f, vi)}
                      </span>
                    )
                  )}
                  {f.recovery && f.goal && (
                    <span
                      className="mt-1 block truncate text-2xs text-low"
                      title={f.goal}
                    >
                      {f.goal.split('\n')[0]}
                    </span>
                  )}
                  {(f.captain_pending ||
                    f.phase === 'reviewing' ||
                    f.grant_once) &&
                    !ownerPaused(f) &&
                    state.captain_loop === false && (
                      <p className="mt-1 text-2xs text-warning">
                        {t(
                          'Bật Thuyền trưởng để tiếp tục đánh giá.',
                          'Start Captain to continue the review.'
                        )}
                      </p>
                    )}
                  {(f.captain_pending || f.grant_once) && (
                    <>
                      <p className="mt-1 line-clamp-3 text-2xs text-low">
                        {f.evidence}
                      </p>
                      <button
                        type="button"
                        onClick={() => select(f)}
                        className="mt-1.5 text-2xs font-medium text-brand"
                      >
                        {t('Xem hoặc can thiệp', 'Review or intervene')}
                      </button>
                    </>
                  )}
                </div>
              );
            }
            if (f.grant_once)
              return (
                <button
                  type="button"
                  key={f.code}
                  onClick={() => select(f)}
                  className="block w-full rounded-lg border border-border bg-panel/60 px-2.5 py-2 text-left hover:bg-panel"
                >
                  <span className="block font-semibold text-high">
                    {inspectionLabel(f, vi) ??
                      active ??
                      grantLabel(f.notice_count ?? 0, state.captain_loop, vi)}
                  </span>
                  <span className="mt-1 block truncate text-2xs text-low">
                    {f.can_inspect
                      ? f.inspection_plan
                        ? t('Duyệt kiểm tra', 'Review inspection')
                        : t('Xem trạng thái', 'View status')
                      : f.local_remaining != null
                        ? localStatus(f, vi)
                        : f.decision.startsWith('design:')
                          ? t('Chỉ đọc', 'Read only')
                          : t('Sửa một lượt', 'One scoped edit')}{' '}
                    · {f.code}
                  </span>
                  <span className="mt-1 block text-2xs text-brand">
                    {t('Xem hoặc đổi quyết định', 'View or change decision')}
                  </span>
                </button>
              );
            if (ownerPaused(f))
              return (
                <PausedFinding
                  key={f.code}
                  f={f}
                  simpleId={state.simple_id}
                  change={() => select(f)}
                />
              );
            const kindLabel = resolveFindingKindLabel(f.kind, vi);
            const view = presentation(f);
            const brief = view.source === 'local' ? null : view.brief;
            const sev = brief ? resolveSeverityMeta(brief.severity, vi) : null;
            return (
              <button
                key={f.code}
                type="button"
                onClick={() => select(f)}
                className={cn(
                  'group block w-full rounded-lg border px-2.5 py-2 text-left transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-brand',
                  f.waiting
                    ? 'border-brand/35 bg-brand/[0.06] hover:border-brand/55 hover:bg-brand/[0.11]'
                    : 'border-border/80 bg-panel/60 hover:bg-panel'
                )}
              >
                {brief && sev ? (
                  <>
                    <span className="flex items-center justify-between gap-2">
                      <span
                        className={cn(
                          'flex min-w-0 items-center gap-1.5 text-2xs font-semibold',
                          sev.inlineTextClass
                        )}
                      >
                        <span
                          className={cn(
                            'size-1.5 shrink-0 rounded-full',
                            sev.dotClass
                          )}
                        />
                        <span className="truncate">
                          {sev.label}
                          {state.simple_id ? ` · ${state.simple_id}` : ''}
                        </span>
                      </span>
                      <span
                        className="shrink-0 whitespace-nowrap rounded bg-primary/70 px-1.5 py-0.5 font-ibm-plex-mono text-2xs tabular-nums text-low"
                        title={`${f.attempts} ${t('lượt', 'runs')} · ${t('Tự động tối đa', 'Auto limit')} ${f.limit}`}
                      >
                        {f.attempts} {t('lượt', 'runs')} · max {f.limit}
                      </span>
                    </span>

                    <span className="mt-1.5 block line-clamp-2 font-semibold leading-snug text-high">
                      {brief.title}
                    </span>
                    {f.waiting && (
                      <BriefOptionPreview
                        options={brief.options}
                        vi={vi}
                        className="mt-1.5"
                      />
                    )}

                    <span className="mt-1 block truncate text-2xs text-low">
                      {kindLabel} ·{' '}
                      <span className="font-ibm-plex-mono">{f.code}</span>
                    </span>

                    <span
                      className={cn(
                        'mt-1.5 flex items-center justify-between border-t pt-1.5 text-2xs font-semibold',
                        f.waiting
                          ? 'border-brand/20 text-brand'
                          : f.grant_once
                            ? 'border-border/50 text-success'
                            : 'border-border/50 text-low group-hover:text-high'
                      )}
                    >
                      <span>
                        {f.grant_once
                          ? t('Đã cấp 1 lượt', 'One turn granted')
                          : f.waiting
                            ? t(
                                `Xem ${brief.options.length} phương án & quyết định`,
                                `Review ${brief.options.length} options & decide`
                              )
                            : t('Xem chi tiết', 'View details')}
                      </span>
                      {f.grant_once ? (
                        <CheckCircleIcon size={12} className="shrink-0" />
                      ) : (
                        <ArrowRightIcon
                          size={12}
                          className="shrink-0 transition-transform group-hover:translate-x-0.5"
                        />
                      )}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={cn(
                            'size-1.5 shrink-0 rounded-full',
                            f.waiting
                              ? 'bg-brand'
                              : f.grant_once
                                ? 'bg-success'
                                : 'bg-low'
                          )}
                        />
                        <span
                          className={cn(
                            'truncate font-medium',
                            f.waiting ? 'text-high' : 'text-normal'
                          )}
                        >
                          {kindLabel}
                        </span>
                      </span>
                      <span
                        className="shrink-0 whitespace-nowrap rounded bg-primary/70 px-1.5 py-0.5 font-ibm-plex-mono text-2xs tabular-nums text-low"
                        title={`${f.attempts} ${t('lượt', 'runs')} · ${t('Tự động tối đa', 'Auto limit')} ${f.limit}`}
                      >
                        {f.attempts} {t('lượt', 'runs')} · max {f.limit}
                      </span>
                    </span>

                    <span
                      className="mt-1 block truncate pl-3 font-ibm-plex-mono text-2xs text-low"
                      title={f.code}
                    >
                      {f.code}
                    </span>
                    {f.waiting && !view.preparing && (
                      <BriefOptionPreview
                        options={view.brief.options}
                        vi={vi}
                        className="mt-1.5"
                      />
                    )}

                    <span
                      className={cn(
                        'mt-1.5 flex items-center justify-between border-t pt-1.5 pl-3 text-2xs font-medium',
                        f.waiting
                          ? 'border-brand/20 text-brand'
                          : f.grant_once
                            ? 'border-border/50 text-success'
                            : 'border-border/50 text-low group-hover:text-high'
                      )}
                    >
                      <span>
                        {f.grant_once
                          ? t('Đã cấp 1 lượt', 'One turn granted')
                          : f.waiting
                            ? view.preparing
                              ? preparingLabel(vi)
                              : t('Xem và quyết định', 'Review decision')
                            : f.tier === 'crew'
                              ? t(
                                  'Crew · Xem bằng chứng',
                                  'Crew · View evidence'
                                )
                              : t('Xem bằng chứng', 'View evidence')}
                      </span>
                      {f.grant_once ? (
                        <CheckCircleIcon size={12} className="shrink-0" />
                      ) : (
                        <ArrowRightIcon
                          size={12}
                          className="shrink-0 transition-transform group-hover:translate-x-0.5"
                        />
                      )}
                    </span>
                  </>
                )}
              </button>
            );
          })}
        </div>
      )}

      <div className="grid grid-cols-4 divide-x divide-border/60 rounded-lg border border-border/70 bg-panel/45 py-1.5 text-center">
        {metrics.map((m) => (
          <div key={m.key} title={m.title} className="min-w-0 px-1">
            <span className="block truncate text-2xs text-low">{m.label}</span>
            <span
              className={cn(
                'block truncate font-ibm-plex-mono text-xs font-medium tabular-nums',
                m.dim ? 'text-low/60' : 'text-high'
              )}
            >
              {m.value}
            </span>
          </div>
        ))}
      </div>

      {state.history.length > 0 && (
        <div>
          <button
            type="button"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((prev) => !prev)}
            className="flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-2xs font-medium text-low transition-colors hover:bg-panel/60 hover:text-high"
          >
            <CaretRightIcon
              size={12}
              className={cn(
                'shrink-0 transition-transform duration-150',
                historyOpen && 'rotate-90'
              )}
            />
            <span>{t('Lịch sử gần đây', 'Recent activity')}</span>
            <span className="rounded-full bg-panel px-1.5 py-0 font-ibm-plex-mono text-2xs tabular-nums text-normal">
              {state.history.length}
            </span>
          </button>

          {historyOpen && (
            <div className="ml-1.5 mt-1 space-y-2 border-l border-border/70 pl-2.5 pt-0.5">
              {state.history.map(
                ([code, kind, date, fresh, worker, strategy, outcome], i) => (
                  <div
                    key={`${date}:${code}:${i}`}
                    className="min-w-0 space-y-0.5"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-2xs font-medium text-normal">
                        {resolveFindingKindLabel(kind, vi)}
                      </span>
                      {fresh && strategy !== 'fresh' && (
                        <span className="shrink-0 whitespace-nowrap rounded bg-panel px-1.5 py-0.5 text-micro text-low">
                          {t('Ngữ cảnh mới', 'Fresh context')}
                        </span>
                      )}
                    </div>
                    {(worker || strategy || outcome) && (
                      <div className="text-2xs text-normal">
                        {[
                          worker,
                          recoveryLabel(strategy, vi),
                          recoveryLabel(outcome, vi),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2 text-2xs text-low">
                      <span
                        className="min-w-0 flex-1 truncate font-ibm-plex-mono"
                        title={code}
                      >
                        {code}
                      </span>
                      <span className="shrink-0 whitespace-nowrap font-ibm-plex-mono tabular-nums">
                        {formatHistoryTimestamp(date)}
                      </span>
                    </div>
                  </div>
                )
              )}
            </div>
          )}
        </div>
      )}

      {selected && (
        <Decision
          {...(current ? presentation(current) : decisionView(selected, vi))}
          stale={!current}
          key={[id, selected.code, selected.version, vi].join(':')}
          id={id}
          simpleId={state.simple_id}
          f={selected}
          onReloadLatest={
            latestSameCode ? () => select(latestSameCode) : undefined
          }
          close={() => select(undefined)}
        />
      )}
    </section>
  );
}

// Offline choices describe workflow only. Never infer an edit scope from raw evidence.
function localChoices(vi: boolean, f: Finding): DecisionBrief {
  const captainPending = f.captain_pending;
  const t = (vn: string, en: string) => (vi ? vn : en);
  const make = (
    action: DecisionAction,
    label: string,
    summary: string,
    scope: string
  ): DecisionOption => ({
    action,
    id: action,
    label,
    summary,
    scope,
    recommended: false,
    pros: '',
    cons: '',
    risk: '',
  });
  return {
    locale: vi ? 'vi' : 'en',
    title: captainPending
      ? t('Thuyền trưởng phụ trách phân tích', 'Captain handles this review')
      : f.waiting
        ? t('Thẻ đang chờ bạn quyết định', 'This card needs your decision')
        : t('Chi tiết lượt sửa', 'Remediation details'),
    severity: 'unknown',
    summary: captainPending
      ? t(
          'Chưa cấp lượt cho Crew. Bạn có thể để Thuyền trưởng tiếp tục, tạm dừng hoặc chỉ định một lượt riêng.',
          'No Crew turn has been granted. Leave the review with Captain, pause it or authorise one specific turn.'
        )
      : t(
          'Chưa có bản tóm tắt theo ngôn ngữ giao diện. Xem bằng chứng gốc bên dưới hoặc nhập chỉ dẫn riêng.',
          'No summary in the interface language. Review the original evidence below or provide your own instructions.'
        ),
    options: [
      make(
        'pause',
        t('Tạm dừng', 'Pause'),
        t(
          'Chờ thông tin mới, không cấp thêm lượt.',
          'Wait for more information without granting another turn.'
        ),
        t('Chờ thông tin mới.', 'Wait for more information.')
      ),
      make(
        'design',
        t('Yêu cầu phân tích, chỉ đọc', 'Request read-only analysis'),
        t(
          'Cấp một lượt để so sánh phương án.',
          'Allow one turn to compare options.'
        ),
        t(
          'Phân tích bằng chứng và đề xuất phương án bằng tiếng Việt. Không sửa mã hoặc triển khai.',
          'Analyze the evidence and propose options in English. Do not edit code or deploy.'
        )
      ),
    ],
  };
}

type DecisionProps = {
  id: string;
  simpleId?: string | null;
  f: Finding;
  close: () => void;
  stale?: boolean;
  onReloadLatest?: () => void;
  onDraftScope?: (text: string) => void;
  captain?: string;
  chatChoice?: DecisionOption;
  chatText?: string;
};
type BriefResult = {
  brief: DecisionBrief | null;
  source: 'router' | 'cli' | 'captain' | 'local';
};
function preparingLabel(vi: boolean) {
  return vi ? 'Đang chuẩn bị phương án…' : 'Preparing options…';
}

export function needsBrief(f: Finding, vi: boolean) {
  return (
    f.waiting &&
    !f.captain_pending &&
    !f.phase &&
    !f.grant_once &&
    !ownerPaused(f) &&
    !localizedBrief(f, vi)
  );
}

export function decisionView(
  f: Finding,
  vi: boolean,
  query?: { data?: BriefResult; isFetching: boolean }
) {
  const captain = localizedBrief(f, vi);
  const generated = query?.data && localizedBrief(query.data, vi);
  const source: BriefResult['source'] = captain
    ? 'captain'
    : generated && query?.data
      ? query.data.source
      : 'local';
  return {
    brief: captain ?? generated ?? localChoices(vi, f),
    source,
    preparing: Boolean(query?.isFetching && !query.data),
  };
}

export function briefQuery(id: string, f: Finding, vi: boolean) {
  const locale = vi ? 'vi' : 'en';
  return queryOptions({
    queryKey: ['decision-brief', id, f.code, f.version, locale],
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    networkMode: 'always',
    queryFn: async ({ signal }): Promise<BriefResult> => {
      const response = await fetch(
        '/api/sessions/' + encodeURIComponent(id) + '/remediation/brief',
        {
          method: 'POST',
          signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: f.code, version: f.version, locale }),
        }
      );
      const body = await response.json();
      if (!response.ok || !body.success) throw new Error('Brief unavailable');
      return body.data;
    },
  });
}

type Presentation = { brief: DecisionBrief; source: BriefResult['source'] };

export function offlineImageValid(value: string) {
  return /^sha256:[a-f0-9]{64}$/.test(value.trim());
}

/** Collapse long technical scope contracts by default inside the modal. */
export function shouldCollapseScope(scope: string): boolean {
  const trimmed = scope.trim();
  if (!trimmed) return false;
  return trimmed.length > 240 || trimmed.split('\n').length > 4;
}

/** Map ADR-079 offline check state and expiry into localized badge + copy. */
export function resolveOfflineSetupStatus(
  offline: NonNullable<Finding['offline_setup']>,
  nowSeconds: number,
  vi: boolean
): {
  stateKey: 'verified' | 'expired' | 'failed' | 'claimed';
  badgeLabel: string;
  message: string;
  pillClass: string;
  dotClass: string;
} {
  if (offline.state === 'verified') {
    if ((offline.expires ?? 0) <= nowSeconds) {
      return {
        stateKey: 'expired',
        badgeLabel: vi ? 'Đã hết hạn' : 'Expired',
        message: vi
          ? 'Kết quả kiểm tra ngoại tuyến đã hết hạn. Cần bằng chứng mới.'
          : 'Offline check result expired. Fresh evidence required.',
        pillClass: 'border-warning/35 bg-warning/10 text-warning',
        dotClass: 'bg-warning',
      };
    }
    return {
      stateKey: 'verified',
      badgeLabel: vi ? 'Kiểm tra đạt' : 'Verified',
      message: vi
        ? 'Kiểm tra ngoại tuyến đạt. Chờ Captain xác minh phạm vi.'
        : 'Offline check passed. Awaiting Captain review.',
      pillClass: 'border-success/35 bg-success/10 text-success',
      dotClass: 'bg-success',
    };
  }
  if (offline.state === 'failed') {
    return {
      stateKey: 'failed',
      badgeLabel: vi ? 'Thất bại' : 'Failed',
      message: vi
        ? 'Kiểm tra ngoại tuyến thất bại. Lượt chính vẫn được giữ.'
        : 'Offline check failed. Main turn reserved.',
      pillClass: 'border-error/35 bg-error/10 text-error',
      dotClass: 'bg-error',
    };
  }
  return {
    stateKey: 'claimed',
    badgeLabel: vi ? 'Đã giữ lượt' : 'Slot claimed',
    message: vi
      ? 'Đã nhận lượt kiểm tra. Nếu bị gián đoạn, hãy kiểm tra tài nguyên tạm.'
      : 'Check claimed. If interrupted, verify temporary resources.',
    pillClass: 'border-brand/35 bg-brand/10 text-brand',
    dotClass: 'bg-brand',
  };
}

function DecisionCheckbox({
  checked,
  disabled,
  onChange,
  children,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-xs text-normal">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="sr-only"
      />
      <span
        aria-hidden="true"
        className={cn(
          'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors',
          checked
            ? 'border-brand bg-brand text-on-brand'
            : 'border-low bg-primary'
        )}
      >
        {checked && <CheckIcon size={10} weight="bold" />}
      </span>
      <span className="min-w-0 flex-1">{children}</span>
    </label>
  );
}

export function scopeProposalDraft(card: string, version: number, vi: boolean) {
  return vi
    ? `${card} v${version}. Đọc context_status và đối chiếu phiên bản. Nếu đúng phiên bản, can_propose_scope=true và có bằng chứng mới, hãy dùng remediation_report gửi một scope_expansion khác phạm vi cũ để tôi duyệt. Kiểm tra waiting=true trước khi báo đã gửi. Nếu bị chặn, nêu điều kiện còn thiếu. Không thực thi, không tự cấp quyền hoặc lặp lại lượt cũ.`
    : `${card} v${version}. Check context_status and the version. Only if the version matches, can_propose_scope=true and there is new evidence, submit one distinct scope_expansion via remediation_report for my approval. Verify waiting=true before reporting success. If blocked, identify the missing condition. Do not execute, grant or retry.`;
}

export function Decision({
  id,
  simpleId,
  f,
  close,
  captain,
  stale,
  onReloadLatest,
  onDraftScope,
  chatChoice,
  chatText,
  preparing,
  ...incoming
}: DecisionProps & Presentation & { preparing: boolean }) {
  const { vi, t } = useCopy();
  // The option id and its scope must always come from the version the owner saw.
  const [manageGrant, manage] = useState(false);
  const [pinned, setPinned] = useState<Presentation | undefined>(
    chatChoice ? incoming : undefined
  );
  const { brief, source } = pinned ?? incoming;
  function pin() {
    setPinned((previous) => previous ?? incoming);
  }
  const client = useQueryClient();
  const [selectedOptionId, setSelectedOptionId] = useState(
    chatChoice?.id ?? ''
  );
  const [customAction, setCustomAction] = useState<string>(
    chatChoice?.action ?? ''
  );
  const [customNote, setCustomNote] = useState(
    chatChoice?.scope || chatChoice?.label || ''
  );
  const [isCustomEdited, setIsCustomEdited] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(source === 'local');
  const [customOpen, setCustomOpen] = useState(
    !f.waiting && source === 'local'
  );

  const [localScope, setLocalScope] = useState(false);
  const [remember, setRemember] = useState(false);
  const [scopeExpanded, setScopeExpanded] = useState(false);
  const [offlineOpen, setOfflineOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const modePills: [DecisionAction, string][] = [
    ['resume', t('Sửa 1 lượt', '1 bounded edit')],
    ['design', t('Chỉ đọc', 'Read-only')],
    ['pause', t('Tạm dừng', 'Pause')],
  ];

  const submission = deriveDecisionSubmission({
    brief,
    selectedOptionId,
    customAction,
    customNote,
    isCustomEdited,
  });
  const noteRequired = remember || submission.action === 'resume';
  const canConfirm =
    !stale &&
    !saving &&
    Boolean(submission.action) &&
    (!noteRequired || Boolean(submission.note.trim()));

  function selectBriefOption(opt: DecisionOption) {
    setLocalScope(false);
    setScopeExpanded(false);
    pin();
    setSelectedOptionId(opt.id);
    setCustomAction(opt.action);
    setCustomNote(opt.scope || opt.label);
    setIsCustomEdited(false);
  }

  function resetToSelectedOption() {
    const opt = brief?.options.find((o) => o.id === selectedOptionId);
    if (!opt) return;
    setCustomAction(opt.action);
    setCustomNote(opt.scope || opt.label);
    setIsCustomEdited(false);
  }

  const [offlineImage, setOfflineImage] = useState('');
  async function checkOffline() {
    if (
      !f.can_check_offline ||
      stale ||
      saving ||
      !offlineImageValid(offlineImage) ||
      f.grant_session !== id
    )
      return;
    setSaving(true);
    try {
      const response = await fetch(
        '/api/sessions/' +
          encodeURIComponent(id) +
          '/remediation/offline-setup',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: f.code,
            version: f.version,
            image: offlineImage.trim(),
          }),
        }
      );
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message);
      close();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : t(
              'Không xác nhận được kết quả. Kiểm tra trạng thái trước khi tiếp tục.',
              'Check the current status before continuing.'
            )
      );
    } finally {
      setSaving(false);
      for (const key of [
        'remediation-activity',
        'captain-decisions',
        'session-context',
      ])
        void client.invalidateQueries({ queryKey: [key] });
    }
  }

  const renewal = canRenewOffline(f, id);
  async function save(remind = false) {
    if (saving || stale || (!remind && !renewal && !canConfirm)) return;
    setSaving(true);
    setError('');
    try {
      const response = await fetch(
        '/api/sessions/' +
          encodeURIComponent(id) +
          '/remediation' +
          (remind ? '/remind' : ''),
        {
          method: remind ? 'POST' : 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            renewal
              ? {
                  code: f.code,
                  version: f.version,
                  action: 'renew_offline',
                  note: '',
                  remember: false,
                  selection: { captain, locale: vi ? 'vi' : 'en' },
                }
              : remind
                ? { code: f.code, version: f.version }
                : {
                    code: f.code,
                    version: f.version,
                    action: submission.action,
                    note: submission.note,
                    selection: {
                      captain,
                      locale: vi ? 'vi' : 'en',
                      local_scope: submission.action === 'resume' && localScope,
                      recovery: submission.action === 'resume' && localScope,
                      recovery_policy:
                        submission.action === 'resume' && localScope
                          ? {
                              turns: f.recovery_budget,
                              fallback: f.fallback,
                              clean_workspace: f.clean_workspace,
                            }
                          : undefined,
                      option_id:
                        !isCustomEdited && source !== 'local'
                          ? selectedOptionId
                          : null,
                      from_chat: Boolean(
                        chatChoice &&
                          chatChoice.id === selectedOptionId &&
                          !isCustomEdited
                      ),
                    },
                    remember,
                  }
          ),
        }
      );
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message);
      await client.cancelQueries({ queryKey: activityKey(id) });
      if (!remind) client.setQueryData(activityKey(id), result.data);
      close();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : t('Không lưu được', 'Could not save')
      );
      setSaving(false);
    } finally {
      void client.invalidateQueries({ queryKey: ['remediation-activity'] });
      void client.invalidateQueries({ queryKey: ['captain-decisions'] });
      void client.invalidateQueries({ queryKey: ['session-context'] });
    }
  }

  if (
    !manageGrant &&
    id === f.grant_session &&
    (f.can_inspect || f.inspection)
  ) {
    const title = t('Kiểm tra môi trường', 'Runtime inspection');
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
        aria-label={title}
        className="new-design flex max-h-[85vh] !max-w-xl flex-col !gap-0 overflow-hidden !p-0 text-sm text-normal"
      >
        <DialogTitle className="border-b border-border px-5 py-4 pr-10 text-base font-semibold">
          {simpleId} · {title}
        </DialogTitle>
        <RuntimeInspection
          id={id}
          f={f}
          vi={vi}
          stale={Boolean(stale)}
          close={close}
          manage={() => manage(true)}
        />
      </Dialog>
    );
  }
  if (renewal) {
    return (
      <Dialog
        open
        uncloseable={saving}
        onOpenChange={(open) => {
          if (!open && !saving) close();
        }}
        aria-label={t('Gia hạn offline', 'Offline renewal')}
        className="new-design flex max-h-[85vh] !max-w-xl flex-col !gap-0 overflow-hidden !p-0 text-sm text-normal"
      >
        <div className="border-b border-border px-5 py-4 pr-10">
          <div className="font-ibm-plex-mono text-xs text-low">
            {simpleId} · {t('Đã dừng điều tra', 'Investigation stopped')}
          </div>
          <DialogTitle className="mt-1 text-base font-semibold">
            {t('Cấp thêm một lượt offline?', 'Allow one more offline turn?')}
          </DialogTitle>
        </div>
        <div className="min-h-0 space-y-4 overflow-y-auto break-words px-5 py-4">
          <div>
            <h3 className="mb-1 font-medium">
              {t('Kết quả lượt trước', 'Last result')}
            </h3>
            {f.evidence}
          </div>
          <div>
            <h3 className="mb-1 font-medium">
              {t('Việc còn lại', 'Remaining work')}
            </h3>
            {f.resolution?.offline_review?.question}
            <code className="block break-all">
              {f.resolution?.offline_review?.path} ·{' '}
              {f.resolution?.offline_review?.blob.slice(0, 12)}
            </code>
          </div>
          <div>
            <h3 className="mb-1 font-medium">
              {t('Phạm vi đã duyệt trước đây', 'Previously approved scope')}
            </h3>
            {parseSavedDecision(f.decision, vi).note}
          </div>
          <DialogDescription className="rounded-md border border-border bg-secondary p-3 text-xs">
            {t(
              'Crew chỉ đọc phiên bản tệp trên để trả lời câu hỏi đã duyệt. Không sửa mã, chạy test hay suy ra trạng thái runtime. Cấm truy cập dữ liệu chung, kể cả đọc DB dùng chung trên máy. Không dùng mạng, tài khoản, thông tin đăng nhập, triển khai hay tự gia hạn.',
              'Crew reads the pinned file to answer the approved question. No edits, tests or runtime conclusions. Shared data is excluded, including read-only access to a shared local database. No network, accounts, credentials, deployment or automatic renewal.'
            )}
          </DialogDescription>
          {(stale || error) && (
            <p role="alert" className="text-warning">
              {stale
                ? t(
                    'Trạng thái đã đổi. Đóng và mở lại yêu cầu.',
                    'Status changed. Close and reopen this request.'
                  )
                : error}
            </p>
          )}
        </div>
        <DialogFooter className="shrink-0 gap-2 border-t border-border px-5 py-3">
          <button
            type="button"
            className="rounded-md border border-border px-3 py-2 text-xs"
            disabled={saving}
            onClick={close}
          >
            {t('Giữ tạm dừng', 'Keep paused')}
          </button>
          <button
            type="button"
            className="rounded-md bg-brand px-3 py-2 text-xs font-semibold text-on-brand disabled:opacity-50"
            disabled={saving || stale}
            onClick={() => void save()}
          >
            {t('Duyệt 1 lượt offline', 'Approve 1 offline turn')}
          </button>
        </DialogFooter>
      </Dialog>
    );
  }

  const sev = resolveSeverityMeta(brief.severity, vi);
  const kindLabel = resolveFindingKindLabel(f.kind, vi);
  const offlineMeta = f.offline_setup
    ? resolveOfflineSetupStatus(f.offline_setup, Date.now() / 1000, vi)
    : null;

  return (
    <Dialog
      open
      uncloseable={saving}
      onOpenChange={(next) => {
        if (!next && !saving) close();
      }}
      aria-label={brief.title}
      className="new-design flex max-h-[88vh] !max-w-2xl flex-col !gap-0 overflow-hidden !p-0 text-xs text-normal"
    >
      {/* Zone 1: Sticky Header */}
      <div className="shrink-0 space-y-2 border-b border-border/80 px-5 pt-4 pb-3.5 pr-11">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-2xs font-semibold',
                sev.pillClass
              )}
            >
              <span className={cn('size-1.5 rounded-full', sev.dotClass)} />
              {source === 'local'
                ? t('Bằng chứng gốc', 'Original evidence')
                : sev.label}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-panel px-2.5 py-0.5 text-2xs text-normal">
              {simpleId && (
                <strong className="font-semibold text-high">{simpleId}</strong>
              )}
              {simpleId ? '·' : ''}
              <span>{kindLabel}</span>
            </span>
          </div>
          <span className="shrink-0 whitespace-nowrap font-ibm-plex-mono text-2xs tabular-nums text-low">
            {f.attempts} {t('lượt', 'runs')} ·{' '}
            {t('Tự động tối đa', 'Auto limit')} {f.limit}
          </span>
        </div>

        <DialogHeader className="space-y-1 text-left">
          <DialogTitle className="text-base font-semibold leading-snug text-high">
            {brief.title}
          </DialogTitle>
          {(source === 'cli' || source === 'router') && (
            <p className="text-2xs text-low">
              {source === 'cli' ? 'Captain CLI' : '9Router FAST'} ·{' '}
              {t(
                'AI tổng hợp. Kiểm tra phạm vi trước khi xác nhận.',
                'AI summary. Check the scope before confirming.'
              )}
            </p>
          )}
          {preparing && (
            <p role="status" className="text-xs text-low">
              {preparingLabel(vi)}
            </p>
          )}
          {pinned && source !== incoming.source && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-brand/30 bg-brand/[0.06] px-2.5 py-1.5 text-xs text-brand"
            >
              <span>
                {t(
                  'Đã giữ lựa chọn của bạn trong khi có phương án mới.',
                  'Your choice is preserved while new options are available.'
                )}
              </span>
              <button
                type="button"
                onClick={() => setPinned(undefined)}
                className="shrink-0 font-semibold underline-offset-2 hover:underline"
              >
                {t('Xem phương án mới', 'Show new options')}
              </button>
            </div>
          )}
          {brief.summary && (!preparing || source !== 'local') && (
            <DialogDescription className="text-xs leading-relaxed text-normal">
              {brief.summary}
            </DialogDescription>
          )}
        </DialogHeader>
      </div>

      {/* Zone 2: Scrollable Body */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-3.5">
        {f.local_stopped && f.can_propose_scope && (
          <p className="rounded-md border border-border bg-secondary p-3 text-xs">
            {t(
              'Bạn có thể yêu cầu Thuyền trưởng đề xuất phạm vi mới trong chat. Crew chỉ được chạy sau khi bạn duyệt và các bước kiểm tra bắt buộc đã đạt.',
              'Ask Captain in chat to propose a new scope. Crew can run only after your approval and the required checks.'
            )}
            {onDraftScope && simpleId && !stale && !saving && (
              <button
                type="button"
                className="mt-2 block font-medium text-brand underline"
                onClick={() => {
                  onDraftScope(scopeProposalDraft(simpleId, f.version, vi));
                  close();
                }}
              >
                {t('Soạn yêu cầu trong chat', 'Draft request in chat')}
              </button>
            )}
          </p>
        )}
        {f.previous_offline_setup?.historical_only && (
          <div className="rounded-md border border-border px-3 py-2 text-xs text-normal">
            <p className="font-medium text-high">
              {t(
                'Offline Setup đã đạt ở phạm vi trước',
                'Offline Setup passed for the previous scope'
              )}
              {f.previous_offline_setup.revision && (
                <code className="ml-2">
                  {f.previous_offline_setup.revision.slice(0, 12)}
                </code>
              )}
            </p>
            {t(
              'Kết quả này chỉ để đối chiếu. Phạm vi mới cần được kiểm tra riêng.',
              'Historical evidence only. The new scope requires separate checks.'
            )}
          </div>
        )}
        {f.offline_setup && offlineMeta && (
          <div
            role="status"
            className="space-y-1.5 rounded-lg border border-border bg-panel/75 px-3 py-2.5 text-xs break-words"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-2xs font-semibold',
                  offlineMeta.pillClass
                )}
              >
                <span
                  className={cn('size-1.5 rounded-full', offlineMeta.dotClass)}
                />
                {offlineMeta.badgeLabel}
              </span>
              <div className="flex flex-wrap items-center gap-1.5 font-ibm-plex-mono text-2xs text-low">
                {f.offline_setup.revision && (
                  <span className="rounded border border-border bg-primary px-1.5 py-0.5">
                    {f.offline_setup.revision.slice(0, 12)}
                  </span>
                )}
                {f.offline_setup.image && (
                  <span className="rounded border border-border bg-primary px-1.5 py-0.5">
                    {f.offline_setup.image.slice(0, 19)}
                  </span>
                )}
              </div>
            </div>
            <p className="font-medium text-high">{offlineMeta.message}</p>
            {f.offline_setup.reason && (
              <p className="text-2xs leading-relaxed text-normal">
                {f.offline_setup.reason}
              </p>
            )}
          </div>
        )}

        {f.grant_once &&
          !f.local_stopped &&
          (f.notice_count ?? 0) >= 2 &&
          !stale && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-panel px-3 py-2 text-xs">
              <div className="min-w-0 flex-1">
                <div className="font-semibold text-high">
                  {t(
                    'Đã cấp 1 lượt nhưng Crew chưa chạy',
                    'Turn granted, but Crew has not started'
                  )}
                </div>
                <p className="mt-0.5 text-2xs text-low">
                  {t(
                    'Gửi lại tín hiệu đánh thức Thuyền trưởng với lượt đã cấp.',
                    'Re-notify Captain about the existing turn grant.'
                  )}
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => void save(true)}
                className="shrink-0 rounded-md border border-brand/40 bg-brand/15 px-2.5 py-1 text-2xs font-semibold text-brand transition-colors hover:bg-brand/25 disabled:opacity-50"
              >
                {t('Nhắc lại ngay', 'Remind now')}
              </button>
            </div>
          )}

        {stale && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
          >
            <div className="min-w-0 flex-1">
              <div className="font-semibold">
                {t(
                  'Yêu cầu vừa được cập nhật phương án hoặc trạng thái mới',
                  'This request has new options or changed state'
                )}
              </div>
              <p className="mt-0.5 text-2xs text-normal">
                {t(
                  'Bản nháp hiện tại vẫn được giữ để bạn đối chiếu hoặc sao chép.',
                  'Your current draft is preserved for reference or copying.'
                )}
              </p>
            </div>
            {onReloadLatest && (
              <button
                type="button"
                onClick={onReloadLatest}
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-warning px-2.5 py-1 text-2xs font-semibold text-primary transition-opacity hover:opacity-90"
              >
                <span>{t('Xem bản mới', 'Load latest')}</span>
                <ArrowRightIcon size={11} weight="bold" />
              </button>
            )}
          </div>
        )}

        {chatText && (
          <div className="rounded-lg border border-brand/35 bg-brand/[0.07] px-3 py-2 text-xs">
            <div className="font-semibold text-brand">
              {t('Từ lệnh chat', 'From chat command')} ·{' '}
              <span className="font-ibm-plex-mono">
                &ldquo;{chatText}&rdquo;
              </span>
            </div>
            <p className="mt-0.5 text-2xs text-normal">
              {t(
                'Đã chọn sẵn phương án tương ứng. Kiểm tra phạm vi trước khi xác nhận.',
                'Matching option pre-selected. Verify the scope before confirming.'
              )}
            </p>
          </div>
        )}

        {f.resolution && (
          <div className="space-y-2 rounded-lg border border-border bg-panel/75 px-3 py-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-high">
                {t('Điều kiện & Bước chuẩn bị', 'Prerequisites & Next Step')}
              </span>
              {f.resolution.cause && (
                <span className="rounded border border-border bg-primary px-1.5 py-0.5 font-ibm-plex-mono text-2xs text-low">
                  {f.resolution.cause}
                </span>
              )}
            </div>
            <dl className="space-y-1.5 break-words text-2xs">
              <div className="grid grid-cols-1 gap-1 sm:grid-cols-[100px_1fr] sm:gap-2">
                <dt className="font-medium text-low">
                  {t('Bước chuẩn bị', 'Next step')}
                </dt>
                <dd className="leading-relaxed text-normal">
                  {f.resolution.next_step}
                </dd>
              </div>
              <div className="grid grid-cols-1 gap-1 sm:grid-cols-[100px_1fr] sm:gap-2">
                <dt className="font-medium text-low">
                  {t('Mở lại khi', 'Resume when')}
                </dt>
                <dd className="leading-relaxed text-normal">
                  {f.resolution.wake_when}
                </dd>
              </div>
            </dl>
            {f.resolution.service && (
              <dl className="grid grid-cols-1 gap-2 border-t border-border/60 pt-2 text-2xs sm:grid-cols-2">
                <div>
                  <dt className="font-medium text-low">
                    {t('Phiên bản', 'Revision')}
                  </dt>
                  <dd className="mt-0.5 font-ibm-plex-mono text-normal">
                    {f.resolution.service.revision}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium text-low">
                    {t('Ảnh hưởng', 'Impact')}
                  </dt>
                  <dd className="mt-0.5 text-normal">
                    {f.resolution.service.impact}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium text-low">
                    {t('Khôi phục', 'Restore')}
                  </dt>
                  <dd className="mt-0.5 text-normal">
                    {f.resolution.service.restore}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium text-low">
                    {t('Xác minh', 'Verify')}
                  </dt>
                  <dd className="mt-0.5 text-normal">
                    {f.resolution.service.verify}
                  </dd>
                </div>
              </dl>
            )}
          </div>
        )}

        <fieldset disabled={saving} className="space-y-2.5">
          <legend className="text-xs font-semibold text-high">
            {t('Bạn muốn xử lý thế nào?', 'How would you like to proceed?')}
          </legend>

          <div className="space-y-2">
            {brief.options.map((opt, index) => {
              const selected = opt.id === selectedOptionId;
              const modeBadge = resolveActionBadge(opt.action, vi);
              const evalItems = [
                opt.pros
                  ? {
                      key: 'pros',
                      label: t('Ưu điểm', 'Pros'),
                      dotClass: 'bg-success',
                      text: opt.pros,
                    }
                  : null,
                opt.cons
                  ? {
                      key: 'cons',
                      label: t('Nhược điểm', 'Cons'),
                      dotClass: 'bg-warning',
                      text: opt.cons,
                    }
                  : null,
                opt.risk
                  ? {
                      key: 'risk',
                      label: t('Rủi ro', 'Risk'),
                      dotClass: 'bg-error',
                      text: opt.risk,
                    }
                  : null,
              ].filter(
                (item): item is NonNullable<typeof item> => item !== null
              );
              const hasDetails = evalItems.length > 0 || Boolean(opt.scope);
              const canCollapseScope = shouldCollapseScope(opt.scope);

              return (
                <div
                  key={opt.id}
                  className={cn(
                    'rounded-lg border px-3 py-2.5 transition-colors',
                    selected
                      ? 'border-brand bg-brand/[0.07]'
                      : 'border-border bg-secondary hover:bg-panel/70'
                  )}
                >
                  <label className="block cursor-pointer">
                    <input
                      type="radio"
                      className="sr-only"
                      name="decision-option"
                      value={opt.id}
                      checked={selected}
                      onChange={() => selectBriefOption(opt)}
                    />

                    <div className="flex items-start gap-2.5">
                      <span
                        aria-hidden="true"
                        className={cn(
                          'mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded-full border',
                          selected ? 'border-brand' : 'border-low'
                        )}
                      >
                        {selected && (
                          <span className="size-1.5 rounded-full bg-brand" />
                        )}
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <span className="font-semibold leading-snug text-high">
                            {index + 1}. {opt.label}
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5">
                            {opt.recommended && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-brand px-2 py-0.5 text-micro font-bold text-on-brand">
                                <StarIcon size={10} weight="fill" />
                                {source === 'captain'
                                  ? t(
                                      'Captain đề xuất',
                                      'Captain recommendation'
                                    )
                                  : t('AI đề xuất', 'AI recommendation')}
                              </span>
                            )}
                            <span
                              className={cn(
                                'rounded-full border px-2 py-0.5 text-micro font-medium',
                                modeBadge.className
                              )}
                            >
                              {modeBadge.label}
                            </span>
                          </span>
                        </div>

                        {!selected && opt.summary && (
                          <p className="mt-1 text-2xs leading-relaxed text-low">
                            {opt.summary}
                          </p>
                        )}
                      </div>
                    </div>
                  </label>

                  {selected && (
                    <div className="mt-2.5 space-y-2 border-t border-brand/20 pt-2.5 pl-6">
                      {hasDetails ? (
                        <>
                          {evalItems.length > 0 && (
                            <div
                              className={cn(
                                'grid grid-cols-1 gap-2',
                                evalItems.length === 2 && 'sm:grid-cols-2',
                                evalItems.length >= 3 && 'sm:grid-cols-3'
                              )}
                            >
                              {evalItems.map((item) => (
                                <div
                                  key={item.key}
                                  className="rounded-md border border-border/60 bg-primary/80 p-2"
                                >
                                  <div className="mb-0.5 flex items-center gap-1.5 text-2xs font-semibold text-high">
                                    <span
                                      className={cn(
                                        'size-1.5 rounded-full',
                                        item.dotClass
                                      )}
                                    />
                                    {item.label}
                                  </div>
                                  <p className="text-2xs leading-relaxed text-normal">
                                    {item.text}
                                  </p>
                                </div>
                              ))}
                            </div>
                          )}
                          {opt.scope && (
                            <div className="rounded-md border border-border/60 bg-primary/80 p-2.5">
                              <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 text-2xs font-semibold text-high">
                                  <span className="size-1.5 rounded-full bg-brand" />
                                  {t('Phạm vi thay đổi', 'Change scope')}
                                </div>
                                <div className="flex items-center gap-2 text-2xs font-medium text-brand">
                                  {canCollapseScope && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setScopeExpanded((v) => !v)
                                        }
                                        className="hover:underline"
                                      >
                                        {scopeExpanded
                                          ? t('Thu gọn', 'Collapse')
                                          : t('Xem đầy đủ', 'Show full')}
                                      </button>
                                      <span className="text-border">·</span>
                                    </>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setCustomOpen(true)}
                                    className="hover:underline"
                                  >
                                    {t('Tùy chỉnh riêng', 'Customize')}
                                  </button>
                                </div>
                              </div>
                              <p
                                className={cn(
                                  'whitespace-pre-line break-words text-2xs leading-relaxed text-normal',
                                  canCollapseScope &&
                                    !scopeExpanded &&
                                    'line-clamp-4'
                                )}
                              >
                                {opt.scope}
                              </p>
                            </div>
                          )}
                        </>
                      ) : (
                        opt.summary && (
                          <p className="text-2xs leading-relaxed text-normal">
                            {opt.summary}
                          </p>
                        )
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="space-y-1.5 pt-0.5">
            {f.can_check_offline && f.grant_session === id && !stale && (
              <div className="overflow-hidden rounded-lg border border-border bg-primary">
                <button
                  type="button"
                  aria-expanded={offlineOpen}
                  onClick={() => setOfflineOpen((prev) => !prev)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-2xs transition-colors hover:bg-panel/50"
                >
                  <span className="flex items-center gap-1.5 font-medium text-normal">
                    <CaretRightIcon
                      size={12}
                      className={cn(
                        'shrink-0 transition-transform duration-150',
                        offlineOpen && 'rotate-90'
                      )}
                    />
                    {t(
                      'Kiểm tra ngoại tuyến một lần',
                      'One-time offline check'
                    )}
                  </span>
                  <span className="truncate font-ibm-plex-mono text-2xs text-low">
                    {t('Tối đa 60s · Không mạng', 'Max 60s · No network')}
                  </span>
                </button>
                {offlineOpen && (
                  <div className="space-y-2 border-t border-border px-3 py-2.5">
                    <p className="text-2xs leading-relaxed text-low">
                      {t(
                        'Chỉ dùng image Docker local đã kiểm tra, không chứa bí mật, đúng commit và có /hivedeck-offline-check v1. Chạy tối đa 60 giây, không mạng, không gắn thư mục máy. Captain sẽ xem xét trước khi dùng lượt chính.',
                        'Use a trusted local Docker image without secrets for this commit with /hivedeck-offline-check v1. Runs for up to 60 seconds without network or host mounts. Captain reviews before using the reserved turn.'
                      )}
                    </p>
                    <label className="block text-2xs font-medium text-normal">
                      {t('ID đầy đủ của image', 'Full image ID')}
                      <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-center">
                        <input
                          className="min-w-0 flex-1 rounded-md border border-border bg-secondary px-2.5 py-1.5 font-ibm-plex-mono text-xs text-high placeholder:text-low focus:outline-none focus:ring-1 focus:ring-brand"
                          placeholder="sha256:…"
                          value={offlineImage}
                          onChange={(e) => setOfflineImage(e.target.value)}
                          disabled={saving}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') e.preventDefault();
                          }}
                        />
                        <button
                          type="button"
                          className="shrink-0 rounded-md border border-brand/40 bg-brand/15 px-3 py-1.5 text-xs font-semibold text-brand transition-colors hover:bg-brand/25 disabled:opacity-50"
                          disabled={saving || !offlineImageValid(offlineImage)}
                          onClick={() => void checkOffline()}
                        >
                          {t(
                            'Duyệt và kiểm tra ngoại tuyến',
                            'Approve and run offline check'
                          )}
                        </button>
                      </div>
                    </label>
                  </div>
                )}
              </div>
            )}

            <div className="overflow-hidden rounded-lg border border-border bg-primary">
              <button
                type="button"
                aria-expanded={evidenceOpen}
                onClick={() => setEvidenceOpen((prev) => !prev)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-2xs transition-colors hover:bg-panel/50"
              >
                <span className="flex items-center gap-1.5 font-medium text-normal">
                  <CaretRightIcon
                    size={12}
                    className={cn(
                      'shrink-0 transition-transform duration-150',
                      evidenceOpen && 'rotate-90'
                    )}
                  />
                  {t('Xem bằng chứng kỹ thuật', 'View technical evidence')}
                </span>
                <span className="truncate font-ibm-plex-mono text-2xs text-low">
                  {f.code}
                  {f.baseline ? ` · ${f.baseline.slice(0, 10)}` : ''}
                </span>
              </button>
              {evidenceOpen && (
                <div className="space-y-2 border-t border-border px-3 py-2.5">
                  <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words font-ibm-plex-mono text-2xs leading-relaxed text-normal">
                    {f.evidence}
                  </pre>
                  {f.captain_question && f.captain_question !== f.evidence && (
                    <p className="whitespace-pre-wrap break-words text-2xs text-low">
                      {t(
                        'Câu hỏi ban đầu của Thuyền trưởng',
                        'Initial Captain question'
                      )}{' '}
                      · {f.captain_question}
                    </p>
                  )}
                  {f.decision &&
                    (() => {
                      const prev = parseSavedDecision(f.decision, vi);
                      return (
                        <p className="break-words border-t border-border/60 pt-2 text-2xs text-low">
                          {t('Quyết định trước', 'Last decision')} ·{' '}
                          {prev.modeLabel && (
                            <span className="font-semibold text-normal">
                              [{prev.modeLabel}]{' '}
                            </span>
                          )}
                          {prev.note || f.decision}
                        </p>
                      );
                    })()}
                </div>
              )}
            </div>

            <div className="overflow-hidden rounded-lg border border-border bg-primary">
              <button
                type="button"
                aria-expanded={customOpen}
                onClick={() => setCustomOpen((prev) => !prev)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-2xs transition-colors hover:bg-panel/50"
              >
                <span className="flex items-center gap-1.5 font-medium text-normal">
                  <CaretRightIcon
                    size={12}
                    className={cn(
                      'shrink-0 transition-transform duration-150',
                      customOpen && 'rotate-90'
                    )}
                  />
                  {t('Tùy chỉnh chỉ dẫn riêng', 'Customize instructions')}
                </span>
                <span
                  className={cn(
                    'truncate text-2xs',
                    isCustomEdited ? 'font-medium text-brand' : 'text-low'
                  )}
                >
                  {isCustomEdited
                    ? t('Đã chỉnh sửa riêng', 'Custom override active')
                    : !selectedOptionId
                      ? t('Chưa chọn phương án', 'No option selected')
                      : t(
                          'Đang dùng phạm vi của phương án đã chọn',
                          'Using selected option scope'
                        )}
                </span>
              </button>
              {customOpen && (
                <div className="space-y-2 border-t border-border px-3 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-1 gap-1.5">
                      {modePills.map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => {
                            pin();
                            setLocalScope(false);
                            setCustomAction(mode);
                            setIsCustomEdited(true);
                          }}
                          className={cn(
                            'flex-1 rounded-md border px-2 py-1 text-2xs font-medium transition-colors',
                            customAction === mode
                              ? 'border-brand bg-brand/10 text-brand'
                              : 'border-border bg-secondary text-low hover:text-high'
                          )}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    {isCustomEdited && selectedOptionId && (
                      <button
                        type="button"
                        onClick={resetToSelectedOption}
                        className="text-2xs font-medium text-brand hover:underline"
                      >
                        {t('Khôi phục theo phương án', 'Reset to option')}
                      </button>
                    )}
                  </div>
                  <textarea
                    value={customNote}
                    maxLength={1800}
                    onChange={(e) => {
                      pin();
                      setLocalScope(false);
                      setCustomNote(e.target.value);
                      setIsCustomEdited(true);
                    }}
                    className="w-full rounded-md border border-border bg-secondary p-2.5 text-xs text-high placeholder:text-low focus:outline-none focus:ring-1 focus:ring-brand"
                    rows={3}
                    placeholder={t(
                      'Quyết định, phạm vi và điều kiện áp dụng…',
                      'Decision, scope and conditions…'
                    )}
                  />
                  {noteRequired && !submission.note.trim() && (
                    <p className="text-2xs text-brand">
                      {t(
                        'Cần nhập ghi chú phạm vi trước khi xác nhận.',
                        'Scope note is required before confirming.'
                      )}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </fieldset>
      </div>

      {/* Zone 3: Sticky Footer */}
      <DialogFooter className="shrink-0 flex-col items-stretch gap-2.5 border-t border-border/80 bg-secondary/95 px-5 py-3 sm:flex-col sm:justify-start sm:space-x-0">
        <div className="space-y-2">
          {submission.action === 'resume' && (
            <DecisionCheckbox
              checked={localScope}
              disabled={saving}
              onChange={setLocalScope}
            >
              <span>
                {t(
                  `Cho Captain tự đổi cách làm trong tối đa ${f.recovery_budget ?? 3} lượt offline`,
                  `Allow Captain to change approach within ${f.recovery_budget ?? 3} offline turns`
                )}
              </span>
              <span className="mt-0.5 block text-2xs text-low">
                {t(
                  'Không dùng mạng, tài khoản hoặc dữ liệu chung.',
                  'No network, accounts or shared data.'
                )}
              </span>
              {!!f.fallback?.length && (
                <span className="mt-0.5 block text-2xs text-low">
                  {t('Cho phép chuyển sang', 'Allow switching to')}{' '}
                  {f.fallback.join(' → ')}
                </span>
              )}
              {f.clean_workspace && (
                <span className="mt-0.5 block text-2xs text-low">
                  {t(
                    'Cho phép tạo workspace sạch khi bị lỗi',
                    'Allow a clean workspace for checkout failures'
                  )}
                </span>
              )}
            </DecisionCheckbox>
          )}

          <DecisionCheckbox
            checked={remember}
            disabled={saving}
            onChange={setRemember}
          >
            <span>
              {t(
                'Lưu quyết định vào bộ nhớ dự án',
                'Save decision to project memory'
              )}
            </span>
          </DecisionCheckbox>
        </div>

        {error && (
          <p
            role="alert"
            className="rounded-md border border-error/35 bg-error/10 px-2.5 py-1.5 text-xs text-error"
          >
            {error}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-2.5">
          <p className="min-w-0 flex-1 text-2xs text-low">
            {t(
              'Cấp lượt sẽ báo Thuyền trưởng đang chạy để giao Crew. Chỉ đọc không cho phép sửa hay triển khai.',
              'A grant notifies the active Captain to dispatch Crew. Read-only never authorizes edits or deployment.'
            )}
          </p>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={close}
              className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-normal transition-colors hover:bg-panel hover:text-high disabled:opacity-50"
            >
              {t('Để sau', 'Later')}
            </button>
            <button
              type="button"
              disabled={!canConfirm}
              onClick={() => void save()}
              className="rounded-md bg-brand px-3.5 py-1.5 text-xs font-semibold text-on-brand transition-colors hover:bg-brand-hover disabled:opacity-50"
            >
              {saving
                ? t('Đang lưu…', 'Saving…')
                : submission.action === 'pause'
                  ? t('Tạm dừng', 'Pause')
                  : submission.action === 'design'
                    ? t('Duyệt 1 lượt chỉ đọc', 'Approve one read-only turn')
                    : submission.action === 'resume'
                      ? localScope
                        ? t('Duyệt phạm vi local', 'Approve local scope')
                        : t('Duyệt 1 lượt thực thi', 'Approve one execution')
                      : t('Xác nhận phương án', 'Confirm option')}
            </button>
          </div>
        </div>
      </DialogFooter>
    </Dialog>
  );
}
