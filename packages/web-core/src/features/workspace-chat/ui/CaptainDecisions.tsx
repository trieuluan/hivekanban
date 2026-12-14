import {
  forwardRef,
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  ArrowRightIcon,
  ArrowsClockwiseIcon,
  CaretRightIcon,
  CheckCircleIcon,
  ClipboardTextIcon,
  CommandIcon,
  PauseCircleIcon,
  WarningCircleIcon,
  XIcon,
} from '@phosphor-icons/react';
import { CaptainInboxContext } from '@/shared/providers/CaptainInboxContext';
import { cn } from '@/shared/lib/utils';
import type { Finding, DecisionOption } from './contextActions';
import {
  BriefOptionPreview,
  Decision,
  activeTurnLabel,
  canRenewOffline,
  briefQuery,
  decisionView,
  grantLabel,
  localStatus,
  needsBrief,
  ownerPaused,
  resolveFindingKindLabel,
  resolveSeverityMeta,
} from './RemediationActivity';
import { inboxKey, useDecisionEvents } from './useRemediationActivity';
import { inspectionLabel } from './RuntimeInspection';
import { decisionIntent } from './decisionIntent';

export type RequestRow = {
  id: string;
  issue: string;
  simple_id: string;
  finding: Finding;
  captain_loop: boolean;
};

type OpenRow = {
  row: RequestRow;
  view: ReturnType<typeof decisionView>;
  choice?: DecisionOption;
  text?: string;
};

export type DecisionCommands = {
  review: (text: string) => false | 'open' | 'ambiguous';
};

const key = (row: Pick<RequestRow, 'issue' | 'finding'>) =>
  [row.issue, row.finding.code].join(':');

const needsInspectionApproval = (f: Finding) =>
  Boolean(f.can_inspect && f.inspection_plan);

// Visibility is conservative. Only the original action checks may enable a decision.
const needsAttention = (f: Finding) =>
  f.waiting || !!f.inspection_plan || f.coordination === 'awaiting_owner';

export function visibleInCaptainChat({ finding: f }: RequestRow): boolean {
  // local_stopped and repeated evidence can also set pause indicators.
  const explicitPause =
    f.owner_paused ?? (f.paused && f.decision.startsWith('pause:'));
  return (
    !explicitPause ||
    needsAttention(f) ||
    !!(f.coordination && f.coordination !== 'owner_paused') ||
    !!(
      f.grant_once ||
      f.phase ||
      f.captain_pending ||
      f.retry_at ||
      f.can_renew_offline ||
      f.inspection?.state === 'running'
    )
  );
}

/** Stable sorted version keys for all waiting requests in the inbox. */
export function inboxWaitingKeys(
  rows: Pick<RequestRow, 'issue' | 'finding'>[]
): string[] {
  return rows
    .filter((r) => needsAttention(r.finding))
    .map((r) => `${r.issue}:${r.finding.code}:${r.finding.version}`)
    .sort();
}

/** Auto-expand only when a previously unseen waiting decision version arrives. */
export function shouldAutoExpandInbox(
  prevKeys: string[],
  nextKeys: string[]
): boolean {
  return nextKeys.some((k) => !prevKeys.includes(k));
}

