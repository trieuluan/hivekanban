import { useSyncExternalStore } from 'react';
import { WarningIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';
import { ThinkingIndicator } from './ThinkingIndicator';

export const AGENT_STALE_AFTER_MS = 10 * 60 * 1000;

export interface AgentActivity {
  /** Epoch ms the running process started. */
  startedAt: number;
  /** Epoch ms of the newest entry (falls back to startedAt). */
  lastActivityAt: number;
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`;
}

export function isStale(
  activity: AgentActivity,
  now: number,
  thresholdMs = AGENT_STALE_AFTER_MS
): boolean {
  return now - activity.lastActivityAt >= thresholdMs;
}

// One local clock for all visible timers. No card or board data is fetched here.
const listeners = new Set<() => void>();
let interval: number | undefined;
let now = Date.now();
function subscribe(listener: () => void) {
  if (!listeners.size) {
    now = Date.now();
    interval = window.setInterval(() => {
      now = Date.now();
      listeners.forEach((notify) => notify());
    }, 1000);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.clearInterval(interval);
  };
}
const snapshot = () => now;
function useClock() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function ElapsedTime({ startedAt }: { startedAt: string }) {
  const current = useClock();
  const start = Date.parse(startedAt);
  return Number.isFinite(start)
    ? formatElapsed(current - start).padStart(5, '0')
    : '—';
}

/** Elapsed run time + time since last entry; warns when the agent is silent. */
export function AgentActivityIndicator({
  activity,
  compact = false,
  hideElapsed = false,
  className,
}: {
  activity: AgentActivity;
  compact?: boolean;
  /** The caller already shows the run time. */
  hideElapsed?: boolean;
  className?: string;
}) {
  const { t } = useTranslation('tasks');
  const now = useClock();
  const elapsed = formatElapsed(now - activity.startedAt);
  const minutesAgo = Math.max(
    0,
    Math.floor((now - activity.lastActivityAt) / 60000)
  );
  const stale = isStale(activity, now);
  const lastActivityLabel =
    minutesAgo < 1
      ? t('conversation.activity.lastActivityNow')
      : t('conversation.activity.lastActivity', { count: minutesAgo });
  const detailLabel = `${t('conversation.activity.elapsed', { elapsed })} · ${lastActivityLabel}`;

  if (compact) {
    return (
      <span
        title={
          stale
            ? `${detailLabel} · ${t('conversation.activity.unresponsive')}`
            : detailLabel
        }
        className={cn(
          'inline-flex min-w-0 items-center gap-1.5 text-xs',
          stale ? 'text-warning' : 'text-low',
          className
        )}
      >
        {!hideElapsed && (
          <span aria-hidden="true" className="opacity-50">
            ·
          </span>
        )}
        {!stale && <ThinkingIndicator />}
        {!hideElapsed && (
          <span className="font-ibm-plex-mono tabular-nums">
            {elapsed.padStart(5, '0')}
          </span>
        )}
        {stale && (
          <span role="status" className="flex shrink-0 items-center gap-1">
            <WarningIcon aria-hidden="true" className="size-icon-xs" />
            <span
              className={cn(
                'truncate',
                // Narrow crew rows keep the icon; the text stays readable
                // to screen readers and in the tooltip.
                hideElapsed && 'sr-only @[640px]:not-sr-only'
              )}
            >
              {t('conversation.activity.unresponsive')}
            </span>
          </span>
        )}
      </span>
    );
  }

  return (
    <span
      className={cn(
        'flex min-w-0 items-center gap-1 text-xs',
        stale ? 'text-warning' : 'text-low',
        className
      )}
    >
      <span className="truncate">{detailLabel}</span>
      {stale && (
        <span role="status" className="flex shrink-0 items-center gap-1">
          <WarningIcon aria-hidden="true" className="size-icon-xs" />
          {t('conversation.activity.unresponsive')}
        </span>
      )}
    </span>
  );
}
