import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { MagnifyingGlassIcon, XIcon } from '@phosphor-icons/react';
import {
  BaseCodingAgent,
  type CaptainExecutorInfo,
  type CaptainExecutorStatus,
} from 'shared/types';
import { AgentIcon, getAgentName } from '@/shared/components/AgentIcon';
import { cn } from '@/shared/lib/utils';

export type ExecutorFilter = 'all' | CaptainExecutorStatus;

export interface CaptainExecutorSelectorProps {
  executors: CaptainExecutorInfo[];
  selectedExecutor: BaseCodingAgent;
  onSelect: (executor: BaseCodingAgent) => void;
  disabled?: boolean;
  isLoading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  labelId?: string;
}

const FILTER_OPTIONS: { id: ExecutorFilter; labelKey: string }[] = [
  { id: 'all', labelKey: 'spawnOrchestrator.executorSelector.filters.all' },
  {
    id: 'installed',
    labelKey: 'spawnOrchestrator.executorSelector.filters.installed',
  },
  {
    id: 'not_installed',
    labelKey: 'spawnOrchestrator.executorSelector.filters.notInstalled',
  },
  {
    id: 'unsupported',
    labelKey: 'spawnOrchestrator.executorSelector.filters.unsupported',
  },
];

function getStatusBadgeConfig(status: CaptainExecutorStatus): {
  labelKey: string;
  pillClass: string;
  dotClass: string;
} {
  switch (status) {
    case 'installed':
      return {
        labelKey: 'spawnOrchestrator.executorSelector.status.installed',
        pillClass: 'border-success/40 text-success',
        dotClass: 'bg-success',
      };
    case 'unsupported':
      return {
        labelKey: 'spawnOrchestrator.executorSelector.status.unsupported',
        pillClass: 'border-destructive/40 text-destructive',
        dotClass: 'bg-destructive',
      };
    case 'not_installed':
    default:
      return {
        labelKey: 'spawnOrchestrator.executorSelector.status.notInstalled',
        pillClass: 'border-border text-low',
        dotClass: 'bg-low',
      };
  }
}

