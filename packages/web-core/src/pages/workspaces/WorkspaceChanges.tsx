import { VerificationActivity } from '@/shared/dialogs/Verification';
import { WorkspaceActivityProvider } from './WorkspaceActivity';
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
  ArrowUpRightIcon,
  CaretDownIcon,
  FileTextIcon,
  ImageIcon,
  LinkIcon,
  MinusIcon,
  XIcon,
} from '@phosphor-icons/react';
import type { AuxiliaryGitPillState } from '@vibe/ui/components/AuxiliaryPaneHeader';
import type { Workspace, RepoWithTargetBranch } from 'shared/types';
import type { Artifact } from '@/shared/components/IssueArtifacts';
import { sourceHighlights } from './sourceHighlights';
import { useDiffs, useDiffStats } from '@/shared/stores/useWorkspaceDiffStore';
import { useWorkspacePanelState } from '@/shared/stores/useUiPreferencesStore';
import {
  isImageFileOrMime,
  openInWorkbench,
} from '@/shared/stores/useWorkbenchInspectorStore';
import { isDirectWorkspaceRepos } from '@/shared/lib/directFolder';
import { WorkspaceChangesContext } from '@/shared/hooks/WorkspaceChangesContext';
import { deriveWorkspaceChangesSurfaceState } from '@/shared/hooks/workspaceChangesSurface';
import { cn } from '@/shared/lib/utils';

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

  const anchorElRef = useRef<HTMLElement | null>(null);
  const virtualAnchorRef = useRef({
    getBoundingClientRect: () => {
      if (anchorElRef.current && anchorElRef.current.isConnected) {
        return anchorElRef.current.getBoundingClientRect();
      }
      const right =
        typeof window !== 'undefined' ? window.innerWidth - 24 : 800;
      return new DOMRect(Math.max(0, right), 48, 0, 0);
    },
  });

  const headerTrigger = useRef<HTMLButtonElement>(null);
  const [activitySlot, setActivitySlot] = useState<HTMLDivElement | null>(null);
  const [sources, setSources] = useState<HTMLDivElement | null>(null);
  const [uploadSlot, setUploadSlot] = useState<HTMLSpanElement | null>(null);
  const [collapsedByWorkspace, setCollapsedByWorkspace] = useState<
    Record<string, boolean>
  >({});
  const [popoverWorkspaceId, setPopoverWorkspaceId] = useState<string | null>(
    null
  );
  const [notesOpen, setNotesOpen] = useState(false);

  const isDirectWorkspace = useMemo(
    () => isDirectWorkspaceRepos(repos),
    [repos]
  );
  const hasGit = !isDirectWorkspace && repos.length > 0;
  const isWorkbenchOpen = panelMode !== null;
  const isUserCollapsed = Boolean(collapsedByWorkspace[workspace.id]);
  const { showFloatingIsland, popoverOpen } =
    deriveWorkspaceChangesSurfaceState({
      hasGit,
      isWorkbenchOpen,
      isUserCollapsed,
      isPopoverForWorkspace: popoverWorkspaceId === workspace.id,
    });

  const closePopover = useCallback(() => {
    setPopoverWorkspaceId(null);
  }, []);

  const handleToggle = useCallback(
    (element?: HTMLElement | null) => {
      if (hasGit && !isWorkbenchOpen) {
        setCollapsedByWorkspace((prev) => ({
          ...prev,
          [workspace.id]: !prev[workspace.id],
        }));
        return;
      }
      anchorElRef.current = element ?? headerTrigger.current ?? null;
      setPopoverWorkspaceId((curr) =>
        curr === workspace.id ? null : workspace.id
      );
    },
    [hasGit, isWorkbenchOpen, workspace.id]
  );

  useEffect(() => {
    setNotesOpen(false);
    setPopoverWorkspaceId(null);
  }, [workspace.id]);

  useEffect(() => {
    setPopoverWorkspaceId(null);
  }, [isWorkbenchOpen]);

  useEffect(() => {
    const shortcut = (event: Event) => {
      if ((event as CustomEvent).detail !== workspace.id) return;
      handleToggle(headerTrigger.current);
    };
    window.addEventListener('workspace:toggle-git', shortcut);
    return () => window.removeEventListener('workspace:toggle-git', shortcut);
  }, [workspace.id, handleToggle]);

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
    enabled: showFloatingIsland || popoverOpen || isWorkbenchOpen,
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
      onOpenGit: handleToggle,
    };
  }, [
    approval,
    branchStatus,
    headOid,
    isDirectWorkspace,
    isMerged,
    handleToggle,
    repos,
    selectedSummaryWs?.isRunning,
    workspace.branch,
  ]);

  const renderCard = (mode: 'floating' | 'popover') => (
    <div
      className={cn(
        'new-design pointer-events-auto rounded-2xl border border-border/80 bg-secondary p-3 text-xs text-normal shadow-2xl overflow-y-auto overscroll-contain',
        mode === 'floating'
          ? 'w-[268px] xl:w-[292px] max-h-full'
          : 'w-[304px] max-w-[calc(100vw-24px)] max-h-[min(640px,var(--radix-popover-content-available-height))]'
      )}
    >
      {linkedIssue?.project_id && (
        <VerificationActivity
          key={workspace.id}
          projectId={linkedIssue.project_id}
          workspaceId={workspace.id}
        />
      )}
      {hasGit && (
        <>
          <div className="flex items-center justify-between gap-2 px-1.5 pb-1.5">
            <span className="font-medium text-low">Changes</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-low transition-colors hover:bg-panel hover:text-high"
                title="Mở tab Changes (Diff) trong Workbench"
                onClick={() => {
                  closePopover();
                  openAuxiliaryTab('changes');
                }}
              >
                <span>
                  Xem Diff
                  {stats.files_changed > 0 ? ` · ${stats.files_changed}` : ''}
                </span>
                <ArrowUpRightIcon className="size-3.5" />
              </button>
              {mode === 'floating' ? (
                <button
                  type="button"
                  aria-label="Ẩn hộp thay đổi"
                  title="Ẩn hộp thay đổi (mở lại qua V G)"
                  className="rounded-md p-1 text-low transition-colors hover:bg-panel hover:text-high"
                  onClick={() =>
                    setCollapsedByWorkspace((prev) => ({
                      ...prev,
                      [workspace.id]: true,
                    }))
                  }
                >
                  <MinusIcon className="size-3.5" weight="bold" />
                </button>
              ) : (
                <Popover.Close
                  aria-label="Đóng"
                  className="rounded-md p-1 text-low transition-colors hover:bg-panel hover:text-high"
                >
                  <XIcon className="size-3.5" />
                </Popover.Close>
              )}
            </div>
          </div>

          <GitPanelContainer
            variant="codex"
            selectedWorkspace={workspace}
            repos={repos}
          />

          <div className="my-2.5 h-px bg-border/70" />
        </>
      )}

      <div ref={setActivitySlot} />
      <div>
        <div className="flex items-center justify-between gap-2 px-1.5 pb-1.5">
          <span className="font-medium text-low">Sources</span>
          <div className="flex items-center gap-1">
            <span ref={setUploadSlot} className="inline-flex items-center" />
            {!hasGit && mode === 'popover' && (
              <Popover.Close
                aria-label="Đóng"
                className="rounded-md p-1 text-low transition-colors hover:bg-panel hover:text-high"
              >
                <XIcon className="size-3.5" />
              </Popover.Close>
            )}
          </div>
        </div>

        <div ref={setSources} className="mb-1 space-y-1 empty:hidden" />

        {artifactFiles.length > 0 ? (
          <div className="space-y-0.5">
            {sourceHighlights(artifactFiles).map((file) => {
              const isImage = isImageFileOrMime(file.name, file.mime);
              return (
                <button
                  type="button"
                  key={file.path}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-normal transition-colors hover:bg-panel hover:text-high"
                  title={file.path}
                  onClick={() => {
                    closePopover();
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
                  {isImage ? (
                    <ImageIcon className="size-4 shrink-0 text-low" />
                  ) : (
                    <FileTextIcon className="size-4 shrink-0 text-low" />
                  )}
                  <span className="truncate">{file.name}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="px-2 py-1 text-low">Chưa có tài liệu</p>
        )}

        <div className="mt-1.5 flex items-center justify-between border-t border-border/60 px-1 pt-1.5">
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-low transition-colors hover:bg-panel hover:text-high"
            onClick={() => {
              closePopover();
              openAuxiliaryTab('artifacts');
            }}
          >
            <LinkIcon className="size-3.5" />
            <span>View all ({artifactFiles.length})</span>
          </button>

          <button
            type="button"
            aria-expanded={notesOpen}
            onClick={() => setNotesOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-low transition-colors hover:bg-panel hover:text-high"
          >
            <span>Ghi chú</span>
            <CaretDownIcon
              className={cn(
                'size-3 transition-transform',
                notesOpen && 'rotate-180'
              )}
            />
          </button>
        </div>

        {notesOpen && (
          <div className="mt-2 space-y-2 border-t border-border/70 pt-2">
            <HeadedSessionIds workspace={workspace} />
            <PreviewControlsContainer
              workspaceId={workspace.id}
              className="border-b border-border/60"
            />
            <WorkspaceNotesContainer compact />
          </div>
        )}
      </div>
    </div>
  );

  const floatingIsland =
    showFloatingIsland || (!hasGit && !isWorkbenchOpen && !popoverOpen) ? (
      <aside
        data-testid="workspace-floating-changes"
        aria-label="Thay đổi và tài liệu workspace"
        className="new-design pointer-events-none absolute top-3 right-3 bottom-3 z-20 flex flex-col items-end"
      >
        {showFloatingIsland ? (
          renderCard('floating')
        ) : (
          <div
            ref={setActivitySlot}
            className="pointer-events-auto w-[268px] empty:hidden max-h-full overflow-y-auto rounded-2xl border border-border bg-secondary p-3 text-xs text-normal shadow-2xl"
          />
        )}
      </aside>
    ) : null;

  return (
    <WorkspaceChangesContext.Provider
      value={{
        workspaceId: workspace.id,
        projectId: linkedIssue?.project_id,
        artifactsCount: artifactFiles.length,
        hasGit,
        floatingIsland,
        gitPill,
        sources,
        uploadSlot,
      }}
    >
      <WorkspaceActivityProvider
        workspaceId={workspace.id}
        slot={activitySlot}
        close={closePopover}
      >
        {children}
      </WorkspaceActivityProvider>
      <Popover.Root
        open={popoverOpen}
        onOpenChange={(next) => {
          if (!next) closePopover();
        }}
      >
        <Popover.Anchor virtualRef={virtualAnchorRef} />
        <Popover.Portal>
          <Popover.Content
            side="bottom"
            align="end"
            sideOffset={8}
            collisionPadding={12}
            aria-label="Thay đổi và thông tin workspace"
            onInteractOutside={(event) => {
              if (anchorElRef.current?.contains(event.target as Node))
                event.preventDefault();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (document.activeElement === document.body)
                anchorElRef.current?.focus({ preventScroll: true });
            }}
            className="z-50 outline-none"
          >
            {renderCard('popover')}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </WorkspaceChangesContext.Provider>
  );
}
