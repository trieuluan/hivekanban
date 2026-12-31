import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowSquareOutIcon,
  ArrowsInLineVerticalIcon,
  ArrowsOutLineVerticalIcon,
  ColumnsIcon,
  RowsIcon,
  SidebarSimpleIcon,
  SpinnerIcon,
  TextAlignLeftIcon,
  XIcon,
} from '@phosphor-icons/react';
import type { DiffStats } from 'shared/types';
import type { WorkspaceWithStats } from '@vibe/ui/components/IssueWorkspaceCard';
import { Dialog, DialogContent, DialogTitle } from '@vibe/ui/components/Dialog';
import { Tooltip } from '@vibe/ui/components/Tooltip';
import { cn } from '@/shared/lib/utils';
import { sortDiffs } from '@/shared/lib/fileTreeUtils';
import { useDiffStream } from '@/shared/hooks/useDiffStream';
import { ReviewProvider } from '@/shared/hooks/ReviewProvider';
import {
  ChangesViewContext,
  type ScrollToFileCallback,
} from '@/shared/hooks/useChangesView';
import {
  createWorkspaceDiffStore,
  WorkspaceDiffStoreContext,
} from '@/shared/stores/useWorkspaceDiffStore';
import { useDiffViewStore } from '@/shared/stores/useDiffViewStore';
import { useUiPreferencesStore } from '@/shared/stores/useUiPreferencesStore';
import { useFileInViewStore } from '@/shared/stores/useFileInViewStore';
import { ChangesPanelContainer } from '@/pages/workspaces/ChangesPanelContainer';

export interface KanbanDiffTarget {
  issueId: string;
  issueKey: string;
  issueTitle: string;
  workspaceId: string;
  workspaceName?: string | null;
  workspaces?: WorkspaceWithStats[];
}

interface KanbanDiffDialogProps {
  target: KanbanDiffTarget | null;
  onOpenChange: (open: boolean) => void;
  onOpenWorkspace: (issueId: string, workspaceId: string) => void;
}

const EMPTY_COMMENTS = [] as never[];
const EMPTY_NORMALIZED = [] as never[];
const EMPTY_FILES: string[] = [];
const noopGetCommentsForFile = () => EMPTY_NORMALIZED;
const noopGetCommentCountForFile = () => 0;
const noopGetFilesWithComments = () => EMPTY_FILES;
const noopGetFirstCommentLine = () => null;
const noopSetShowGitHubComments = () => {};

function splitFilePath(path: string): { name: string; dir: string } {
  const idx = path.lastIndexOf('/');
  if (idx === -1) return { name: path, dir: '' };
  return { name: path.slice(idx + 1), dir: path.slice(0, idx) };
}

/**
 * Project-level diff viewer modal so users can inspect workspace code changes
 * directly from a Kanban card without leaving the board.
 */
