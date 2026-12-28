import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';
import { ActivityRings } from './ActivityRings';
import { Tooltip } from './Tooltip';

export interface ContextUsageInfo {
  total_tokens: number;
  model_context_window: number;
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_tokens?: number | null;
  cache_creation_tokens?: number | null;
  model?: string | null;
}

export interface ContextCategoryMetric {
  key: string;
  tokens: number;
  count?: number | null;
}

export interface ContextBreakdown {
  auxiliary?: {
    requested_model: string;
    model: string | null;
    requests: number;
    missing_usage?: number;
    input_tokens: number;
    output_tokens: number;
  } | null;
  source: string;
  categories: ContextCategoryMetric[];
  payload_tokens: number;
  model?: string | null;
  upstream?: string | null;
  requested_model?: string | null;
  fallback_reason?: string | null;
  fallback_combo?: string | null;
  previous_model?: string | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_tokens?: number | null;
  cache_creation_tokens?: number | null;
  model_context_window?: number | null;
}

const CATEGORY_META: Record<string, { label: string; color: string }> = {
  messages: { label: 'Messages', color: 'bg-brand' },
  mcp_tools: { label: 'MCP tools', color: 'bg-orange-500' },
  system_tools: { label: 'System tools', color: 'bg-emerald-500' },
  system_prompt: { label: 'System prompt', color: 'bg-amber-500' },
  skills: { label: 'Skills', color: 'bg-sky-500' },
  memory_files: { label: 'Memory files', color: 'bg-violet-500' },
  mcp_instructions: { label: 'MCP instructions', color: 'bg-cyan-500' },
  custom_agents: { label: 'Custom agents', color: 'bg-pink-500' },
  deferred_tools: { label: 'MCP tools (deferred)', color: 'bg-low/50' },
};

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

