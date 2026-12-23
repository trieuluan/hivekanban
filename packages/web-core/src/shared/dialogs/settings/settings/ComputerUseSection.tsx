import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowClockwiseIcon, ShieldCheckIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { getDesktopBridge } from '@/shared/lib/platform';
import type { OwnerAction } from '@vibe/ui/lib/computerUse.d';

const key = ['desktop-computer-use'];
const panel = 'space-y-3 rounded-lg border border-border bg-panel p-4';
const button =
  'rounded-md border border-border px-3 py-2 text-high hover:bg-secondary disabled:opacity-50';

export function ComputerUseSection() {
  const { t, i18n } = useTranslation('settings', {
    keyPrefix: 'settings.computerUse',
  });
  const run = getDesktopBridge()?.computerUse;
  const cache = useQueryClient();
  const { data, isError, refetch, isFetching } = useQuery({
    queryKey: key,
    enabled: !!run,
    queryFn: () => run!({ action: 'status' }),
    refetchInterval: 5000,
    retry: false,
    gcTime: 0,
  });
  const change = useMutation({
    mutationFn: (action: OwnerAction) => run!(action),
    onMutate: () => cache.cancelQueries({ queryKey: key }),
    onSuccess: (result) => {
      cache.setQueryData(key, result);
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
              ['capture', 'Screen Recording'],
              ['accessibility', 'Accessibility'],
            ] as const
          ).map(([permission, label]) => (
            <div
              key={permission}
              className="flex items-center justify-between gap-2 rounded-md bg-secondary px-3 py-2"
            >
              <span className="font-medium text-high">{label}</span>
              {data[permission] && (
                <span className="text-sm text-success">{t('ready')}</span>
              )}
              {!data[permission] && (
                <button
                  type="button"
                  disabled={change.isPending}
                  aria-label={
                    t(permission === 'capture' ? 'requestCapture' : 'request') +
                    ' · ' +
                    label
                  }
                  className="rounded-md bg-brand px-3 py-1.5 text-sm font-medium text-black disabled:opacity-50"
                  onClick={() =>
                    change.mutate({
                      action: 'open-permission',
                      permission,
                      vi: i18n.language.startsWith('vi'),
                    })
                  }
                >
                  {change.isPending &&
                  change.variables.action === 'open-permission' &&
                  change.variables.permission === permission
                    ? t('opening')
                    : t(
                        permission === 'capture' ? 'requestCapture' : 'request'
                      )}{' '}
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
      <article className={panel}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold text-high">
            {t('trusted')} · {data?.trusted.length ?? 0}
          </h3>
          {!!data?.trusted.length && (
            <button
              className="text-error hover:underline"
              onClick={() => change.mutate({ action: 'stop' })}
            >
              {t('stop')}
            </button>
          )}
        </div>
        <p className="text-sm text-normal">{t('intro')}</p>
        {data?.trusted.map((app) => (
          <div
            key={app.id}
            className="flex items-center justify-between gap-2 rounded-md bg-secondary p-3"
          >
            <div className="min-w-0">
              <p className="font-medium text-high">
                {app.name} · {app.role === 'crew' ? 'Crew' : 'Captain'}
              </p>
              <p className="truncate text-sm text-low">
                {app.bundle} · {t(app.control ? 'control' : 'observe')}
              </p>
            </div>
            <button
              className={button}
              onClick={() => change.mutate({ action: 'revoke', id: app.id })}
            >
              {t('revoke')}
            </button>
          </div>
        ))}
      </article>
      {(ready || !!data?.grants.length || isError) && (
        <article className={panel}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold text-high">{t('grants')}</h3>
            {!data?.trusted.length && (!!data?.grants.length || isError) && (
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
                  {t(g.trustId ? 'always' : 'once')}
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
    </section>
  );
}
