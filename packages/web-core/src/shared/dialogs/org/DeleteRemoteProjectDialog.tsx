import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { create, useModal } from '@ebay/nice-modal-react';
import { useTranslation } from 'react-i18next';
import {
  CircleNotchIcon,
  FolderIcon,
  WarningIcon,
} from '@phosphor-icons/react';
import { ConfirmBadge, ConfirmTarget } from '@vibe/ui/components/ConfirmDialog';
import { Checkbox } from '@vibe/ui/components/Checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@vibe/ui/components/KeyboardDialog';
import { PROJECTS_SHAPE } from 'shared/remote-types';
import type {
  DeleteProjectResponse,
  ProjectDeletionPreview,
  ProjectDeletionWorkspace,
  WorkspaceDeletionResult,
} from 'shared/types';
import { projectDeletionApi } from '@/shared/lib/api';
import { refreshShapeSource } from '@/shared/lib/electric/collections';
import { defineModal } from '@/shared/lib/modals';

export interface DeleteRemoteProjectDialogProps {
  projectId: string;
  projectName: string;
}

export type DeleteRemoteProjectResult = 'deleted' | 'canceled';

const TONES = {
  neutral: 'border-border/80 bg-secondary/50',
  danger: 'border-rose-500/35 bg-rose-500/10',
  warning: 'border-amber-500/35 bg-amber-500/10',
};

function Note({
  tone = 'neutral',
  children,
}: {
  tone?: keyof typeof TONES;
  children: ReactNode;
}) {
  return (
    <div
      className={`w-full min-w-0 space-y-1.5 rounded-lg border px-3 py-2 text-left text-[11px] leading-relaxed text-normal ${TONES[tone]}`}
    >
      {children}
    </div>
  );
}

function Row({
  workspace,
  id,
  status,
  detail,
}: {
  workspace?: ProjectDeletionWorkspace;
  id: string;
  status: string;
  detail?: string | null;
}) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-2">
      <span className="flex min-w-0 max-w-full gap-1 font-ibm-plex-mono">
        <span className="whitespace-nowrap text-high">
          {workspace?.card ?? id.slice(0, 8)}
        </span>
        {workspace && workspace.branch !== '__direct__' && (
          <span className="truncate text-low" title={workspace.branch}>
            · {workspace.branch}
          </span>
        )}
      </span>
      <span className="ml-auto text-right" title={detail ?? undefined}>
        {status}
      </span>
    </li>
  );
}

const LIST = 'max-h-[24dvh] space-y-1 overflow-y-auto';

