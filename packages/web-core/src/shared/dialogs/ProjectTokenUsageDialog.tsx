import { useOperationsNavigation } from '@/shared/hooks/useOperations';
import { useMemo, useState } from 'react';
import { create, useModal } from '@ebay/nice-modal-react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  ArrowsClockwiseIcon,
  ChartBarIcon,
  ClockIcon,
  GearIcon,
  WarningCircleIcon,
  WarningIcon,
  XIcon,
} from '@phosphor-icons/react';
import { BaseCodingAgent } from 'shared/types';
import {
  Dialog,
  DialogDescription,
  DialogTitle,
} from '@vibe/ui/components/KeyboardDialog';
import { Button } from '@vibe/ui/components/Button';
import {
  formatCompactTokens,
  formatRelativeRelease,
  getBudgetAlertTier,
  getBudgetPercent,
  type BudgetAlertTier,
} from '@vibe/ui/lib/tokenBudgetFormat';
import { AgentIcon, getAgentName } from '@/shared/components/AgentIcon';
import { SettingsDialog } from '@/shared/dialogs/settings/SettingsDialog';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import {
  projectTokenUsageKey,
  useProjectTokenUsage,
} from '@/shared/hooks/useProjectTokenUsage';
import type {
  IssueUsageSummary,
  ProjectTokenUsageSnapshot,
} from '@/shared/lib/api';
import { defineModal } from '@/shared/lib/modals';
import { cn } from '@/shared/lib/utils';

export interface ProjectTokenUsageDialogProps {
  projectId: string;
  projectName: string;
  focusIssueId?: string;
}

const KNOWN_EXECUTORS = new Set<string>(Object.values(BaseCodingAgent));

function formatExecutorLabel(raw: string | null): {
  agent: BaseCodingAgent | null;
  label: string;
} {
  if (!raw) return { agent: null, label: 'Agent' };
  const [base, variant] = raw.split(':');
  const agent = KNOWN_EXECUTORS.has(base) ? (base as BaseCodingAgent) : null;
  const baseName = agent ? getAgentName(agent) : base;
  return {
    agent,
    label: variant ? `${baseName} · ${variant}` : baseName,
  };
}

function formatClockTime(
  iso: string | null | undefined,
  locale: string
): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

function tierSurfaceClass(tier: BudgetAlertTier): string {
  switch (tier) {
    case 'exhausted100':
    case 'critical95':
      return 'border-error/45 bg-error/10 text-error';
    case 'warning80':
      return 'border-amber-500/45 bg-amber-500/10 text-amber-300';
    case 'normal':
      return 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300';
    case 'unlimited':
      return 'border-border bg-secondary text-normal';
  }
}

function tierBarClass(tier: BudgetAlertTier): string {
  switch (tier) {
    case 'exhausted100':
    case 'critical95':
      return 'bg-error';
    case 'warning80':
      return 'bg-amber-400';
    case 'normal':
      return 'bg-brand';
    case 'unlimited':
      return 'bg-sky-400';
  }
}

function tierTextClass(tier: BudgetAlertTier): string {
  switch (tier) {
    case 'exhausted100':
    case 'critical95':
      return 'text-error';
    case 'warning80':
      return 'text-amber-300';
    case 'normal':
      return 'text-emerald-400';
    case 'unlimited':
      return 'text-low';
  }
}

function issueWorstPct(
  issue: IssueUsageSummary,
  limits: ProjectTokenUsageSnapshot['limits']
): { pct: number | null; tier: BudgetAlertTier } {
  const crewPct = getBudgetPercent(issue.crew_used_tokens, limits.crew_tokens);
  const cardPct = getBudgetPercent(issue.card_used_tokens, limits.card_tokens);
  if (crewPct === null && cardPct === null) {
    return { pct: null, tier: 'unlimited' };
  }
  const maxPct = Math.max(crewPct ?? 0, cardPct ?? 0);
  const crewTier = getBudgetAlertTier(
    issue.crew_used_tokens,
    limits.crew_tokens
  );
  const cardTier = getBudgetAlertTier(
    issue.card_used_tokens,
    limits.card_tokens
  );
  const rank: Record<BudgetAlertTier, number> = {
    unlimited: 0,
    normal: 1,
    warning80: 2,
    critical95: 3,
    exhausted100: 4,
  };
  return {
    pct: maxPct,
    tier: rank[crewTier] >= rank[cardTier] ? crewTier : cardTier,
  };
}

