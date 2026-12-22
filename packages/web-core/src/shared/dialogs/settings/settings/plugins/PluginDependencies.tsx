import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  InstalledPlugin,
  DependencyStatus,
  PluginDependency,
} from 'shared/types';
import {
  CheckCircleIcon,
  WarningCircleIcon,
  ArrowClockwiseIcon,
  TerminalWindowIcon,
  PlugIcon,
  StackIcon,
} from '@phosphor-icons/react';
import { DependencyInstall } from './DependencyInstall';
import { pluginsApi } from './pluginsApi';

export function useDependencies(plugin: InstalledPlugin | null) {
  const [revision, refresh] = useState(0);
  const [result, setResult] = useState<{
    plugin: InstalledPlugin;
    revision: number;
    rows: DependencyStatus[] | null;
  }>();
  const needed = !!plugin?.dependencies?.length;
  useEffect(() => {
    if (!plugin || !needed) return;
    let active = true;
    pluginsApi
      .dependencies(plugin)
      .then((rows) => {
        if (active) setResult({ plugin, revision, rows });
      })
      .catch(() => {
        if (active) setResult({ plugin, revision, rows: null });
      });
    return () => {
      active = false;
    };
  }, [needed, plugin, revision]);
  const rows =
    result?.plugin === plugin && result?.revision === revision
      ? result.rows
      : undefined;
  return {
    needed,
    rows,
    retry: () => refresh((n) => n + 1),
    blocked:
      needed &&
      (!rows ||
        rows.some((r) => !r.dependency.optional && r.status !== 'ready')),
  };
}

