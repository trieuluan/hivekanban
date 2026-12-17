import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowSquareOutIcon,
  ArrowsClockwiseIcon,
  ClipboardTextIcon,
  ClockIcon,
  LighthouseIcon,
  PauseIcon,
  WarningCircleIcon,
  WarningIcon,
} from '@phosphor-icons/react';
import { Tooltip } from '@vibe/ui/components/Tooltip';
import { cn } from '@/shared/lib/utils';
import type { PlanRunContinuation } from '@/shared/hooks/usePlanRuns';

export type ContinuationTier = 'auto' | 'warning' | 'error';

export function getContinuationTier(
  continuation: PlanRunContinuation
): ContinuationTier {
  switch (continuation) {
    case 'queued':
    case 'captain_review':
    case 'recheck':
    case 'reviewing':
      return 'auto';
    case 'watcher_off':
    case 'budget':
    case 'overdue':
    case 'stopped':
    case 'awaiting_plan':
    case 'blocked':
    case 'unconfirmed':
    case 'awaiting_owner':
      return 'warning';
    case 'turn_failed':
      return 'error';
  }
}

export function resolveVisibleContinuation(options: {
  continuation?: PlanRunContinuation | null;
  isTerminalStatus: boolean;
  suppressAwaitingPlan: boolean;
}): PlanRunContinuation | null {
  const { continuation, isTerminalStatus, suppressAwaitingPlan } = options;
  if (!continuation || isTerminalStatus) return null;
  if (continuation === 'awaiting_plan' && suppressAwaitingPlan) return null;
  return continuation;
}

export interface CaptainContinuationStripProps {
  summary?: string | null;
  continuation: PlanRunContinuation;
  onAction?: (continuation: PlanRunContinuation) => void;
  onViewSubIssues?: () => void;
  compact?: boolean;
  className?: string;
}

interface ContinuationPresentation {
  fullText: string;
  shortText: string;
  actionLabel: string;
  isViewSubIssuesAction: boolean;
  icon: ReactNode;
  surfaceClass: string;
}

