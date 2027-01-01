import { useRef, useState } from 'react';
import { create, useModal } from '@ebay/nice-modal-react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  ArrowClockwiseIcon,
  CaretRightIcon,
  CheckCircleIcon,
  ShieldCheckIcon,
  ArrowRightIcon,
  BroomIcon,
  GitBranchIcon,
  HardDriveIcon,
} from '@phosphor-icons/react';
import {
  Dialog,
  DialogTitle,
  DialogDescription,
} from '@vibe/ui/components/KeyboardDialog';
import { ConfirmDialog } from '@vibe/ui/components/ConfirmDialog';
import type { CleanupWorkspaceDetail } from 'shared/types';
import { defineModal } from '@/shared/lib/modals';
import { workspacesApi } from '@/shared/lib/api';
import { useMcpProcesses } from '@/shared/hooks/useMcpProcesses';
import { useOperationsNavigation } from '@/shared/hooks/useOperations';
import { McpStop, McpDetails, McpStatus } from '@/shared/components/McpGroups';

type Props = {
  fromResources?: boolean;
  projectId: string | null;
  ids?: string[];
  projectName?: string;
  statusName?: string;
};
function size(kib: number) {
  return kib >= 1048576
    ? (kib / 1048576).toFixed(1).replace(/\.0$/, '') + ' GiB'
    : kib >= 1024
      ? (kib / 1024).toFixed(1).replace(/\.0$/, '') + ' MiB'
      : kib + ' KiB';
}

function HolderDetails({
  row,
  otherHolders,
  onStop,
}: {
  row: CleanupWorkspaceDetail;
  otherHolders: CleanupWorkspaceDetail['holders'];
  onStop: (ticket: string, pid: number, name: string) => void;
}) {
  const { t } = useTranslation('common');
  const scan = useQuery({
    queryKey: ['cleanup-processes', row.workspace_id],
    queryFn: () => workspacesApi.cleanupProcesses(row.workspace_id),
    enabled: false,
    gcTime: 0,
    retry: false,
  });
  const items =
    scan.data?.items.filter(
      (p) =>
        !row.holders.some(
          ([pid]) =>
            pid === p.pid && !otherHolders.some(([other]) => other === pid)
        )
    ) ?? [];
  const leaders = new Set(items.filter((p) => p.ticket).map((p) => p.pid));
  return (
    <div className="mt-2 space-y-2">
      {!scan.data?.supported && (
        <div className="flex flex-wrap items-center gap-1">
          {t('cleanup.processes', {
            count: otherHolders.length,
          })}
          {otherHolders.map(([pid, name]) => (
            <code
              key={pid}
              className="rounded border border-border bg-primary px-1 text-normal"
            >
              {name || t('cleanup.unknown')} (PID {pid})
            </code>
          ))}
        </div>
      )}
      {row.reason === 'external' && (
        <button
          type="button"
          className="font-medium text-brand hover:underline disabled:opacity-60"
          disabled={scan.isFetching}
          onClick={() => void scan.refetch()}
        >
          {t(
            scan.isFetching
              ? 'cleanup.scanning'
              : scan.data
                ? 'cleanup.rescan'
                : 'cleanup.inspect'
          )}
        </button>
      )}
      {scan.isError ? (
        <p role="alert" className="text-error">
          {t('cleanup.inspectFailed')}
        </p>
      ) : (
        scan.data &&
        !scan.isFetching &&
        (!scan.data.supported ? (
          <p>{t('cleanup.unsupported')}</p>
        ) : items.length === 0 ? (
          <p>{t('cleanup.gone')}</p>
        ) : (
          items
            .filter((p) => p.pid === p.group || !leaders.has(p.group))
            .map((p) => {
              const minutes = Math.max(
                0,
                Math.floor((Date.now() / 1000 - p.started) / 60)
              );
              const children = items.filter(
                (c) => c.group === p.pid && c.pid !== p.pid
              );
              return (
                <div
                  key={p.pid}
                  className="rounded-lg border border-border bg-primary p-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-normal">
                      {p.name} (PID {p.pid})
                    </span>
                    <span>
                      {t('cleanup.elapsed', {
                        hours: Math.floor(minutes / 60),
                        minutes: minutes % 60,
                      })}
                    </span>
                  </div>
                  {p.command && (
                    <code className="block break-all py-1 text-normal">
                      {p.command}
                    </code>
                  )}
                  {p.ticket &&
                    children.map((child) => (
                      <div key={child.pid}>
                        ↳ {child.name} (PID {child.pid})
                      </div>
                    ))}
                  {p.ticket ? (
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                      <span>{t('cleanup.verified')}</span>
                      <button
                        type="button"
                        className="min-h-8 rounded-lg border border-error/40 px-2 font-medium text-error hover:bg-error/10"
                        onClick={() => {
                          if (p.ticket) onStop(p.ticket, p.pid, p.name);
                        }}
                      >
                        {t('cleanup.stopProcess')}
                      </button>
                    </div>
                  ) : (
                    <p>{t('cleanup.protected')}</p>
                  )}
                </div>
              );
            })
        ))
      )}
    </div>
  );
}

