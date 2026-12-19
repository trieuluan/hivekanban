import { useState } from 'react';
import NiceModal, { useModal } from '@ebay/nice-modal-react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  ArrowClockwiseIcon,
  CaretRightIcon,
  CheckCircleIcon,
  ShieldCheckIcon,
  TrashIcon,
} from '@phosphor-icons/react';
import {
  Dialog,
  DialogTitle,
  DialogDescription,
} from '@vibe/ui/components/KeyboardDialog';
import type { CleanupWorkspaceDetail } from 'shared/types';
import { defineModal } from '@/shared/lib/modals';
import { workspacesApi } from '@/shared/lib/api';

type Props = { projectId: string | null; ids?: string[] };
function size(kib: number) {
  return kib >= 1048576
    ? (kib / 1048576).toFixed(1) + ' GiB'
    : kib >= 1024
      ? (kib / 1024).toFixed(1) + ' MiB'
      : kib + ' KiB';
}

const Cleanup = NiceModal.create<Props>(({ projectId, ids }) => {
  const { t } = useTranslation('common');
  const modal = useModal();
  const [result, setResult] = useState<CleanupWorkspaceDetail[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const preview = useQuery({
    queryKey: ['finished-cleanup-dialog', projectId, ids],
    queryFn: () =>
      workspacesApi.cleanupFinished({
        project_id: projectId,
        workspace_ids: ids,
        dry_run: true,
        details: true,
      }),
    enabled: modal.visible,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const error = failed || preview.isError;
  const rows = result ?? preview.data?.details ?? [];
  const ready = rows.filter((r) => r.reason === 'ready');
  const deleted = rows.filter((r) => r.reason === 'deleted').length;
  const kept = rows.length - ready.length - deleted;
  const total = ready.reduce((sum, r) => sum + (r.size_kib ?? 0), 0);
  const reasons = Array.from(new Set(rows.map((r) => r.reason))).sort(
    (a, b) => Number(b === 'ready') - Number(a === 'ready')
  );
  const close = () => {
    if (!busy) {
      modal.resolve();
      modal.remove();
    }
  };
  const clean = async () => {
    if (!ready.length || busy || preview.isFetching || error) return;
    setBusy(true);
    try {
      const response = await workspacesApi.cleanupFinished({
        project_id: projectId,
        workspace_ids: ready.map((r) => r.workspace_id),
        dry_run: false,
        details: true,
      });
      const updated = new Map(response.details.map((r) => [r.workspace_id, r]));
      setResult(
        rows.map((r) =>
          r.reason === 'ready'
            ? (updated.get(r.workspace_id) ?? { ...r, reason: 'changed' })
            : r
        )
      );
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const waiting = preview.isFetching || busy;
  const button =
    'inline-flex min-h-9 items-center justify-center gap-2 rounded-md px-2 sm:px-3 text-sm font-medium disabled:opacity-50 focus-visible:outline-brand';
  return (
    <Dialog
      open={modal.visible}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      uncloseable={busy}
      style={{
        padding: 0,
        gap: 0,
        maxWidth: 672,
        maxHeight: 'min(85dvh, 760px)',
      }}
      className="overflow-hidden"
    >
      <div className="px-5 pt-5 pb-4 border-b border-border">
        <DialogTitle className="pr-8 text-lg font-semibold text-high">
          {result
            ? t('cleanup.deleted', { count: deleted })
            : t('cleanup.title')}
        </DialogTitle>
        <DialogDescription
          className="mt-1 text-sm leading-5 text-normal"
          aria-live="polite"
        >
          {error
            ? t('cleanup.error')
            : waiting
              ? t(busy ? 'cleanup.cleaning' : 'cleanup.loading')
              : !rows.length
                ? t('cleanup.empty')
                : t(result ? 'cleanup.remaining' : 'cleanup.summary', {
                    kept,
                    ready: ready.length,
                    holders: rows.reduce((n, r) => n + r.holders.length, 0),
                  })}
        </DialogDescription>
      </div>
      <div
        className="min-h-0 overflow-y-auto overscroll-contain px-5"
        aria-busy={waiting}
      >
        {!error &&
          !preview.isFetching &&
          reasons.map((reason) => {
            const items = rows.filter((r) => r.reason === reason);
            const safe = reason === 'ready' || reason === 'deleted';
            const Icon = safe ? CheckCircleIcon : ShieldCheckIcon;
            return (
              <section
                key={reason}
                className="py-4 border-b border-border last:border-0"
              >
                <h3 className="flex items-center gap-2 font-medium text-high text-sm">
                  <Icon
                    className={
                      safe ? 'text-success size-4' : 'text-brand size-4'
                    }
                  />
                  {t('cleanup.groups.' + reason)}{' '}
                  <span className="text-muted tabular-nums">
                    {items.length}
                  </span>
                </h3>
                {reason === 'codemap' && (
                  <p className="text-sm text-normal mt-1 leading-5">
                    {t('cleanup.legacy')}
                  </p>
                )}
                {reason === 'external' && (
                  <p className="text-sm text-normal mt-1 leading-5">
                    {t('cleanup.external')}
                  </p>
                )}
                <div className="mt-2 divide-y divide-border rounded-lg border border-border bg-surface/40">
                  {items.map((row) => (
                    <details key={row.workspace_id} className="group">
                      <summary className="flex items-center gap-2 px-3 py-2.5 list-none cursor-pointer hover:bg-secondary focus-visible:outline-brand [&::-webkit-details-marker]:hidden">
                        <CaretRightIcon className="size-3 shrink-0 text-muted group-open:rotate-90" />
                        <span className="font-mono text-xs font-semibold text-high shrink-0">
                          {row.issue_key}
                        </span>
                        <span
                          className="truncate text-sm text-normal"
                          title={row.branch}
                        >
                          {row.branch}
                        </span>
                        <span className="ml-auto shrink-0 text-xs text-normal tabular-nums">
                          {row.holders.length
                            ? t('cleanup.processes', {
                                count: row.holders.length,
                              })
                            : row.size_kib != null && reason === 'ready'
                              ? size(row.size_kib)
                              : row.status}
                        </span>
                      </summary>
                      <div className="px-4 pb-3 text-xs text-normal leading-5 break-all">
                        <div>
                          {row.status} · {row.branch}
                        </div>
                        {row.managed_servers > 0 && reason === 'ready' && (
                          <div>
                            {t('cleanup.managed', {
                              count: row.managed_servers,
                            })}
                          </div>
                        )}
                        {Array.from(
                          new Set(row.holders.map(([, name]) => name))
                        ).map((name) => (
                          <div key={name} className="mt-1">
                            <strong>{name || t('cleanup.unknown')}</strong>
                            <div className="font-mono break-words">
                              PID{' '}
                              {row.holders
                                .filter(([, n]) => n === name)
                                .map(([pid]) => pid)
                                .join(', ')}
                            </div>
                          </div>
                        ))}
                      </div>
                    </details>
                  ))}
                </div>
              </section>
            );
          })}
      </div>
      <div className="border-t border-border px-5 py-4">
        {!result && !error && !preview.isFetching && ready.length > 0 && (
          <p className="mb-3 text-sm text-normal leading-5">
            {t('cleanup.warning')}{' '}
            {total > 0 &&
              ready.every((r) => r.size_kib != null) &&
              t('cleanup.space', { size: size(total) })}
          </p>
        )}
        <div className="flex flex-wrap gap-1 sm:gap-2 items-center">
          <button
            type="button"
            disabled={waiting}
            className={button + ' text-brand hover:bg-secondary mr-auto'}
            onClick={() => {
              setFailed(false);
              setResult(null);
              void preview.refetch();
            }}
          >
            <ArrowClockwiseIcon className="size-4 hidden sm:block" />
            {t('cleanup.refresh')}
          </button>
          <button
            type="button"
            className={
              button + ' border border-border hover:bg-secondary text-normal'
            }
            disabled={busy}
            onClick={close}
          >
            {t('cleanup.close')}
          </button>
          {!error && !result && ready.length > 0 && (
            <button
              type="button"
              className={button + ' bg-rose-700 hover:bg-rose-800 text-white'}
              disabled={waiting}
              onClick={() => void clean()}
            >
              <TrashIcon className="size-4" />
              {t('cleanup.action', { count: ready.length })}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
});
export const FinishedCleanupDialog = defineModal<Props, void>(Cleanup);