/** Concise status summary for non-waiting inbox rows (running, granted, paused). */
export function summarizePassiveInbox(
  rows: Pick<RequestRow, 'finding'>[],
  hasWaiting: boolean,
  vi: boolean
): { activeCount: number; pausedCount: number; label: string | null } {
  const passive = rows.filter((r) => !needsAttention(r.finding));
  if (!passive.length) {
    return { activeCount: 0, pausedCount: 0, label: null };
  }
  const scheduled = passive.filter(
    ({ finding: f }) => f.retry_at && !ownerPaused(f)
  ).length;
  const pausedCount = passive.filter((r) => ownerPaused(r.finding)).length;
  const activeCount = passive.length - pausedCount - scheduled;
  const parts: string[] = [];
  const running = passive.filter(
    ({ finding: f }) =>
      f.coordination === 'dispatched' && !ownerPaused(f) && !f.retry_at
  ).length;
  if (running)
    parts.push(vi ? `${running} đã giao Crew` : `${running} with Crew`);
  const other = activeCount - running;
  if (other > 0) {
    parts.push(vi ? `${other} đang xử lý` : `${other} active`);
  }
  if (scheduled > 0)
    parts.push(vi ? `${scheduled} đã hẹn kiểm tra` : `${scheduled} scheduled`);
  if (pausedCount > 0) {
    parts.push(vi ? `${pausedCount} tạm dừng` : `${pausedCount} paused`);
  }
  const joined = parts.join(' · ');
  return {
    activeCount,
    pausedCount,
    label: hasWaiting ? `+${joined}` : joined,
  };
}

/** Example chat shortcut matching decisionIntent() for a waiting brief. */
export function shortcutExampleForWaiting(
  simpleId: string,
  singleWaiting: boolean,
  recommendedIndex: number,
  vi: boolean
): string {
  const n = recommendedIndex >= 0 ? recommendedIndex + 1 : 1;
  if (vi) {
    return singleWaiting ? `duyệt PA ${n}` : `duyệt PA ${n} ${simpleId}`;
  }
  return singleWaiting
    ? `approve option ${n}`
    : `approve option ${n} ${simpleId}`;
}

export const CaptainDecisions = forwardRef<
  DecisionCommands,
  { id: string; management?: boolean; onDraftScope?: (text: string) => void }
