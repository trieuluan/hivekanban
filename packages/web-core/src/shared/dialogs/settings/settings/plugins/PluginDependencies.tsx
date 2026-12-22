import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { InstalledPlugin, DependencyStatus } from 'shared/types';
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
}: {
  check: ReturnType<typeof useDependencies>;
  onOpen?: (name: string) => void;
}) {
  const { t } = useTranslation('settings');
  if (!check.needed) return null;
  const { rows } = check;
  const labels: Record<string, string> = {
    missing: t('settings.plugins.deps.missing'),
    version: t('settings.plugins.deps.version'),
    credentials: t('settings.plugins.deps.credentials'),
    disabled: t('settings.plugins.deps.disabled'),
    ambiguous: t('settings.plugins.deps.ambiguous'),
  };
  return (
    <section className="space-y-2 text-sm" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-medium text-high">
          {t('settings.plugins.deps.title')}
        </h4>
        <button
          type="button"
          className="text-xs text-brand hover:underline disabled:text-low"
          disabled={rows === undefined}
          onClick={check.retry}
        >
          {rows === undefined
            ? t('settings.plugins.deps.checking')
            : t('settings.plugins.deps.retry')}
        </button>
      </div>
      {rows === null && (
        <p className="text-error">{t('settings.plugins.deps.error')}</p>
      )}
      <ul className="divide-y divide-border">
        {rows?.map(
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
            return (
              <li
                key={d.kind + '-' + d.name}
                className="py-2 break-words [overflow-wrap:anywhere]"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <span className="min-w-0 text-normal">
                    <strong className="font-medium text-high">{d.name}</strong>{' '}
                    {d.version}{' '}
                    <span className="text-xs text-low">
                      ·{' '}
                      {d.kind === 'system'
                        ? t('settings.plugins.deps.system')
                        : d.kind === 'mcp'
                          ? 'MCP'
                          : 'Skill'}
                      {d.optional &&
                        ' · ' + t('settings.plugins.deps.optional')}
                    </span>
                  </span>
                  <span
                    className={
                      ready
                        ? 'text-success'
                        : d.optional
                          ? 'text-warning'
                          : 'text-error'
                    }
                  >
                    {ready
                      ? d.kind === 'system'
                        ? t('settings.plugins.deps.ready')
                        : t('settings.plugins.deps.reused')
                      : labels[status]}
                  </span>
                </div>
                <div className="text-xs text-low">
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
                  )}{' '}
                  {version} {scope && ' · ' + scope}
                </div>
              </li>
            );
          }
        )}
      </ul>
      {rows && check.blocked && (
        <p className="text-xs text-low">{t('settings.plugins.deps.help')}</p>
      )}
    </section>
  );
}
