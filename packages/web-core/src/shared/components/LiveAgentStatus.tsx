import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ElapsedTime } from '@vibe/ui/components/AgentActivityIndicator';
import type { ComputerSession } from '@vibe/ui/lib/computerUse.d';
import { getDesktopBridge } from '@/shared/lib/platform';
import { executionProcessesApi } from '@/shared/lib/api';
import { useWakeStatus } from '@/shared/hooks/useWakeStatus';
import { turnLabel, type LiveTurn } from './liveTurn';

type Props = { turn: LiveTurn; captain?: boolean };

function ComputerSessionLink({ execution }: { execution: string }) {
  const { t } = useTranslation('tasks');
  const pip = getDesktopBridge()?.computerPip;
  const [session, setSession] = useState<ComputerSession | null>(null);
  useEffect(() => {
    if (!pip) return;
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void pip
        .session(execution)
        .catch(() => null)
        .then((next) => {
          if (revision === current) setSession(next);
        });
    };
    const unsubscribe = pip.onChange((changed) => {
      if (changed === execution) refresh();
    });
    refresh();
    return () => {
      revision++;
      unsubscribe();
    };
  }, [pip, execution]);
  if (!pip || !session) return null;
  const show = async () => {
    const opened = await pip.show(execution, session.id).catch(() => false);
    if (!opened)
      setSession((current) => (current?.id === session.id ? null : current));
  };
  return (
    <div className="mt-2 flex items-center gap-2 border-t border-border pt-2">
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium" title={session.name}>
          Computer Use · {session.name}
        </div>
        <div className="text-low">
          {session.control
            ? t('settings:settings.computerUse.control')
            : t('settings:settings.computerUse.observe')}
        </div>
      </div>
      <button
        type="button"
        onClick={show}
        className="shrink-0 rounded px-1.5 py-1 font-medium text-brand hover:bg-brand/10 focus-visible:outline-brand"
      >
        {t('liveTurn.openPip')} ↗
      </button>
    </div>
  );
}

function CurrentWork({ turn }: Props) {
  const { t } = useTranslation('tasks');
  const { activity, inference } = turn;
  if (!activity && !inference) return null;
  return (
    <span className="flex w-full min-w-0 flex-col gap-0.5 text-high">
      {activity && (
        <span className="flex min-w-0 items-center justify-between gap-2">
          <span className="truncate">
            {t(`liveTurn.activity.${activity.kind}`)}
            {activity.tool && ' · ' + activity.tool}
          </span>
          <span className="shrink-0 font-mono tabular-nums">
            <ElapsedTime startedAt={activity.since} />
          </span>
        </span>
      )}
      {inference && (
        <span className="flex min-w-0 items-center justify-between gap-2">
          <span className="truncate">
            {t(
              inference.receiving
                ? 'liveTurn.activity.receiving'
                : 'liveTurn.activity.model'
            )}
          </span>
          <span className="shrink-0 font-mono tabular-nums">
            <ElapsedTime startedAt={inference.since} />
          </span>
        </span>
      )}
    </span>
  );
}

function BuildEnvironment({ turn }: Props) {
  const { t } = useTranslation('tasks');
  const hints = turn.build_hints;
  const tool = turn.activity?.tool;
  if (!hints || !tool) return null;
  const override = {
    Rust: hints.cargo_target_override,
    Go: hints.go_cache_override,
    JS: hints.node_cache_override,
    Python: hints.python_cache_override,
  }[tool];
  if (override == null) return null;
  return (
    <div className="mt-2 space-y-1 border-t border-border pt-2">
      <div className="font-medium text-high">
        {t('liveTurn.cache.heading')} · {tool}
      </div>
      {tool === 'Rust' && (
        <div>RUSTC_WRAPPER · {t(`liveTurn.cache.${hints.rust_wrapper}`)}</div>
      )}
      <div>
        {tool === 'Rust' ? 'Cargo target' : t('liveTurn.cache.directory')} ·{' '}
        {t(override ? 'liveTurn.cache.override' : 'liveTurn.cache.delegated')}
      </div>
      <p className="text-low">{t('liveTurn.cache.note')}</p>
    </div>
  );
}