export function PluginDependencies({
  check,
  onOpen,
  onAdd,
  footerId,
}: {
  check: ReturnType<typeof useDependencies>;
  footerId?: string;
  onAdd?: (dependency: PluginDependency) => void;
  onOpen?: (name: string) => void;
}) {
  const { t } = useTranslation('settings');
  const [items, setItems] = useState<PluginDependency[]>();
  if (!check.needed) return null;
  const { rows } = check;
  const labels: Record<string, string> = {
    missing: t('settings.plugins.deps.missing'),
    version: t('settings.plugins.deps.version'),
    credentials: t('settings.plugins.deps.credentials'),
    disabled: t('settings.plugins.deps.disabled'),
    ambiguous: t('settings.plugins.deps.ambiguous'),
  };
  const required = rows?.filter((r) => !r.dependency.optional) ?? [];
  const pending = required.filter((r) => r.status !== 'ready');
  const system = pending
    .filter((r) => r.dependency.kind === 'system')
    .map((r) => r.dependency);
  const action =
    'shrink-0 rounded-md border border-border bg-panel px-2.5 py-1.5 text-xs font-medium text-high hover:bg-secondary';
  return (
    <section
      className="space-y-3 text-sm"
      aria-label={t('settings.plugins.deps.title')}
    >
      {rows && (
        <div
          role="status"
          className={
            'flex items-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-medium ' +
            (pending.length
              ? 'border-error/30 bg-error/10 text-error'
              : 'border-success/30 bg-success/10 text-success')
          }
        >
          {pending.length ? (
            <WarningCircleIcon size={16} />
          ) : (
            <CheckCircleIcon size={16} />
          )}
          {pending.length
            ? t('settings.plugins.deps.pending', { count: pending.length })
            : t('settings.plugins.deps.satisfied')}
        </div>
      )}
      {!rows && (
        <div className="flex justify-between">
          <span className="text-error">
            {rows === null ? t('settings.plugins.deps.error') : null}
          </span>
          <button
            type="button"
            className="text-xs text-brand"
            onClick={check.retry}
            disabled={rows === undefined}
          >
            {t(
              rows === undefined
                ? 'settings.plugins.deps.checking'
                : 'settings.plugins.deps.retry'
            )}
          </button>
        </div>
      )}
      {[required, rows?.filter((r) => r.dependency.optional) ?? []].map(
        (group, index) =>
          group.length ? (
            <div key={index}>
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <h4 className="font-semibold text-high">
                  {t(
                    index
                      ? 'settings.plugins.deps.optional'
                      : 'settings.plugins.deps.required'
                  )}
                </h4>
                <span className="text-xs text-low">
                  {index
                    ? t('settings.plugins.deps.later')
                    : required.length - pending.length + '/' + required.length}
                </span>
                {(!index || !required.length) && (
                  <button
                    type="button"
                    className="ml-auto flex items-center gap-1 text-xs text-brand hover:underline"
                    onClick={check.retry}
                  >
                    <ArrowClockwiseIcon size={14} />
                    {t('settings.plugins.deps.retry')}
                  </button>
                )}
              </div>
              <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-secondary/30">
                {group.map(
                  ({
                    dependency: d,
                    installed_version: version,
                    status,
                    roles,
                    boards,
                    clis,
                    on_demand,
                  }) => {
                    const scope = [
                      roles.join(', '),
                      boards.join(', '),
                      clis.join(', '),
                      on_demand ? t('settings.plugins.deps.onDemand') : '',
                    ]
                      .filter(Boolean)
                      .join(' · ');
                    const ready = status === 'ready';
                    const sys = d.kind === 'system';
                    const Icon = sys
                      ? TerminalWindowIcon
                      : d.kind === 'mcp'
                        ? PlugIcon
                        : StackIcon;
                    const kind = sys
                      ? t('settings.plugins.deps.system')
                      : d.kind === 'mcp'
                        ? 'MCP'
                        : 'Skill';
                    return (
                      <li
                        className="flex flex-wrap items-center gap-2 p-3"
                        key={d.kind + d.name}
                      >
                        <span className="rounded-md bg-panel p-2 text-normal">
                          <Icon size={18} />
                        </span>
                        <div className="min-w-0 flex-1 basis-32 [overflow-wrap:anywhere]">
                          <strong className="font-medium text-high">
                            {d.name}
                          </strong>{' '}
                          <span className="text-xs text-low">{d.version}</span>
                          <div className="text-xs text-low">
                            {[kind, version, scope].filter(Boolean).join(' · ')}{' '}
                            {onOpen && d.provider && version ? (
                              <button
                                type="button"
                                className="text-brand hover:underline"
                                onClick={() => onOpen(d.provider!)}
                              >
                                {d.provider}
                              </button>
                            ) : (
                              d.provider
                            )}
                          </div>
                          {d.name === 'elevenlabs' &&
                            d.optional &&
                            d.kind === 'mcp' && (
                              <p className="mt-1 text-xs text-low">
                                {t('settings.plugins.deps.direct')}
                              </p>
                            )}
                        </div>
                        <span
                          className={
                            'flex items-center gap-1 text-xs ' +
                            (ready
                              ? 'text-success'
                              : d.optional
                                ? 'text-low'
                                : 'text-error')
                          }
                        >
                          {ready && <CheckCircleIcon size={15} />}
                          {ready
                            ? t(
                                sys
                                  ? 'settings.plugins.deps.ready'
                                  : 'settings.plugins.deps.reused'
                              )
                            : labels[status]}
                        </span>
                        {sys &&
                        !ready &&
                        (index || !footerId || system.length > 1) ? (
                          <button
                            type="button"
                            className={action}
                            onClick={() => setItems([d])}
                          >
                            {t('settings.plugins.deps.add')}
                          </button>
                        ) : null}
                        {!sys && status === 'missing' && !version && onAdd && (
                          <button
                            type="button"
                            className={action}
                            onClick={() => onAdd(d)}
                          >
                            {t('settings.plugins.deps.add')}
                          </button>
                        )}
                        {!sys && !ready && d.provider && version && onOpen && (
                          <button
                            type="button"
                            className={action}
                            onClick={() => onOpen(d.provider!)}
                          >
                            {t('settings.plugins.deps.manage')}
                          </button>
                        )}
                      </li>
                    );
                  }
                )}
              </ul>
            </div>
          ) : null
      )}
      {system.length > 0 &&
        (footerId ? (
          <form
            id={footerId}
            onSubmit={(e) => {
              e.preventDefault();
              setItems(system);
            }}
          />
        ) : system.length > 1 ? (
          <button
            type="button"
            className={action}
            onClick={() => setItems(system)}
          >
            {t('settings.plugins.deps.bulk')}
          </button>
        ) : null)}
      {items && (
        <DependencyInstall
          items={items}
          done={() => {
            setItems(undefined);
            check.retry();
          }}
        />
      )}
    </section>
  );
}
