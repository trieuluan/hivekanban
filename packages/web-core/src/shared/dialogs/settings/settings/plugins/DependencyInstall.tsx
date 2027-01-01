import { ConfirmBadge } from '@vibe/ui/components/ConfirmDialog';
import { useEffect, useRef, useState } from 'react';
import type { PluginDependency } from 'shared/types';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@vibe/ui/components/KeyboardDialog';
import { pluginsApi, type InstallPlan } from './pluginsApi';
import { errorText } from './pluginNotice';

export function DependencyInstall({
  items,
  done,
}: {
  items: PluginDependency[];
  done: () => void;
}) {
  const { t } = useTranslation('settings');
  const [plan, setPlan] = useState<InstallPlan>();
  const [log, setLog] = useState('');
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const abort = useRef<AbortController>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    pluginsApi
      .plan(items)
      .then((p) => {
        if (active) setPlan(p);
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
      abort.current?.abort();
    };
  }, [items, attempt]);
  async function install() {
    if (!plan?.commands.length || abort.current) return;
    const controller = new AbortController();
    abort.current = controller;
    setRunning(true);
    setLog('');
    try {
      await pluginsApi.installSystem(
        items,
        plan.commands,
        controller.signal,
        setLog
      );
      done();
    } catch (e) {
      setError(
        controller.signal.aborted
          ? t('settings.plugins.deps.stopped')
          : errorText(e) === 'RECHECK'
            ? t('settings.plugins.deps.recheck')
            : errorText(e)
      );
    } finally {
      abort.current = undefined;
      setRunning(false);
    }
  }
  const close = () => {
    if (running) abort.current?.abort();
    else done();
  };
  return (
    <Dialog
      confirm
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="gap-4">
        <DialogHeader className="items-center space-y-3 text-center">
          <ConfirmBadge variant="info" />
          <DialogTitle>
            {t(
              running
                ? 'settings.plugins.deps.working'
                : 'settings.plugins.deps.confirm'
            )}
          </DialogTitle>
          <DialogDescription>
            {items.map((i) => i.name).join(', ')}{' '}
            {plan && ' · ' + plan.platform}
          </DialogDescription>
        </DialogHeader>
        {plan?.commands.length ? (
          <>
            <p className="text-sm text-normal">
              {t('settings.plugins.deps.explain')}
            </p>
            <pre className="whitespace-pre-wrap break-all rounded-md bg-secondary p-3 text-xs text-high">
              {plan.commands.join('\n')}
            </pre>
          </>
        ) : null}
        {plan?.manual.length ? (
          <p className="text-sm text-warning">
            {t('settings.plugins.deps.manual', {
              names: plan.manual.join(', '),
            })}
          </p>
        ) : null}
        {!plan && !error && <p>{t('settings.plugins.deps.checking')}</p>}
        {plan && !plan.commands.length && !plan.manual.length && (
          <p className="text-success">{t('settings.plugins.deps.ready')}</p>
        )}
        {running && (
          <progress
            className="h-2 w-full animate-pulse accent-brand motion-reduce:animate-none"
            aria-label={t('settings.plugins.deps.working')}
          />
        )}
        {log && (
          <details open={!!error}>
            <summary className="cursor-pointer text-xs text-normal">
              {t('settings.plugins.deps.log')}
            </summary>
            <pre className="mt-2 whitespace-pre-wrap text-xs text-normal">
              {log}
            </pre>
          </details>
        )}
        {error && (
          <p role="alert" className="break-words text-sm text-error">
            {t('settings.plugins.deps.failed')} {error}
          </p>
        )}
        <DialogFooter>
          <button
            type="button"
            className="rounded-sm border border-border px-3 py-2 text-sm text-high"
            onClick={close}
          >
            {t(
              running
                ? 'settings.plugins.deps.stop'
                : 'settings.plugins.deps.back'
            )}
          </button>
          {error ? (
            <button
              type="button"
              className="rounded-sm bg-brand px-3 py-2 text-sm text-white"
              onClick={() => {
                setError('');
                setPlan(undefined);
                setLog('');
                retry((n) => n + 1);
              }}
            >
              {t('settings.plugins.deps.retry')}
            </button>
          ) : (
            !!plan?.commands.length &&
            !running && (
              <button
                type="button"
                className="rounded-sm bg-brand px-3 py-2 text-sm text-white"
                onClick={() => void install()}
              >
                {t('settings.plugins.deps.accept')}
              </button>
            )
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