function RunDetails({
  turn,
  captain,
  details,
}: Props & { details?: (string | null)[] }) {
  const { t } = useTranslation('tasks');
  const { agent, phase } = turnLabel(turn, captain);
  const { data } = useQuery({
    queryKey: ['processDetails', turn.process_id, 'running'],
    queryFn: () => executionProcessesApi.getDetails(turn.process_id),
    staleTime: 5000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const combo = data?.hive_router ? data.combo : null;
  const models = data?.observed_models?.filter(
    (m) => !combo || (m !== combo && m.replace(/-r\d+$/, '') !== combo)
  );
  const rows: [string, ReactNode][] = [
    ['Agent', agent],
    [
      t('liveTurn.phase'),
      [phase, captain ? t('captain.title') : 'Crew']
        .filter(Boolean)
        .join(' · '),
    ],
    ['Profile', turn.profile || 'DEFAULT'],
    [
      t('liveTurn.connection'),
      data?.hive_router == null
        ? '—'
        : data.hive_router
          ? 'HiveRouter'
          : t('liveTurn.direct'),
    ],
    ['Combo', combo],
    models?.length
      ? [t('liveTurn.model'), models.join(', ')]
      : data?.configured_model
        ? [t('liveTurn.configuredModel'), data.configured_model]
        : [t('liveTurn.model'), '—'],
    [t('liveTurn.elapsed'), <ElapsedTime startedAt={turn.started_at} />],
  ];
  return (
    <>
      <div className="mb-2 border-b border-border pb-2 font-medium text-high">
        {t('liveTurn.details')}
        {phase && ' · ' + phase}
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
        {rows
          .filter(([, value]) => value != null)
          .map(([name, value]) => (
            <div className="contents" key={name}>
              <dt className="text-low">{name}</dt>
              <dd className="text-right [overflow-wrap:anywhere]">
                {name === 'Combo' ? (
                  <span className="rounded bg-brand/10 px-1.5 py-0.5 text-brand">
                    {value}
                  </span>
                ) : (
                  value
                )}
              </dd>
            </div>
          ))}
      </dl>
      <CurrentWork turn={turn} />
      {details?.some(Boolean) && (
        <div className="mt-2 max-h-32 space-y-1 overflow-y-auto border-t border-border pt-2 [overflow-wrap:anywhere]">
          {details.map((text) => text && <div key={text}>{text}</div>)}
        </div>
      )}
      <BuildEnvironment turn={turn} />
      <ComputerSessionLink key={turn.process_id} execution={turn.process_id} />
    </>
  );
}

// One-line current step for the workspace chat; details stay in the popover.
function CurrentStep({ turn }: Props) {
  const { t } = useTranslation('tasks');
  const { activity, inference } = turn;
  const step = activity ?? inference;
  if (!step) return null;
  const kind = activity?.kind ?? (inference?.receiving ? 'receiving' : 'model');
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="truncate text-high">
        <span className="hidden @[640px]:inline">· </span>
        {t(`liveTurn.activity.${kind}`)}
        {activity?.tool && ' · ' + activity.tool}
      </span>
      <span className="shrink-0 font-ibm-plex-mono text-xs tabular-nums text-high">
        <ElapsedTime startedAt={step.since} />
      </span>
    </span>
  );
}

export function LiveAgentStatus({
  turn,
  captain,
  fallback,
  card,
  line,
  details,
  contextPercent,
}: Props & {
  line?: boolean;
  /** Row content that narrow chats hide. */
  details?: (string | null)[];
  fallback?: string;
  card?: boolean;
  contextPercent?: number | null;
}) {
  const { t } = useTranslation('tasks');
  const wake = useWakeStatus();
  const { label, phase } = turnLabel(turn, captain);
  const [mode, setMode] = useState<'preview' | 'pinned' | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const timer = useRef<number>();
  const clear = () => window.clearTimeout(timer.current);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  function leave() {
    clear();
    timer.current = window.setTimeout(
      () => setMode((current) => (current === 'preview' ? null : current)),
      150
    );
  }
  return (
    <Popover.Root
      open={!!mode}
      onOpenChange={(open) => {
        clear();
        setMode(open ? 'pinned' : null);
      }}
    >
      <Popover.Anchor asChild>
        <button
          ref={anchor}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={!!mode}
          className={`flex min-w-0 flex-col items-start gap-0.5 text-left hover:underline focus-visible:outline-brand ${card ? 'flex-1' : ''}`}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Tab' && !e.shiftKey) {
              const action = content.current?.querySelector('button');
              if (action) {
                e.preventDefault();
                action.focus();
              }
            }
          }}
          onMouseEnter={() => {
            clear();
            timer.current = window.setTimeout(
              () => setMode((current) => current ?? 'preview'),
              250
            );
          }}
          onMouseLeave={leave}
          onFocus={() => {
            clear();
            setMode((current) => current ?? 'preview');
          }}
          onBlur={(e) => {
            if (!content.current?.contains(e.relatedTarget)) leave();
          }}
          onClick={(e) => {
            e.stopPropagation();
            clear();
            setMode((current) => (current === 'pinned' ? null : 'pinned'));
          }}
        >
          <span
            className={
              line
                ? 'flex min-w-0 max-w-full flex-col @[640px]:flex-row @[640px]:items-center @[640px]:gap-1.5'
                : 'flex min-w-0 max-w-full items-center gap-1.5'
            }
          >
            <span className={line ? 'flex min-w-0 gap-1.5' : 'contents'}>
              <span className={line ? 'min-w-0 truncate' : 'truncate'}>
                {wake ? (
                  t(`liveTurn.${wake}`)
                ) : !line && !phase && fallback ? (
                  fallback
                ) : (
                  <>
                    {captain && (
                      <span className="hidden @[360px]:inline">
                        {t('captain.title')} ·{' '}
                      </span>
                    )}
                    {label}
                  </>
                )}
              </span>
              {card && (
                <span className="shrink-0 tabular-nums">
                  · {!phase && t('common:workspaces.running') + ' '}
                  <ElapsedTime startedAt={turn.started_at} />
                </span>
              )}
              {line && (
                <span className="shrink-0 tabular-nums">
                  · <ElapsedTime startedAt={turn.started_at} />
                </span>
              )}
              {contextPercent != null && (
                <span className="truncate">· Context {contextPercent}%</span>
              )}
            </span>
            {line && !wake && <CurrentStep turn={turn} />}
          </span>
          {card && !wake && <CurrentWork turn={turn} />}
        </button>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          ref={content}
          onFocus={clear}
          onBlur={leave}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
            if (e.key === 'Tab' && e.shiftKey) {
              e.preventDefault();
              anchor.current?.focus();
            }
          }}
          aria-label={t('liveTurn.details')}
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={10}
          className="z-[100] w-72 max-w-[90vw] rounded-lg border border-border bg-panel p-3 text-xs text-normal shadow-xl"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            if (e.target instanceof Node && anchor.current?.contains(e.target))
              e.preventDefault();
          }}
          onMouseEnter={clear}
          onMouseLeave={leave}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <RunDetails turn={turn} captain={captain} details={details} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
