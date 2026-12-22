import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { CubeIcon, SpinnerIcon } from '@phosphor-icons/react';
import { ConfirmDialog } from '@vibe/ui/components/ConfirmDialog';
import { pluginsApi, type ModelRow } from './pluginsApi';

export function showModel(
  row: Pick<ModelRow, 'stage' | 'spec'>,
  values: Record<string, unknown>
) {
  return (
    !!row.stage ||
    Object.entries(row.spec.when).every(([key, v]) => values[key] === v)
  );
}

export function PluginModels({
  name,
  enabled,
  values,
  onlyActive = false,
}: {
  name: string;
  enabled: boolean;
  onlyActive?: boolean;
  values: Record<string, unknown>;
}) {
  const { t } = useTranslation('settings');
  function stageLabel(
    stage: string | undefined,
    ready: boolean,
    installed: boolean
  ) {
    switch (stage) {
      case 'failed':
        return t('settings.plugins.models.failed');
      case 'runtime':
        return t('settings.plugins.models.runtime');
      case 'download':
        return t('settings.plugins.models.downloading');
      case 'verify':
        return t('settings.plugins.models.verify');
      case 'cancel':
        return t('settings.plugins.models.cancelling');
      default:
        if (ready) return t('settings.plugins.models.ready');
        return installed
          ? t('settings.plugins.models.update')
          : t('settings.plugins.models.missing');
    }
  }
  const [choice, setChoice] = useState('');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<ModelRow[]>([]);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await pluginsApi.models(name);
        if (!active) return;
        setError(false);
        setRows(next);
        if (next.some((x) => x.stage && x.stage !== 'failed'))
          timer = setTimeout(refresh, 750);
      } catch {
        if (active) setError(true);
      }
    }
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [name, revision]);
  async function act(row: ModelRow, action: 'install' | 'remove' | 'cancel') {
    if (action !== 'cancel') {
      const removing = action === 'remove';
      const result = await ConfirmDialog.show({
        title: row.spec.label,
        message: removing
          ? row.users.length > 1
            ? t('settings.plugins.models.keep')
            : t('settings.plugins.models.delete')
          : row.reusable
            ? t('settings.plugins.models.reuseHint')
            : t('settings.plugins.models.trust', { name }),
        confirmText: removing
          ? t('settings.plugins.models.remove')
          : row.reusable
            ? t('settings.plugins.models.reuse')
            : t('settings.plugins.models.install'),
        variant: removing ? 'destructive' : 'default',
      });
      if (result !== 'confirmed') return;
    }
    setBusy(true);
    try {
      await pluginsApi.modelAction(name, row.spec.id, action);
      setError(false);
      setRevision((n) => n + 1);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const visible = rows.filter(
    (row) => row.stage || (!onlyActive && showModel(row, values))
  );
  const compact = visible.length > 1 && visible.length <= 8;
  const selected =
    visible.find((row) => row.spec.id === choice) ??
    visible.find((row) => row.current) ??
    visible[0];
  const search = visible.length > 8;
  const matches = visible.filter(
    (row) =>
      row.stage ||
      (compact
        ? row === selected
        : !search ||
          row.spec.label.toLowerCase().includes(query.trim().toLowerCase()))
  );
  return (
    <>
      {search && (
        <input
          type="search"
          className="plugin-well w-full px-3 py-2"
          aria-label={t('settings.plugins.modelSearch')}
          placeholder={t('settings.plugins.modelSearch')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {search && !matches.length && (
        <p className="text-low">{t('settings.plugins.noMatches')}</p>
      )}
      {error && (
        <button
          type="button"
          className="text-error"
          onClick={() => {
            setError(false);
            setRevision((n) => n + 1);
          }}
        >
          {t('settings.plugins.models.retry')}
        </button>
      )}
      {matches.map((row) => {
        const { spec, current, stage, users } = row;
        const running = !!stage && stage !== 'failed';

        const status = stageLabel(stage, row.ready, !!current);
        return (
          <div
            className="flex flex-wrap items-center gap-2 rounded-md bg-secondary px-3 py-2"
            key={compact && row === selected ? 'picker' : 'model:' + spec.id}
          >
            {running ? (
              <SpinnerIcon className="animate-spin text-brand" size={18} />
            ) : (
              <CubeIcon className="text-brand" size={18} />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              {compact && row === selected ? (
                <select
                  className="w-full bg-transparent font-semibold text-high"
                  aria-label={t('settings.plugins.selectModel')}
                  value={selected?.spec.id}
                  onChange={(e) => setChoice(e.target.value)}
                >
                  {visible.map((row) => (
                    <option key={row.spec.id} value={row.spec.id}>
                      {row.spec.label}
                    </option>
                  ))}
                </select>
              ) : (
                <strong className="break-words text-high">{spec.label}</strong>
              )}
              <p
                role="status"
                className={stage === 'failed' ? 'text-error' : 'text-low'}
              >
                {status} · {current?.version ?? spec.version}
                {current &&
                  spec.version !== current.version &&
                  ' → ' + spec.version}
                {current && <> · {Math.ceil(current.bytes / 1048576)} MiB</>}
              </p>
              {users.length > 1 && (
                <p className="text-low">
                  {t('settings.plugins.models.shared', {
                    names: users.join(', '),
                  })}
                </p>
              )}
              {running && (
                <progress
                  className="h-1 w-full accent-brand"
                  aria-label={status}
                />
              )}
            </div>
            {running ? (
              row.owner === name && (
                <button
                  type="button"
                  disabled={busy || stage === 'cancel'}
                  onClick={() => void act(row, 'cancel')}
                >
                  {t('settings.plugins.models.cancel')}
                </button>
              )
            ) : (
              <>
                {current && (
                  <button
                    type="button"
                    className="px-2 text-low hover:text-error"
                    disabled={busy}
                    onClick={() => void act(row, 'remove')}
                  >
                    {t('settings.plugins.models.remove')}
                  </button>
                )}
                {!row.ready && (
                  <button
                    type="button"
                    className="rounded-md border border-brand/40 bg-brand/10 px-3 py-1.5 font-semibold text-brand disabled:opacity-50"
                    disabled={busy || !enabled}
                    onClick={() => void act(row, 'install')}
                  >
                    {row.reusable
                      ? t('settings.plugins.models.reuse')
                      : current
                        ? t('settings.plugins.models.update')
                        : t('settings.plugins.models.install')}
                  </button>
                )}
              </>
            )}
          </div>
        );
      })}
    </>
  );
}
