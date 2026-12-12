import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckIcon, ShieldCheckIcon, SpinnerIcon } from '@phosphor-icons/react';
import { useActions } from '@/shared/hooks/useActions';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { useWorkspacesContext } from '@/shared/hooks/useWorkspacesContext';
import { usePush } from '@/shared/hooks/usePush';
import { useRenameBranch } from '@/shared/hooks/useRenameBranch';
import { useBranchStatus } from '@/shared/hooks/useBranchStatus';
import { useUiPreferencesStore } from '@/shared/stores/useUiPreferencesStore';
import { useDiffs } from '@/shared/stores/useWorkspaceDiffStore';
import { kanbanApi } from '@/shared/lib/api';
import { useWorkspaceIssueApproval } from '@/features/kanban/model/workspaceIssueApproval';
import { ConfirmDialog } from '@vibe/ui/components/ConfirmDialog';
import { ForcePushDialog } from '@/shared/dialogs/command-bar/ForcePushDialog';
import { CommandBarDialog } from '@/shared/dialogs/command-bar/CommandBarDialog';
import { GitPanel, type RepoInfo } from '@vibe/ui/components/GitPanel';
import { Actions } from '@/shared/actions';
import type { RepoAction } from '@vibe/ui/components/RepoCard';
import type { Workspace, RepoWithTargetBranch, Merge } from 'shared/types';

export interface GitPanelContainerProps {
  selectedWorkspace: Workspace | undefined;
  repos: RepoWithTargetBranch[];
}

type PushState = 'idle' | 'pending' | 'success' | 'error';