const ProjectTokenUsageDialogImpl = create<ProjectTokenUsageDialogProps>(
  ({ projectId, projectName, focusIssueId }) => {
    const modal = useModal();
    const ops = useOperationsNavigation();
    const { t, i18n } = useTranslation('common');
    const locale = i18n.language || 'vi';
    const numFmt = useMemo(() => new Intl.NumberFormat(locale), [locale]);
    const queryClient = useQueryClient();
    const appNavigation = useAppNavigation();
    const [hoveredHour, setHoveredHour] = useState<number | null>(null);

    const {
      data: snapshot,
      isLoading,
      isFetching,
      isError,
      refetch,
      highestAlertTier,
    } = useProjectTokenUsage(projectId, modal.visible);

    const handleClose = () => {
      modal.hide();
      modal.remove();
    };

    const handleConfigureLimits = async () => {
      modal.hide();
      modal.remove();
      await SettingsDialog.show({
        initialSection: 'captain',
        initialState: { tab: 'repair' },
      });
      await queryClient.invalidateQueries({
        queryKey: projectTokenUsageKey(projectId),
      });
      void ProjectTokenUsageDialog.show({
        projectId,
        projectName,
        focusIssueId,
      });
    };

    const bannerInfo = useMemo(() => {
      if (!snapshot) return null;
      const { limits, captain, project_total, issues } = snapshot;
      const allUnlimited =
        limits.captain_tokens === 0 &&
        limits.crew_tokens === 0 &&
        limits.card_tokens === 0;

      const capPct = getBudgetPercent(
        captain.used_tokens,
        limits.captain_tokens
      );
      const affected: string[] = [];
      let peakPct = capPct ?? 0;

      if (capPct !== null && capPct >= 80) {
        affected.push(`Captain (${capPct}%)`);
      }
      for (const issue of issues) {
        const w = issueWorstPct(issue, limits);
        if (w.pct !== null && w.pct > peakPct) peakPct = w.pct;
        if (w.pct !== null && w.pct >= 80) {
          affected.push(`${issue.simple_id} (${w.pct}%)`);
        }
      }

      const nextRelease = project_total.next_release_at
        ? {
            time: formatClockTime(project_total.next_release_at, locale),
            in:
              formatRelativeRelease(project_total.next_release_at, locale) ??
              '—',
            tokens: formatCompactTokens(
              project_total.next_release_tokens,
              locale
            ),
          }
        : null;

      return {
        allUnlimited,
        peakPct,
        affected,
        nextRelease,
      };
    }, [snapshot, locale]);

    const topCrewIssue = useMemo(() => {
      if (!snapshot || snapshot.issues.length === 0) return null;
      return [...snapshot.issues].sort(
        (a, b) => b.crew_used_tokens - a.crew_used_tokens
      )[0];
    }, [snapshot]);

    const hourlyMax = useMemo(() => {
      if (!snapshot) return 1;
      return Math.max(
        1,
        ...snapshot.hourly.map((h) => h.captain_tokens + h.crew_tokens)
      );
    }, [snapshot]);

    const firstActiveHourIdx = useMemo(() => {
      if (!snapshot) return -1;
      return snapshot.hourly.findIndex(
        (h) => h.captain_tokens + h.crew_tokens > 0
      );
    }, [snapshot]);

    const hoveredBucket =
      snapshot && hoveredHour !== null ? snapshot.hourly[hoveredHour] : null;
    const hoveredHourLabel = useMemo(() => {
      if (!hoveredBucket) return null;
      const d = new Date(hoveredBucket.hour_start);
      if (Number.isNaN(d.getTime())) return null;
      return `${d.getHours().toString().padStart(2, '0')}:00`;
    }, [hoveredBucket]);

    const isAlertBanner =
      highestAlertTier === 'warning80' ||
      highestAlertTier === 'critical95' ||
      highestAlertTier === 'exhausted100';

    return (
      <Dialog
        open={modal.visible}
        onOpenChange={(open) => {
          if (!open) handleClose();
        }}
        hideCloseButton
        style={{
          width: 'min(94vw, 1040px)',
          maxWidth: '1040px',
          padding: 0,
          gap: 0,
        }}
        className="!w-[min(94vw,65rem)] !max-w-none max-h-[88vh] overflow-hidden !p-0 !gap-0 bg-primary border-border"
      >
        <div className="flex flex-col max-h-[88vh] min-h-0">
          {/* Header — single horizontal row */}
          <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-secondary/40 px-5 py-3.5">
            <div className="flex min-w-0 items-center gap-3">
              <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-brand/25 bg-brand/15 text-brand">
                <ChartBarIcon className="size-4" weight="duotone" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <DialogTitle className="!text-base font-semibold leading-tight text-high">
                    {t('tokenUsage.dialogTitle')}
                  </DialogTitle>
                  <span className="shrink-0 whitespace-nowrap rounded border border-border bg-primary px-1.5 py-0.5 font-ibm-plex-mono text-2xs font-medium text-normal">
                    {projectName}
                  </span>
                </div>
                <DialogDescription className="truncate !text-xs !text-low">
                  {t('tokenUsage.dialogSubtitle', { project: projectName })}
                </DialogDescription>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  modal.hide();
                  ops('models');
                }}
              >
                Model Intelligence
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isFetching}
                onClick={() => void refetch()}
                className="gap-1.5 whitespace-nowrap"
              >
                <ArrowsClockwiseIcon
                  className={cn('size-3.5', isFetching && 'animate-spin')}
                />
                <span>{t('tokenUsage.refresh')}</span>
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                onClick={() => void handleConfigureLimits()}
                className="gap-1.5 whitespace-nowrap"
              >
                <GearIcon className="size-3.5" />
                <span>{t('tokenUsage.configureLimits')}</span>
              </Button>
              <button
                type="button"
                onClick={handleClose}
                aria-label={t('ui.close')}
                title={t('ui.close')}
                className="inline-flex size-7 items-center justify-center rounded-md text-low transition-colors hover:bg-secondary hover:text-high cursor-pointer"
              >
                <XIcon className="size-4" />
              </button>
            </div>
          </header>

          {/* Body */}
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
            {isLoading && !snapshot && (
              <div className="rounded-lg border border-border bg-secondary/40 p-6 text-center text-sm text-low">
                {t('tokenUsage.loading')}
              </div>
            )}

            {isError && !snapshot && (
              <div
                role="alert"
                className="rounded-lg border border-error/45 bg-error/10 p-4 flex items-center justify-between gap-3 text-sm text-error"
              >
                <span>{t('tokenUsage.loadError')}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void refetch()}
                >
                  {t('tokenUsage.retry')}
                </Button>
              </div>
            )}

            {snapshot && bannerInfo && (
              <>
                {/* Alert or compact status strip */}
                {isAlertBanner ? (
                  <div
                    className={cn(
                      'rounded-lg border px-4 py-3 flex flex-wrap items-center justify-between gap-3',
                      tierSurfaceClass(highestAlertTier)
                    )}
                  >
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      {highestAlertTier === 'exhausted100' ||
                      highestAlertTier === 'critical95' ? (
                        <WarningCircleIcon
                          className="size-4 shrink-0 mt-0.5"
                          weight="fill"
                        />
                      ) : (
                        <WarningIcon
                          className="size-4 shrink-0 mt-0.5"
                          weight="fill"
                        />
                      )}
                      <div className="space-y-0.5 text-xs min-w-0">
                        <p className="font-semibold">
                          {highestAlertTier === 'exhausted100'
                            ? t('tokenUsage.bannerExhaustedTitle')
                            : highestAlertTier === 'critical95'
                              ? t('tokenUsage.bannerCriticalTitle')
                              : t('tokenUsage.bannerWarningTitle')}
                        </p>
                        <p className="opacity-90">
                          {bannerInfo.affected.length > 0 && (
                            <span>
                              {t('tokenUsage.bannerAffected', {
                                items: bannerInfo.affected.join(', '),
                              })}{' '}
                            </span>
                          )}
                          {bannerInfo.nextRelease &&
                            t('tokenUsage.bannerNextRelease', {
                              time: bannerInfo.nextRelease.time,
                              tokens: bannerInfo.nextRelease.tokens,
                              in: bannerInfo.nextRelease.in,
                            })}
                        </p>
                      </div>
                    </div>
                    {bannerInfo.nextRelease && (
                      <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-current/30 px-2.5 py-1 font-ibm-plex-mono text-xs font-medium tabular-nums">
                        <ClockIcon className="size-3.5" />
                        {bannerInfo.nextRelease.in}
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-lg border border-border/80 bg-secondary/30 px-3.5 py-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={cn(
                          'size-2 shrink-0 rounded-full',
                          bannerInfo.allUnlimited
                            ? 'bg-sky-400'
                            : 'bg-emerald-400'
                        )}
                      />
                      <span className="font-medium text-high">
                        {bannerInfo.allUnlimited
                          ? t('tokenUsage.bannerUnlimitedTitle')
                          : t('tokenUsage.bannerSafeTitle', {
                              pct: bannerInfo.peakPct,
                            })}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 font-ibm-plex-mono text-xs tabular-nums text-low whitespace-nowrap">
                      <ClockIcon className="size-3.5 shrink-0 text-normal" />
                      <span>
                        {bannerInfo.nextRelease
                          ? `+${bannerInfo.nextRelease.tokens} · ${bannerInfo.nextRelease.time} (${bannerInfo.nextRelease.in})`
                          : t('tokenUsage.bannerUnlimitedEmpty')}
                      </span>
                    </div>
                  </div>
                )}

                {/* Unified 4-Column KPI Telemetry Ledger */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border rounded-lg border border-border bg-secondary/35 overflow-hidden">
                  {/* Cell 1: Captain */}
                  {(() => {
                    const capLimit = snapshot.limits.captain_tokens;
                    const capUsed = snapshot.captain.used_tokens;
                    const capTier = getBudgetAlertTier(capUsed, capLimit);
                    const capPct = getBudgetPercent(capUsed, capLimit);
                    const capRem =
                      capLimit > 0 ? Math.max(0, capLimit - capUsed) : null;
                    return (
                      <div className="p-4 min-w-0 flex flex-col justify-between gap-2">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-low whitespace-nowrap">
                            {t('tokenUsage.kpiCaptain')}
                          </span>
                          {capPct !== null ? (
                            <span
                              className={cn(
                                'shrink-0 whitespace-nowrap font-ibm-plex-mono font-semibold',
                                tierTextClass(capTier)
                              )}
                            >
                              {capPct}%
                            </span>
                          ) : (
                            <span className="shrink-0 whitespace-nowrap rounded border border-border bg-primary/70 px-1.5 py-0.5 text-2xs text-low">
                              {t('tokenUsage.unlimited')}
                            </span>
                          )}
                        </div>
                        <div className="flex items-baseline gap-2 flex-wrap">
                          <span className="font-ibm-plex-mono text-2xl font-semibold tracking-tight tabular-nums leading-none text-high">
                            {formatCompactTokens(capUsed, locale)}
                          </span>
                          <span className="font-ibm-plex-mono text-2xs tabular-nums text-low">
                            {numFmt.format(capUsed)}
                          </span>
                        </div>
                        {capLimit > 0 && capPct !== null && (
                          <div className="h-1.5 w-full rounded-full bg-primary overflow-hidden">
                            <div
                              className={cn(
                                'h-full rounded-full transition-all',
                                tierBarClass(capTier)
                              )}
                              style={{ width: `${Math.min(100, capPct)}%` }}
                            />
                          </div>
                        )}
                        <p className="text-2xs text-low truncate">
                          {capRem !== null && capPct !== null
                            ? t('tokenUsage.remainingValue', {
                                value: formatCompactTokens(capRem, locale),
                                pct: capPct,
                              })
                            : t('tokenUsage.noCaptainLimit', {
                                count: snapshot.captain.executions,
                              })}
                        </p>
                      </div>
                    );
                  })()}

                  {/* Cell 2: Crew Total */}
                  <div className="p-4 min-w-0 flex flex-col justify-between gap-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-low whitespace-nowrap">
                        {t('tokenUsage.kpiCrew')}
                      </span>
                      <span className="shrink-0 whitespace-nowrap rounded border border-border bg-primary/70 px-1.5 py-0.5 text-2xs text-low">
                        {snapshot.limits.crew_tokens > 0
                          ? t('tokenUsage.perCardLimit', {
                              value: formatCompactTokens(
                                snapshot.limits.crew_tokens,
                                locale
                              ),
                            })
                          : t('tokenUsage.unlimited')}
                      </span>
                    </div>
                    <div className="flex items-baseline gap-2 flex-wrap">
                      <span className="font-ibm-plex-mono text-2xl font-semibold tracking-tight tabular-nums leading-none text-high">
                        {formatCompactTokens(
                          snapshot.crew_total.used_tokens,
                          locale
                        )}
                      </span>
                      <span className="font-ibm-plex-mono text-2xs tabular-nums text-low">
                        {numFmt.format(snapshot.crew_total.used_tokens)}
                      </span>
                    </div>
                    <p className="text-2xs text-low truncate">
                      {topCrewIssue
                        ? t('tokenUsage.topCard', {
                            id: topCrewIssue.simple_id,
                            value: formatCompactTokens(
                              topCrewIssue.crew_used_tokens,
                              locale
                            ),
                          })
                        : t('tokenUsage.noCrewActivity')}
                    </p>
                  </div>

                  {/* Cell 3: Project Total */}
                  <div className="p-4 min-w-0 flex flex-col justify-between gap-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-low whitespace-nowrap">
                        {t('tokenUsage.kpiProject')}
                      </span>
                      {snapshot.project_total.cost_usd !== null && (
                        <span className="shrink-0 whitespace-nowrap font-ibm-plex-mono text-2xs text-normal">
                          ${snapshot.project_total.cost_usd.toFixed(2)}
                        </span>
                      )}
                    </div>
                    <div className="flex items-baseline gap-2 flex-wrap">
                      <span className="font-ibm-plex-mono text-2xl font-semibold tracking-tight tabular-nums leading-none text-high">
                        {formatCompactTokens(
                          snapshot.project_total.used_tokens,
                          locale
                        )}
                      </span>
                      <span className="font-ibm-plex-mono text-2xs tabular-nums text-low">
                        {numFmt.format(snapshot.project_total.used_tokens)}
                      </span>
                    </div>
                    <p
                      className="text-2xs text-low font-ibm-plex-mono tabular-nums truncate"
                      title={t('tokenUsage.projectFormulaNote')}
                    >
                      {snapshot.project_total.cache_write_tokens > 0
                        ? t('tokenUsage.ioBreakdownWithCacheWrite', {
                            in: formatCompactTokens(
                              snapshot.project_total.input_tokens,
                              locale
                            ),
                            out: formatCompactTokens(
                              snapshot.project_total.output_tokens,
                              locale
                            ),
                            cw: formatCompactTokens(
                              snapshot.project_total.cache_write_tokens,
                              locale
                            ),
                          })
                        : t('tokenUsage.ioBreakdown', {
                            in: formatCompactTokens(
                              snapshot.project_total.input_tokens,
                              locale
                            ),
                            out: formatCompactTokens(
                              snapshot.project_total.output_tokens,
                              locale
                            ),
                          })}
                    </p>
                  </div>

                  {/* Cell 4: Cache Read */}
                  <div className="p-4 min-w-0 flex flex-col justify-between gap-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-low whitespace-nowrap">
                        {t('tokenUsage.kpiCacheRead')}
                      </span>
                      <span className="shrink-0 whitespace-nowrap rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-2xs font-medium text-emerald-300">
                        {t('tokenUsage.cacheZeroCountBadge')}
                      </span>
                    </div>
                    <div className="flex items-baseline gap-2 flex-wrap">
                      <span className="font-ibm-plex-mono text-2xl font-semibold tracking-tight tabular-nums leading-none text-high">
                        {formatCompactTokens(
                          snapshot.project_total.cache_read_tokens,
                          locale
                        )}
                      </span>
                      <span className="font-ibm-plex-mono text-2xs tabular-nums text-low">
                        {numFmt.format(
                          snapshot.project_total.cache_read_tokens
                        )}
                      </span>
                    </div>
                    <p className="text-2xs text-low truncate">
                      {t('tokenUsage.cacheNote')}
                    </p>
                  </div>
                </div>

                {/* Hourly Chart */}
                <div className="rounded-lg border border-border bg-secondary/30 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-high">
                        {t('tokenUsage.hourlyTitle')}
                      </h3>
                      <p className="text-xs text-low">
                        {hoveredBucket && hoveredHourLabel ? (
                          <span className="font-ibm-plex-mono text-normal">
                            {hoveredHourLabel} · {t('tokenUsage.legendCaptain')}{' '}
                            {numFmt.format(hoveredBucket.captain_tokens)} ·{' '}
                            {t('tokenUsage.legendCrew')}{' '}
                            {numFmt.format(hoveredBucket.crew_tokens)} ·{' '}
                            {t('tokenUsage.colCacheRead')}{' '}
                            {formatCompactTokens(
                              hoveredBucket.cache_read_tokens,
                              locale
                            )}
                          </span>
                        ) : bannerInfo.nextRelease ? (
                          t('tokenUsage.hourlySubtitle', {
                            tokens: bannerInfo.nextRelease.tokens,
                            time: bannerInfo.nextRelease.time,
                            in: bannerInfo.nextRelease.in,
                          })
                        ) : (
                          t('tokenUsage.hourlyEmpty')
                        )}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-normal shrink-0">
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                        <span className="size-2.5 rounded-sm bg-brand" />
                        {t('tokenUsage.legendCaptain')}
                      </span>
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                        <span className="size-2.5 rounded-sm bg-sky-400" />
                        {t('tokenUsage.legendCrew')}
                      </span>
                      {firstActiveHourIdx >= 0 && (
                        <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-low">
                          <span className="size-2 rounded-full bg-amber-400" />
                          {t('tokenUsage.legendReleasing')}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Chart grid with Y-axis + horizontal guide lines */}
                  <div className="flex items-stretch gap-2.5 pt-1">
                    <div className="flex w-11 shrink-0 flex-col justify-between pb-5 text-right font-ibm-plex-mono text-2xs tabular-nums text-low">
                      <span>{formatCompactTokens(hourlyMax, locale)}</span>
                      <span>
                        {formatCompactTokens(Math.round(hourlyMax / 2), locale)}
                      </span>
                      <span>0</span>
                    </div>

                    <div className="relative flex-1 min-w-0">
                      {/* Horizontal gridlines */}
                      <div
                        className="pointer-events-none absolute inset-x-0 top-0 bottom-5 flex flex-col justify-between"
                        aria-hidden
                      >
                        <div className="border-t border-border/45" />
                        <div className="border-t border-dashed border-border/40" />
                        <div className="border-b border-border/80" />
                      </div>

                      {/* 24 fluid bars */}
                      <div
                        className="relative grid items-end gap-1 px-1"
                        style={{
                          gridTemplateColumns: 'repeat(24, minmax(0, 1fr))',
                        }}
                      >
                        {snapshot.hourly.map((bucket, idx) => {
                          const total =
                            bucket.captain_tokens + bucket.crew_tokens;
                          const capH =
                            bucket.captain_tokens > 0
                              ? Math.max(
                                  3,
                                  Math.round(
                                    (bucket.captain_tokens / hourlyMax) * 112
                                  )
                                )
                              : 0;
                          const crewH =
                            bucket.crew_tokens > 0
                              ? Math.max(
                                  3,
                                  Math.round(
                                    (bucket.crew_tokens / hourlyMax) * 112
                                  )
                                )
                              : 0;
                          const isOldestActive = idx === firstActiveHourIdx;
                          const labelDate = new Date(bucket.hour_start);
                          const label = Number.isNaN(labelDate.getTime())
                            ? ''
                            : `${labelDate.getHours().toString().padStart(2, '0')}h`;
                          const showLabel = idx % 3 === 0 || idx === 23;
                          return (
                            <div
                              key={bucket.hour_start}
                              onMouseEnter={() => setHoveredHour(idx)}
                              onMouseLeave={() => setHoveredHour(null)}
                              className="group flex flex-col items-center gap-1"
                              title={`${label}: ${t('tokenUsage.legendCaptain')} ${numFmt.format(bucket.captain_tokens)} · ${t('tokenUsage.legendCrew')} ${numFmt.format(bucket.crew_tokens)}`}
                            >
                              <div className="w-full h-28 flex flex-col justify-end items-center">
                                {total > 0 && (
                                  <div
                                    className={cn(
                                      'w-full max-w-[24px] flex flex-col overflow-hidden rounded-t-sm transition-opacity group-hover:opacity-85',
                                      isOldestActive &&
                                        'ring-1 ring-amber-400/80'
                                    )}
                                  >
                                    {crewH > 0 && (
                                      <div
                                        className="w-full bg-sky-400"
                                        style={{ height: `${crewH}px` }}
                                      />
                                    )}
                                    {capH > 0 && (
                                      <div
                                        className="w-full bg-brand"
                                        style={{ height: `${capH}px` }}
                                      />
                                    )}
                                  </div>
                                )}
                              </div>
                              <div className="relative flex h-4 items-center justify-center">
                                {isOldestActive && (
                                  <span
                                    className="absolute -top-1 size-1.5 rounded-full bg-amber-400"
                                    aria-hidden
                                  />
                                )}
                                <span
                                  className={cn(
                                    'font-ibm-plex-mono text-2xs tabular-nums whitespace-nowrap',
                                    showLabel ? 'text-low' : 'opacity-0'
                                  )}
                                >
                                  {label}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Breakdown tables */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  {/* Issue Breakdown */}
                  <div className="lg:col-span-7 rounded-lg border border-border bg-secondary/35 overflow-hidden">
                    <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-high">
                          {t('tokenUsage.issuesTitle')}
                        </h3>
                        <p className="text-xs text-low truncate">
                          {t('tokenUsage.issuesSubtitle')}
                        </p>
                      </div>
                      <span className="shrink-0 whitespace-nowrap rounded border border-border bg-primary px-2 py-0.5 text-2xs text-low">
                        {snapshot.limits.crew_tokens > 0 ||
                        snapshot.limits.card_tokens > 0
                          ? t('tokenUsage.issuesModeLimit')
                          : t('tokenUsage.issuesModeShare')}
                      </span>
                    </div>
                    {snapshot.issues.length === 0 ? (
                      <div className="p-6 text-center text-xs text-low">
                        {t('tokenUsage.issuesEmpty')}
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-left text-xs">
                          <thead>
                            <tr className="border-b border-border text-low">
                              <th className="px-3 py-2 font-medium whitespace-nowrap">
                                {t('tokenUsage.colIssue')}
                              </th>
                              <th className="px-3 py-2 font-medium text-right whitespace-nowrap">
                                {t('tokenUsage.colCrew')}
                              </th>
                              <th className="px-3 py-2 font-medium text-right whitespace-nowrap">
                                {t('tokenUsage.colCaptainSingle')}
                              </th>
                              <th className="px-3 py-2 font-medium text-right whitespace-nowrap">
                                {t('tokenUsage.colCardTotal')}
                              </th>
                              <th className="px-3 py-2 font-medium text-right whitespace-nowrap">
                                {t('tokenUsage.colCacheRead')}
                              </th>
                              <th className="px-3 py-2 font-medium text-right whitespace-nowrap">
                                {t('tokenUsage.colStatus')}
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border/70">
                            {snapshot.issues.map((issue) => {
                              const worst = issueWorstPct(
                                issue,
                                snapshot.limits
                              );
                              const share =
                                snapshot.crew_total.used_tokens > 0
                                  ? Math.round(
                                      (issue.crew_used_tokens /
                                        snapshot.crew_total.used_tokens) *
                                        100
                                    )
                                  : 0;
                              const isFocused = focusIssueId === issue.issue_id;
                              return (
                                <tr
                                  key={issue.issue_id}
                                  className={cn(
                                    'hover:bg-primary/40 transition-colors',
                                    isFocused && 'bg-brand/10'
                                  )}
                                >
                                  <td className="px-3 py-2">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        handleClose();
                                        appNavigation.goToProjectIssue(
                                          projectId,
                                          issue.issue_id
                                        );
                                      }}
                                      className="text-left group cursor-pointer"
                                    >
                                      <div className="font-ibm-plex-mono font-semibold text-high group-hover:text-brand whitespace-nowrap">
                                        {issue.simple_id}
                                      </div>
                                      <div className="text-2xs text-low truncate max-w-[140px]">
                                        {issue.status_name}
                                      </div>
                                    </button>
                                  </td>
                                  <td className="px-3 py-2 text-right font-ibm-plex-mono tabular-nums whitespace-nowrap text-normal">
                                    {numFmt.format(issue.crew_used_tokens)}
                                  </td>
                                  <td className="px-3 py-2 text-right font-ibm-plex-mono tabular-nums whitespace-nowrap text-low">
                                    {numFmt.format(issue.captain_single_tokens)}
                                  </td>
                                  <td className="px-3 py-2 text-right font-ibm-plex-mono tabular-nums whitespace-nowrap font-semibold text-high">
                                    {numFmt.format(issue.card_used_tokens)}
                                  </td>
                                  <td className="px-3 py-2 text-right font-ibm-plex-mono tabular-nums whitespace-nowrap text-low">
                                    {formatCompactTokens(
                                      issue.cache_read_tokens,
                                      locale
                                    )}
                                  </td>
                                  <td className="px-3 py-2 text-right whitespace-nowrap">
                                    {worst.pct !== null ? (
                                      <span
                                        className={cn(
                                          'inline-flex items-center rounded border px-1.5 py-0.5 font-ibm-plex-mono font-semibold',
                                          tierSurfaceClass(worst.tier)
                                        )}
                                      >
                                        {worst.pct}%
                                      </span>
                                    ) : (
                                      <div className="inline-flex items-center justify-end gap-2">
                                        <div className="h-1.5 w-14 rounded-full bg-primary overflow-hidden">
                                          <div
                                            className="h-full rounded-full bg-sky-400"
                                            style={{ width: `${share}%` }}
                                          />
                                        </div>
                                        <span className="font-ibm-plex-mono tabular-nums text-low">
                                          {share}%
                                        </span>
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Model Breakdown */}
                  <div className="lg:col-span-5 rounded-lg border border-border bg-secondary/35 overflow-hidden flex flex-col">
                    <div className="px-4 py-3 border-b border-border">
                      <h3 className="text-sm font-semibold text-high">
                        {t('tokenUsage.modelsTitle')}
                      </h3>
                      <p className="text-xs text-low truncate">
                        {t('tokenUsage.modelsSubtitle')}
                      </p>
                    </div>
                    {snapshot.models.length === 0 ? (
                      <div className="p-6 text-center text-xs text-low flex-1">
                        {t('tokenUsage.modelsEmpty')}
                      </div>
                    ) : (
                      <div className="overflow-x-auto flex-1">
                        <table className="w-full border-collapse text-left text-xs">
                          <thead>
                            <tr className="border-b border-border text-low">
                              <th className="px-3 py-2 font-medium whitespace-nowrap">
                                {t('tokenUsage.colExecutorModel')}
                              </th>
                              <th className="px-3 py-2 font-medium text-right whitespace-nowrap">
                                {t('tokenUsage.colUsed')}
                              </th>
                              <th className="px-3 py-2 font-medium text-right whitespace-nowrap">
                                {t('tokenUsage.colCacheRead')}
                              </th>
                              <th className="px-3 py-2 font-medium text-right whitespace-nowrap">
                                {t('tokenUsage.colShare')}
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border/70">
                            {snapshot.models.map((row) => {
                              const execInfo = formatExecutorLabel(
                                row.executor
                              );
                              const share =
                                snapshot.project_total.used_tokens > 0
                                  ? Math.round(
                                      (row.used_tokens /
                                        snapshot.project_total.used_tokens) *
                                        100
                                    )
                                  : 0;
                              return (
                                <tr key={row.key}>
                                  <td className="px-3 py-2">
                                    <div className="flex items-center gap-2 min-w-0">
                                      {execInfo.agent && (
                                        <AgentIcon
                                          agent={execInfo.agent}
                                          className="size-3.5 shrink-0"
                                        />
                                      )}
                                      <div className="min-w-0">
                                        <div className="font-medium text-high truncate">
                                          {execInfo.label}
                                        </div>
                                        <div className="font-ibm-plex-mono text-2xs text-low truncate max-w-[160px]">
                                          {row.model ??
                                            t('tokenUsage.unknownModel')}
                                        </div>
                                      </div>
                                    </div>
                                  </td>
                                  <td className="px-3 py-2 text-right font-ibm-plex-mono tabular-nums whitespace-nowrap text-normal">
                                    {formatCompactTokens(
                                      row.used_tokens,
                                      locale
                                    )}
                                  </td>
                                  <td className="px-3 py-2 text-right font-ibm-plex-mono tabular-nums whitespace-nowrap text-low">
                                    {formatCompactTokens(
                                      row.cache_read_tokens,
                                      locale
                                    )}
                                  </td>
                                  <td className="px-3 py-2 text-right font-ibm-plex-mono tabular-nums whitespace-nowrap text-low">
                                    {share}%
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                    <div className="px-4 py-2.5 border-t border-border bg-primary/40 text-2xs text-low">
                      {t('tokenUsage.cacheFootnote')}
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </Dialog>
    );
  }
);

export const ProjectTokenUsageDialog = defineModal<
  ProjectTokenUsageDialogProps,
  void
>(ProjectTokenUsageDialogImpl);
