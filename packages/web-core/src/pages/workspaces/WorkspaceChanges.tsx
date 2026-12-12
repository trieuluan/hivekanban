import { useQuery } from '@tanstack/react-query';
import { useBranchStatus } from '@/shared/hooks/useBranchStatus';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { useWorkspacesContext } from '@/shared/hooks/useWorkspacesContext';
import { kanbanApi } from '@/shared/lib/api';
import { useWorkspaceIssueApproval } from '@/features/kanban/model/workspaceIssueApproval';
import { GitPanelContainer } from './GitPanelContainer';
import { WorkspaceNotesContainer } from './WorkspaceNotesContainer';
import { HeadedSessionIds } from '@/pages/kanban/HeadedSessionIds';
import { PreviewControlsContainer } from './PreviewControlsContainer';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import * as Popover from '@radix-ui/react-popover';
import {
  GitBranchIcon,
  GitDiffIcon,
  FileIcon,
  XIcon,
  CaretDownIcon,
} from '@phosphor-icons/react';
import type { AuxiliaryGitPillState } from '@vibe/ui/components/AuxiliaryPaneHeader';
import type { Workspace, RepoWithTargetBranch } from 'shared/types';
import type { Artifact } from '@/pages/kanban/IssueArtifacts';
import { useDiffs, useDiffStats } from '@/shared/stores/useWorkspaceDiffStore';
import { useWorkspacePanelState } from '@/shared/stores/useUiPreferencesStore';
import { openInWorkbench } from '@/shared/stores/useWorkbenchInspectorStore';
import { isDirectWorkspaceRepos } from '@/shared/lib/directFolder';
import { WorkspaceChangesContext } from '@/shared/hooks/WorkspaceChangesContext';

type Props = {
  workspace?: Workspace;
  repos: RepoWithTargetBranch[];
  children: ReactNode;
};
export function WorkspaceChanges({ workspace, repos, children }: Props) {
  if (!workspace) return children;
  return (
    <ChangesProvider workspace={workspace} repos={repos}>
      {children}
    </ChangesProvider>
  );
}

