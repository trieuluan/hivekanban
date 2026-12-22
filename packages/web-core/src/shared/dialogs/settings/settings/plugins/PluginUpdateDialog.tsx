import type { PluginView } from 'shared/types';
import { useTranslation } from 'react-i18next';
import {
  ArrowClockwiseIcon,
  ShieldCheckIcon,
  SpinnerIcon,
} from '@phosphor-icons/react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@vibe/ui/components/KeyboardDialog';
import type { UpdateInfo } from './pluginsApi';

export function PluginUpdateDialog({
  plugin,
  info,
  busy,
  error,
  apply,
  close,
}: {
  plugin: PluginView;
  info: UpdateInfo;
  busy: boolean;
  error?: string;
  apply: () => void;
  close: () => void;
}) {
  const { t } = useTranslation('settings');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 break-all">
            <ArrowClockwiseIcon size={16} />
            {t('settings.plugins.reviewUpdate', { name: plugin.name })}
            <span className="rounded-md border border-brand/40 bg-brand/10 px-2 py-1 font-mono text-xs text-brand">
              {plugin.version} → {info.label}
            </span>
          </DialogTitle>
          <DialogDescription className="break-all">
            {info.tag || info.commit ? 'Git' : 'Local'} · {plugin.source}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 text-sm text-normal">
          {info.notes && (
            <div>
              <h4 className="mb-1 font-semibold text-high">
                {t('settings.plugins.changesTitle')}
              </h4>
              <p className="whitespace-pre-line break-words">{info.notes}</p>
            </div>
          )}
          <p className="flex items-start gap-2 border-l-2 border-brand bg-secondary p-3 text-xs">
            <ShieldCheckIcon size={16} className="shrink-0 text-brand" />
            {t('settings.plugins.preserve')}
          </p>
          <details className="text-xs">
            <summary className="cursor-pointer">
              {t('settings.plugins.updateDetails')}
            </summary>
            <div className="mt-2 space-y-1 break-all font-mono text-low">
              {info.tag && <p>Tag · {info.tag}</p>}
              {info.commit && <p>Commit · {info.commit}</p>}
              <p>SHA-256 · {info.hash}</p>
            </div>
          </details>
          {error && (
            <p role="alert" className="break-words text-error">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <button
            type="button"
            className="rounded-md border border-border px-3 py-2 text-sm"
            disabled={busy}
            onClick={close}
          >
            {t('settings.plugins.models.cancel')}
          </button>
          <button
            type="button"
            className="flex items-center gap-2 rounded-md bg-brand px-3 py-2 text-sm font-semibold text-on-brand disabled:opacity-60"
            disabled={busy}
            onClick={apply}
          >
            {busy && <SpinnerIcon className="animate-spin" />}
            {busy
              ? t('settings.plugins.updating')
              : t('settings.plugins.upgrade', { tag: info.label })}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
