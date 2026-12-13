import { activityKey } from './useRemediationActivity';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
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
} from '@/features/workspace-chat/ui/contextActions';
import { cn } from '@/shared/lib/utils';

const kinds: Record<string, [string, string]> = {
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

export function ownerPaused(
  f: Pick<Finding, 'owner_paused' | 'paused' | 'decision'>
) {
  return f.owner_paused ?? (f.paused && f.decision.startsWith('pause:'));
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
            {t('Tạm dừng theo Owner', 'Paused by owner')}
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
          <span>{t('Thay đổi quyết định', 'Change decision')}</span>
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

export function activeTurnLabel(
  f: Pick<Finding, 'phase' | 'decision'>,
  vi: boolean
) {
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
  const [selected, select] = useState<Finding>();
  const current = state.items.find(
    (f) =>
      !f.phase && f.code === selected?.code && f.version === selected.version
  );
  const [historyOpen, setHistoryOpen] = useState(false);

  const hasWaiting = state.items.some(
    (f) => !f.phase && !ownerPaused(f) && f.waiting
  );
  const hasOwnerPaused = state.items.some((f) => !f.phase && ownerPaused(f));
  const hasActivePhase = state.items.some((f) =>
    Boolean(activeTurnLabel(f, vi))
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

      {state.items.length > 0 && (
        <div className="space-y-1.5">
          {state.items.map((f) => {
            const active = activeTurnLabel(f, vi);
            if (active) {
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
                    {grantLabel(f.notice_count ?? 0, state.captain_loop, vi)}
                  </span>
                  <span className="mt-1 block truncate text-2xs text-low">
                    {f.decision.startsWith('design:')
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
            const brief = localizedBrief(f, vi);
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
                            ? t('Xem và quyết định', 'Review decision')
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
              {state.history.map(([code, kind, date, fresh], i) => (
                <div
                  key={`${date}:${code}:${i}`}
                  className="min-w-0 space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate text-2xs font-medium text-normal">
                      {resolveFindingKindLabel(kind, vi)}
                    </span>
                    {fresh && (
                      <span className="shrink-0 whitespace-nowrap rounded bg-panel px-1.5 py-0.5 text-micro text-low">
                        {t('Ngữ cảnh mới', 'Fresh context')}
                      </span>
                    )}
                  </div>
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
              ))}
            </div>
          )}
        </div>
      )}

      {current && (
        <LocalizedDecision
          key={[id, current.code, current.version, vi].join(':')}
          id={id}
          simpleId={state.simple_id}
          f={current}
          close={() => select(undefined)}
        />
      )}
    </section>
  );
}

// Offline choices describe workflow only. Never infer an edit scope from raw evidence.
function localChoices(vi: boolean): DecisionBrief {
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
    title: t('Thẻ đang chờ bạn quyết định', 'This card needs your decision'),
    severity: 'unknown',
    summary: t(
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
};
type BriefResult = {
  brief: DecisionBrief | null;
  source: 'router' | 'cli' | 'captain' | 'local';
};
function LocalizedDecision(props: DecisionProps) {
  const { vi, t } = useCopy();
  const { id, f, close } = props;
  const locale = vi ? 'vi' : 'en';
  const existing = localizedBrief(f, vi);
  const [skip, setSkip] = useState(false);
  const needed = !existing && !ownerPaused(f) && f.waiting && !skip;
  const query = useQuery({
    queryKey: ['decision-brief', id, f.code, f.version, locale],
    enabled: needed,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
    networkMode: 'always',
    refetchOnMount: 'always',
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
  if (needed && query.isFetching) {
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
        className="new-design max-w-lg p-5 text-normal"
      >
        <DialogHeader className="text-left">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold text-high">
            <ArrowsClockwiseIcon
              size={16}
              className="shrink-0 text-brand motion-safe:animate-spin"
            />
            <span>
              {t('Đang tổng hợp phương án…', 'Preparing decision options…')}
            </span>
          </DialogTitle>
          <DialogDescription className="text-xs text-low">
            {t(
              'Chưa cấp lượt sửa. Bạn có thể xem ngay bằng chứng gốc.',
              'No attempt granted. You can review the original evidence now.'
            )}
          </DialogDescription>
        </DialogHeader>
        <button
          type="button"
          className="mt-2 self-start rounded-md border border-border bg-secondary px-3 py-1.5 text-xs font-medium text-normal transition-colors hover:bg-panel hover:text-high"
          onClick={() => setSkip(true)}
        >
          {t('Xem bằng chứng ngay', 'View evidence now')}
        </button>
      </Dialog>
    );
  }
  const result = needed ? query.data : undefined;
  const brief = existing ?? (result ? localizedBrief(result, vi) : null);
  return (
    <Decision
      {...props}
      brief={brief ?? (!ownerPaused(f) && f.waiting ? localChoices(vi) : null)}
      source={existing ? 'captain' : brief && result ? result.source : 'local'}
    />
  );
}

function Decision({
  id,
  simpleId,
  f,
  close,
  brief,
  source,
}: DecisionProps & BriefResult) {
  const { vi, t } = useCopy();
  const client = useQueryClient();
  const [selectedOptionId, setSelectedOptionId] = useState('');
  const [customAction, setCustomAction] = useState('');
  const [customNote, setCustomNote] = useState('');
  const [isCustomEdited, setIsCustomEdited] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(source === 'local');
  const [customOpen, setCustomOpen] = useState(false);

  const [remember, setRemember] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const fallbackOptions: [DecisionAction, string][] = [
    [
      'pause',
      t(
        'Tạm dừng đến khi có thông tin mới',
        'Pause until new information arrives'
      ),
    ],
    [
      'design',
      t(
        'Cho phép một lượt đề xuất thiết kế, chỉ đọc',
        'Allow one read-only design proposal'
      ),
    ],
    [
      'resume',
      t(
        'Cho phép một lượt theo phạm vi ghi bên dưới',
        'Allow one attempt within the scope below'
      ),
    ],
  ];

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
    !saving &&
    Boolean(submission.action) &&
    (!noteRequired || Boolean(submission.note.trim()));

  function selectBriefOption(opt: DecisionOption) {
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

  async function save() {
    if (!canConfirm) return;
    setSaving(true);
    setError('');
    try {
      const response = await fetch(
        '/api/sessions/' + encodeURIComponent(id) + '/remediation',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: f.code,
            version: f.version,
            action: submission.action,
            note: submission.note,
            remember,
          }),
        }
      );
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message);
      await client.cancelQueries({ queryKey: activityKey(id) });
      client.setQueryData(activityKey(id), result.data);
      close();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : t('Không lưu được', 'Could not save')
      );
      setSaving(false);
    } finally {
      void client.invalidateQueries({ queryKey: ['remediation-activity'] });
      void client.invalidateQueries({ queryKey: ['session-context'] });
    }
  }

  if (brief) {
    const sev = resolveSeverityMeta(brief.severity, vi);
    const kindLabel = resolveFindingKindLabel(f.kind, vi);

    return (
      <Dialog
        open
        uncloseable={saving}
        onOpenChange={(next) => {
          if (!next && !saving) close();
        }}
        aria-label={brief.title}
        className="new-design max-h-[90vh] max-w-2xl overflow-y-auto p-5 text-xs text-normal"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pr-7">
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

        <DialogHeader className="text-left">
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
          {brief.summary && (
            <DialogDescription className="text-xs leading-relaxed text-normal">
              {brief.summary}
            </DialogDescription>
          )}
        </DialogHeader>

        <fieldset disabled={saving} className="space-y-2.5">
          <legend className="text-xs font-semibold text-high">
            {t('Bạn muốn xử lý thế nào?', 'How would you like to proceed?')}
          </legend>

          <div className="space-y-2">
            {brief.options.map((opt) => {
              const selected = opt.id === selectedOptionId;
              const modeBadge = resolveActionBadge(opt.action, vi);
              const hasDetails = Boolean(
                opt.pros || opt.cons || opt.risk || opt.scope
              );

              return (
                <label
                  key={opt.id}
                  className={cn(
                    'block cursor-pointer rounded-lg border px-3 py-2.5 transition-colors',
                    selected
                      ? 'border-brand bg-brand/[0.07]'
                      : 'border-border bg-secondary hover:bg-panel/70'
                  )}
                >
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
                          {opt.label}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {opt.recommended && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-brand px-2 py-0.5 text-micro font-bold text-on-brand">
                              <StarIcon size={10} weight="fill" />
                              {t('Captain đề xuất', 'Recommended')}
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

                      {selected && (
                        <div className="mt-2.5 border-t border-brand/20 pt-2.5">
                          {hasDetails ? (
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                              {opt.pros && (
                                <div className="rounded-md border border-border/60 bg-primary/80 p-2">
                                  <div className="mb-0.5 flex items-center gap-1.5 text-2xs font-semibold text-normal">
                                    <span className="size-1.5 rounded-full bg-success" />
                                    {t('Ưu điểm', 'Pros')}
                                  </div>
                                  <p className="text-2xs leading-relaxed text-normal">
                                    {opt.pros}
                                  </p>
                                </div>
                              )}
                              {opt.cons && (
                                <div className="rounded-md border border-border/60 bg-primary/80 p-2">
                                  <div className="mb-0.5 flex items-center gap-1.5 text-2xs font-semibold text-normal">
                                    <span className="size-1.5 rounded-full bg-warning" />
                                    {t('Nhược điểm', 'Cons')}
                                  </div>
                                  <p className="text-2xs leading-relaxed text-normal">
                                    {opt.cons}
                                  </p>
                                </div>
                              )}
                              {opt.risk && (
                                <div className="rounded-md border border-border/60 bg-primary/80 p-2">
                                  <div className="mb-0.5 flex items-center gap-1.5 text-2xs font-semibold text-normal">
                                    <span className="size-1.5 rounded-full bg-error" />
                                    {t('Rủi ro', 'Risk')}
                                  </div>
                                  <p className="text-2xs leading-relaxed text-normal">
                                    {opt.risk}
                                  </p>
                                </div>
                              )}
                              {opt.scope && (
                                <div className="rounded-md border border-border/60 bg-primary/80 p-2">
                                  <div className="mb-0.5 flex items-center gap-1.5 text-2xs font-semibold text-normal">
                                    <span className="size-1.5 rounded-full bg-brand" />
                                    {t('Phạm vi thay đổi', 'Change scope')}
                                  </div>
                                  <p className="text-2xs leading-relaxed text-normal">
                                    {opt.scope}
                                  </p>
                                </div>
                              )}
                            </div>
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
                  </div>
                </label>
              );
            })}
          </div>

          <div className="space-y-1.5 pt-0.5">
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

        {error && (
          <p role="alert" className="text-xs text-error">
            {error}
          </p>
        )}

        <DialogFooter className="items-center justify-between gap-3 border-t border-border pt-3 sm:justify-between sm:space-x-0">
          <div className="space-y-1">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-normal">
              <input
                type="checkbox"
                checked={remember}
                className="sr-only"
                onChange={(e) => setRemember(e.target.checked)}
              />
              <span
                aria-hidden="true"
                className={cn(
                  'flex size-3.5 shrink-0 items-center justify-center rounded border transition-colors',
                  remember
                    ? 'border-brand bg-brand text-on-brand'
                    : 'border-low bg-primary'
                )}
              >
                {remember && <CheckIcon size={10} weight="bold" />}
              </span>
              <span>
                {t(
                  'Lưu quyết định vào bộ nhớ dự án',
                  'Save decision to project memory'
                )}
              </span>
            </label>
            <p className="text-2xs text-low">
              {t(
                'Cấp lượt sẽ báo Thuyền trưởng đang chạy để giao Crew. Chỉ đọc không cho phép sửa hay triển khai.',
                'A grant notifies the active Captain to dispatch Crew. Read-only never authorizes edits or deployment.'
              )}
            </p>
          </div>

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
                : t('Xác nhận phương án', 'Confirm option')}
            </button>
          </div>
        </DialogFooter>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      uncloseable={saving}
      onOpenChange={(next) => {
        if (!next && !saving) close();
      }}
      aria-label={t('Quyết định của Owner', 'Owner decision')}
      className="new-design max-h-[88vh] max-w-lg overflow-y-auto p-5 text-xs text-normal"
    >
      <DialogHeader className="text-left">
        <DialogTitle className="text-base font-semibold text-high">
          {t('Quyết định của Owner', 'Owner decision')}
        </DialogTitle>
        <DialogDescription className="text-xs text-low">
          {t(
            'Chọn hướng xử lý cho lượt sửa tiếp theo trên thẻ này.',
            'Choose how to proceed with the next turn on this card.'
          )}
        </DialogDescription>
      </DialogHeader>

      <div className="rounded-lg border border-brand/35 bg-brand/[0.06] px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-brand">
            {resolveFindingKindLabel(f.kind, vi)}
          </span>
          <span className="shrink-0 whitespace-nowrap font-ibm-plex-mono text-2xs tabular-nums text-normal">
            {f.attempts} {t('lượt', 'runs')} ·{' '}
            {t('Tự động tối đa', 'Auto limit')} {f.limit}
          </span>
        </div>
        <div className="mt-1 break-all font-ibm-plex-mono text-2xs text-low">
          {simpleId ? `${simpleId} · ` : ''}
          {f.code}
          {f.baseline ? ` · ${f.baseline.slice(0, 10)}` : ''}
        </div>
      </div>

      <div className="space-y-1.5">
        <h3 className="text-2xs font-semibold text-normal">
          {t('Bằng chứng', 'Evidence')}
        </h3>
        <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-primary p-3 font-ibm-plex-mono text-2xs leading-relaxed text-normal">
          {f.evidence}
        </pre>
      </div>

      {f.decision &&
        (() => {
          const prev = parseSavedDecision(f.decision, vi);
          return (
            <p className="break-words text-2xs text-low">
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

      <fieldset disabled={saving} className="space-y-2">
        <legend className="mb-1.5 text-2xs font-semibold text-normal">
          {t('Chọn hướng xử lý', 'Choose next step')}
        </legend>

        <div className="space-y-1.5">
          {fallbackOptions.map(([key, label]) => {
            const selected = customAction === key;
            return (
              <label
                key={key}
                className={cn(
                  'flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors',
                  selected
                    ? 'border-brand bg-brand/[0.08] text-high'
                    : 'border-border bg-secondary hover:bg-panel/70'
                )}
              >
                <input
                  type="radio"
                  className="sr-only"
                  name="decision"
                  value={key}
                  checked={selected}
                  onChange={() => setCustomAction(key)}
                />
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
                <span className="leading-snug">{label}</span>
              </label>
            );
          })}
        </div>

        <div className="space-y-1 pt-1">
          <textarea
            value={customNote}
            maxLength={1800}
            onChange={(e) => setCustomNote(e.target.value)}
            className="w-full rounded-lg border border-border bg-primary p-2.5 text-xs text-high placeholder:text-low focus:outline-none focus:ring-1 focus:ring-brand"
            rows={3}
            placeholder={
              noteRequired
                ? t(
                    'Bắt buộc nhập phạm vi và điều kiện áp dụng…',
                    'Required: decision, scope and conditions…'
                  )
                : t(
                    'Quyết định, phạm vi và điều kiện áp dụng…',
                    'Decision, scope and conditions…'
                  )
            }
          />
          {noteRequired && !customNote.trim() && (
            <p className="text-2xs text-brand">
              {t(
                'Cần nhập ghi chú phạm vi trước khi xác nhận.',
                'Scope note is required before confirming.'
              )}
            </p>
          )}
        </div>

        <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-xs text-normal">
          <input
            type="checkbox"
            checked={remember}
            className="sr-only"
            onChange={(e) => setRemember(e.target.checked)}
          />
          <span
            aria-hidden="true"
            className={cn(
              'flex size-3.5 shrink-0 items-center justify-center rounded border transition-colors',
              remember
                ? 'border-brand bg-brand text-on-brand'
                : 'border-low bg-primary'
            )}
          >
            {remember && <CheckIcon size={10} weight="bold" />}
          </span>
          <span>
            {t('Lưu ghi chú vào bộ nhớ dự án', 'Save note to project memory')}
          </span>
        </label>
      </fieldset>

      {error && (
        <p role="alert" className="text-xs text-error">
          {error}
        </p>
      )}

      <DialogFooter className="items-center justify-between gap-3 border-t border-border pt-3 sm:justify-between sm:space-x-0">
        <p className="text-2xs text-low">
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
              : t('Xác nhận quyết định', 'Confirm decision')}
          </button>
        </div>
      </DialogFooter>
    </Dialog>
  );
}
