import { useTranslation } from 'react-i18next';
import { LockIcon, ArrowRightIcon } from '@phosphor-icons/react';
import {
  eligible,
  type McpGroup,
  type useMcpProcesses,
} from '@/shared/hooks/useMcpProcesses';

export function McpStop({
  groups,
  manager,
  bulk = false,
}: {
  groups: McpGroup[];
  manager: ReturnType<typeof useMcpProcesses>;
  bulk?: boolean;
}) {
  const { t } = useTranslation('common');
  const count = eligible(groups).length;
  if (!count) return null;
  return (
    <button
      type="button"
      disabled={manager.busy}
      onClick={() => void manager.stop(groups)}
      className="shrink-0 whitespace-nowrap rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
    >
      {t(bulk ? 'mcp.bulk' : 'mcp.stop', { count })}
    </button>
  );
}
export function McpStatus({ state }: { state: McpGroup['state'] }) {
  const { t } = useTranslation('common');
  return (
    <span
      className={
        'inline-flex w-fit items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-2xs font-medium ' +
        (state === 'idle'
          ? 'border-brand/25 bg-brand/10 text-brand'
          : state === 'active'
            ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
            : 'border-border bg-primary text-low')
      }
    >
      {state === 'unknown' && <LockIcon />}
      {t('mcp.' + state)}
    </span>
  );
}
export function elapsed(start: number) {
  const mins = Math.max(0, Math.floor((Date.now() / 1000 - start) / 60));
  return mins >= 1440
    ? Math.floor(mins / 1440) + 'd ' + Math.floor((mins % 1440) / 60) + 'h'
    : mins >= 60
      ? Math.floor(mins / 60) + 'h ' + (mins % 60) + 'm'
      : mins + 'm';
}
export function McpDetails({ groups }: { groups: McpGroup[] }) {
  const { t } = useTranslation('common');
  return (
    <div className="space-y-1 text-xs leading-5 text-low">
      {Array.from(new Set(groups.map((g) => g.state))).map((state) => (
        <div key={state}>
          <p>{t('mcp.help.' + state)}</p>
          {groups
            .filter((g) => g.state === state)
            .map((g) => (
              <div
                className="flex flex-wrap items-center gap-1.5 py-0.5"
                key={g.launcher}
              >
                <code className="rounded border border-border bg-primary px-1 text-normal">
                  {g.supervised ? 'HiveDeck' : 'npm'} · PID {g.launcher}
                </code>
                <ArrowRightIcon />
                <code className="rounded border border-border bg-primary px-1 text-normal">
                  {g.supervised ? 'MCP' : 'node'} · PID {g.child}
                </code>
                <span>
                  {elapsed(g.started)} · {Math.round(g.kib / 1024)} MiB
                </span>
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}