const formatTokens = (n: number) => {
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${Number(m.toFixed(2))}M`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    return k >= 100
      ? `${Math.round(k)}K`
      : `${k.toFixed(1).replace(/\.0$/, '')}K`;
  }
  return n.toString();
};

export interface ContextUsageGaugeProps {
  isRunning?: boolean;
  tokenUsageInfo?: ContextUsageInfo | null;
  sessionId?: string | null;
  fallbackModel?: string | null;
  className?: string;
  onCompact?: (mode: 'compact' | 'handoff' | 'history') => void;
}

export function ContextUsageGauge({
  isRunning = false,
  tokenUsageInfo,
  sessionId,
  fallbackModel,
  className,
  onCompact,
}: ContextUsageGaugeProps) {
  const { t } = useTranslation('common');
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<{
    sessionId: string;
    data: ContextBreakdown | null;
  } | null>(null);
  const breakdown = saved && saved.sessionId === sessionId ? saved.data : null;
  const routed = breakdown?.upstream === '9router';
  // Older saved sessions stored the Auto expression in the model field.
  const legacyRoute =
    routed && !breakdown.requested_model && breakdown.model?.startsWith('auto/')
      ? breakdown.model
      : null;
  const requested = breakdown?.requested_model ?? legacyRoute ?? '';
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(
    null
  );

  useEffect(() => {
    if (!sessionId) {
      setSaved(null);
      return;
    }
    let cancelled = false;
    let fetching = false;
    const fetchBreakdown = async () => {
      if (fetching) return;
      fetching = true;
      try {
        const res = await fetch(
          `/api/sessions/${encodeURIComponent(sessionId)}/context-breakdown`
        );
        if (!res.ok) return;
        const json = (await res.json()) as {
          success?: boolean;
          data?: ContextBreakdown | null;
        };
        if (!cancelled && json?.success) {
          setSaved({ sessionId, data: json.data ?? null });
        }
      } catch {
        // Ignore transient network errors while backend restarts
      } finally {
        fetching = false;
      }
    };

    void fetchBreakdown();
    if (!open) {
      return () => {
        cancelled = true;
      };
    }
    const timer = window.setInterval(() => {
      void fetchBreakdown();
    }, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sessionId, open, tokenUsageInfo?.total_tokens]);

  const {
    percentage,
    formattedUsed,
    formattedTotal,
    formattedFree,
    status,
    cacheHitPct,
    sessionIn,
    sessionOut,
    cacheRead,
    cacheCreation,
    rawInput,
    calibratedCategories,
    contextWindow,
  } = useMemo(() => {
    const windowSize = routed
      ? legacyRoute
        ? 0
        : (breakdown.model_context_window ?? 0)
      : tokenUsageInfo?.model_context_window ||
        breakdown?.model_context_window ||
        0;

    // Use one source for the whole ratio. Mixing a live numerator with
    // persisted input (or vice versa) combines different turns.
    const counters = routed
      ? breakdown
      : tokenUsageInfo?.input_tokens != null ||
          tokenUsageInfo?.cache_read_tokens != null ||
          tokenUsageInfo?.output_tokens != null
        ? tokenUsageInfo
        : breakdown;
    const rIn = counters?.input_tokens ?? 0;
    const cRead = counters?.cache_read_tokens ?? 0;
    const cCreate = counters?.cache_creation_tokens ?? 0;
    const sOut = counters?.output_tokens ?? 0;

    const usedTokens = routed
      ? (breakdown.payload_tokens ?? 0)
      : tokenUsageInfo && tokenUsageInfo.total_tokens > 0
        ? tokenUsageInfo.total_tokens
        : breakdown && breakdown.payload_tokens > 0
          ? breakdown.payload_tokens
          : rIn + cRead + cCreate;

    if (windowSize === 0 && usedTokens === 0) {
      return {
        percentage: 0,
        formattedUsed: '0',
        formattedTotal: '—',
        formattedFree: '—',
        status: 'empty' as const,
        cacheHitPct: null as number | null,
        sessionIn: 0,
        sessionOut: 0,
        cacheRead: 0,
        cacheCreation: 0,
        rawInput: 0,
        calibratedCategories: [] as Array<
          ContextCategoryMetric & { label: string; color: string; pct: number }
        >,
        contextWindow: 0,
      };
    }

    const effectiveWindow = windowSize;
    const pct = effectiveWindow
      ? Math.min(100, (usedTokens / effectiveWindow) * 100)
      : 0;

    let statusValue: 'low' | 'medium' | 'high' | 'critical' | 'empty';
    if (!effectiveWindow) statusValue = 'empty';
    else if (pct < 50) statusValue = 'low';
    else if (pct < 75) statusValue = 'medium';
    else if (pct < 90) statusValue = 'high';
    else statusValue = 'critical';

    const totalIn = rIn + cRead + cCreate;
    const hitPct =
      totalIn > 0 &&
      counters?.cache_read_tokens != null &&
      counters.input_tokens != null
        ? Math.round((cRead / totalIn) * 100)
        : null;
    const freeTokens = Math.max(0, effectiveWindow - usedTokens);

    const rawCats = breakdown?.categories ?? [];
    const payloadSum = rawCats.reduce((acc, c) => acc + c.tokens, 0);
    const scale =
      payloadSum > 0 && usedTokens > 0 ? usedTokens / payloadSum : 1;

    const calibrated = rawCats.map((cat) => {
      const meta = CATEGORY_META[cat.key] ?? {
        label: cat.key,
        color: 'bg-normal',
      };
      const scaledTokens = cat.tokens > 0 ? Math.round(cat.tokens * scale) : 0;
      const catPct =
        effectiveWindow > 0 ? (scaledTokens / effectiveWindow) * 100 : 0;
      return {
        ...cat,
        tokens: scaledTokens,
        label: meta.label,
        color: meta.color,
        pct: catPct,
      };
    });

    return {
      percentage: pct,
      formattedUsed: formatTokens(usedTokens),
      formattedTotal: effectiveWindow ? formatTokens(effectiveWindow) : '—',
      formattedFree: effectiveWindow ? formatTokens(freeTokens) : '—',
      status: statusValue,
      cacheHitPct: hitPct,
      sessionIn: totalIn,
      sessionOut: sOut,
      cacheRead: cRead,
      cacheCreation: cCreate,
      rawInput: rIn,
      calibratedCategories: calibrated,
      contextWindow: effectiveWindow,
    };
  }, [tokenUsageInfo, breakdown, routed, legacyRoute]);

  useEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = 340;
      const left = Math.max(
        12,
        Math.min(window.innerWidth - width - 12, rect.right - width)
      );
      const top = Math.max(12, rect.top - 8);
      setCoords({ left, top });
    };
    updatePosition();
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        !triggerRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', updatePosition);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', updatePosition);
    };
  }, [open]);

  const progress = clamp(percentage / 100, 0, 1);

  const tooltip =
    status === 'empty'
      ? t('contextUsage.emptyTooltip')
      : t('contextUsage.tooltip', {
          percentage: Math.round(percentage),
          used: formattedUsed,
          total: formattedTotal,
        });

  const progressColor =
    status === 'empty'
      ? 'text-low/40'
      : status === 'critical'
        ? 'text-error'
        : status === 'high'
          ? 'text-brand-secondary'
          : status === 'medium'
            ? 'text-normal'
            : 'text-low';

  const radius = 8;
  const strokeWidth = 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - progress);

  const [route, backup] = requested.startsWith('auto/')
    ? requested.split('~', 2)
    : [requested];
  const resolved = legacyRoute ? null : breakdown?.model;
  const slash = resolved?.indexOf('/') ?? -1;
  const provider = routed && slash > 0 ? resolved?.slice(0, slash) : null;
  const model = provider ? resolved?.slice(slash + 1) : resolved;
  const roundedPct = Math.round(percentage);
  const usedRatio = clamp(percentage, 0, 100);
  const hasCategories = calibratedCategories.length > 0;

  return (
    <>
      <Tooltip content={tooltip} side="bottom">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          className={cn(
            'inline-flex items-center gap-1 rounded border border-border/60 bg-secondary/60 px-1.5 py-0.5',
            'hover:bg-panel transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
            open && 'border-brand/50 bg-panel',
            className
          )}
          aria-expanded={open}
          aria-label={
            status === 'empty'
              ? t('contextUsage.label')
              : t('contextUsage.ariaLabel', {
                  percentage: roundedPct,
                })
          }
        >
          <svg
            viewBox="0 0 20 20"
            className="size-3.5 -rotate-90 shrink-0"
            aria-hidden="true"
          >
            <circle
              cx="10"
              cy="10"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth={strokeWidth}
              className="text-border/60"
            />
            <circle
              cx="10"
              cy="10"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={`${circumference} ${circumference}`}
              strokeDashoffset={dashOffset}
              className={cn(
                progressColor,
                'transition-all duration-500 ease-out'
              )}
            />
          </svg>
          <span className="text-[11px] font-medium tabular-nums text-low">
            {status === 'empty' ? '—' : roundedPct + '%'}
          </span>
        </button>
      </Tooltip>

      {open &&
        coords &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="Token & Context"
            style={{
              position: 'fixed',
              left: coords.left,
              top: coords.top,
              transform: 'translateY(-100%)',
              width: 'min(340px, 94vw)',
              maxHeight: Math.max(120, coords.top - 12),
            }}
            className="z-[10000] max-h-[80vh] overflow-y-auto space-y-3 rounded-xl border border-border bg-panel p-3.5 text-xs shadow-xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-semibold text-high">
                    Token &amp; Cache
                  </span>
                  {breakdown?.upstream && (
                    <span className="rounded bg-brand/15 px-1.5 py-0.5 text-[10px] font-medium text-brand">
                      via {routed ? 'HiveRouter' : breakdown.upstream}
                    </span>
                  )}
                </div>
                {routed ? (
                  <div className="mt-1 space-y-0.5 break-all text-2xs text-low">
                    <div>{t('contextUsage.primary')}</div>
                    <div className="font-medium text-normal">
                      {model || t('contextUsage.unresolved')}
                    </div>
                    <div>
                      {[provider, route !== resolved && route]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                    {breakdown.fallback_reason && (
                      <div className="text-brand">
                        {t(
                          `contextUsage.fallbackReasons.${breakdown.fallback_reason}`
                        )}
                      </div>
                    )}
                    {breakdown.fallback_combo ? (
                      <div className="text-brand">
                        {t('contextUsage.usingBackup')} ·{' '}
                        {breakdown.fallback_combo}
                      </div>
                    ) : backup ? (
                      <div>
                        {t('contextUsage.backup')} · {backup}
                      </div>
                    ) : null}
                    {breakdown.previous_model && (
                      <div>
                        {t('contextUsage.switchedFrom')} ·{' '}
                        {breakdown.previous_model}
                      </div>
                    )}
                    {breakdown.auxiliary && (
                      <div className="mt-2 border-t pt-1.5">
                        <div>
                          {t('contextUsage.helpers')} ·{' '}
                          {breakdown.auxiliary.requests}
                        </div>
                        <div className="text-normal">
                          {breakdown.auxiliary.model ||
                            t('contextUsage.unresolved')}
                        </div>
                        <div>
                          {breakdown.auxiliary.requested_model.split('~')[0]} ·{' '}
                          {breakdown.auxiliary.missing_usage ===
                          breakdown.auxiliary.requests
                            ? t('contextUsage.unknownTokens')
                            : `${formatTokens(breakdown.auxiliary.input_tokens)} in · ${formatTokens(breakdown.auxiliary.output_tokens)} out`}
                          {!!breakdown.auxiliary.missing_usage &&
                            breakdown.auxiliary.missing_usage <
                              breakdown.auxiliary.requests && (
                              <div>
                                {t('contextUsage.unknownTokens')} ·{' '}
                                {breakdown.auxiliary.missing_usage}
                              </div>
                            )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="truncate text-2xs text-low">
                    {model ||
                      tokenUsageInfo?.model ||
                      fallbackModel ||
                      t('contextUsage.label')}
                  </div>
                )}
              </div>
              <span
                title={contextWindow ? String(contextWindow) : undefined}
                className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-2xs font-medium tabular-nums text-normal"
              >
                {formattedUsed} / {formattedTotal}
              </span>
            </div>

            <div className="flex items-center gap-3 rounded-lg border border-border/80 bg-secondary/40 p-2.5">
              <ActivityRings
                size={52}
                rings={[
                  {
                    label: 'Context',
                    pct: roundedPct,
                    color: 'hsl(var(--brand))',
                  },
                  {
                    label: 'Cache',
                    pct: cacheHitPct ?? 0,
                    color: '#34d399',
                  },
                  {
                    label: 'Output',
                    pct:
                      sessionIn + sessionOut > 0
                        ? Math.round(
                            (sessionOut / (sessionIn + sessionOut)) * 100
                          )
                        : 0,
                    color: '#fbbf24',
                  },
                ]}
              />
              <div className="min-w-0 flex-1 grid grid-cols-2 gap-2">
                <div>
                  <div className="text-2xs text-low">Context</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-brand">
                    {status === 'empty' ? '—' : roundedPct + '%'}
                  </div>
                  <div className="truncate text-2xs text-normal">
                    {formattedUsed} / {formattedTotal}
                  </div>
                </div>
                <div>
                  <div className="text-2xs text-low">
                    {routed ? t('contextUsage.mainSession') : 'Phiên hiện tại'}
                  </div>
                  <div className="mt-0.5 truncate text-xs font-semibold tabular-nums text-high">
                    {sessionIn > 0 || sessionOut > 0
                      ? `${formatTokens(sessionIn)} in · ${formatTokens(sessionOut)} out`
                      : isRunning
                        ? 'Đang cập nhật…'
                        : 'Chưa có dữ liệu'}
                  </div>
                  <div className="text-2xs text-low">
                    Cache hit{' '}
                    <span className="font-medium text-emerald-400">
                      {cacheHitPct !== null
                        ? `${cacheHitPct}%`
                        : isRunning && sessionIn > 0
                          ? 'Đang cập nhật…'
                          : '—'}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-2xs text-low">
                <span>
                  {hasCategories
                    ? 'Chi tiết Context (Proxy)'
                    : 'Bóc tách context'}
                </span>
                <span className="tabular-nums text-normal">
                  {formattedUsed} / {formattedTotal} (
                  {status === 'empty' ? '—' : roundedPct + '%'})
                </span>
              </div>

              <div className="flex h-2 w-full overflow-hidden rounded-full bg-secondary">
                {hasCategories ? (
                  calibratedCategories
                    .filter((c) => c.pct > 0)
                    .map((cat) => (
                      <div
                        key={cat.key}
                        className={cn(
                          cat.color,
                          'h-full transition-all duration-300'
                        )}
                        style={{ width: `${clamp(cat.pct, 0.5, 100)}%` }}
                        title={`${cat.label}: ${formatTokens(cat.tokens)}`}
                      />
                    ))
                ) : (
                  <div
                    className="h-full bg-brand transition-all duration-300"
                    style={{ width: `${usedRatio}%` }}
                  />
                )}
              </div>

              <div className="space-y-1">
                {hasCategories ? (
                  calibratedCategories.map((cat) => (
                    <div
                      key={cat.key}
                      className="flex items-center justify-between rounded-md bg-secondary/35 px-2.5 py-1.5"
                    >
                      <span className="inline-flex items-center gap-2 text-normal">
                        <span
                          className={cn('h-2 w-2 rounded-full', cat.color)}
                        />
                        <span>{cat.label}</span>
                        {cat.count != null && cat.count > 0 && (
                          <span className="rounded bg-secondary px-1 py-0.2 text-[10px] tabular-nums text-low">
                            {cat.count}
                          </span>
                        )}
                      </span>
                      <span className="font-medium tabular-nums text-high">
                        {cat.tokens > 0 ? formatTokens(cat.tokens) : '—'}
                        {cat.tokens > 0 && contextWindow > 0 && (
                          <span className="ml-1.5 text-2xs font-normal text-low">
                            {cat.pct.toFixed(1)}%
                          </span>
                        )}
                      </span>
                    </div>
                  ))
                ) : (
                  <>
                    <div className="flex items-center justify-between rounded-md bg-secondary/35 px-2.5 py-1.5">
                      <span className="inline-flex items-center gap-2 text-normal">
                        <span className="h-2 w-2 rounded-full bg-brand" />
                        Đã dùng (Context)
                      </span>
                      <span className="font-medium tabular-nums text-high">
                        {formattedUsed}
                      </span>
                    </div>
                    {cacheRead > 0 && (
                      <div className="flex items-center justify-between rounded-md bg-secondary/35 px-2.5 py-1.5">
                        <span className="inline-flex items-center gap-2 text-normal">
                          <span className="h-2 w-2 rounded-full bg-emerald-500" />
                          Đọc từ Cache
                        </span>
                        <span className="font-medium tabular-nums text-high">
                          {formatTokens(cacheRead)}
                        </span>
                      </div>
                    )}
                    {(rawInput > 0 || cacheCreation > 0) && (
                      <div className="flex items-center justify-between rounded-md bg-secondary/35 px-2.5 py-1.5">
                        <span className="inline-flex items-center gap-2 text-normal">
                          <span className="h-2 w-2 rounded-full bg-sky-500" />
                          Đầu vào mới &amp; tạo cache
                        </span>
                        <span className="font-medium tabular-nums text-high">
                          {formatTokens(rawInput + cacheCreation)}
                        </span>
                      </div>
                    )}
                    {sessionOut > 0 && (
                      <div className="flex items-center justify-between rounded-md bg-secondary/35 px-2.5 py-1.5">
                        <span className="inline-flex items-center gap-2 text-normal">
                          <span className="h-2 w-2 rounded-full bg-amber-500" />
                          Đầu ra (Output)
                        </span>
                        <span className="font-medium tabular-nums text-high">
                          {formatTokens(sessionOut)}
                        </span>
                      </div>
                    )}
                  </>
                )}

                <div className="flex items-center justify-between rounded-md bg-secondary/35 px-2.5 py-1.5">
                  <span className="inline-flex items-center gap-2 text-low">
                    <span className="h-2 w-2 rounded-full bg-border" />
                    Còn trống
                  </span>
                  <span className="font-medium tabular-nums text-normal">
                    {formattedFree}
                  </span>
                </div>
              </div>
            </div>

            {onCompact && (
              <div className="grid gap-1 border-t border-border/60 pt-2">
                {(
                  [
                    ['compact', 'Nén ngữ cảnh · /compact'],
                    ['handoff', 'Thu gọn và chuyển agent →'],
                    ['history', 'Lịch sử điểm lưu'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onCompact(mode);
                    }}
                    className="rounded-md px-2.5 py-1.5 text-left text-xs text-normal hover:bg-secondary hover:text-brand"
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  );
}