export function GitPanelContainer({
  selectedWorkspace,
  repos,
}: GitPanelContainerProps) {
  const { executeAction } = useActions();
  const diffs = useDiffs();
  const { activeWorkspaces, archivedWorkspaces } = useWorkspaceContext();
  const { workspaces: remoteWorkspaces } = useWorkspacesContext();
  const repoActions = useUiPreferencesStore((s) => s.repoActions);
  const setRepoAction = useUiPreferencesStore((s) => s.setRepoAction);

  // Hooks for branch management (moved from WorkspacesLayout)
  const renameBranch = useRenameBranch(selectedWorkspace?.id);
  const { data: branchStatus, isLoading: isBranchStatusLoading } =
    useBranchStatus(selectedWorkspace?.id);

  const linkedRemoteWorkspace = useMemo(() => {
    if (!selectedWorkspace?.id) return null;
    return (
      remoteWorkspaces.find(
        (w) => w.local_workspace_id === selectedWorkspace.id
      ) ?? null
    );
  }, [remoteWorkspaces, selectedWorkspace?.id]);

  const linkedIssueId = linkedRemoteWorkspace?.issue_id ?? null;
  const { data: linkedIssue } = useQuery({
    queryKey: ['issue', linkedIssueId],
    queryFn: () => kanbanApi.getIssue(linkedIssueId!),
    enabled: !!linkedIssueId,
  });

  const headOid = useMemo(() => {
    if (!branchStatus || branchStatus.length === 0) return null;
    const primaryRepoId = repos[0]?.id;
    const matching = primaryRepoId
      ? branchStatus.find((s) => s.repo_id === primaryRepoId)
      : undefined;
    return matching?.head_oid ?? branchStatus[0]?.head_oid ?? null;
  }, [branchStatus, repos]);

  const selectedSummaryWs = useMemo(() => {
    if (!selectedWorkspace?.id) return undefined;
    return (
      activeWorkspaces.find((w) => w.id === selectedWorkspace.id) ??
      archivedWorkspaces.find((w) => w.id === selectedWorkspace.id)
    );
  }, [selectedWorkspace?.id, activeWorkspaces, archivedWorkspaces]);

  const isMerged =
    selectedSummaryWs?.prStatus === 'merged' ||
    Boolean(
      branchStatus?.some((repoStatus) =>
        repoStatus.merges.some(
          (m) =>
            m.type === 'direct' ||
            (m.type === 'pr' && m.pr_info.status === 'merged')
        )
      )
    );

  const approval = useWorkspaceIssueApproval({
    linkedIssue,
    headOid,
    diffsCount: diffs.length,
    summaryFilesChanged: selectedSummaryWs?.filesChanged,
    branchStatus,
    branchStatusLoaded: !isBranchStatusLoading || branchStatus !== undefined,
    isMerged,
  });

  const approvalGate = useMemo(() => {
    if (!linkedIssue) return undefined;
    if (approval.mode === 'code' && !headOid) return undefined;
    if (
      approval.mode === 'no_code' &&
      !approval.isApproved &&
      !approval.needsApproval
    ) {
      return undefined;
    }

    const shortSha = headOid ? headOid.slice(0, 8) : null;
    if (isMerged && shortSha) {
      const target =
        branchStatus?.[0]?.target_branch_name ??
        repos[0]?.target_branch ??
        'main';
      return (
        <div className="flex items-center justify-between gap-2 rounded border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-2 text-xs text-emerald-200">
          <div className="flex items-center gap-1.5 min-w-0">
            <CheckIcon
              className="size-3.5 shrink-0 text-emerald-400"
              weight="bold"
            />
            <span className="truncate font-medium">Đã merge vào {target}</span>
          </div>
          <span className="rounded bg-emerald-950/60 px-1.5 py-0.5 font-ibm-plex-mono text-[11px] text-emerald-300 shrink-0">
            {shortSha}
          </span>
        </div>
      );
    }

    if (approval.mode === 'no_code') {
      if (approval.isApproved) {
        return (
          <div className="flex items-center justify-between gap-2 rounded border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-2 text-xs text-emerald-200">
            <div className="flex items-center gap-1.5 min-w-0">
              <CheckIcon
                className="size-3.5 shrink-0 text-emerald-400"
                weight="bold"
              />
              <span className="truncate font-medium">
                Đã duyệt &amp; hoàn thành ·{' '}
                {linkedIssue.approval_owner ?? 'owner'}
              </span>
            </div>
            <span className="rounded bg-emerald-950/60 px-1.5 py-0.5 text-[11px] text-emerald-300 shrink-0">
              Không đổi code
            </span>
          </div>
        );
      }

      return (
        <div className="flex items-center justify-between gap-2 rounded border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-xs">
          <div className="flex items-center gap-1.5 min-w-0 text-amber-200">
            <ShieldCheckIcon
              className="size-3.5 shrink-0 text-amber-400"
              weight="bold"
            />
            <span className="truncate font-medium">
              Chưa duyệt nghiệm thu · 0 thay đổi code
            </span>
          </div>
          <button
            type="button"
            disabled={approval.approving}
            onClick={() => void approval.approve()}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded bg-emerald-600 px-2.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {approval.approving ? (
              <SpinnerIcon className="size-3 animate-spin" weight="bold" />
            ) : (
              <CheckIcon className="size-3.5" weight="bold" />
            )}
            Duyệt &amp; Hoàn thành
          </button>
        </div>
      );
    }

    if (approval.isApproved && shortSha) {
      return (
        <div className="flex items-center justify-between gap-2 rounded border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-2 text-xs text-emerald-200">
          <div className="flex items-center gap-1.5 min-w-0">
            <CheckIcon
              className="size-3.5 shrink-0 text-emerald-400"
              weight="bold"
            />
            <span className="truncate font-medium">
              Đã duyệt · {linkedIssue.approval_owner ?? 'owner'}
            </span>
          </div>
          <span className="rounded bg-emerald-950/60 px-1.5 py-0.5 font-ibm-plex-mono text-[11px] text-emerald-300 shrink-0">
            {shortSha}
          </span>
        </div>
      );
    }

    if (!approval.needsApproval || !shortSha) return undefined;

    return (
      <div className="flex items-center justify-between gap-2 rounded border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-xs">
        <div className="flex items-center gap-1.5 min-w-0 text-amber-200">
          <ShieldCheckIcon
            className="size-3.5 shrink-0 text-amber-400"
            weight="bold"
          />
          <span className="truncate font-medium">Chưa duyệt</span>
          <span className="font-ibm-plex-mono text-[11px] text-amber-300/80 shrink-0">
            {shortSha}
          </span>
        </div>
        <button
          type="button"
          disabled={approval.approving}
          onClick={() => void approval.approve()}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded bg-brand px-2.5 text-xs font-semibold text-white transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {approval.approving && (
            <SpinnerIcon className="size-3 animate-spin" weight="bold" />
          )}
          Duyệt revision
        </button>
      </div>
    );
  }, [linkedIssue, headOid, isMerged, branchStatus, repos, approval]);

  // Get PR info from workspace summary (available immediately, no git calls needed)
  const summaryPr = useMemo(() => {
    if (!selectedWorkspace?.id) return undefined;
    const ws =
      activeWorkspaces.find((w) => w.id === selectedWorkspace.id) ??
      archivedWorkspaces.find((w) => w.id === selectedWorkspace.id);
    if (!ws?.prStatus || !ws.prNumber) return undefined;
    return {
      prNumber: ws.prNumber,
      prUrl: ws.prUrl,
      prStatus: ws.prStatus,
    };
  }, [selectedWorkspace?.id, activeWorkspaces, archivedWorkspaces]);

  const handleBranchNameChange = useCallback(
    (newName: string) => {
      renameBranch.mutate(newName);
    },
    [renameBranch]
  );

  // Transform repos to RepoInfo format (moved from WorkspacesLayout)
  // Uses workspace summary PR data as a fast fallback before branchStatus loads
  const repoInfos: RepoInfo[] = useMemo(
    () =>
      repos.map((repo) => {
        const repoStatus = branchStatus?.find((s) => s.repo_id === repo.id);

        let prNumber: number | undefined;
        let prUrl: string | undefined;
        let prStatus: 'open' | 'merged' | 'closed' | 'unknown' | undefined;

        if (repoStatus?.merges) {
          const openPR = repoStatus.merges.find(
            (m: Merge) => m.type === 'pr' && m.pr_info.status === 'open'
          );
          const mergedPR = repoStatus.merges.find(
            (m: Merge) => m.type === 'pr' && m.pr_info.status === 'merged'
          );

          const relevantPR = openPR || mergedPR;
          if (relevantPR && relevantPR.type === 'pr') {
            prNumber = Number(relevantPR.pr_info.number);
            prUrl = relevantPR.pr_info.url;
            prStatus = relevantPR.pr_info.status;
          } else if (
            repoStatus.merges.some((m: Merge) => m.type === 'direct')
          ) {
            prStatus = 'merged';
          }
        } else if (summaryPr) {
          // Use workspace summary PR data as a fast fallback while branchStatus loads.
          // The summary is fetched from the DB (no git calls) and is already cached.
          prNumber = summaryPr.prNumber;
          prUrl = summaryPr.prUrl;
          prStatus = summaryPr.prStatus;
        } else if (selectedSummaryWs?.prStatus === 'merged') {
          prStatus = 'merged';
        }

        return {
          id: repo.id,
          name: repo.display_name || repo.name,
          targetBranch: repo.target_branch || 'main',
          commitsAhead: repoStatus?.commits_ahead ?? 0,
          commitsBehind: repoStatus?.commits_behind ?? 0,
          remoteCommitsAhead: repoStatus?.remote_commits_ahead ?? 0,
          prNumber,
          prUrl,
          prStatus,
          isTargetRemote: repoStatus?.is_target_remote ?? false,
          hasUncommittedChanges: repoStatus?.has_uncommitted_changes ?? false,
        };
      }),
    [repos, branchStatus, summaryPr, selectedSummaryWs?.prStatus]
  );

  // Track push state per repo: idle, pending, success, or error
  const [pushStates, setPushStates] = useState<Record<string, PushState>>({});
  const pushStatesRef = useRef<Record<string, PushState>>({});
  pushStatesRef.current = pushStates;
  const successTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentPushRepoRef = useRef<string | null>(null);

  // Reset push-related state when the selected workspace changes to avoid
  // leaking push state across workspaces with repos that share the same ID.
  useEffect(() => {
    setPushStates({});
    pushStatesRef.current = {};
    currentPushRepoRef.current = null;

    if (successTimeoutRef.current) {
      clearTimeout(successTimeoutRef.current);
      successTimeoutRef.current = null;
    }
  }, [selectedWorkspace?.id]);
  // Use push hook for direct API access with proper error handling
  const pushMutation = usePush(
    selectedWorkspace?.id,
    // onSuccess
    () => {
      const repoId = currentPushRepoRef.current;
      if (!repoId) return;
      setPushStates((prev) => ({ ...prev, [repoId]: 'success' }));
      // Clear success state after 2 seconds
      successTimeoutRef.current = setTimeout(() => {
        setPushStates((prev) => ({ ...prev, [repoId]: 'idle' }));
      }, 2000);
    },
    // onError
    async (err, errorData) => {
      const repoId = currentPushRepoRef.current;
      if (!repoId) return;

      // Handle force push required - show confirmation dialog
      if (errorData?.type === 'force_push_required' && selectedWorkspace?.id) {
        setPushStates((prev) => ({ ...prev, [repoId]: 'idle' }));
        await ForcePushDialog.show({
          workspaceId: selectedWorkspace.id,
          repoId,
        });
        return;
      }

      // Show error state and dialog for other errors
      setPushStates((prev) => ({ ...prev, [repoId]: 'error' }));
      const message =
        err instanceof Error ? err.message : 'Failed to push changes';
      ConfirmDialog.show({
        title: 'Error',
        message,
        confirmText: 'OK',
        showCancelButton: false,
        variant: 'destructive',
      });
      // Clear error state after 3 seconds
      successTimeoutRef.current = setTimeout(() => {
        setPushStates((prev) => ({ ...prev, [repoId]: 'idle' }));
      }, 3000);
    }
  );

  // Clean up timeout on unmount
  useEffect(() => {
    return () => {
      if (successTimeoutRef.current) {
        clearTimeout(successTimeoutRef.current);
      }
    };
  }, []);

  // Compute repoInfos with push button state
  const repoInfosWithPushButton = useMemo(
    () =>
      repoInfos.map((repo) => {
        const state = pushStates[repo.id] ?? 'idle';
        const hasUnpushedCommits =
          repo.prStatus === 'open' && (repo.remoteCommitsAhead ?? 0) > 0;
        // Show push button if there are unpushed commits OR if we're in a push flow
        // (pending/success/error states keep the button visible for feedback)
        const isInPushFlow = state !== 'idle';
        return {
          ...repo,
          showPushButton: hasUnpushedCommits && !isInPushFlow,
          isPushPending: state === 'pending',
          isPushSuccess: state === 'success',
          isPushError: state === 'error',
          actionsLocked: Boolean(
            linkedIssueId &&
              (!linkedIssue ||
                !branchStatus ||
                (approval.mode === 'code' && !approval.isApproved && !isMerged))
          ),
        };
      }),
    [
      repoInfos,
      pushStates,
      linkedIssueId,
      branchStatus,
      approval.mode,
      approval.isApproved,
      linkedIssue,
      isMerged,
    ]
  );

  // Handle opening command bar for repo actions
  const handleMoreClick = useCallback(
    (repoId: string) => {
      CommandBarDialog.show({
        page: 'repoActions',
        workspaceId: selectedWorkspace?.id,
        repoId,
      });
    },
    [selectedWorkspace?.id]
  );

  // Handle GitPanel actions using the action system
  const handleActionsClick = useCallback(
    async (repoId: string, action: RepoAction) => {
      if (!selectedWorkspace?.id) return;

      // Map RepoAction to Action definitions
      const actionMap = {
        commit: Actions.GitCommit,
        'pull-request': Actions.GitCreatePR,
        'link-pr': Actions.GitLinkPR,
        merge: Actions.GitMerge,
        rebase: Actions.GitRebase,
        'change-target': Actions.GitChangeTarget,
        push: Actions.GitPush,
      };

      const actionDef = actionMap[action];
      if (!actionDef) return;

      // Execute git action with workspaceId and repoId
      await executeAction(actionDef, selectedWorkspace.id, repoId);
    },
    [selectedWorkspace, executeAction]
  );

  // Handle push button click - use mutation for proper state tracking
  const handlePushClick = useCallback(
    (repoId: string) => {
      // Use ref to check current state to avoid stale closure
      if (pushStatesRef.current[repoId] === 'pending') return;

      // Clear any existing timeout
      if (successTimeoutRef.current) {
        clearTimeout(successTimeoutRef.current);
        successTimeoutRef.current = null;
      }

      // Track which repo we're pushing
      currentPushRepoRef.current = repoId;
      setPushStates((prev) => ({ ...prev, [repoId]: 'pending' }));
      pushMutation.mutate({
        repo_id: repoId,
        await_approval: false,
        target: 'workspace',
      });
    },
    [pushMutation]
  );

  return (
    <GitPanel
      repos={repoInfosWithPushButton}
      repoSelectedActions={repoActions}
      workingBranchName={selectedWorkspace?.branch ?? ''}
      onWorkingBranchNameChange={handleBranchNameChange}
      onActionsClick={handleActionsClick}
      onRepoActionChange={setRepoAction}
      onPushClick={handlePushClick}
      onMoreClick={handleMoreClick}
      onAddRepo={() => console.log('Add repo clicked')}
      approvalGate={approvalGate}
    />
  );
}