>(function CaptainDecisions({ id, management = false, onDraftScope }, ref) {
  const { i18n } = useTranslation();
  const vi = (i18n.resolvedLanguage ?? i18n.language).startsWith('vi');
  const t = (v: string, en: string) => (vi ? v : en);
  const managementAvailable = useContext(CaptainInboxContext) !== null;
  const [expanded, setExpanded] = useState(management);
  const [selected, select] = useState<OpenRow>();
  const [hint, setHint] = useState('');
  useDecisionEvents(management ? '' : id, true);

  const query = useQuery({
    queryKey: inboxKey(id),
    retry: false,
    networkMode: 'always',
    refetchInterval: 15000,
    queryFn: async ({ signal }): Promise<RequestRow[]> => {
      const r = await fetch(
        '/api/sessions/' + encodeURIComponent(id) + '/remediation/inbox',
        { signal, cache: 'no-store' }
      );
      const result = await r.json();
      if (!r.ok || !result.success)
        throw new Error('Decision inbox unavailable');
      return result.data;
    },
  });

  const allRows = query.data ?? [];
  const rows =
    management || !managementAvailable
      ? allRows
      : allRows.filter(visibleInCaptainChat);
  const waiting = rows.filter(
    (r) => r.finding.waiting && !needsInspectionApproval(r.finding)
  );
  const attentionRows = rows.filter(
    ({ finding: f }) =>
      needsAttention(f) && (!f.waiting || needsInspectionApproval(f))
  );
  const totalWaiting = waiting.length + attentionRows.length;
  const passive = [
    ...attentionRows,
    ...rows.filter((r) => !needsAttention(r.finding)),
  ];
  const pending = waiting.filter((r) => needsBrief(r.finding, vi));
  const queries = useQueries({
    queries: pending.map((r) => briefQuery(r.id, r.finding, vi)),
  });
  const results = new Map(pending.map((r, i) => [key(r), queries[i]]));
  const view = (row: RequestRow) =>
    decisionView(row.finding, vi, results.get(key(row)));

  const waitingKeysSignature = inboxWaitingKeys(rows).join('|');
  const seenWaitingRef = useRef<string[]>([]);

  useEffect(() => {
    const nextKeys = waitingKeysSignature
      ? waitingKeysSignature.split('|')
      : [];
    if (shouldAutoExpandInbox(seenWaitingRef.current, nextKeys)) {
      setExpanded(true);
    } else if (
      seenWaitingRef.current.length > 0 &&
      nextKeys.length === 0 &&
      !management &&
      !hint
    ) {
      setExpanded(false);
    }
    seenWaitingRef.current = nextKeys;
  }, [waitingKeysSignature, hint, management]);

  const current =
    selected &&
    allRows.find(
      (r) =>
        key(r) === key(selected.row) &&
        r.id === selected.row.id &&
        r.finding.version === selected.row.finding.version &&
        (!r.finding.phase || canRenewOffline(r.finding, r.id))
    );
  const latestRow =
    selected &&
    allRows.find(
      (r) =>
        key(r) === key(selected.row) &&
        r.id === selected.row.id &&
        (!r.finding.phase || canRenewOffline(r.finding, r.id)) &&
        r.finding.version !== selected.row.finding.version
    );

  useImperativeHandle(ref, () => ({
    review(text): false | 'open' | 'ambiguous' {
      const intent = decisionIntent(text);
      if (!intent) return false;
      if (
        attentionRows.some(
          (r) => !intent.card || intent.card === r.simple_id.toUpperCase()
        )
      ) {
        setExpanded(true);
        setHint(
          t('Xem chi tiết yêu cầu trên thẻ.', 'Review the request on the card.')
        );
        return 'ambiguous';
      }
      if (!waiting.length) return false;
      const matches = waiting.filter(
        (r) => !intent.card || intent.card === r.simple_id.toUpperCase()
      );
      if (matches.length !== 1) {
        setExpanded(true);
        setHint(
          matches.length > 1
            ? t(
                `Có ${matches.length} thẻ đang chờ — gõ kèm mã thẻ (vd: "duyệt PA 1 ${matches[0].simple_id}") hoặc chọn thẻ bên dưới.`,
                `${matches.length} cards waiting — include the card ID (e.g. "approve option 1 ${matches[0].simple_id}") or select below.`
              )
            : t(
                'Không tìm thấy thẻ đang chờ khớp mã đã gõ. Chọn thẻ bên dưới.',
                'No waiting request matched that card ID. Select one below.'
              )
        );
        return 'ambiguous';
      }
      const row = matches[0],
        presentation = view(row);
      const options = presentation.brief.options;
      const possible = options.filter((o) =>
        intent.mode === 'pause' ? o.action === 'pause' : o.action !== 'pause'
      );
      const choice =
        intent.index !== undefined
          ? options[intent.index]
          : possible.length === 1
            ? possible[0]
            : undefined;
      if (
        presentation.preparing ||
        !choice ||
        (intent.mode === 'run' && presentation.source === 'local')
      ) {
        setExpanded(true);
        setHint(
          t(
            'Chưa chốt được phương án từ lệnh này. Hãy chọn phương án chi tiết bên dưới.',
            'Could not resolve a single option from this message. Review the options below.'
          )
        );
        return 'ambiguous';
      }
      setHint('');
      select({ row, view: presentation, choice, text: text.trim() });
      return 'open';
    },
  }));

  if (!rows.length && !selected && !query.isError) return null;

  const hasWaiting = totalWaiting > 0;
  const passiveSummary = summarizePassiveInbox(rows, hasWaiting, vi);
  const isExpanded = expanded || query.isError;
  const compact = !management && !hasWaiting && !isExpanded;

  return (
    <>
      <section
        hidden={!rows.length && !query.isError}
        className={cn(
          'overflow-hidden rounded-xl border text-xs text-normal transition-colors',
          compact && 'w-fit max-w-full self-start rounded-full',
          hasWaiting
            ? 'border-brand/35 bg-panel'
            : 'border-border/90 bg-panel/75'
        )}
      >
        <button
          type="button"
          aria-expanded={isExpanded}
          onClick={() => setExpanded((v) => !v)}
          className={cn(
            'flex w-full items-center gap-2 px-3 text-left font-semibold transition-colors hover:bg-secondary/75',
            compact ? 'px-2 py-1' : 'py-2'
          )}
        >
          <ClipboardTextIcon
            className={cn('shrink-0', hasWaiting ? 'text-brand' : 'text-low')}
            size={15}
          />
          <span className={compact ? 'sr-only' : 'truncate text-high'}>
            {t('Yêu cầu thực thi', 'Execution requests')}
          </span>

          {hasWaiting ? (
            <>
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-brand/35 bg-brand/10 px-2 py-0.5 text-2xs font-semibold tabular-nums text-brand">
                <span className="size-1.5 rounded-full bg-brand" />
                {t(`${totalWaiting} chờ duyệt`, `${totalWaiting} pending`)}
              </span>
              {passiveSummary.label && (
                <span className="hidden shrink-0 rounded-full border border-border bg-secondary px-2 py-0.5 text-2xs font-medium tabular-nums text-low @[340px]:inline-flex">
                  {passiveSummary.label}
                </span>
              )}
            </>
          ) : (
            passiveSummary.label && (
              <span className="inline-flex min-w-0 items-center gap-1.5 text-2xs font-medium tabular-nums text-low">
                <span
                  className={cn(
                    'size-1.5 rounded-full',
                    passiveSummary.activeCount > 0 ? 'bg-success' : 'bg-warning'
                  )}
                />
                {passiveSummary.label}
              </span>
            )
          )}

          <CaretRightIcon
            size={13}
            className={cn(
              'ml-auto shrink-0 text-low transition-transform duration-150',
              isExpanded && 'rotate-90'
            )}
          />
        </button>

        {isExpanded && (
          <div className="max-h-[30vh] overflow-y-auto">
            {query.isError && (
              <div className="flex items-center justify-between gap-2 border-t border-border bg-warning/10 px-3 py-2 text-2xs text-warning">
                <span className="flex min-w-0 items-center gap-1.5">
                  <WarningCircleIcon size={14} className="shrink-0" />
                  <span className="truncate">
                    {t(
                      'Mất kết nối hộp thư yêu cầu.',
                      'Unable to reach decision inbox.'
                    )}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => void query.refetch()}
                  className="shrink-0 rounded border border-warning/40 bg-warning/15 px-2 py-0.5 font-semibold text-warning transition-colors hover:bg-warning/25"
                >
                  {t('Thử lại', 'Retry')}
                </button>
              </div>
            )}

            {hint && (
              <div
                role="status"
                className="flex items-start justify-between gap-2 border-t border-border bg-warning/10 px-3 py-2 text-2xs text-warning"
              >
                <span className="flex min-w-0 items-start gap-1.5 leading-relaxed">
                  <WarningCircleIcon size={14} className="mt-0.5 shrink-0" />
                  <span>{hint}</span>
                </span>
                <button
                  type="button"
                  aria-label={t('Đóng gợi ý', 'Dismiss hint')}
                  onClick={() => setHint('')}
                  className="shrink-0 rounded p-0.5 text-warning/80 transition-colors hover:bg-warning/15 hover:text-warning"
                >
                  <XIcon size={12} />
                </button>
              </div>
            )}

            {waiting.map((row) => {
              const f = row.finding;
              const v = view(row);
              const kindLabel = resolveFindingKindLabel(f.kind, vi);
              const sev =
                v.source !== 'local'
                  ? resolveSeverityMeta(v.brief.severity, vi)
                  : null;
              const recIndex = v.brief.options.findIndex((o) => o.recommended);
              const shortcut = shortcutExampleForWaiting(
                row.simple_id,
                totalWaiting === 1,
                recIndex,
                vi
              );

              return (
                <button
                  type="button"
                  key={key(row)}
                  onClick={() => {
                    setHint('');
                    select({ row, view: v });
                  }}
                  className="group block w-full border-t border-border bg-brand/[0.05] px-3 py-2.5 text-left transition-colors hover:bg-brand/[0.09] focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-brand"
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5 text-2xs">
                      <span
                        className={cn(
                          'size-1.5 shrink-0 rounded-full',
                          sev ? sev.dotClass : 'bg-brand'
                        )}
                      />
                      <strong className="shrink-0 font-ibm-plex-mono font-semibold text-brand">
                        {row.simple_id}
                      </strong>
                      {sev && (
                        <span
                          className={cn(
                            'shrink-0 font-semibold',
                            sev.inlineTextClass
                          )}
                        >
                          · {sev.label}
                        </span>
                      )}
                      <span className="min-w-0 truncate text-low">
                        · {kindLabel}
                      </span>
                    </span>

                    <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-brand/40 bg-brand/15 px-2 py-0.5 text-2xs font-semibold text-brand transition-colors group-hover:bg-brand/20">
                      <span>
                        {v.preparing
                          ? t('Đang chuẩn bị…', 'Preparing…')
                          : t('Xem & duyệt', 'Review')}
                      </span>
                      <ArrowRightIcon
                        size={11}
                        className="shrink-0 transition-transform group-hover:translate-x-0.5"
                      />
                    </span>
                  </span>

                  <span className="mt-1 block line-clamp-2 text-xs font-semibold leading-snug text-high">
                    {v.source === 'local'
                      ? `${kindLabel} · ${f.code}`
                      : v.brief.title}
                  </span>

                  {v.preparing ? (
                    <span className="mt-1.5 inline-flex items-center gap-1.5 text-2xs text-low">
                      <ArrowsClockwiseIcon
                        size={12}
                        className="shrink-0 motion-safe:animate-spin text-brand"
                      />
                      <span>
                        {t(
                          'Đang chuẩn bị phương án đề xuất…',
                          'Preparing proposed options…'
                        )}
                      </span>
                    </span>
                  ) : (
                    <BriefOptionPreview
                      options={v.brief.options}
                      vi={vi}
                      className="mt-1.5"
                    />
                  )}

                  {!management && !v.preparing && v.source !== 'local' && (
                    <span className="mt-1.5 flex items-center gap-1.5 text-micro text-low">
                      <CommandIcon size={11} className="shrink-0" />
                      <span className="truncate">
                        {vi ? 'Gõ ' : 'Type '}
                        <code className="rounded border border-border bg-secondary px-1 py-0 font-ibm-plex-mono text-high">
                          {shortcut}
                        </code>
                        {vi
                          ? ' vào ô chat hoặc bấm để xem chi tiết'
                          : ' in chat or click for details'}
                      </span>
                    </span>
                  )}
                </button>
              );
            })}

            {passive.map((row) => {
              const f = row.finding;
              const v = view(row);
              const paused = ownerPaused(f);
              const active = activeTurnLabel(f, vi);
              const status =
                active ??
                (paused
                  ? t('Tạm dừng', 'Paused')
                  : f.grant_once
                    ? grantLabel(f.notice_count ?? 0, row.captain_loop, vi)
                    : null);
              const titleText =
                v.source === 'local'
                  ? resolveFindingKindLabel(f.kind, vi)
                  : v.brief.title;
              const fallbackLine =
                f.can_propose_scope && f.local_stopped
                  ? t('Chỉ lập kế hoạch', 'Planning only') +
                    ' · ' +
                    localStatus(f, vi)
                  : f.local_stopped || f.retry_at
                    ? localStatus(f, vi)
                    : f.local_remaining != null
                      ? [localStatus(f, vi), status].filter(Boolean).join(' · ')
                      : status
                        ? `${status} · ${titleText}`
                        : titleText;

              const summaryLine = inspectionLabel(f, vi) ?? fallbackLine;
              if (f.phase && !canRenewOffline(f, row.id)) {
                return (
                  <div
                    key={key(row)}
                    className="flex w-full items-center gap-2 border-t border-border bg-primary/45 px-3 py-1.5 text-left"
                  >
                    <ArrowsClockwiseIcon
                      size={13}
                      className={cn(
                        'shrink-0',
                        f.phase === 'running'
                          ? 'motion-safe:animate-spin text-success'
                          : 'text-low'
                      )}
                    />
                    <strong className="shrink-0 font-ibm-plex-mono text-2xs text-normal">
                      {row.simple_id}
                    </strong>
                    <span
                      className={cn(
                        'min-w-0 flex-1 text-2xs text-low',
                        f.resolution ? 'break-words' : 'truncate'
                      )}
                      title={summaryLine}
                    >
                      {summaryLine}
                    </span>
                    <span className="shrink-0 rounded-full border border-border bg-secondary px-2 py-0.5 text-micro font-medium text-normal">
                      {paused
                        ? t('Tạm dừng', 'Paused')
                        : f.strategy === 'investigating'
                          ? t('Chỉ đọc', 'Read-only')
                          : f.retry_at
                            ? t('Đã hẹn kiểm tra', 'Scheduled')
                            : f.phase === 'reviewing'
                              ? t('Đang chấm', 'Reviewing')
                              : t('Đang chạy', 'Running')}
                    </span>
                  </div>
                );
              }

              return (
                <button
                  type="button"
                  key={key(row)}
                  onClick={() => {
                    setHint('');
                    select({ row, view: v });
                  }}
                  className="flex w-full items-center gap-2 border-t border-border bg-primary/45 px-3 py-1.5 text-left transition-colors hover:bg-secondary/80 focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-brand"
                >
                  {paused ? (
                    <PauseCircleIcon
                      size={13}
                      weight="fill"
                      className="shrink-0 text-warning"
                    />
                  ) : f.grant_once ? (
                    <CheckCircleIcon
                      size={13}
                      weight="fill"
                      className="shrink-0 text-brand"
                    />
                  ) : (
                    <ArrowsClockwiseIcon
                      size={13}
                      className="shrink-0 text-low"
                    />
                  )}
                  <strong className="shrink-0 font-ibm-plex-mono text-2xs text-normal">
                    {row.simple_id}
                  </strong>
                  <span
                    className={cn(
                      'min-w-0 flex-1 text-2xs text-low',
                      f.local_stopped ? 'break-words' : 'truncate'
                    )}
                    title={summaryLine}
                  >
                    {summaryLine}
                  </span>
                  <span className="shrink-0 rounded-md border border-border bg-secondary px-2 py-0.5 text-2xs font-medium text-normal">
                    {f.can_inspect
                      ? f.inspection_plan
                        ? t('Duyệt kiểm tra', 'Review inspection')
                        : t('Xem trạng thái', 'View status')
                      : f.can_propose_scope && f.local_stopped
                        ? t('Xem cách đề xuất', 'Proposal help')
                        : canRenewOffline(f, row.id)
                          ? t('Gia hạn offline', 'Renew offline')
                          : f.captain_pending
                            ? t('Can thiệp', 'Intervene')
                            : t('Thay đổi', 'Change')}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {selected && (
        <Decision
          key={
            key(selected.row) + ':' + selected.row.finding.version + ':' + vi
          }
          {...(current ? view(current) : selected.view)}
          id={selected.row.id}
          captain={id}
          onDraftScope={onDraftScope}
          simpleId={selected.row.simple_id}
          f={selected.row.finding}
          stale={
            !current ||
            query.isError ||
            (!canRenewOffline(selected.row.finding, selected.row.id) &&
              selected.view.brief.locale !== (vi ? 'vi' : 'en'))
          }
          onReloadLatest={
            latestRow
              ? () => {
                  setHint('');
                  select({ row: latestRow, view: view(latestRow) });
                }
              : undefined
          }
          chatChoice={selected.choice}
          chatText={selected.text}
          close={() => select(undefined)}
        />
      )}
    </>
  );
});