export function CaptainContinuationStrip({
  summary,
  continuation,
  onAction,
  onViewSubIssues,
  compact = false,
  className,
}: CaptainContinuationStripProps) {
  const { t } = useTranslation('common');
  const tier = getContinuationTier(continuation);

  const openCaptainLabel = t('continuation.action.openCaptain');
  const startCaptainLabel = t('continuation.action.startCaptain');
  const viewSubIssuesLabel = t('continuation.action.viewSubIssues');

  const getPresentation = (): ContinuationPresentation => {
    switch (continuation) {
      case 'captain_review':
        return {
          fullText: t('continuation.captain_review'),
          shortText: t('continuation.short.captain_review'),
          actionLabel: openCaptainLabel,
          isViewSubIssuesAction: false,
          icon: (
            <span
              className="inline-flex size-3.5 shrink-0 items-center justify-center"
              aria-hidden="true"
            >
              <span className="size-2 rounded-full bg-indigo-400 animate-pulse motion-reduce:animate-none" />
            </span>
          ),
          surfaceClass:
            'border-indigo-500/35 bg-indigo-500/10 text-indigo-200 hover:border-indigo-400/50 hover:bg-indigo-500/15',
        };
      case 'reviewing':
        return {
          fullText: t('continuation.reviewing'),
          shortText: t('continuation.short.reviewing'),
          actionLabel: openCaptainLabel,
          isViewSubIssuesAction: false,
          icon: (
            <span
              className="inline-flex size-3.5 shrink-0 items-center justify-center"
              aria-hidden="true"
            >
              <span className="size-2 rounded-full bg-sky-400 animate-pulse motion-reduce:animate-none" />
            </span>
          ),
          surfaceClass:
            'border-sky-500/35 bg-sky-500/10 text-sky-200 hover:border-sky-400/50 hover:bg-sky-500/15',
        };
      case 'recheck':
        return {
          fullText: t('continuation.recheck'),
          shortText: t('continuation.short.recheck'),
          actionLabel: openCaptainLabel,
          isViewSubIssuesAction: false,
          icon: (
            <ArrowsClockwiseIcon
              className="size-3.5 shrink-0 text-sky-400"
              weight="bold"
            />
          ),
          surfaceClass:
            'border-border/75 bg-secondary/55 text-normal hover:border-border hover:bg-secondary/90 hover:text-high',
        };
      case 'queued':
        return {
          fullText: t('continuation.queued'),
          shortText: t('continuation.short.queued'),
          actionLabel: openCaptainLabel,
          isViewSubIssuesAction: false,
          icon: (
            <ClockIcon className="size-3.5 shrink-0 text-low" weight="bold" />
          ),
          surfaceClass:
            'border-border/75 bg-secondary/55 text-normal hover:border-border hover:bg-secondary/90 hover:text-high',
        };
      case 'watcher_off':
        return {
          fullText: t('continuation.watcher_off'),
          shortText: t('continuation.short.watcher_off'),
          actionLabel: startCaptainLabel,
          isViewSubIssuesAction: false,
          icon: (
            <PauseIcon
              className="size-3.5 shrink-0 text-amber-300"
              weight="fill"
            />
          ),
          surfaceClass:
            'border-amber-500/35 bg-amber-500/10 text-amber-200 hover:border-amber-400/55 hover:bg-amber-500/15',
        };
      case 'stopped':
        return {
          fullText: t('continuation.stopped'),
          shortText: t('continuation.short.stopped'),
          actionLabel: openCaptainLabel,
          isViewSubIssuesAction: false,
          icon: (
            <PauseIcon
              className="size-3.5 shrink-0 text-amber-300"
              weight="fill"
            />
          ),
          surfaceClass:
            'border-amber-500/35 bg-amber-500/10 text-amber-200 hover:border-amber-400/55 hover:bg-amber-500/15',
        };
      case 'budget':
        return {
          fullText: t('continuation.budget'),
          shortText: t('continuation.short.budget'),
          actionLabel: openCaptainLabel,
          isViewSubIssuesAction: false,
          icon: (
            <WarningIcon
              className="size-3.5 shrink-0 text-amber-300"
              weight="bold"
            />
          ),
          surfaceClass:
            'border-amber-500/35 bg-amber-500/10 text-amber-200 hover:border-amber-400/55 hover:bg-amber-500/15',
        };
      case 'overdue':
        return {
          fullText: t('continuation.overdue'),
          shortText: t('continuation.short.overdue'),
          actionLabel: openCaptainLabel,
          isViewSubIssuesAction: false,
          icon: (
            <WarningIcon
              className="size-3.5 shrink-0 text-amber-300"
              weight="bold"
            />
          ),
          surfaceClass:
            'border-amber-500/35 bg-amber-500/10 text-amber-200 hover:border-amber-400/55 hover:bg-amber-500/15',
        };
      case 'awaiting_plan':
        return {
          fullText: t('continuation.awaiting_plan'),
          shortText: t('continuation.short.awaiting_plan'),
          actionLabel: onViewSubIssues ? viewSubIssuesLabel : openCaptainLabel,
          isViewSubIssuesAction: Boolean(onViewSubIssues),
          icon: (
            <ClipboardTextIcon
              className="size-3.5 shrink-0 text-amber-300"
              weight="bold"
            />
          ),
          surfaceClass:
            'border-amber-500/35 bg-amber-500/10 text-amber-200 hover:border-amber-400/55 hover:bg-amber-500/15',
        };
      case 'blocked':
      case 'awaiting_owner':
      case 'unconfirmed':
        return {
          fullText: t(`continuation.${continuation}`),
          shortText: t(`continuation.short.${continuation}`),
          actionLabel: openCaptainLabel,
          isViewSubIssuesAction: false,
          icon: (
            <WarningCircleIcon
              className="size-3.5 shrink-0 text-amber-300"
              weight="fill"
            />
          ),
          surfaceClass:
            'border-amber-500/40 bg-amber-500/10 text-amber-200 hover:border-amber-400/60 hover:bg-amber-500/15',
        };
      case 'turn_failed':
        return {
          fullText: t('continuation.turn_failed'),
          shortText: t('continuation.short.turn_failed'),
          actionLabel: openCaptainLabel,
          isViewSubIssuesAction: false,
          icon: (
            <WarningCircleIcon
              className="size-3.5 shrink-0 text-rose-300"
              weight="fill"
            />
          ),
          surfaceClass:
            'border-rose-500/40 bg-rose-500/10 text-rose-200 hover:border-rose-400/60 hover:bg-rose-500/15',
        };
    }
  };

  const presentation = getPresentation();
  const canAct = Boolean(
    (continuation === 'awaiting_plan' && onViewSubIssues) || onAction
  );

  const handleActivate = () => {
    if (continuation === 'awaiting_plan' && onViewSubIssues) {
      onViewSubIssues();
      return;
    }
    onAction?.(continuation);
  };

  const handleClick = (e: MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    if (canAct) {
      handleActivate();
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (!canAct) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      handleActivate();
    }
  };

  const baseClass = cn(
    'group/captain flex w-full min-w-0 items-center justify-between gap-2 rounded border text-left transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand',
    compact ? 'px-2 py-1 text-[11px]' : 'px-2 py-1.5 text-xs',
    presentation.surfaceClass,
    canAct && 'cursor-pointer',
    className
  );

  const innerContent = (
    <>
      <span className="flex min-w-0 flex-1 items-center gap-1.5 font-medium">
        {presentation.icon}
        <span
          className={cn(
            tier === 'auto' || compact
              ? 'truncate'
              : 'line-clamp-2 break-words leading-snug'
          )}
        >
          {presentation.shortText}
        </span>
      </span>
      {canAct && tier === 'auto' && (
        <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-border/70 bg-primary/55 px-1.5 py-0.5 text-[10px] font-medium text-low transition-colors group-hover/captain:border-border group-hover/captain:text-high">
          <LighthouseIcon className="size-3 shrink-0" weight="duotone" />
          <ArrowSquareOutIcon className="size-2.5 shrink-0" weight="bold" />
        </span>
      )}
      {canAct && tier === 'warning' && (
        <span className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-400/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200 transition-colors group-hover/captain:bg-amber-500/25">
          <span>{presentation.actionLabel}</span>
          {!presentation.isViewSubIssuesAction && (
            <ArrowSquareOutIcon className="size-2.5 shrink-0" weight="bold" />
          )}
        </span>
      )}
      {canAct && tier === 'error' && (
        <span className="inline-flex shrink-0 items-center gap-1 rounded border border-rose-400/45 bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-100 transition-colors group-hover/captain:bg-rose-500/30">
          <span>{presentation.actionLabel}</span>
          <ArrowSquareOutIcon className="size-2.5 shrink-0" weight="bold" />
        </span>
      )}
    </>
  );

  const triggerEl = canAct ? (
    <button
      type="button"
      onClick={handleClick}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={handleKeyDown}
      data-testid="captain-continuation-strip"
      data-continuation={continuation}
      data-continuation-tier={tier}
      className={baseClass}
    >
      {innerContent}
    </button>
  ) : (
    <div
      role="status"
      data-testid="captain-continuation-strip"
      data-continuation={continuation}
      data-continuation-tier={tier}
      className={baseClass}
    >
      {innerContent}
    </div>
  );

  return (
    <Tooltip
      side="top"
      content={
        summary
          ? presentation.fullText + ' · ' + summary
          : presentation.fullText
      }
    >
      {triggerEl}
    </Tooltip>
  );
}
