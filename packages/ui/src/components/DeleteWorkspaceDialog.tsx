import { ConfirmBadge, ConfirmTarget } from './ConfirmDialog';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './KeyboardDialog';
import { Button } from './Button';
import { Checkbox } from './Checkbox';
import NiceModal, { useModal } from '@ebay/nice-modal-react';
import { GitBranchIcon, LinkBreakIcon } from '@phosphor-icons/react';
import { defineModal } from '../lib/modals';

export interface DeleteWorkspaceDialogProps {
  branchName: string;
  workspaceName?: string | null;
  hasOpenPR?: boolean;
  isDirectFolder?: boolean;
  isLinkedToIssue?: boolean;
  linkedIssueSimpleId?: string;
}

export type DeleteWorkspaceDialogResult = {
  action: 'confirmed' | 'canceled';
  deleteBranches?: boolean;
  unlinkFromIssue?: boolean;
};

const DeleteWorkspaceDialogImpl = NiceModal.create<DeleteWorkspaceDialogProps>(
  ({
    branchName,
    workspaceName,
    hasOpenPR = false,
    isDirectFolder = false,
    isLinkedToIssue = false,
    linkedIssueSimpleId,
  }) => {
    const modal = useModal();
    const { t } = useTranslation();
    const [deleteBranches, setDeleteBranches] = useState(false);
    const [unlinkFromIssue, setUnlinkFromIssue] = useState(true);
    const deleteBranchesId = useId();
    const unlinkFromIssueId = useId();

    const canDeleteBranches = !hasOpenPR && !isDirectFolder;

    const handleConfirm = () => {
      modal.resolve({
        action: 'confirmed',
        deleteBranches: canDeleteBranches && deleteBranches,
        unlinkFromIssue: isLinkedToIssue && unlinkFromIssue,
      } as DeleteWorkspaceDialogResult);
      modal.hide();
    };

    const handleCancel = () => {
      modal.resolve({ action: 'canceled' } as DeleteWorkspaceDialogResult);
      modal.hide();
    };

    return (
      <Dialog confirm open={modal.visible} onOpenChange={handleCancel}>
        <DialogContent>
          <DialogHeader className="items-center space-y-3 text-center">
            <ConfirmBadge variant="destructive" />
            <DialogTitle>
              {t('workspaces.deleteDialog.title', 'Delete Workspace')}
            </DialogTitle>
            <ConfirmTarget
              label={workspaceName || branchName}
              branch={
                workspaceName || isDirectFolder ? branchName : undefined
              }
            />
            <DialogDescription>
              {t(
                'workspaces.deleteDialog.description',
                'Are you sure you want to delete this workspace? This action cannot be undone.'
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 rounded-[10px] border border-border px-3 py-2.5 empty:hidden [&_label]:text-xs">
            {isDirectFolder ? (
              <div className="rounded-md border border-sky-500/25 bg-sky-500/10 px-3 py-2 text-xs text-sky-200 leading-relaxed">
                Đây là workspace chạy trên <strong>Folder trực tiếp</strong>{' '}
                (không dùng Git worktree). Chỉ xoá bản ghi workspace trong
                HiveKanban; thư mục và tệp nguồn trên máy của bạn được giữ
                nguyên.
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                <label
                  htmlFor={deleteBranchesId}
                  className={`flex items-center gap-3 text-sm font-medium select-none ${
                    canDeleteBranches
                      ? 'cursor-pointer'
                      : 'text-muted-foreground cursor-not-allowed'
                  }`}
                >
                  <Checkbox
                    id={deleteBranchesId}
                    checked={deleteBranches}
                    disabled={!canDeleteBranches}
                    onCheckedChange={setDeleteBranches}
                  />
                  <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
                    <GitBranchIcon className="h-4 w-4" />
                    {t(
                      'workspaces.deleteDialog.deleteBranchLabel',
                      'Delete branch'
                    )}{' '}
                    <code className="rounded bg-muted px-1 py-0.5 text-xs font-mono">
                      {branchName}
                    </code>
                  </span>
                </label>
                {hasOpenPR && (
                  <p className="text-xs text-muted-foreground pl-7">
                    {t(
                      'workspaces.deleteDialog.cannotDeleteOpenPr',
                      'Cannot delete branch while PR is open'
                    )}
                  </p>
                )}
              </div>
            )}
            {isLinkedToIssue && (
              <label
                htmlFor={unlinkFromIssueId}
                className="flex items-center gap-3 text-sm font-medium cursor-pointer select-none"
              >
                <Checkbox
                  id={unlinkFromIssueId}
                  checked={unlinkFromIssue}
                  onCheckedChange={setUnlinkFromIssue}
                />
                <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
                  <LinkBreakIcon className="h-4 w-4" />
                  {t(
                    'workspaces.deleteDialog.unlinkFromIssueLabel',
                    'Also unlink from issue'
                  )}
                  {linkedIssueSimpleId && (
                    <>
                      {' '}
                      <code className="rounded bg-muted px-1 py-0.5 text-xs font-mono">
                        {linkedIssueSimpleId}
                      </code>
                    </>
                  )}
                </span>
              </label>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={handleCancel}>
              {t('buttons.cancel')}
            </Button>
            <Button variant="destructive" onClick={handleConfirm}>
              {t('buttons.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
);

export const DeleteWorkspaceDialog = defineModal<
  DeleteWorkspaceDialogProps,
  DeleteWorkspaceDialogResult
>(DeleteWorkspaceDialogImpl);
