import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowsClockwiseIcon,
  CaretDownIcon,
  CheckIcon,
  GitMergeIcon,
  LockSimpleIcon,
  PaperPlaneTiltIcon,
  ShieldCheckIcon,
  SpinnerIcon,
  WarningIcon,
} from '@phosphor-icons/react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@vibe/ui/components/Popover';
import { ConfirmDialog } from '@vibe/ui/components/ConfirmDialog';
import { ErrorDialog } from '@vibe/ui/components/ErrorDialog';
import {
  kanbanApi,
  workspacesApi,
  type ShipIssueWorkspacesResponse,
} from '@/shared/lib/api';
import type { OpenSubIssueSummary } from '../model/subIssueDoneGuard';
import type { WorkspaceWithStats } from '@vibe/ui/components/IssueWorkspaceCard';
import { useBranchStatus } from '@/shared/hooks/useBranchStatus';
import { useWorkspaceRepo } from '@/shared/hooks/useWorkspaceRepo';
import { useMerge } from '@/shared/hooks/useMerge';
import { usePush } from '@/shared/hooks/usePush';
import { useRebase } from '@/shared/hooks/useRebase';
import { refreshShapeSource } from '@/shared/lib/electric/collections';
import { formatDateShortWithTime } from '@/shared/lib/date';
import { cn } from '@/shared/lib/utils';
import { PROJECT_ISSUES_SHAPE } from 'shared/remote-types';
import type { Issue } from 'shared/remote-types';

import { revisionProposal } from '../model/revisionProposal';
export { revisionProposal } from '../model/revisionProposal';
const OWNER = 'owner';

export function RevisionProposalPanel({
  proposal,
  headOid,
  busy,
  onConfirm,
}: {
  proposal: NonNullable<ReturnType<typeof revisionProposal>>;
  headOid: string | null;
  busy: boolean;
  onConfirm: () => void;
}) {
  const { t } = useTranslation('kanban');
  return (
    <div className="break-words text-xs text-normal" aria-live="polite">
      <p>
        {t('review.proposalReason', 'Lý do')}: {proposal.reason}
      </p>
      <p>
        {t('review.proposalRevision', 'Revision đề xuất')}:{' '}
        <span className="font-ibm-plex-mono">{proposal.revision}</span>
      </p>
      <p>
        {t(
          'review.proposalAction',
          'Xác nhận duyệt revision này; không tự merge hoặc push.'
        )}
      </p>
      {proposal.revision !== headOid && (
        <p role="status">
          {t(
            'review.proposalStale',
            'Revision không khớp HEAD hiện tại; cần đề xuất lại.'
          )}
        </p>
      )}
      <button
        type="button"
        onClick={onConfirm}
        disabled={busy || !headOid || proposal.revision !== headOid}
        className="mt-2 w-full rounded bg-brand px-3 py-2 font-semibold text-white hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand"
      >
        {t('review.confirmProposal', 'Xác nhận đề xuất')}
      </button>
    </div>
  );
}

export function isRevisionApproved(issue: Issue): boolean {
  const metadata = issue.extension_metadata;
  return (
    !(
      metadata &&
      typeof metadata === 'object' &&
      !Array.isArray(metadata) &&
      'hivekanban_approval_proposal' in metadata
    ) &&
    issue.approval_scope === 'revision' &&
    !!issue.approval_revision &&
    !!issue.approval_owner
  );
}

export function revisionApprovalMatchesHead(
  issue: Issue,
  headOid: string | null | undefined
): boolean {
  return (
    isRevisionApproved(issue) &&
    !!headOid &&
    issue.approval_revision === headOid
  );
}

export interface InReviewApprovalPopupProps {
  issue: Issue;
  projectId: string;
  workspaceId: string;
  branch: string;
  hasCodeChanges?: boolean;
  workspaces?: WorkspaceWithStats[];
  targetIssueKey?: string | null;
  openSubIssues?: OpenSubIssueSummary[];
  readyStackedSubIssueCount?: number;
  compactLabel?: boolean;
  onOpenIssue?: (issueId: string) => void;
  onOpenWorkspace?: (workspaceId: string) => void;
  onApprovedWithoutChanges?: () => Promise<void> | void;
  onMerged?: () => Promise<void> | void;
}

