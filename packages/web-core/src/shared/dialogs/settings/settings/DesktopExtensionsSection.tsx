import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  PlanetIcon,
  ArrowClockwiseIcon,
  ArrowSquareOutIcon,
} from '@phosphor-icons/react';
import { getDesktopBridge } from '@/shared/lib/platform';
import { hiveWorldKey, useHiveWorld } from '@/shared/hooks/useHiveWorld';
import type { ExtensionAction } from '@vibe/ui/lib/desktopExtensions.d';

export function DesktopExtensionsSection() {
  const { t } = useTranslation('settings', {
    keyPrefix: 'settings.desktopExtensions',
  });
  const bridge = getDesktopBridge();
  const cache = useQueryClient();
  const [removing, setRemoving] = useState(false);
  const { data, refetch, isFetching, isError } = useHiveWorld(true);
  const change = useMutation({
    mutationFn: async (action: ExtensionAction | 'open') => {
      if (action === 'open') {
        await bridge!.openHiveWorld!('/operations/orbit');
        return;
      }
      return bridge!.desktopExtensions!.change(action);
    },
    onSuccess: (status) => {
      if (status) cache.setQueryData(hiveWorldKey, status);
      setRemoving(false);
    },
  });
  if (!bridge?.desktopExtensions) return null;
  const busy = change.isPending || isFetching;
  const primary =
    'inline-flex items-center gap-2 rounded-md bg-brand px-4 py-2 font-medium text-white disabled:opacity-50';
  const secondary =
    'rounded-md border border-border px-3 py-2 font-medium text-normal hover:bg-secondary disabled:opacity-50';
  return (
    <section className="space-y-4" data-testid="extension-manager">
      <div className="flex items-center justify-between gap-4">
        <p className="text-normal">{t('intro')}</p>
        <button
          type="button"
          className="shrink-0 rounded p-2 text-low hover:text-high"
          aria-label={t('refresh')}
          title={t('refresh')}
          disabled={busy}
          onClick={() => {
            change.reset();
            void refetch();
          }}
        >
          <ArrowClockwiseIcon size={17} />
        </button>
      </div>
      <article className="space-y-4 rounded-lg border border-border bg-panel p-4">
        <div className="flex flex-wrap items-center gap-3">
          <span className="rounded-lg bg-brand/10 p-2 text-brand">
            <PlanetIcon size={30} weight="duotone" />
          </span>
          <div className="grow">
            <h3 className="text-lg font-semibold text-high">HiveWorld</h3>
            <span className="text-low">
              Orbit{' '}
              {data?.version || data?.available
                ? '· v' + (data.version ?? data.available)
                : ''}
            </span>
          </div>
          {data && (
            <span
              role="status"
              className={data.enabled ? 'text-success' : 'text-low'}
            >
              {data.broken
                ? t('broken')
                : data.enabled
                  ? t('enabled')
                  : data.version
                    ? t('disabled')
                    : t('absent')}
            </span>
          )}
        </div>
        <p className="text-normal">{t('description')}</p>
        {data && !data.available && <p className="text-low">{t('missing')}</p>}
        {data && (
          <fieldset
            disabled={busy}
            className="flex flex-wrap items-center gap-2 border-t border-border pt-4"
          >
            {removing ? (
              <>
                <p className="w-full text-normal">{t('confirm')}</p>
                <button
                  type="button"
                  className={secondary}
                  onClick={() => setRemoving(false)}
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  className="rounded-md bg-error px-3 py-2 text-white"
                  data-action="confirm"
                  onClick={() => change.mutate('uninstall')}
                >
                  {t('remove')}
                </button>
              </>
            ) : (
              <>
                {data.enabled && (
                  <button
                    type="button"
                    className={primary}
                    data-action="open"
                    onClick={() => change.mutate('open')}
                  >
                    {t('open')} <ArrowSquareOutIcon size={15} />
                  </button>
                )}
                {data.version && !data.broken && (
                  <button
                    type="button"
                    className={data.enabled ? secondary : primary}
                    data-action="toggle"
                    onClick={() =>
                      change.mutate(data.enabled ? 'disable' : 'enable')
                    }
                  >
                    {data.enabled ? t('disable') : t('enable')}
                  </button>
                )}
                {(!data.version ||
                  data.broken ||
                  (data.available &&
                    data.available !== data.version &&
                    data.available !== data.previous)) && (
                  <button
                    type="button"
                    className={data.version ? secondary : primary}
                    data-action="install"
                    disabled={!data.available}
                    onClick={() => change.mutate('install')}
                  >
                    {data.broken
                      ? t('repair')
                      : data.version
                        ? t('update', { version: data.available })
                        : t('install')}
                  </button>
                )}
                <button
                  type="button"
                  className={secondary}
                  onClick={() => change.mutate('choose')}
                >
                  {t('choose')}
                </button>
                {data.previous && (
                  <button
                    type="button"
                    className={secondary}
                    onClick={() => change.mutate('rollback')}
                  >
                    {t('rollback', { version: data.previous })}
                  </button>
                )}
                {data.version && (
                  <button
                    type="button"
                    className="ml-auto rounded-md px-2 py-2 text-error hover:bg-error/10"
                    data-action="uninstall"
                    onClick={() => setRemoving(true)}
                  >
                    {t('remove')}
                  </button>
                )}
              </>
            )}
          </fieldset>
        )}
        {busy && (
          <p role="status" className="text-low">
            {t('busy')}
          </p>
        )}
        {(change.error || isError) && (
          <p role="alert" className="text-error">
            {change.error?.message.includes('Close HiveWorld')
              ? t('close')
              : t('error')}
          </p>
        )}
      </article>
    </section>
  );
}