export function KanbanDiffDialog({
  target,
  onOpenChange,
  onOpenWorkspace,
}: KanbanDiffDialogProps) {
  const [diffStore] = useState(createWorkspaceDiffStore);
  const openerRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const open = Boolean(target);
  const [selectedWsId, setSelectedWsId] = useState<string | null>(null);
  const [compareMode, setCompareMode] = useState<'parent' | 'root'>('parent');

  useEffect(() => {
    setSelectedWsId(target?.workspaceId ?? null);
    setCompareMode('parent');
  }, [target?.issueId, target?.workspaceId]);

  const workspaceList = target?.workspaces ?? [];
  const activeWs =
    workspaceList.find(
      (w) =>
        (w.localWorkspaceId ?? w.id) === (selectedWsId ?? target?.workspaceId)
    ) ?? null;
  const workspaceId =
    activeWs?.localWorkspaceId ?? activeWs?.id ?? target?.workspaceId ?? null;
  const parentWs = activeWs?.parentWorkspaceId
    ? (workspaceList.find(
        (w) => (w.localWorkspaceId ?? w.id) === activeWs.parentWorkspaceId
      ) ?? null)
    : null;
  const canCompareRoot =
    (activeWs?.depth ?? 0) > 0 && Boolean(activeWs?.rootBranch);
  const baseBranch = canCompareRoot
    ? compareMode === 'root'
      ? activeWs?.rootBranch
      : (parentWs?.branch ?? activeWs?.targetBranch)
    : null;

  const { diffs, isInitialized, error } = useDiffStream(workspaceId, open, {
    baseBranch,
  });

  const mode = useDiffViewStore((s) => s.mode);
  const setMode = useDiffViewStore((s) => s.setMode);
  const wrapText = useDiffViewStore((s) => s.wrapText);
  const setWrapText = useDiffViewStore((s) => s.setWrapText);

  const expanded = useUiPreferencesStore((s) => s.expanded);
  const setExpanded = useUiPreferencesStore((s) => s.setExpanded);
  const setExpandedAll = useUiPreferencesStore((s) => s.setExpandedAll);
  const fileInView = useFileInViewStore((s) => s.fileInView);

  const [showFileList, setShowFileList] = useState(true);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [syncedDiffKey, setSyncedDiffKey] = useState<string | null>(null);
  const scrollToFileRef = useRef<ScrollToFileCallback | null>(null);
  const currentDiffKey = `${workspaceId ?? target?.workspaceId ?? ''}:${baseBranch ?? ''}`;

  const sortedDiffs = useMemo(() => sortDiffs(diffs), [diffs]);

  const diffPathsList = useMemo(
    () => sortedDiffs.map((d) => d.newPath || d.oldPath || '').filter(Boolean),
    [sortedDiffs]
  );

  const diffPaths = useMemo(() => new Set(diffPathsList), [diffPathsList]);

  const diffStats: DiffStats = useMemo(
    () => ({
      files_changed: diffs.length,
      lines_added: diffs.reduce((sum, d) => sum + (d.additions ?? 0), 0),
      lines_removed: diffs.reduce((sum, d) => sum + (d.deletions ?? 0), 0),
    }),
    [diffs]
  );

  const allCollapsed = useMemo(() => {
    if (diffPathsList.length === 0) return false;
    return diffPathsList.every((p) => expanded[`diff:${p}`] === false);
  }, [diffPathsList, expanded]);

  const handleToggleCollapseAll = useCallback(() => {
    if (diffPathsList.length === 0) return;
    const keys = diffPathsList.map((p) => `diff:${p}`);
    setExpandedAll(keys, allCollapsed);
  }, [diffPathsList, allCollapsed, setExpandedAll]);

  const registerScrollToFile = useCallback(
    (cb: ScrollToFileCallback | null) => {
      scrollToFileRef.current = cb;
    },
    []
  );

  const scrollToFile = useCallback((path: string, lineNumber?: number) => {
    setSelectedFile(path);
    scrollToFileRef.current?.(path, lineNumber);
  }, []);

  const changesViewContextValue = useMemo(
    () => ({
      selectedFilePath: selectedFile,
      selectedLineNumber: null,
      selectFile: scrollToFile,
      scrollToFile,
      viewFileInChanges: scrollToFile,
      diffPaths,
      findMatchingDiffPath: (text: string) =>
        diffPaths.has(text) ? text : null,
      registerScrollToFile,
    }),
    [selectedFile, scrollToFile, diffPaths, registerScrollToFile]
  );

  useEffect(() => {
    if (!open || !isInitialized) {
      if (!open) {
        setSelectedFile(null);
      }
      setSyncedDiffKey(null);
      diffStore.getState().clearWorkspaceDiffData();
      return;
    }

    diffStore.getState().setWorkspaceDiffData({
      diffs,
      diffPaths,
      diffStats,
      gitHubComments: EMPTY_COMMENTS,
      isGitHubCommentsLoading: false,
      showGitHubComments: false,
      setShowGitHubComments: noopSetShowGitHubComments,
      getGitHubCommentsForFile: noopGetCommentsForFile,
      getGitHubCommentCountForFile: noopGetCommentCountForFile,
      getFilesWithGitHubComments: noopGetFilesWithComments,
      getFirstCommentLineForFile: noopGetFirstCommentLine,
    });
    setSyncedDiffKey(currentDiffKey);
  }, [
    open,
    isInitialized,
    currentDiffKey,
    diffs,
    diffPaths,
    diffStats,
    diffStore,
  ]);

  useEffect(() => {
    setSelectedFile(null);
  }, [workspaceId, baseBranch]);

  // If every file in this workspace/scope was persisted as collapsed, expand the
  // first file on initial load so @pierre/diffs initializes its shadow layout
  // instead of rendering zero-height containers.
  const autoExpandedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!open || syncedDiffKey !== currentDiffKey) return;
    if (diffPathsList.length === 0) return;
    if (autoExpandedKeyRef.current === currentDiffKey) return;
    autoExpandedKeyRef.current = currentDiffKey;
    if (allCollapsed) {
      setExpanded(`diff:${diffPathsList[0]}`, true);
    }
  }, [
    open,
    syncedDiffKey,
    currentDiffKey,
    diffPathsList,
    allCollapsed,
    setExpanded,
  ]);

  useEffect(() => {
    return () => {
      diffStore.getState().clearWorkspaceDiffData();
    };
  }, [diffStore]);

  const activePath = fileInView ?? selectedFile;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={contentRef}
        onOpenAutoFocus={() => {
          openerRef.current =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null;
        }}
        onCloseAutoFocus={(event) => {
          const active = document.activeElement;
          if (
            active === document.body ||
            contentRef.current?.contains(active)
          ) {
            event.preventDefault();
            openerRef.current?.focus();
          }
        }}
        hideCloseButton
        className="flex h-[85vh] w-[min(94vw,80rem)] max-w-none flex-col gap-0 overflow-hidden p-0"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border/70 bg-secondary/30 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            {target && (
              <>
                <span className="shrink-0 rounded border border-border bg-secondary px-1.5 py-0.5 font-ibm-plex-mono text-xs font-medium text-normal">
                  {target.issueKey}
                </span>
                <div className="min-w-0">
                  <DialogTitle className="truncate text-sm font-semibold text-high">
                    {target.issueTitle}
                  </DialogTitle>
                  {(activeWs?.name ?? target.workspaceName) && (
                    <p className="truncate text-xs text-low">
                      {activeWs?.name ?? target.workspaceName}
                    </p>
                  )}
                </div>
              </>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isInitialized && !error && (
              <div className="hidden items-center gap-1.5 rounded border border-border/70 bg-panel px-2 py-1 text-xs font-ibm-plex-mono lg:flex">
                <span className="text-emerald-400">
                  +{diffStats.lines_added}
                </span>
                <span className="text-rose-400">
                  -{diffStats.lines_removed}
                </span>
                <span className="text-low">
                  · {diffStats.files_changed} file
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowFileList((prev) => !prev)}
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded border px-2 text-xs font-medium transition-colors',
                showFileList
                  ? 'border-border bg-secondary text-high'
                  : 'border-border/70 bg-panel text-low hover:bg-secondary hover:text-normal'
              )}
              title="Hiện / ẩn danh sách file"
            >
              <SidebarSimpleIcon className="size-3.5" />
              <span className="hidden md:inline">Files</span>
            </button>

            <button
              type="button"
              onClick={() => setWrapText(!wrapText)}
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded border px-2 text-xs font-medium transition-colors',
                wrapText
                  ? 'border-brand/60 bg-brand/15 text-brand'
                  : 'border-border/70 bg-panel text-low hover:bg-secondary hover:text-normal'
              )}
              title="Xuống dòng tự động (Wrap text)"
            >
              <TextAlignLeftIcon className="size-3.5" />
              <span className="hidden md:inline">Wrap</span>
            </button>

            <button
              type="button"
              onClick={handleToggleCollapseAll}
              disabled={diffPathsList.length === 0}
              className="inline-flex h-7 items-center gap-1 rounded border border-border/70 bg-panel px-2 text-xs font-medium text-low transition-colors hover:bg-secondary hover:text-normal disabled:opacity-40"
              title={allCollapsed ? 'Mở tất cả file' : 'Thu gọn tất cả file'}
            >
              {allCollapsed ? (
                <ArrowsOutLineVerticalIcon className="size-3.5" />
              ) : (
                <ArrowsInLineVerticalIcon className="size-3.5" />
              )}
              <span className="hidden xl:inline">
                {allCollapsed ? 'Mở hết' : 'Thu gọn'}
              </span>
            </button>

            <div className="inline-flex items-center rounded border border-border/80 bg-panel p-0.5">
              <button
                type="button"
                onClick={() => setMode('unified')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-sm px-2 py-1 text-xs font-medium transition-colors',
                  mode === 'unified'
                    ? 'bg-secondary text-high'
                    : 'text-low hover:text-normal'
                )}
                title="Unified view"
              >
                <RowsIcon className="size-3.5" />
                <span className="hidden sm:inline">Unified</span>
              </button>
              <button
                type="button"
                onClick={() => setMode('split')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-sm px-2 py-1 text-xs font-medium transition-colors',
                  mode === 'split'
                    ? 'bg-secondary text-high'
                    : 'text-low hover:text-normal'
                )}
                title="Split view"
              >
                <ColumnsIcon className="size-3.5" />
                <span className="hidden sm:inline">Split</span>
              </button>
            </div>

            {target && (
              <button
                type="button"
                onClick={() => {
                  if (!workspaceId) return;
                  onOpenChange(false);
                  onOpenWorkspace(target.issueId, workspaceId);
                }}
                className="inline-flex h-7 items-center gap-1.5 rounded border border-border/80 bg-secondary/50 px-2.5 text-xs font-medium text-normal transition-colors hover:bg-secondary hover:text-high"
              >
                <ArrowSquareOutIcon className="size-3.5" />
                <span className="hidden sm:inline">Mở workspace</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="rounded p-1.5 text-low transition-colors hover:bg-secondary hover:text-normal"
              aria-label="Đóng"
            >
              <XIcon className="size-4" weight="bold" />
            </button>
          </div>
        </div>

        {workspaceList.length >= 2 && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-panel px-4 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {workspaceList.map((ws) => {
                const wsKey = ws.localWorkspaceId ?? ws.id;
                const isActive = wsKey === workspaceId;
                return (
                  <button
                    key={ws.id}
                    type="button"
                    onClick={() => {
                      setSelectedWsId(wsKey);
                      setCompareMode('parent');
                    }}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded border px-2 py-1 text-xs transition-colors',
                      isActive
                        ? 'border-brand/70 bg-brand/15 font-semibold text-high'
                        : 'border-border/70 bg-secondary/40 text-normal hover:bg-secondary'
                    )}
                  >
                    {(ws.depth ?? 0) > 0 && (
                      <span className="font-ibm-plex-mono text-[10px] text-sky-400">
                        └─
                      </span>
                    )}
                    <span className="max-w-[160px] truncate">
                      {ws.name ?? ws.branch ?? 'Workspace'}
                    </span>
                    <span className="font-ibm-plex-mono text-[10px] tabular-nums">
                      <span className="text-emerald-400">+{ws.linesAdded}</span>{' '}
                      <span className="text-rose-400">-{ws.linesRemoved}</span>
                    </span>
                  </button>
                );
              })}
            </div>

            {canCompareRoot && (
              <div className="inline-flex items-center gap-1 rounded border border-border/70 bg-secondary/40 p-0.5 text-xs">
                <span className="px-1.5 text-[11px] text-low">
                  Phạm vi diff:
                </span>
                <Tooltip
                  content={`Chỉ xem phần nhánh này làm thêm so với nhánh cha (${parentWs?.branch ?? activeWs?.targetBranch ?? 'cha'})`}
                  className="max-w-xs border border-border"
                >
                  <button
                    type="button"
                    onClick={() => setCompareMode('parent')}
                    className={cn(
                      'rounded px-2 py-0.5 text-[11px] transition-colors',
                      compareMode === 'parent'
                        ? 'bg-secondary font-semibold text-high'
                        : 'text-low hover:text-normal'
                    )}
                  >
                    Chỉ nhánh này
                  </button>
                </Tooltip>
                <Tooltip
                  content={`Xem toàn bộ thay đổi gộp của cả chuỗi từ ${activeWs?.rootBranch ?? 'main'} đến nhánh này`}
                  className="max-w-xs border border-border"
                >
                  <button
                    type="button"
                    onClick={() => setCompareMode('root')}
                    className={cn(
                      'rounded px-2 py-0.5 text-[11px] transition-colors',
                      compareMode === 'root'
                        ? 'bg-brand/20 font-semibold text-brand'
                        : 'text-low hover:text-normal'
                    )}
                  >
                    Gộp cả chuỗi → {activeWs?.rootBranch}
                  </button>
                </Tooltip>
              </div>
            )}
          </div>
        )}

        <div className="flex min-h-0 flex-1 overflow-hidden bg-primary">
          {!target ? null : error ? (
            <div className="flex flex-1 items-center justify-center p-6 text-sm text-rose-400">
              Không thể tải diff: {error}
            </div>
          ) : !isInitialized ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-sm text-low">
              <SpinnerIcon className="size-4 animate-spin" />
              <span>Đang tải diff...</span>
            </div>
          ) : diffs.length === 0 ? (
            <div className="flex flex-1 items-center justify-center text-sm text-low">
              Không có thay đổi code nào trong workspace này.
            </div>
          ) : (
            <>
              {showFileList && (
                <aside className="hidden w-64 shrink-0 flex-col border-r border-border/70 bg-secondary/20 md:flex">
                  <div className="border-b border-border/60 px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-low">
                    Changed files ({sortedDiffs.length})
                  </div>
                  <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
                    {sortedDiffs.map((diff) => {
                      const path = diff.newPath || diff.oldPath || '';
                      if (!path) return null;
                      const { name, dir } = splitFilePath(path);
                      const isActive = activePath === path;
                      return (
                        <button
                          key={path}
                          type="button"
                          onClick={() => scrollToFile(path)}
                          className={cn(
                            'flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left transition-colors',
                            isActive
                              ? 'bg-secondary text-high'
                              : 'text-normal hover:bg-secondary/50'
                          )}
                          title={path}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-medium">
                              {name}
                            </div>
                            {dir && (
                              <div className="truncate text-[10px] text-low">
                                {dir}
                              </div>
                            )}
                          </div>
                          <div className="shrink-0 font-ibm-plex-mono text-[10px] tabular-nums">
                            {(diff.additions ?? 0) > 0 && (
                              <span className="text-emerald-400">
                                +{diff.additions}
                              </span>
                            )}
                            {(diff.deletions ?? 0) > 0 && (
                              <span className="ml-1 text-rose-400">
                                -{diff.deletions}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </aside>
              )}

              <div className="min-w-0 flex-1 overflow-hidden">
                {syncedDiffKey === currentDiffKey ? (
                  <ChangesViewContext.Provider value={changesViewContextValue}>
                    <ReviewProvider
                      key={workspaceId ?? target.workspaceId}
                      workspaceId={workspaceId ?? target.workspaceId}
                    >
                      <WorkspaceDiffStoreContext.Provider value={diffStore}>
                        <ChangesPanelContainer
                          key={currentDiffKey}
                          className="h-full"
                          workspaceId={workspaceId ?? target.workspaceId}
                          disableVirtualizer
                        />
                      </WorkspaceDiffStoreContext.Provider>
                    </ReviewProvider>
                  </ChangesViewContext.Provider>
                ) : (
                  <div className="flex h-full items-center justify-center gap-2 text-sm text-low">
                    <SpinnerIcon className="size-4 animate-spin" />
                    <span>Đang tải diff...</span>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