export function CaptainExecutorSelector({
  executors,
  selectedExecutor,
  onSelect,
  disabled = false,
  isLoading = false,
  error,
  onRetry,
  labelId,
}: CaptainExecutorSelectorProps) {
  const { t } = useTranslation('tasks');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ExecutorFilter>('all');
  const cardRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const filteredExecutors = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return executors.filter((item) => {
      if (filter !== 'all' && item.status !== filter) {
        return false;
      }
      if (!normalized) {
        return true;
      }
      const name = getAgentName(item.executor).toLowerCase();
      const enumName = item.executor.toLowerCase();
      return name.includes(normalized) || enumName.includes(normalized);
    });
  }, [executors, filter, query]);

  const supportedCount = useMemo(
    () => executors.filter((item) => item.supports_captain).length,
    [executors]
  );

  const focusCardAt = (index: number) => {
    const target = cardRefs.current[index];
    if (!target) return;
    target.focus();
    const info = filteredExecutors[index];
    if (info && info.supports_captain && !disabled) {
      onSelect(info.executor);
    }
  };

  const handleCardKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number
  ) => {
    const total = filteredExecutors.length;
    if (total === 0) return;

    let nextIndex: number | null = null;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        nextIndex = (index + 1) % total;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        nextIndex = (index - 1 + total) % total;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = total - 1;
        break;
      default:
        return;
    }

    event.preventDefault();
    focusCardAt(nextIndex);
  };

  const getDescription = (info: CaptainExecutorInfo): string => {
    if (!info.supports_captain && info.unavailable_reason) {
      return info.unavailable_reason;
    }
    const fallback = info.runs_in_background
      ? t('spawnOrchestrator.executorSelector.fallbackSupported')
      : t('spawnOrchestrator.executorSelector.fallbackHeaded');
    return t(
      `spawnOrchestrator.executorSelector.descriptions.${info.executor}`,
      {
        defaultValue: fallback,
      }
    );
  };

  if (isLoading) {
    return (
      <div
        className="space-y-3"
        aria-busy="true"
        aria-label={t('spawnOrchestrator.executorSelector.loading')}
      >
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className="h-[126px] animate-pulse rounded-lg border border-border bg-secondary/70 p-3.5"
            />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
      >
        <span>{t('spawnOrchestrator.executorSelector.loadError')}</span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="rounded-md border border-destructive/40 px-2.5 py-1 text-xs font-medium hover:bg-destructive/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            {t('spawnOrchestrator.executorSelector.retry')}
          </button>
        )}
      </div>
    );
  }

  const activeFocusIndex = (() => {
    const selectedIdx = filteredExecutors.findIndex(
      (item) => item.executor === selectedExecutor
    );
    return selectedIdx >= 0 ? selectedIdx : 0;
  })();

  return (
    <div className="space-y-3">
      {/* Toolbar: Search + Filter pills */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1 min-w-0">
          <MagnifyingGlassIcon
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-low"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t(
              'spawnOrchestrator.executorSelector.searchPlaceholder'
            )}
            aria-label={t('spawnOrchestrator.executorSelector.searchLabel')}
            disabled={disabled}
            className="w-full rounded-md border border-border bg-secondary py-2 pl-9 pr-8 text-base text-high placeholder:text-low focus-visible:border-brand focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand disabled:opacity-60"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label={t('spawnOrchestrator.executorSelector.clearSearch')}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-low hover:text-high focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <XIcon className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label={t('spawnOrchestrator.executorSelector.searchLabel')}
        >
          {FILTER_OPTIONS.map((option) => {
            const active = filter === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(option.id)}
                disabled={disabled}
                className={cn(
                  'min-h-[30px] rounded-full border px-2.5 py-1 text-sm transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
                  active
                    ? 'border-brand/60 bg-brand/15 text-brand font-medium'
                    : 'border-border bg-secondary text-low hover:border-border-strong hover:text-high'
                )}
              >
                {t(option.labelKey)}
              </button>
            );
          })}
        </div>
      </div>

      {/* Grid / Empty state */}
      {filteredExecutors.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-border bg-secondary/50 px-4 py-8 text-center">
          <p className="text-sm text-low">
            {t('spawnOrchestrator.executorSelector.empty')}
          </p>
          {(query || filter !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setFilter('all');
              }}
              className="rounded-full border border-border bg-secondary px-3 py-1 text-xs text-normal hover:border-brand/50 hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              {t('spawnOrchestrator.executorSelector.resetFilters')}
            </button>
          )}
        </div>
      ) : (
        <div
          role="radiogroup"
          aria-labelledby={labelId}
          aria-label={labelId ? undefined : t('spawnOrchestrator.agentLabel')}
          className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
        >
          {filteredExecutors.map((info, index) => {
            const isSelected = selectedExecutor === info.executor;
            const isUnsupported = !info.supports_captain;
            const statusConfig = getStatusBadgeConfig(info.status);

            return (
              <button
                key={info.executor}
                ref={(el) => {
                  cardRefs.current[index] = el;
                }}
                type="button"
                role="radio"
                aria-checked={isSelected}
                aria-disabled={isUnsupported || disabled}
                tabIndex={index === activeFocusIndex ? 0 : -1}
                onKeyDown={(e) => handleCardKeyDown(e, index)}
                onClick={() => {
                  if (!isUnsupported && !disabled) {
                    onSelect(info.executor);
                  }
                }}
                className={cn(
                  'group relative flex min-h-[126px] flex-col rounded-lg border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
                  isSelected && !isUnsupported
                    ? 'border-brand bg-brand/10 shadow-[0_0_0_1px_hsl(25_82%_54%/0.45)]'
                    : isUnsupported
                      ? 'cursor-not-allowed border-border bg-secondary/60 opacity-60'
                      : 'border-border bg-secondary hover:border-border-strong hover:bg-panel'
                )}
              >
                <div className="flex items-start gap-2.5">
                  <div
                    className={cn(
                      'flex size-8 shrink-0 items-center justify-center rounded-lg border',
                      isSelected && !isUnsupported
                        ? 'border-brand/60 bg-brand/20'
                        : 'border-border bg-primary'
                    )}
                  >
                    <AgentIcon agent={info.executor} className="size-4" />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="truncate text-lg font-semibold leading-tight text-high">
                      {getAgentName(info.executor)}
                    </div>
                    <code className="mt-0.5 block truncate font-ibm-plex-mono text-sm leading-tight text-low">
                      {info.executor}
                    </code>
                  </div>

                  <span
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-sm leading-none whitespace-nowrap',
                      statusConfig.pillClass
                    )}
                  >
                    <span
                      className={cn(
                        'size-1.5 rounded-full',
                        statusConfig.dotClass
                      )}
                      aria-hidden="true"
                    />
                    {t(statusConfig.labelKey)}
                  </span>
                </div>

                <p className="mt-2.5 line-clamp-2 text-base leading-snug text-normal">
                  {getDescription(info)}
                </p>

                <div className="mt-auto flex items-center justify-between gap-2 pt-2.5 text-sm text-low">
                  {isUnsupported ? (
                    <span className="inline-flex items-center gap-1.5 text-low">
                      <span aria-hidden="true">○</span>
                      {t(
                        'spawnOrchestrator.executorSelector.captainUnsupported'
                      )}
                    </span>
                  ) : info.installed ? (
                    <span className="inline-flex items-center gap-1.5 text-brand">
                      <span aria-hidden="true">●</span>
                      {t('spawnOrchestrator.executorSelector.captainReady')}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-low">
                      <span aria-hidden="true">○</span>
                      {t(
                        'spawnOrchestrator.executorSelector.captainNotInstalled'
                      )}
                    </span>
                  )}

                  <span
                    className={cn(
                      isSelected && !isUnsupported
                        ? 'font-medium text-brand'
                        : 'text-low'
                    )}
                  >
                    {isUnsupported
                      ? t('spawnOrchestrator.executorSelector.unavailable')
                      : isSelected
                        ? t('spawnOrchestrator.executorSelector.selected')
                        : t('spawnOrchestrator.executorSelector.select')}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Footer summary */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-low">
        <span>
          {t('spawnOrchestrator.executorSelector.summary', {
            total: executors.length,
            supported: supportedCount,
          })}
        </span>
        <span className="font-ibm-plex-mono">
          {t('spawnOrchestrator.executorSelector.countChip', {
            shown: filteredExecutors.length,
            total: executors.length,
          })}
        </span>
      </div>
    </div>
  );
}