const Cleanup = create<Props>((props) => {
  const { projectId, ids, projectName, statusName, fromResources } = props;
  const { t } = useTranslation('common');
  const modal = useModal();
  const [result, setResult] = useState<CleanupWorkspaceDetail[] | null>(null);
  const [step, setStep] = useState<
    'review' | 'confirm' | 'cleaning' | 'stopping'
  >('review');
  const [notice, setNotice] = useState<string | null>(null);
  const go = useOperationsNavigation();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const scroll = useRef(0);
  const scope = projectId ? projectName || projectId : t('cleanup.allProjects');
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
    refetchOnReconnect: false,
  });
  const error = failed || preview.isError;
  const rows = result ?? preview.data?.details ?? [];

  const completed = rows.filter(
    (r) => r.reason === (result ? 'deleted' : 'ready')
  );
  const kept = rows.filter((r) => r.reason !== (result ? 'deleted' : 'ready'));
  const hasMcp = kept.some(
    (r) =>
      r.reason === 'codemap' ||
      r.holders.some(([, name]) => name === 'CodeMap MCP')
  );
  const manager = useMcpProcesses(hasMcp, async () => {
    setResult(null);
    await preview.refetch();
  });
  const busy =
    step === 'stopping' || step === 'cleaning' || manager.step === 'stop';
  const candidates = manager.groups.filter(
    (g) =>
      !g.supervised &&
      kept.some(
        (r) =>
          r.workspace_id === g.workspace &&
          r.holders.some(([pid]) => pid === g.launcher || pid === g.child)
      )
  );
  const resources = (workspace?: string) => {
    close();
    go(
      'resources',
      projectId ?? undefined,
      workspace ? 'mcp:' + workspace : 'mcp'
    );
  };
  const total =
    completed.length && completed.every((r) => r.size_kib != null)
      ? size(completed.reduce((sum, r) => sum + (r.size_kib ?? 0), 0))
      : null;
  const close = () => {
    if (step === 'review' && manager.step === 'ready') {
      modal.resolve();
      modal.remove();
    }
  };
  const stopProcess = async (
    row: CleanupWorkspaceDetail,
    ticket: string,
    pid: number,
    name: string
  ) => {
    if (step !== 'review' || busy || preview.isFetching) return;
    setStep('confirm');
    setNotice(null);
    try {
      const answer = await ConfirmDialog.show({
        variant: 'destructive',
        title: t('cleanup.stopTitle', { issue: row.issue_key }),
        message: t('cleanup.stopMessage', { name, pid }),
        note: t('cleanup.stopNote'),
        confirmText: t('cleanup.stopProcess'),
        cancelText: t('cleanup.cancel'),
      });
      if (answer !== 'confirmed') return;
      setStep('stopping');
      const response = await workspacesApi.stopCleanupProcess(
        row.workspace_id,
        ticket
      );
      setNotice(
        t(response.stopped ? 'cleanup.stopped' : 'cleanup.stopFailed', {
          issue: row.issue_key,
        })
      );
    } catch {
      setNotice(t('cleanup.stopFailed', { issue: row.issue_key }));
    } finally {
      setStep('review');
    }
    setResult(null);
    await preview.refetch();
  };
  const clean = async () => {
    if (
      !completed.length ||
      step !== 'review' ||
      preview.isFetching ||
      error ||
      result
    )
      return;
    setNotice(null);
    const servers = completed.reduce((sum, r) => sum + r.managed_servers, 0);
    setStep('confirm');
    try {
      const answer = await ConfirmDialog.show({
        variant: 'destructive',
        title: t('cleanup.confirmTitle', { count: completed.length }),
        message: [
          servers ? t('cleanup.stop', { count: servers }) : '',
          t('cleanup.confirmMessage', { count: completed.length, scope }),
        ]
          .filter(Boolean)
          .join(' '),
        note: t('cleanup.warning'),
        cancelText: t('cleanup.cancel'),
        confirmText: t('cleanup.action', { count: completed.length }),
      });
      if (answer !== 'confirmed') return;
      setStep('cleaning');
      const response = await workspacesApi.cleanupFinished({
        project_id: projectId,
        workspace_ids: completed.map((r) => r.workspace_id),
        dry_run: false,
        details: true,
      });
      const updated = new Map(response.details.map((r) => [r.workspace_id, r]));
      setResult(
        rows.map((r) => {
          if (r.reason !== 'ready') return r;
          const next = updated.get(r.workspace_id);
          return next
            ? {
                ...next,
                size_kib: next.reason === 'deleted' ? r.size_kib : null,
              }
            : { ...r, reason: 'changed' };
        })
      );
    } catch {
      setFailed(true);
    } finally {
      setStep('review');
    }
  };
  // Keep the query and disclosure state, but only mount one keyboard dialog.
  if (step === 'confirm' || manager.step === 'confirm') return null;
  const waiting = preview.isFetching || busy;
  const showRows = !error && !waiting && rows.length > 0;
  const canClean = showRows && !result && completed.length > 0;
  const button =
    'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg px-2 sm:px-3 text-[13px] font-medium disabled:opacity-50 focus-visible:outline-brand';
  const secondary =
    button +
    ' border border-border bg-secondary/70 text-normal hover:bg-secondary hover:text-high';
  const primary = button + ' bg-brand text-black hover:bg-brand-hover';
  const toggle = (key: string, open: boolean) =>
    setExpanded((prev) => ({ ...prev, [key]: !open }));
  function group(
    key: 'ready' | 'deleted' | 'kept',
    items: CleanupWorkspaceDetail[]
  ) {
    if (!items.length) return null;
    const open = expanded[key] ?? key !== 'deleted';
    const safe = key !== 'kept';
    return (
      <section
        key={key}
        className="overflow-hidden rounded-lg border border-border bg-secondary"
      >
        <div className="flex items-center pr-2">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => toggle(key, open)}
            className="flex flex-1 items-center gap-2 px-3 py-2 text-[13px] font-semibold text-high hover:bg-primary/50"
          >
            {safe ? (
              <CheckCircleIcon
                weight="duotone"
                className="size-[18px] text-success"
              />
            ) : (
              <ShieldCheckIcon
                weight="duotone"
                className="size-[18px] text-brand"
              />
            )}
            {t('cleanup.groups.' + key)}
            <span className="rounded-full border border-border bg-primary px-1.5 text-xs text-normal tabular-nums">
              {items.length}
            </span>
            <CaretRightIcon
              className={'ml-auto size-3 text-low ' + (open ? 'rotate-90' : '')}
            />
          </button>
          {!safe && <McpStop manager={manager} groups={candidates} bulk />}
        </div>
        {open &&
          items.map((row) => {
            const pairs = candidates.filter(
              (g) => g.workspace === row.workspace_id
            );
            const otherHolders = row.holders.filter(
              ([pid]) =>
                !pairs.some((g) => g.launcher === pid || g.child === pid)
            );
            const expandedRow = expanded[row.workspace_id] ?? false;
            return (
              <div key={row.workspace_id} className="border-t border-border/70">
                <div className="flex items-center pr-2">
                  <button
                    type="button"
                    aria-expanded={expandedRow}
                    onClick={() => toggle(row.workspace_id, expandedRow)}
                    className="grid min-w-0 flex-1 grid-cols-[14px_auto_minmax(0,1fr)_auto] items-center gap-2 px-3 py-2 text-left text-xs hover:bg-primary/60"
                  >
                    <CaretRightIcon
                      className={
                        'size-3 text-low ' + (expandedRow ? 'rotate-90' : '')
                      }
                    />
                    <span className="font-mono font-semibold text-high">
                      {row.issue_key}
                    </span>
                    <span
                      className="flex min-w-0 items-center gap-1.5 text-normal"
                      title={row.branch}
                    >
                      <GitBranchIcon className="size-3.5 shrink-0 text-low" />
                      <span className="truncate font-mono">{row.branch}</span>
                    </span>
                    {safe ? (
                      <span className="font-mono text-normal">
                        {row.size_kib == null ? row.status : size(row.size_kib)}
                      </span>
                    ) : pairs.length && row.reason === 'codemap' ? (
                      <span className="col-start-2 col-end-5 sm:col-auto">
                        <McpStatus
                          state={
                            pairs.some((g) => g.state === 'unknown')
                              ? 'unknown'
                              : pairs.some((g) => g.state === 'active')
                                ? 'active'
                                : 'idle'
                          }
                        />
                      </span>
                    ) : (
                      <span className="col-start-2 col-end-5 justify-self-start rounded border border-brand/25 bg-brand/10 px-1.5 py-0.5 text-2xs text-brand sm:col-auto">
                        {t('cleanup.groups.' + row.reason)}
                      </span>
                    )}
                  </button>
                  <McpStop groups={pairs} manager={manager} />
                </div>
                {expandedRow && (
                  <div className="border-t border-dashed border-border py-2 pl-9 pr-3 text-xs leading-5 text-low break-words">
                    <div>
                      {row.status} · {row.branch}
                    </div>
                    {row.reason === 'ready' && row.managed_servers > 0 && (
                      <div>
                        {t('cleanup.managed', { count: row.managed_servers })}
                      </div>
                    )}
                    {row.reason === 'codemap' && !pairs.length && (
                      <div>{t('cleanup.legacy')}</div>
                    )}
                    {row.reason === 'external' && (
                      <div>{t('cleanup.external')}</div>
                    )}
                    {pairs.length > 0 && (
                      <>
                        <strong>
                          CodeMap MCP ·{' '}
                          {t('mcp.pairs', { count: pairs.length })}
                        </strong>
                        <McpDetails groups={pairs} />
                        {!fromResources && (
                          <button
                            type="button"
                            className="mt-1 text-brand"
                            onClick={() => resources(row.workspace_id)}
                          >
                            {t('mcp.inspect')} →
                          </button>
                        )}
                      </>
                    )}
                    {otherHolders.length > 0 && (
                      <HolderDetails
                        row={row}
                        otherHolders={otherHolders}
                        onStop={(ticket, pid, name) =>
                          void stopProcess(row, ticket, pid, name)
                        }
                      />
                    )}
                  </div>
                )}
              </div>
            );
          })}
      </section>
    );
  }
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
        maxWidth: 600,
        maxHeight: 'min(90dvh,760px)',
      }}
      className="overflow-hidden"
    >
      <div className="border-b border-border px-4 py-3.5 pr-10">
        <DialogTitle className="flex items-center gap-2 text-lg font-semibold text-high">
          {result ? (
            <CheckCircleIcon
              weight="duotone"
              className="size-[22px] text-success"
            />
          ) : (
            <BroomIcon className="size-[22px] text-brand" />
          )}
          {result
            ? t('cleanup.deleted', { count: completed.length })
            : t('cleanup.title')}
        </DialogTitle>
        <DialogDescription className="mt-1 truncate text-xs text-low">
          <span className="font-mono text-normal">{scope}</span> ·{' '}
          {statusName || t('cleanup.statuses')}
        </DialogDescription>
      </div>
      <div
        className="min-h-0 space-y-2.5 overflow-y-auto overscroll-contain px-4 py-3"
        aria-busy={waiting}
        ref={(node) => {
          if (node) node.scrollTop = scroll.current;
        }}
        onScroll={(e) => {
          scroll.current = e.currentTarget.scrollTop;
        }}
      >
        {notice && !waiting && (
          <p role="status" className="text-xs text-normal">
            {notice}
          </p>
        )}
        {showRows ? (
          <>
            {group(result ? 'deleted' : 'ready', completed)}
            {group('kept', kept)}
          </>
        ) : waiting ? (
          <div className="flex flex-col items-center gap-3 py-3">
            <p role="status" className="text-center text-sm text-normal">
              {t(
                step === 'stopping'
                  ? 'cleanup.stopping'
                  : busy
                    ? 'cleanup.cleaning'
                    : 'cleanup.loading'
              )}
            </p>
            <div
              aria-hidden="true"
              className="h-1 w-full max-w-xs overflow-hidden rounded-full bg-brand/15 motion-reduce:hidden"
            >
              <div className="animate-compact-indeterminate h-full w-1/3 rounded-full bg-gradient-to-r from-transparent via-brand to-transparent" />
            </div>
          </div>
        ) : (
          <p role="status" className="py-3 text-center text-sm text-normal">
            {t(error ? 'cleanup.error' : 'cleanup.empty')}
          </p>
        )}
      </div>
      {hasMcp && manager.query.isError && (
        <p role="alert" className="px-4 py-2 text-xs text-error">
          {t('mcp.error')}
        </p>
      )}
      {manager.message && (
        <p role="status" className="px-4 py-2 text-xs text-high">
          {manager.message}
        </p>
      )}
      {showRows && (
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 border-y border-border bg-secondary px-4 py-2.5 text-[13px] text-normal">
          {total && (
            <>
              <HardDriveIcon className="size-4" />
              {t(result ? 'cleanup.recovered' : 'cleanup.space')}
              <strong className="text-high">{total}</strong>
            </>
          )}
          {hasMcp && !fromResources ? (
            <button
              type="button"
              className="ml-auto text-brand"
              onClick={() => resources()}
            >
              {t('mcp.resources')} →
            </button>
          ) : (
            <span
              className={
                total ? 'hidden sm:ml-auto sm:inline text-low' : 'text-low'
              }
            >
              {t('cleanup.pinned')}
            </span>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2 px-3 py-3 sm:px-4">
        {result && !error ? (
          <span className="mr-auto text-xs text-normal">
            {t('cleanup.remaining', { count: kept.length })}
          </span>
        ) : (
          <button
            type="button"
            className={secondary + ' mr-auto'}
            disabled={waiting}
            onClick={() => {
              setNotice(null);
              setFailed(false);
              setResult(null);
              scroll.current = 0;
              if (hasMcp) void manager.query.refetch();
              void preview.refetch();
            }}
          >
            <ArrowClockwiseIcon className="size-4" />
            {t('cleanup.refresh')}
          </button>
        )}
        <button
          type="button"
          className={result ? primary : secondary}
          disabled={busy}
          onClick={close}
        >
          {t(canClean ? 'cleanup.cancel' : 'cleanup.close')}
        </button>
        {canClean && (
          <button
            type="button"
            className={primary}
            onClick={() => void clean()}
          >
            {t('cleanup.next', { count: completed.length })}
            <ArrowRightIcon className="size-4" />
          </button>
        )}
      </div>
    </Dialog>
  );
});
export const FinishedCleanupDialog = defineModal<Props, void>(Cleanup);