export function InReviewApprovalPopup({
  issue,
  projectId,
  workspaceId,
  branch,
  hasCodeChanges = true,
  workspaces = [],
  targetIssueKey,
  openSubIssues,
  readyStackedSubIssueCount = 0,
  compactLabel = false,
  onOpenIssue,
  onOpenWorkspace,
  onApprovedWithoutChanges,
  onMerged,
}: InReviewApprovalPopupProps) {
  const { t } = useTranslation('kanban');
  const queryClient = useQueryClient();

  const { repos, selectedRepoId } = useWorkspaceRepo(workspaceId);
  const repoId = selectedRepoId ?? repos[0]?.id ?? null;
  const { data: branchStatuses } = useBranchStatus(workspaceId);
  const matchingBranchStatus = useMemo(() => {
    if (!branchStatuses || branchStatuses.length === 0) return null;
    const matching = repoId
      ? branchStatuses.find((status) => status.repo_id === repoId)
      : undefined;
    return matching ?? branchStatuses[0] ?? null;
  }, [branchStatuses, repoId]);
  const headOid = matchingBranchStatus?.head_oid ?? null;
  const proposal = revisionProposal(issue);
  const commitsBehind = matchingBranchStatus?.commits_behind ?? 0;
  const commitsAhead = matchingBranchStatus?.commits_ahead ?? 0;
  const isRebaseInProgress = Boolean(
    matchingBranchStatus?.is_rebase_in_progress
  );
  const conflictedFiles = matchingBranchStatus?.conflicted_files ?? [];
  const hasConflicts = isRebaseInProgress || conflictedFiles.length > 0;
  const effectiveHasCodeChanges =
    hasCodeChanges || hasConflicts || commitsAhead > 0;
  const targetBranchName = matchingBranchStatus?.target_branch_name ?? 'target';

  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<
    'approve' | 'merge' | 'push' | 'abort' | 'batch_children' | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const approving = useRef(false);
  const completeButton = useRef<HTMLButtonElement>(null);
  const hasOpenSubIssues = Boolean(openSubIssues && openSubIssues.length > 0);
  const canBatchMergeSubIssues = Boolean(
    hasOpenSubIssues && readyStackedSubIssueCount === openSubIssues!.length
  );
  const [chainMode, setChainMode] = useState<'to_root' | 'to_parent'>(
    'to_root'
  );
  const [selectedTipIds, setSelectedTipIds] = useState<string[]>([]);
  const [shipOutcome, setShipOutcome] =
    useState<ShipIssueWorkspacesResponse | null>(null);
  const popoverId = `in-review-approval-${issue.id}`;

  const leafTips = useMemo(
    () => workspaces.filter((w) => w.isLeafTip !== false),
    [workspaces]
  );
  const isMultiWorkspace = workspaces.length >= 2;
  const isSingleStackedChain =
    isMultiWorkspace && leafTips.length === 1 && (leafTips[0]?.depth ?? 0) > 0;
  const isMultiTipForest = isMultiWorkspace && leafTips.length > 1;
  const rootBranchName = leafTips[0]?.rootBranch ?? targetBranchName;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setShipOutcome(null);
    setChainMode('to_root');
    const defaultTip =
      leafTips[0]?.localWorkspaceId ?? leafTips[0]?.id ?? workspaceId;
    setSelectedTipIds(defaultTip ? [defaultTip] : []);
  }, [open, leafTips, workspaceId]);

  const invalidateProject = useCallback(async () => {
    await refreshShapeSource(PROJECT_ISSUES_SHAPE, {
      project_id: projectId,
    });
    await queryClient.invalidateQueries();
  }, [projectId, queryClient]);

  const handleGitSuccess = useCallback(() => {
    setOpen(false);
    setError(null);
    void invalidateProject();
  }, [invalidateProject]);

  const handleMergeSuccess = useCallback(async () => {
    setOpen(false);
    setError(null);
    if (onMerged) {
      await onMerged();
    }
    await invalidateProject();
  }, [invalidateProject, onMerged]);

  const handleGitError = useCallback((err: unknown) => {
    setError(err instanceof Error ? err.message : String(err));
  }, []);

  const mergeMutation = useMerge(
    workspaceId,
    () => void handleMergeSuccess(),
    handleGitError
  );
  const pushMutation = usePush(workspaceId, handleGitSuccess, handleGitError);
  const rebaseMutation = useRebase(
    workspaceId,
    repoId ?? undefined,
    () => {
      setError(null);
      void invalidateProject();
    },
    (err) => {
      const msg = 'message' in err && err.message ? err.message : null;
      setError(msg ?? 'Rebase thất bại.');
    }
  );

  const gitUnlocked = revisionApprovalMatchesHead(issue, headOid);
  const runningAction = mergeMutation.isPending
    ? 'merge'
    : pushMutation.isPending
      ? 'push'
      : rebaseMutation.isPending
        ? 'rebase'
        : busy;

  const approve = async () => {
    if (busy || approving.current) return;
    if (effectiveHasCodeChanges && !headOid) {
      setError(
        t('review.revisionRequired', 'Chưa lấy được commit SHA hiện tại.')
      );
      return;
    }
    approving.current = true;
    setBusy('approve');
    setError(null);
    try {
      await kanbanApi.approveIssue(issue.id, {
        owner: OWNER,
        scope: effectiveHasCodeChanges ? 'revision' : 'issue',
        revision: effectiveHasCodeChanges ? headOid : null,
      });
      if (!effectiveHasCodeChanges && onApprovedWithoutChanges) {
        await onApprovedWithoutChanges();
        setOpen(false);
      }
      await invalidateProject();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (effectiveHasCodeChanges) setError(message);
      else
        void ErrorDialog.show({
          title: t('common:error'),
          message,
          returnFocus: () => completeButton.current,
        });
    } finally {
      approving.current = false;
      setBusy(null);
    }
  };

  const confirmProposal = async () => {
    if (busy || approving.current || !proposal || proposal.revision !== headOid)
      return;
    approving.current = true;
    setBusy('approve');
    setError(null);
    try {
      await kanbanApi.confirmRevisionProposal(issue.id, {
        proposal_id: proposal.id,
        revision: proposal.revision,
        owner: OWNER,
      });
      await invalidateProject();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      approving.current = false;
      setBusy(null);
    }
  };

  const confirmGit = async (action: 'merge' | 'push' | 'push_ws') => {
    if (!repoId || !headOid) return;
    const destLabel =
      action === 'push_ws'
        ? branch
        : targetIssueKey
          ? `${targetIssueKey} (${targetBranchName})`
          : rootBranchName;
    const title =
      action === 'merge'
        ? targetIssueKey
          ? `Gộp vào ${targetIssueKey}`
          : isMultiWorkspace
            ? t('review.mergeMultiConfirmTitle', 'Merge workspace đã chọn')
            : t('review.mergeConfirmTitle', 'Merge branch')
        : action === 'push_ws'
          ? t('review.pushWsConfirmTitle', 'Push nhánh workspace')
          : t('review.pushMainConfirmTitle', 'Push nhánh gốc');
    const confirmText =
      action === 'merge'
        ? targetIssueKey
          ? `Gộp → ${targetIssueKey}`
          : t('review.merge', 'Merge')
        : action === 'push_ws'
          ? t('review.pushWs', 'Push nhánh WS')
          : t('review.pushMain', 'Push {{branch}}', { branch: destLabel });
    const result = await ConfirmDialog.show({
      title,
      message:
        action === 'merge'
          ? targetIssueKey
            ? `Gộp nhánh ${branch} vào workspace của ${targetIssueKey} (${targetBranchName}). Không tác động nhánh main và không push.`
            : isSingleStackedChain && chainMode === 'to_root'
              ? `Merge cả chuỗi vào ${destLabel}. Hành động này sẽ không push.`
              : isMultiTipForest
                ? `Merge ${selectedTipIds.length} nhánh đã chọn vào ${destLabel}.`
                : t(
                    'review.mergeConfirmMessage',
                    'Merge branch vào target. Hành động này sẽ không push.'
                  )
          : action === 'push_ws'
            ? `Push nhánh workspace (${branch}) lên remote để mở PR.`
            : `Push nhánh ${destLabel} lên remote.`,
      confirmText,
      cancelText: t('common:buttons.cancel'),
      variant: action === 'merge' ? 'merge' : 'info',
      target: {
        label: destLabel,
        branch: headOid,
      },
    });
    if (result !== 'confirmed') return;

    try {
      if (action === 'merge') {
        if (isMultiWorkspace) {
          setBusy('merge');
          setError(null);
          const ids = isSingleStackedChain
            ? [leafTips[0].localWorkspaceId ?? leafTips[0].id]
            : selectedTipIds;
          const res = await kanbanApi.shipIssueWorkspaces(issue.id, {
            workspaceIds: ids,
            mode: isSingleStackedChain ? chainMode : 'to_root',
            push: false,
          });
          setShipOutcome(res);
          if (res.failedAt) {
            setError(
              `Conflict ở workspace ${res.failedAt.workspaceId.slice(0, 8)} → ${res.failedAt.targetBranch}: ${res.failedAt.conflictedFiles.join(', ') || res.failedAt.message}`
            );
            await invalidateProject();
            return;
          }
          if (res.mergedToRoot) {
            await handleMergeSuccess();
          } else {
            setOpen(false);
            await invalidateProject();
          }
          return;
        }
        await mergeMutation.mutateAsync({ repoId });
      } else if (action === 'push_ws') {
        await pushMutation.mutateAsync({
          repo_id: repoId,
          await_approval: false,
          target: 'workspace',
        });
      } else {
        setBusy('push');
        setError(null);
        const pushRes = await workspacesApi.push(workspaceId, {
          repo_id: repoId,
          await_approval: false,
          target: 'target_branch',
        });
        if (!pushRes.success) {
          setError(pushRes.message ?? `Push ${destLabel} thất bại.`);
          return;
        }
        handleGitSuccess();
      }
    } catch (err) {
      handleGitError(err);
    } finally {
      setBusy(null);
    }
  };

  const abortConflicts = async () => {
    if (!repoId || runningAction !== null) return;
    setBusy('abort');
    setError(null);
    try {
      await workspacesApi.abortConflicts(workspaceId, { repo_id: repoId });
      await invalidateProject();
    } catch (err) {
      handleGitError(err);
    } finally {
      setBusy(null);
    }
  };

  const batchMergeSubIssues = async () => {
    if (!openSubIssues || openSubIssues.length === 0 || runningAction !== null)
      return;
    const confirmed = await ConfirmDialog.show({
      title: `Gộp ${openSubIssues.length} issue con vào ${issue.simple_id}`,
      message: `Hệ thống sẽ duyệt revision, tự rebase và gộp tuần tự ${openSubIssues.map((s) => s.simpleId).join(', ')} vào nhánh workspace của ${issue.simple_id}, sau đó chuyển các thẻ con sang Done.`,
      confirmText: 'Duyệt & Gộp tất cả',
      cancelText: t('common:buttons.cancel'),
      variant: 'merge',
    });
    if (confirmed !== 'confirmed') return;

    setBusy('batch_children');
    setError(null);
    try {
      const res = await kanbanApi.mergeReadySubIssues(issue.id, {
        approveOwner: OWNER,
      });
      if (res.failedAt) {
        setError(
          `Conflict khi gộp vào ${res.failedAt.targetBranch}: ${res.failedAt.conflictedFiles.join(', ') || res.failedAt.message}`
        );
        await invalidateProject();
        return;
      }
      setOpen(false);
      await invalidateProject();
    } catch (err) {
      handleGitError(err);
    } finally {
      setBusy(null);
    }
  };

  const isApproved = effectiveHasCodeChanges
    ? gitUnlocked
    : Boolean(issue.approval_scope && issue.approval_owner);
  const hasRunningWorkspace = workspaces.some((w) => w.isRunning);

  if (hasOpenSubIssues) {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded border border-amber-500/45 bg-amber-500/15 px-2.5 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-500/25 focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={popoverId}
          >
            <LockSimpleIcon className="size-3.5 shrink-0" weight="bold" />
            <span>Chờ {openSubIssues!.length} issue con</span>
            <CaretDownIcon
              className="size-3 shrink-0 opacity-80"
              weight="bold"
            />
          </button>
        </PopoverTrigger>
        <PopoverContent
          id={popoverId}
          align="end"
          sideOffset={6}
          className="z-[10001] flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2.5"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="flex items-start gap-2 rounded border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-200">
            <LockSimpleIcon
              className="mt-0.5 size-3.5 shrink-0"
              weight="bold"
            />
            <div className="min-w-0">
              <p className="font-semibold">
                Chưa thể Ship — còn {openSubIssues!.length} issue con chưa đóng
              </p>
              <p className="mt-0.5 text-[11px] text-amber-100/80">
                Hoàn tất hoặc gộp hết các issue con để mở khóa Ship thẻ cha.
              </p>
            </div>
          </div>

          {error && (
            <p
              role="alert"
              className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-xs leading-relaxed text-rose-200"
            >
              <WarningIcon
                className="mr-1 inline size-3.5 shrink-0 align-[-2px]"
                weight="bold"
              />
              {error}
            </p>
          )}

          <div className="flex flex-col gap-1">
            {openSubIssues!.map((sub) => (
              <button
                key={sub.id}
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenIssue?.(sub.id);
                }}
                className="flex items-center justify-between gap-2 rounded border border-border/70 bg-panel px-2 py-1.5 text-left text-xs hover:bg-secondary/60 transition-colors"
              >
                <span className="min-w-0 truncate">
                  <span className="font-ibm-plex-mono text-normal mr-1.5">
                    {sub.simpleId}
                  </span>
                  <span className="text-high">{sub.title}</span>
                </span>
                <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-[10px] text-low">
                  {sub.statusName}
                </span>
              </button>
            ))}
          </div>

          {canBatchMergeSubIssues && (
            <button
              type="button"
              disabled={runningAction !== null}
              aria-busy={runningAction === 'batch_children'}
              onClick={() => void batchMergeSubIssues()}
              className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-50"
            >
              {runningAction === 'batch_children' ? (
                <SpinnerIcon className="size-3.5 animate-spin" weight="bold" />
              ) : (
                <GitMergeIcon className="size-3.5" weight="bold" />
              )}
              Duyệt & Gộp {openSubIssues!.length} issue con vào{' '}
              {issue.simple_id}
            </button>
          )}
        </PopoverContent>
      </Popover>
    );
  }

  if (!effectiveHasCodeChanges) {
    if (isApproved) {
      return (
        <span
          className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded border border-emerald-500/30 bg-emerald-500/15 px-2.5 text-xs font-medium text-emerald-300"
          title="Thẻ đã được đánh dấu hoàn thành"
        >
          <CheckIcon className="size-3.5" weight="bold" />
          {t('review.completedTask', 'Đã hoàn thành')}
        </span>
      );
    }

    return (
      <button
        ref={completeButton}
        type="button"
        disabled={runningAction !== null || hasRunningWorkspace}
        aria-busy={runningAction === 'approve'}
        title={
          hasRunningWorkspace
            ? 'Agent đang chạy — chờ hoàn tất trước khi đánh dấu xong thẻ'
            : 'Đánh dấu hoàn thành thẻ và chuyển sang Done'
        }
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          void approve();
        }}
        className={cn(
          'inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded bg-emerald-600 px-2.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-500',
          'focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50'
        )}
      >
        {runningAction === 'approve' ? (
          <SpinnerIcon className="size-3.5 animate-spin" weight="bold" />
        ) : (
          <CheckIcon className="size-3.5" weight="bold" />
        )}
        {t('review.completeTask', 'Hoàn thành thẻ')}
      </button>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          className={cn(
            'inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded px-2.5 text-xs font-semibold transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand',
            hasConflicts
              ? 'border border-amber-500/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
              : isApproved
                ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                : 'bg-brand text-white hover:bg-brand-hover'
          )}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={popoverId}
          aria-label={t('review.openPopup', 'Owner duyệt / merge / push')}
        >
          {hasConflicts ? (
            <WarningIcon className="size-3.5 shrink-0" weight="bold" />
          ) : isApproved ? (
            <CheckIcon className="size-3.5 shrink-0" weight="bold" />
          ) : (
            <ShieldCheckIcon className="size-3.5 shrink-0" weight="bold" />
          )}
          <span>
            {hasConflicts
              ? t('review.conflictShort', 'Rebase conflict')
              : targetIssueKey
                ? isApproved
                  ? compactLabel
                    ? `Gộp → ${targetIssueKey}`
                    : `Đã duyệt → ${targetIssueKey}`
                  : compactLabel
                    ? `Gộp → ${targetIssueKey}`
                    : `Duyệt & Gộp → ${targetIssueKey}`
                : isApproved
                  ? t('review.approvedShort', 'Đã duyệt')
                  : t('review.buttonCompact', 'Duyệt & Ship')}
          </span>
          <CaretDownIcon className="size-3 shrink-0 opacity-80" weight="bold" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        id={popoverId}
        align="end"
        sideOffset={6}
        className="z-[10001] flex w-[min(21rem,calc(100vw-2rem))] flex-col gap-2.5"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          className={cn(
            'flex items-center justify-between gap-2 rounded border px-2.5 py-2 text-xs',
            gitUnlocked
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
              : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
          )}
          aria-live="polite"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            {gitUnlocked ? (
              <CheckIcon
                className="size-3.5 shrink-0 text-emerald-400"
                weight="bold"
              />
            ) : (
              <ShieldCheckIcon
                className="size-3.5 shrink-0 text-amber-400"
                weight="bold"
              />
            )}
            <span className="truncate font-medium">
              {gitUnlocked
                ? t('review.approvedInline', 'Đã duyệt · {{owner}}{{time}}', {
                    owner: issue.approval_owner ?? OWNER,
                    time: issue.approval_at
                      ? ` · ${formatDateShortWithTime(issue.approval_at)}`
                      : '',
                  })
                : proposal
                  ? t('review.pendingApproval', 'Đang chờ xác nhận')
                  : t('review.unapprovedStatus', 'Chưa duyệt')}
            </span>
          </div>
          {headOid && (
            <span
              title={headOid}
              className={cn(
                'rounded px-1.5 py-0.5 font-ibm-plex-mono text-[11px] shrink-0',
                gitUnlocked
                  ? 'bg-emerald-950/60 text-emerald-300'
                  : 'bg-secondary/80 text-normal'
              )}
            >
              {headOid.slice(0, 8)}
            </span>
          )}
        </div>

        {proposal && (
          <RevisionProposalPanel
            proposal={proposal}
            headOid={headOid}
            busy={runningAction !== null}
            onConfirm={() => void confirmProposal()}
          />
        )}

        {error && (
          <p
            role="alert"
            className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-xs leading-relaxed text-rose-200"
          >
            <WarningIcon
              className="mr-1 inline size-3.5 shrink-0 align-[-2px]"
              weight="bold"
            />
            {error}
          </p>
        )}

        <div className="flex flex-col gap-2">
          {!gitUnlocked && (
            <button
              type="button"
              onClick={approve}
              disabled={runningAction !== null || !headOid}
              aria-busy={runningAction === 'approve'}
              className={cn(
                'inline-flex h-8 w-full items-center justify-center gap-1.5 rounded bg-brand px-3 text-xs font-semibold text-white transition-colors hover:bg-brand-hover',
                'focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50'
              )}
            >
              {runningAction === 'approve' ? (
                <SpinnerIcon className="size-3.5 animate-spin" weight="bold" />
              ) : (
                <CheckIcon className="size-3.5" weight="bold" />
              )}
              {t('review.approveThisRevision', 'Duyệt revision này')}
            </button>
          )}
          {hasConflicts && (
            <div className="space-y-2 rounded border border-amber-500/35 bg-amber-500/10 p-2.5 text-xs text-amber-200">
              <div className="flex items-start gap-1.5">
                <WarningIcon
                  className="mt-0.5 size-3.5 shrink-0"
                  weight="bold"
                />
                <div className="min-w-0 space-y-1">
                  <p className="font-medium">
                    {t(
                      'review.rebaseConflictTitle',
                      'Đang có rebase/conflict chưa xử lý'
                    )}
                  </p>
                  {conflictedFiles.length > 0 && (
                    <ul className="max-h-20 space-y-0.5 overflow-auto font-mono text-[11px] text-amber-100/90">
                      {conflictedFiles.map((file) => (
                        <li key={file} className="truncate">
                          {file}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
              {repoId && (
                <button
                  type="button"
                  onClick={() => void abortConflicts()}
                  disabled={runningAction !== null}
                  aria-busy={runningAction === 'abort'}
                  className="inline-flex h-7 w-full items-center justify-center gap-1.5 rounded border border-amber-400/40 bg-amber-500/20 px-2.5 text-[11px] font-semibold text-amber-100 transition-colors hover:bg-amber-500/30 disabled:opacity-50"
                >
                  {runningAction === 'abort' && (
                    <SpinnerIcon
                      className="size-3 animate-spin"
                      weight="bold"
                    />
                  )}
                  {t('review.abortRebase', 'Huỷ Rebase (Abort)')}
                </button>
              )}
            </div>
          )}
          {isSingleStackedChain && (
            <div className="space-y-1.5 rounded border border-border/70 bg-panel p-2 text-xs">
              <div className="flex flex-wrap items-center gap-1 text-[11px] text-normal">
                <span className="font-semibold text-sky-300">
                  Chuỗi {workspaces.length} tầng
                </span>
                <span className="text-low">→ {rootBranchName}</span>
              </div>
              <label className="flex cursor-pointer items-start gap-2 rounded border border-border/60 p-1.5 hover:bg-secondary/40">
                <input
                  type="radio"
                  name={`chain-mode-${issue.id}`}
                  checked={chainMode === 'to_root'}
                  onChange={() => setChainMode('to_root')}
                  className="mt-0.5"
                />
                <span>
                  <span className="block font-medium text-high">
                    Merge cả chuỗi về {rootBranchName}
                  </span>
                  <span className="block text-[10px] text-low">
                    Gộp tuần tự từ ngọn về gốc rồi chuyển Done
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2 rounded border border-border/60 p-1.5 hover:bg-secondary/40">
                <input
                  type="radio"
                  name={`chain-mode-${issue.id}`}
                  checked={chainMode === 'to_parent'}
                  onChange={() => setChainMode('to_parent')}
                  className="mt-0.5"
                />
                <span>
                  <span className="block font-medium text-normal">
                    Chỉ merge vào nhánh cha
                  </span>
                  <span className="block text-[10px] text-low">
                    Gộp nội bộ, giữ card ở In Review
                  </span>
                </span>
              </label>
            </div>
          )}

          {isMultiTipForest && (
            <div className="space-y-1.5 rounded border border-border/70 bg-panel p-2 text-xs">
              <div className="text-[11px] font-semibold text-normal">
                Chọn nhánh đích cần Ship → {rootBranchName}
              </div>
              {leafTips.map((tip) => {
                const tipId = tip.localWorkspaceId ?? tip.id;
                const checked = selectedTipIds.includes(tipId);
                const mergedOk =
                  shipOutcome?.succeededWorkspaceIds.includes(tipId) ?? false;
                const failedHere = shipOutcome?.failedAt?.workspaceId === tipId;
                return (
                  <label
                    key={tip.id}
                    className={cn(
                      'flex cursor-pointer items-start gap-2 rounded border p-1.5 transition-colors',
                      failedHere
                        ? 'border-rose-500/50 bg-rose-500/10'
                        : mergedOk
                          ? 'border-emerald-500/40 bg-emerald-500/10'
                          : checked
                            ? 'border-brand/50 bg-brand/10'
                            : 'border-border/60 hover:bg-secondary/40'
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={mergedOk}
                      onChange={() =>
                        setSelectedTipIds((prev) =>
                          prev.includes(tipId)
                            ? prev.filter((id) => id !== tipId)
                            : [...prev, tipId]
                        )
                      }
                      className="mt-0.5"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-high">
                        {tip.name ?? tip.branch ?? 'Workspace'}
                      </span>
                      <span className="block text-[10px] text-low">
                        +{tip.linesAdded} -{tip.linesRemoved}
                        {(tip.depth ?? 0) > 0 ? ' · kèm nhánh nền' : ''}
                        {mergedOk ? ' · ✓ Đã merge' : ''}
                      </span>
                    </span>
                  </label>
                );
              })}
              <p className="text-[10px] text-low">
                Tự rebase sạch giữ nguyên quyền duyệt; nếu có conflict sẽ dừng
                tại nhánh đó.
              </p>
            </div>
          )}

          {shipOutcome?.failedAt && onOpenWorkspace && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenWorkspace(shipOutcome.failedAt!.workspaceId);
              }}
              className="inline-flex h-7 w-full items-center justify-center rounded border border-rose-500/50 bg-rose-500/15 px-2.5 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25"
            >
              Mở workspace bị conflict để xử lý
            </button>
          )}

          {targetIssueKey && (
            <div className="rounded border border-sky-500/35 bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-200">
              Đích gộp: nhánh workspace của{' '}
              <span className="font-ibm-plex-mono font-semibold">
                {targetIssueKey}
              </span>{' '}
              ({targetBranchName}) — không tác động{' '}
              <span className="font-ibm-plex-mono">main</span>.
            </div>
          )}

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => void confirmGit('merge')}
              disabled={
                hasConflicts ||
                !gitUnlocked ||
                !repoId ||
                !headOid ||
                (isMultiTipForest && selectedTipIds.length === 0) ||
                runningAction !== null
              }
              aria-busy={runningAction === 'merge'}
              className={cn(
                'inline-flex h-8 w-full items-center justify-center gap-1.5 rounded border px-2.5 text-xs font-semibold transition-colors',
                targetIssueKey && 'col-span-2',
                'focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50',
                gitUnlocked
                  ? 'border-emerald-500/40 bg-emerald-600 text-white hover:bg-emerald-500'
                  : 'border-border bg-secondary/70 text-low'
              )}
            >
              {runningAction === 'merge' ? (
                <SpinnerIcon className="size-3.5 animate-spin" weight="bold" />
              ) : !gitUnlocked ? (
                <LockSimpleIcon className="size-3.5" weight="bold" />
              ) : (
                <GitMergeIcon className="size-3.5" weight="bold" />
              )}
              {targetIssueKey
                ? `Gộp vào ${targetIssueKey}`
                : isSingleStackedChain
                  ? chainMode === 'to_root'
                    ? 'Merge chuỗi'
                    : 'Merge vào cha'
                  : isMultiTipForest
                    ? `Merge (${selectedTipIds.length})`
                    : t('review.merge', 'Merge')}
            </button>
            {!targetIssueKey && (
              <button
                type="button"
                onClick={() => void confirmGit('push')}
                disabled={
                  hasConflicts ||
                  !gitUnlocked ||
                  !repoId ||
                  !headOid ||
                  runningAction !== null
                }
                aria-busy={runningAction === 'push'}
                className={cn(
                  'inline-flex h-8 w-full items-center justify-center gap-1.5 rounded border px-2.5 text-xs font-semibold transition-colors',
                  'focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50',
                  gitUnlocked
                    ? 'border-sky-500/40 bg-sky-600 text-white hover:bg-sky-500'
                    : 'border-border bg-secondary/70 text-low'
                )}
              >
                {runningAction === 'push' ? (
                  <SpinnerIcon
                    className="size-3.5 animate-spin"
                    weight="bold"
                  />
                ) : !gitUnlocked ? (
                  <LockSimpleIcon className="size-3.5" weight="bold" />
                ) : (
                  <PaperPlaneTiltIcon className="size-3.5" weight="bold" />
                )}
                {t('review.pushMainLabel', 'Push {{branch}}', {
                  branch: rootBranchName,
                })}
              </button>
            )}
          </div>
          {gitUnlocked && (
            <div className="flex items-center justify-between text-[10px] text-low">
              <span>Hoặc đẩy nhánh riêng mở PR:</span>
              <button
                type="button"
                disabled={runningAction !== null || !repoId || !headOid}
                onClick={() => void confirmGit('push_ws')}
                className="font-medium text-sky-400 hover:underline disabled:opacity-50"
              >
                ↗ Push nhánh WS
              </button>
            </div>
          )}
          {commitsBehind > 0 && !hasConflicts && repoId && (
            <button
              type="button"
              onClick={() => void rebaseMutation.mutateAsync({ repoId })}
              disabled={runningAction !== null}
              aria-busy={runningAction === 'rebase'}
              className={cn(
                'inline-flex h-8 w-full items-center justify-center gap-1.5 rounded border border-border bg-secondary/70 px-3 text-xs font-medium text-normal transition-colors hover:bg-secondary hover:text-high',
                'focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50'
              )}
            >
              {runningAction === 'rebase' ? (
                <SpinnerIcon className="size-3.5 animate-spin" weight="bold" />
              ) : (
                <ArrowsClockwiseIcon className="size-3.5" weight="bold" />
              )}
              {t('review.rebaseBehind', 'Rebase lên {{target}} (↓ {{count}})', {
                target: targetBranchName,
                count: commitsBehind,
              })}
            </button>
          )}
          {!gitUnlocked && (
            <p className="flex items-center justify-center gap-1 text-[11px] text-low">
              <span>
                {t(
                  'review.unlockHint',
                  'Duyệt revision để mở khóa Merge & Push'
                )}
              </span>
            </p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
