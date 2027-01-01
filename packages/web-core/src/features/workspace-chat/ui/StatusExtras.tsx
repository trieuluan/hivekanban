import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { parseBackgroundWait } from '@vibe/ui/lib/backgroundWait';

// What follows the beacon besides the turn: command, focus, waits.
export function StatusExtras({
  crew,
  hasStep,
  toolRunning,
  runningToolLabel,
  activeTurnFocus,
  backgroundWaitMessage,
  backgroundWait,
  isWaitingForModel,
  children,
}: {
  /** The crew turn already leads the row. */
  crew: boolean;
  /** Telemetry names the current step, so generic labels would repeat it. */
  hasStep: boolean;
  toolRunning: boolean;
  runningToolLabel: string | null;
  activeTurnFocus: string | null;
  backgroundWaitMessage: string | null;
  backgroundWait: ReturnType<typeof parseBackgroundWait>;
  isWaitingForModel: boolean;
  /** Shown when there is nothing else and no crew turn. */
  children: ReactNode;
}) {
  const { t } = useTranslation('tasks');
  if (toolRunning) {
    return (
      <>
        {activeTurnFocus && (
          <span className="hidden max-w-[220px] truncate text-normal/85 md:inline">
            {activeTurnFocus} ·
          </span>
        )}
        {!hasStep && (
          <span className="shrink-0">
            {runningToolLabel
              ? t('conversation.runningCommandInline')
              : t('conversation.runningCommand')}
          </span>
        )}
        {runningToolLabel && (
          <code
            className={`min-w-0 max-w-[240px] truncate rounded border border-white/[0.08] bg-white/[0.06] px-1.5 font-ibm-plex-mono text-xs text-normal sm:max-w-[360px] ${crew ? '@[640px]:py-0.5' : 'py-0.5'}`}
          >
            {runningToolLabel}
          </code>
        )}
      </>
    );
  }
  if (backgroundWaitMessage) {
    return (
      <span className="truncate">
        {backgroundWait
          ? t('conversation.waitingBackgroundTasks', {
              count: backgroundWait.count,
            }) + backgroundWait.suffix
          : backgroundWaitMessage}
      </span>
    );
  }
  if (activeTurnFocus) {
    return (
      <>
        <span className="truncate font-medium text-normal/90">
          {activeTurnFocus}
        </span>
        {isWaitingForModel && !hasStep && (
          <span className="hidden shrink-0 text-low sm:inline">
            · {t('conversation.waitingForModel')}
          </span>
        )}
      </>
    );
  }
  if (crew) return null;
  if (isWaitingForModel) {
    return (
      <span className="truncate">{t('conversation.waitingForModel')}</span>
    );
  }
  return children;
}