const DeleteRemoteProjectDialogImpl = create<DeleteRemoteProjectDialogProps>(
  ({ projectId, projectName }) => {
    const modal = useModal();
    const { t } = useTranslation(['projects', 'common']);
    const tr = (key: string, options?: Record<string, unknown>) =>
      t(`deleteProjectDialog.${key}`, options ?? {}) as string;

    const [preview, setPreview] = useState<ProjectDeletionPreview | null>(null);
    const [previewFailed, setPreviewFailed] = useState(false);
    const [alsoDelete, setAlsoDelete] = useState(false);
    const [busy, setBusy] = useState(false);
    const inFlight = useRef(false);
    const [response, setResponse] = useState<DeleteProjectResponse | null>(
      null
    );
    const [unknown, setUnknown] = useState(false);

    const load = useCallback(() => {
      setPreviewFailed(false);
      projectDeletionApi
        .preview(projectId)
        .then(setPreview)
        .catch(() => setPreviewFailed(true));
    }, [projectId]);
    useEffect(load, [load]);

    const workspaces = preview?.workspaces ?? [];
    const removable = workspaces.filter((w) => !w.kept);
    const kept = workspaces.filter((w) => w.kept);
    const crews = workspaces.filter((w) => w.running);
    const selected = alsoDelete ? removable.map((w) => w.id) : [];
    const children = preview?.child_board_count ?? 0;
    const byId = new Map(workspaces.map((w) => [w.id, w]));
    const name = (id: string) => byId.get(id)?.card ?? id.slice(0, 8);

    const results: WorkspaceDeletionResult[] = response?.results ?? [];
    const position = (id: string) => workspaces.findIndex((w) => w.id === id);
    const leftover = results
      .filter((r) => r.status !== 'deleted' && r.status !== 'kept')
      .sort((a, b) => position(a.id) - position(b.id));
    const deletedProject = !!response?.project_deleted;

    const finish = (result: DeleteRemoteProjectResult) => {
      if (inFlight.current) return;
      if (result === 'deleted' || unknown) {
        void refreshShapeSource(PROJECTS_SHAPE, {}).then(() =>
          refreshShapeSource(PROJECTS_SHAPE, {})
        );
      }
      modal.resolve(result);
      modal.hide();
      // Unmount, so the next open starts unticked with a fresh preview.
      modal.remove();
    };
    const close = () => finish(deletedProject ? 'deleted' : 'canceled');

    const submit = async () => {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy(true);
      setUnknown(false);
      try {
        const ids = deletedProject ? leftover.map((r) => r.id) : selected;
        const next = await projectDeletionApi.delete(projectId, {
          workspace_ids: ids,
        });
        // A retry only reports what it was asked about.
        const merged = deletedProject
          ? {
              ...next,
              results: results.map(
                (old) => next.results.find((r) => r.id === old.id) ?? old
              ),
            }
          : next;
        // A child board added since the preview: show it as blocked rather
        // than the server's technical error.
        if (!merged.project_deleted) {
          const fresh = await projectDeletionApi
            .preview(projectId)
            .catch(() => null);
          if (fresh?.child_board_count) {
            setPreview(fresh);
            setResponse(null);
            return;
          }
        }
        setResponse(merged);
        inFlight.current = false;
        if (
          merged.project_deleted &&
          merged.results.every(
            (r) => r.status === 'deleted' || r.status === 'kept'
          )
        ) {
          finish('deleted');
        }
      } catch {
        setUnknown(true);
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    };

    const failed = response && !response.project_deleted;
    const partial = deletedProject && leftover.length > 0;
    const blocked = children > 0 && !partial;
    const title = busy
      ? tr('titleDeleting')
      : partial
        ? tr('titlePartial')
        : unknown
          ? tr('titleUnknown')
          : blocked || failed
            ? tr('titleBlocked')
            : tr('title');

    const confirmLabel = () => {
      if (partial)
        return unknown
          ? tr('retry')
          : tr('retryCleanup', { count: leftover.length });
      if (failed || unknown || previewFailed) return tr('retry');
      const count = blocked ? 0 : selected.length;
      if (crews.length && !blocked)
        return count
          ? tr('confirmStopWorkspaces', { count })
          : tr('confirmStop');
      return count ? tr('confirmWorkspaces', { count }) : tr('confirm');
    };

    const checkbox = removable.length > 0 && (
      <Note tone={alsoDelete ? 'danger' : 'neutral'}>
        <label className="flex cursor-pointer items-start gap-2">
          <Checkbox
            className="mt-0.5 border-low"
            checked={alsoDelete}
            onCheckedChange={setAlsoDelete}
            disabled={busy}
          />
          <span className="min-w-0">
            <span className="block text-xs font-semibold text-high">
              {tr('alsoDelete', { count: removable.length })}
            </span>
            <span className="block">
              {alsoDelete
                ? tr('alsoDeleteOn')
                : tr(kept.length ? 'alsoDeleteOffKept' : 'alsoDeleteOff', {
                    total: workspaces.length,
                    kept: kept.length,
                  })}
            </span>
          </span>
        </label>
      </Note>
    );

    const keptList = (heading: string) => (
      <div>
        <p className="font-semibold text-high">{heading}</p>
        <ul className={LIST}>
          {kept.map((w) => (
            <Row
              key={w.id}
              id={w.id}
              workspace={w}
              status={tr(`kept.${w.kept}`)}
            />
          ))}
        </ul>
      </div>
    );

    const body = () => {
      if (partial) {
        const removed = results.filter((r) => r.status === 'deleted');
        const done = removed.length;
        const intact = results.filter((r) => r.status === 'kept');
        const intactNames = [
          ...new Set([...kept, ...intact].map((r) => name(r.id))),
        ];
        return (
          <Note tone="danger">
            {unknown && <p role="alert">{tr('unknown')}</p>}
            <p role="alert">
              {tr('partial', {
                done,
                total: done + leftover.length,
                count: leftover.length,
              })}
            </p>
            {done > 0 && (
              <p>
                {tr('removed', {
                  names: removed.map((r) => name(r.id)).join(', '),
                })}
              </p>
            )}
            <ul className={LIST}>
              {leftover.map((r) => (
                <Row
                  key={r.id}
                  id={r.id}
                  workspace={byId.get(r.id)}
                  status={tr(`result.${r.status}`)}
                  detail={r.detail}
                />
              ))}
            </ul>
            <p>
              {intactNames.length > 0 &&
                `${tr('keptIntact', { names: intactNames.join(', ') })} `}
              {tr('cleanInSpaces')}
            </p>
          </Note>
        );
      }
      if (unknown)
        return (
          <Note tone="danger">
            <p role="alert">{tr('unknown')}</p>
          </Note>
        );
      if (blocked)
        return (
          <Note tone="warning">{tr('hasChildren', { count: children })}</Note>
        );
      if (failed)
        return (
          <Note tone="danger">
            <p role="alert" className="break-words">
              {tr('failed', { error: response.error })}
            </p>
            <p>{tr('nothingLost')}</p>
          </Note>
        );
      if (previewFailed)
        return (
          <Note tone="danger">
            <p role="alert">{tr('previewError')}</p>
          </Note>
        );
      if (!preview) return <Note>{tr('checking')}</Note>;
      return (
        <>
          {crews.length > 0 && (
            <Note tone="warning">
              <p className="font-semibold text-high">
                {tr('crews', { count: crews.length })}
              </p>
              <ul className={LIST}>
                {crews.map((w) => (
                  <Row
                    key={w.id}
                    id={w.id}
                    workspace={w}
                    status={tr('running')}
                  />
                ))}
              </ul>
            </Note>
          )}
          {checkbox}
          {alsoDelete && (
            <Note tone="danger">
              <p className="font-semibold text-high">
                {tr('willDelete', { count: removable.length })}
              </p>
              <ul className={LIST}>
                {removable.map((w) => (
                  <Row
                    key={w.id}
                    id={w.id}
                    workspace={w}
                    status={tr(`git.${w.git ?? 'unknown'}`, {
                      count: w.uncommitted_files,
                    })}
                  />
                ))}
              </ul>
              {kept.length > 0 &&
                keptList(tr('stillKept', { count: kept.length }))}
            </Note>
          )}
          {!removable.length && kept.length > 0 && (
            <Note>{keptList(tr('allKept'))}</Note>
          )}
        </>
      );
    };

    return (
      <Dialog
        confirm
        open={modal.visible}
        onOpenChange={(open) => !open && close()}
        uncloseable={busy}
      >
        <DialogContent className="w-full gap-4">
          <DialogHeader className="w-full min-w-0 items-center space-y-3 text-center">
            {busy ? (
              <div className="[&_svg]:animate-spin">
                <ConfirmBadge variant="destructive" icon={CircleNotchIcon} />
              </div>
            ) : (
              <ConfirmBadge
                variant={blocked ? 'merge' : 'destructive'}
                icon={WarningIcon}
              />
            )}
            <DialogTitle>{title}</DialogTitle>
            <ConfirmTarget label={projectName} icon={FolderIcon} />
            {!partial && !unknown && !failed && (
              <DialogDescription className="mx-auto w-full max-w-[330px] text-center text-xs leading-relaxed text-low">
                {busy ? (
                  selected.length ? (
                    tr('deletingWorkspaces', { count: selected.length })
                  ) : (
                    tr('deletingDescription')
                  )
                ) : blocked ? (
                  tr('blockedDescription')
                ) : (
                  <>
                    {tr('description')}{' '}
                    <strong className="text-high">{tr('irreversible')}</strong>
                  </>
                )}
              </DialogDescription>
            )}
          </DialogHeader>

          {busy && !partial ? (
            <>
              {checkbox}
              <Note>
                <p role="status" className="text-center">
                  {tr('busy')}
                </p>
              </Note>
            </>
          ) : (
            body()
          )}

          <DialogFooter>
            <button
              type="button"
              onClick={close}
              disabled={busy}
              className="rounded-lg border border-border bg-secondary text-normal hover:text-high disabled:opacity-50"
            >
              {blocked || partial || (unknown && !failed)
                ? t('common:buttons.close')
                : t('common:buttons.cancel')}
            </button>
            <button
              type="button"
              onClick={previewFailed ? load : submit}
              disabled={busy || blocked || (!preview && !previewFailed)}
              className="rounded-lg bg-rose-600 text-white hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? tr('deleting') : confirmLabel()}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
);

export const DeleteRemoteProjectDialog = defineModal<
  DeleteRemoteProjectDialogProps,
  DeleteRemoteProjectResult
>(DeleteRemoteProjectDialogImpl);