function ChangesProvider({ workspace, repos, children }: Required<Props>) {
  const diffs = useDiffs();
  const stats = useDiffStats();
  const { openAuxiliaryTab, rightMainPanelMode: panelMode } =
    useWorkspacePanelState(workspace.id);
  const anchor = useRef<HTMLElement | null>(null);
  const [sources, setSources] = useState<HTMLDivElement | null>(null);
  const headerTrigger = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const open = opened === workspace.id;
  const toggle = useCallback(
    (element: HTMLElement) => {
      anchor.current = element;
      setOpened((current) => (current === workspace.id ? null : workspace.id));
    },
    [workspace.id]
  );
  useEffect(() => {
    setOpened(null);
    const shortcut = (event: Event) => {
      if ((event as CustomEvent).detail !== workspace.id) return;
      const button = trigger.current ?? headerTrigger.current;
      if (button) toggle(button);
    };
    window.addEventListener('workspace:toggle-git', shortcut);
    return () => window.removeEventListener('workspace:toggle-git', shortcut);
  }, [workspace.id, toggle]);
  const { activeWorkspaces, archivedWorkspaces } = useWorkspaceContext();
  const { workspaces: remoteWorkspaces } = useWorkspacesContext();
  const { data: branchStatus, isLoading: isBranchStatusLoading } =
    useBranchStatus(workspace.id);

  const linkedIssueId = useMemo(() => {
    const match = remoteWorkspaces.find(
      (w) => w.local_workspace_id === workspace.id
    );
    return match?.issue_id ?? null;
  }, [remoteWorkspaces, workspace.id]);

  const { data: linkedIssue } = useQuery({
    queryKey: ['issue', linkedIssueId],
    queryFn: () => kanbanApi.getIssue(linkedIssueId!),
    enabled: !!linkedIssueId,
  });

  const effectiveArtifactsId = linkedIssueId ?? workspace.id;
  const { data: artifactFiles = [] } = useQuery<Artifact[]>({
    queryKey: ['artifacts', effectiveArtifactsId],
    queryFn: async () => {
      const response = await fetch(
        `/api/issues/${effectiveArtifactsId}/artifacts`
      );
      if (!response.ok) return [];
      const body = await response.json();
      return body?.success && Array.isArray(body.data) ? body.data : [];
    },
    enabled: open || !!panelMode,
    refetchInterval: 5000,
  });

  const headOid = useMemo(() => {
    if (!branchStatus || branchStatus.length === 0) return null;
    const primaryRepoId = repos[0]?.id;
    const matching = primaryRepoId
      ? branchStatus.find((s) => s.repo_id === primaryRepoId)
      : undefined;
    return matching?.head_oid ?? branchStatus[0]?.head_oid ?? null;
  }, [branchStatus, repos]);

  const selectedSummaryWs = useMemo(
    () =>
      activeWorkspaces.find((w) => w.id === workspace.id) ??
      archivedWorkspaces.find((w) => w.id === workspace.id),
    [workspace.id, activeWorkspaces, archivedWorkspaces]
  );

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

  const isDirectWorkspace = useMemo(
    () => isDirectWorkspaceRepos(repos),
    [repos]
  );

  const gitPill = useMemo<AuxiliaryGitPillState>(() => {
    const uncommittedCount = branchStatus?.reduce(
      (sum, r) => sum + (r.uncommitted_count ?? 0),
      0
    );
    let status: AuxiliaryGitPillState['status'] = 'clean';
    if (isMerged) status = 'merged';
    else if (approval.isApproved) status = 'approved';
    else if (approval.needsApproval && !selectedSummaryWs?.isRunning) {
      status = 'needs_approval';
    } else if (uncommittedCount && uncommittedCount > 0) status = 'dirty';

    const isNoCodeMode = approval.mode === 'no_code' || isDirectWorkspace;
    const directFolderLabel = repos[0]
      ? repos[0].display_name || repos[0].name
      : 'Folder trực tiếp';
    return {
      branchName: isDirectWorkspace ? directFolderLabel : workspace.branch,
      isDirectFolder: isDirectWorkspace,
      isTaskCompletionMode: isNoCodeMode,
      shortSha: isDirectWorkspace ? null : headOid ? headOid.slice(0, 7) : null,
      uncommittedCount: isDirectWorkspace ? undefined : uncommittedCount,
      status,
      approving: approval.approving,
      approveLabel: isNoCodeMode ? 'Hoàn thành thẻ' : 'Approve',
      approveTitle: isNoCodeMode
        ? isDirectWorkspace
          ? 'Đánh dấu hoàn thành công việc trên Folder trực tiếp và chuyển thẻ sang Done'
          : 'Đánh dấu hoàn thành công việc (không có thay đổi Git) và chuyển thẻ sang Done'
        : 'Approve current HEAD revision',
      approvedLabel: isNoCodeMode ? 'Đã hoàn thành' : 'Đã duyệt',
      onApprove:
        status === 'needs_approval' ? () => void approval.approve() : undefined,
      anchorRef: headerTrigger,
      onOpenGit: toggle,
    };
  }, [
    approval,
    branchStatus,
    headOid,
    isDirectWorkspace,
    isMerged,
    toggle,
    repos,
    selectedSummaryWs?.isRunning,
    workspace.branch,
  ]);

  const hasGit = !isDirectWorkspace && repos.length > 0;
  const conflictCount =
    branchStatus?.reduce(
      (sum, r) => sum + (r.conflicted_files?.length ?? 0),
      0
    ) ?? 0;
  const ahead =
    branchStatus?.reduce((sum, r) => sum + (r.commits_ahead ?? 0), 0) ?? 0;
  const label = conflictCount
    ? 'Xung đột'
    : gitPill.status === 'merged'
      ? 'Đã merge'
      : gitPill.status === 'approved'
        ? 'Đã duyệt'
        : gitPill.status === 'needs_approval'
          ? 'Chờ duyệt'
          : stats.files_changed
            ? stats.files_changed + ' tệp'
            : workspace.branch;
  const totals = (
    <span className="inline-flex shrink-0 gap-1 font-mono tabular-nums">
      <span className="text-success">+{stats.lines_added}</span>
      <span className="text-error">−{stats.lines_removed}</span>
    </span>
  );
  const button = hasGit ? (
    <button
      type="button"
      ref={trigger}
      onClick={(e) => toggle(e.currentTarget)}
      aria-haspopup="dialog"
      aria-expanded={open}
      title={workspace.branch + ' · Git (V G)'}
      className="inline-flex min-w-0 max-w-[18rem] items-center gap-1.5 rounded bg-panel px-2 py-1 text-base text-normal hover:bg-tertiary hover:text-high focus-visible:ring-1 focus-visible:ring-brand"
    >
      <GitBranchIcon className="size-icon-sm shrink-0" />
      <span
        className={
          'truncate ' +
          (conflictCount
            ? 'text-error'
            : gitPill.status === 'needs_approval'
              ? 'text-warning'
              : gitPill.status === 'approved'
                ? 'text-success'
                : '')
        }
      >
        {label}
      </span>
      {stats.files_changed > 0 ? totals : null}
      {ahead > 0 && gitPill.status === 'approved' && (
        <span className="shrink-0 text-success">↑{ahead}</span>
      )}
      <CaretDownIcon className="size-icon-xs shrink-0" />
    </button>
  ) : undefined;
  const close = () => setOpened(null);
  return (
    <WorkspaceChangesContext.Provider
      value={{
        workspaceId: workspace.id,
        projectId: linkedIssue?.project_id,
        artifactsCount: artifactFiles.length,
        button,
        gitPill,
        sources,
      }}
    >
      {children}
      <Popover.Root
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <Popover.Anchor virtualRef={anchor} />
        <Popover.Portal>
          <Popover.Content
            side="top"
            align="start"
            sideOffset={8}
            collisionPadding={12}
            aria-label="Thay đổi và thông tin workspace"
            onInteractOutside={(event) => {
              if (anchor.current?.contains(event.target as Node))
                event.preventDefault();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (document.activeElement === document.body)
                anchor.current?.focus({ preventScroll: true });
            }}
            className="new-design z-50 w-[390px] max-w-[calc(100vw-24px)] max-h-[min(680px,var(--radix-popover-content-available-height))] overflow-y-auto overscroll-contain rounded-xl border border-border bg-secondary text-base text-normal shadow-2xl"
          >
            <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-border bg-secondary px-base py-2">
              <span className="font-medium text-high">
                {hasGit ? 'Thay đổi' : 'Workspace'}
              </span>
              {hasGit && (
                <button
                  type="button"
                  className="ml-auto flex min-w-0 items-center gap-1.5 rounded px-2 py-1 hover:bg-panel hover:text-high"
                  onClick={() => {
                    close();
                    openAuxiliaryTab('changes');
                  }}
                >
                  <GitDiffIcon className="size-icon-sm" />
                  Xem Diff · {stats.files_changed} tệp {totals}
                </button>
              )}
              <Popover.Close
                aria-label="Đóng"
                className="rounded p-1 hover:bg-panel"
              >
                <XIcon className="size-icon-sm" />
              </Popover.Close>
            </div>
            {hasGit && (
              <GitPanelContainer selectedWorkspace={workspace} repos={repos} />
            )}
            <div className="border-t border-border px-base py-2">
              <div className="flex items-center justify-between gap-2 py-1">
                <span className="font-medium text-high">Tài liệu</span>
                <button
                  type="button"
                  className="text-low hover:text-high"
                  onClick={() => {
                    close();
                    openAuxiliaryTab('artifacts');
                  }}
                >
                  Xem tất cả ({artifactFiles.length})
                </button>
              </div>
              <div ref={setSources} />
              {artifactFiles.slice(0, 3).map((file) => (
                <button
                  type="button"
                  key={file.path}
                  className="flex w-full items-center gap-2 rounded py-1.5 text-left hover:bg-panel hover:text-high"
                  title={file.path}
                  onClick={() => {
                    close();
                    openInWorkbench(workspace.id, {
                      type: 'artifact',
                      issueId: effectiveArtifactsId,
                      path: file.path,
                      name: file.name,
                      mime: file.mime,
                      sizeBytes: file.size,
                    });
                  }}
                >
                  <FileIcon className="size-icon-sm shrink-0" />
                  <span className="truncate">{file.name}</span>
                </button>
              ))}
            </div>
            <details className="border-t border-border">
              <summary className="cursor-pointer px-base py-2.5 font-medium hover:text-high">
                Thông tin workspace & ghi chú
              </summary>
              <HeadedSessionIds workspace={workspace} />
              <PreviewControlsContainer
                workspaceId={workspace.id}
                className="border-b border-border"
              />
              <WorkspaceNotesContainer />
            </details>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </WorkspaceChangesContext.Provider>
  );
}
