import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowClockwiseIcon, ShieldCheckIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { getDesktopBridge } from '@/shared/lib/platform';
import type { Role, OwnerAction } from '@vibe/ui/lib/computerUse.d';

const key = ['desktop-computer-use'];
const panel = 'space-y-3 rounded-lg border border-border bg-panel p-4';
const input =
  'mt-1 w-full rounded-md border border-border bg-secondary px-2 py-2 text-high';
const button =
  'rounded-md border border-border px-3 py-2 text-high hover:bg-secondary disabled:opacity-50';

export function ComputerUseSection() {
  const { t } = useTranslation('settings', {
    keyPrefix: 'settings.computerUse',
  });
  const run = getDesktopBridge()?.computerUse;
  const cache = useQueryClient();
  const [target, setTarget] = useState('');
  const [role, setRole] = useState<Role>('crew');
  const [control, setControl] = useState(false);
  const { data, isError, refetch, isFetching } = useQuery({
    queryKey: key,
    enabled: !!run,
    queryFn: () => run!({ action: 'status' }),
    refetchInterval: (state) =>
      state.state.data?.grants.length ? 5000 : false,
    retry: false,
    gcTime: 0,
  });
  const change = useMutation({
    mutationFn: (action: OwnerAction) => run!(action),
    onMutate: () => cache.cancelQueries({ queryKey: key }),
    onSuccess: (result, command) => {
      cache.setQueryData(key, result);
      if (command.action === 'grant') {
        setTarget('');
        setControl(false);
      }
    },
    onError: () => {
      void refetch();
    },
  });
  useEffect(() => {
    if (!run) return;
    const refresh = () => void refetch();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [run, refetch]);
  if (!run) return null;
  const ready = data?.accessibility && data.capture;
  const selected = data?.targets.find((item) => item.key === target);
  const duplicate = data?.grants.some(
    (g) => g.target.key === target && g.role === role
  );
  return (
    <section className="space-y-4 pb-5 text-normal">
      {(isError || change.isError) && (
        <p role="alert" className="text-error">
          {t('error')}
        </p>
      )}
      {data && !data.connected && (
        <p role="alert" className="text-error">
          {t('offline')}
        </p>
      )}
      {data && (
        <article className={panel}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 font-semibold text-high">
              <ShieldCheckIcon size={18} className="text-brand" />
              {t('system')}
            </h3>
            <button
              type="button"
              disabled={isFetching || change.isPending}
              className="flex items-center gap-1 text-sm text-normal hover:text-high disabled:opacity-50"
              onClick={() => {
                change.reset();
                void refetch();
              }}
            >
              <ArrowClockwiseIcon
                size={15}
                className={isFetching ? 'animate-spin' : ''}
              />
              {t('refresh')}
            </button>
          </div>
          {(
            [
              ['accessibility', 'Accessibility'],
              ['capture', 'Screen Recording'],
            ] as const
          ).map(([permission, label]) => (
            <div
              key={permission}
              className="flex items-center justify-between gap-2 rounded-md bg-secondary px-3 py-2"
            >
              <span className="font-medium text-high">{label}</span>
              {data[permission] ? (
                <span className="text-sm text-success">{t('ready')}</span>
              ) : (
                <button
                  type="button"
                  disabled={change.isPending}
                  aria-label={t('request') + ' · ' + label}
                  className="rounded-md bg-brand px-3 py-1.5 text-sm font-medium text-black disabled:opacity-50"
                  onClick={() =>
                    change.mutate({ action: 'open-permission', permission })
                  }
                >
                  {change.isPending &&
                  change.variables.action === 'open-permission' &&
                  change.variables.permission === permission
                    ? t('opening')
                    : t('request')}{' '}
                  ↗
                </button>
              )}
            </div>
          ))}
          {!ready && (
            <p className="text-sm text-low" role="status">
              {t('permissionHelp')}
            </p>
          )}
        </article>
      )}
      {(ready || !!data?.grants.length || isError) && (
        <article className={panel}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold text-high">{t('grants')}</h3>
            {(!!data?.grants.length || isError) && (
              <button
                className="text-error hover:underline"
                onClick={() => change.mutate({ action: 'stop' })}
              >
                {t('stop')}
              </button>
            )}
          </div>
          {data?.grants.length === 0 && (
            <p className="text-low">{t('empty')}</p>
          )}
          {data?.grants.map((g) => (
            <div
              key={g.id}
              className="flex items-center justify-between gap-3 rounded-md bg-secondary p-3"
            >
              <div className="min-w-0">
                <p className="truncate font-medium text-high">
                  {g.target.name} · {g.role === 'captain' ? 'Captain' : 'Crew'}
                </p>
                <p className="text-low">
                  {t(g.control ? 'control' : 'observe')} ·{' '}
                  {t('expires', {
                    time: new Date(g.expires).toLocaleTimeString(),
                  })}
                </p>
                {g.session && (
                  <p className="text-success" title={g.session.workspace}>
                    {t('active')} · {g.session.execution.slice(0, 8)}
                  </p>
                )}
              </div>
              <button
                className={button}
                onClick={() => change.mutate({ action: 'revoke', id: g.id })}
              >
                {t('revoke')}
              </button>
            </div>
          ))}
          <p className="text-low">{t('note')}</p>
        </article>
      )}
      {ready && data?.connected && (
        <article className={panel}>
          <p className="text-sm text-low">{t('intro')}</p>
          <label className="block">
            {t('window')}
            <select
              className={input}
              value={selected?.key ?? ''}
              onChange={(e) => setTarget(e.target.value)}
            >
              <option value="">{t('pick')}</option>
              {data.targets.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.name} · {item.bundle || item.pid}
                </option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label>
              {t('role')}
              <select
                className={input}
                value={role}
                onChange={(e) => setRole(e.target.value as Role)}
              >
                <option value="crew">Crew</option>
                <option value="captain">Captain</option>
              </select>
            </label>
            <label>
              {t('access')}
              <select
                className={input}
                value={control ? 'control' : 'observe'}
                onChange={(e) => setControl(e.target.value === 'control')}
              >
                <option value="observe">{t('observe')}</option>
                <option value="control">{t('control')}</option>
              </select>
            </label>
          </div>
          <p className="text-low">{t('privacy')}</p>
          {duplicate && <p className="text-brand">{t('duplicate')}</p>}
          <div className="flex justify-end">
            <button
              className="rounded-md bg-brand px-4 py-2 font-medium text-white disabled:opacity-50"
              disabled={!selected || duplicate || change.isPending}
              onClick={() =>
                change.mutate({ action: 'grant', key: target, role, control })
              }
            >
              {t('grant')}
            </button>
          </div>
        </article>
      )}
    </section>
  );
}
