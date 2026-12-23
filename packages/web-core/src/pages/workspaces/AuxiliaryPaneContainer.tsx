import { CrewDock } from '@/features/workspace-chat/ui/CrewBrowser';
import { QaWorkbench, useQaStore } from './QaWorkbench';
import { useWorkspaceChanges } from '@/shared/hooks/WorkspaceChangesContext';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  ArrowsInSimpleIcon,
  ColumnsIcon,
  RowsIcon,
  SidebarSimpleIcon,
  XIcon,
} from '@phosphor-icons/react';
import {
  AuxiliaryPaneHeader,
  type AuxiliaryBrowserTabItem,
  type AuxiliaryInspectorTabItem,
  type AuxiliaryPaneTabId,
} from '@vibe/ui/components/AuxiliaryPaneHeader';
import type { RepoWithTargetBranch, Workspace } from 'shared/types';
import {
  RIGHT_MAIN_PANEL_MODES,
  type RightMainPanelMode,
  useUiPreferencesStore,
  useWorkspacePanelState,
} from '@/shared/stores/useUiPreferencesStore';
import {
  keepsPreviewAlive,
  useBrowserTabsStore,
} from '@/shared/stores/useBrowserTabsStore';
import {
  isImageFileOrMime,
  useWorkbenchInspectorStore,
} from '@/shared/stores/useWorkbenchInspectorStore';
import {
  useDiffs,
  useWorkspaceDiffStore,
} from '@/shared/stores/useWorkspaceDiffStore';
import { useDiffViewStore } from '@/shared/stores/useDiffViewStore';

import { cn } from '@/shared/lib/utils';
import { PreviewBrowserContainer } from './PreviewBrowserContainer';
import { ChangesPanelContainer } from './ChangesPanelContainer';
import { FileTreeContainer } from './FileTreeContainer';
import { LogsContentContainer } from './LogsContentContainer';
import { ProcessListContainer } from './ProcessListContainer';
import { WorkspaceArtifactsContainer } from './WorkspaceArtifactsContainer';

import { WorkbenchInspectorContainer } from './WorkbenchInspectorContainer';
import { WorkspaceFolderExplorer } from './WorkspaceFolderExplorer';

import { FlutterCompanionBar } from './FlutterCompanionBar';
import { TerminalPanelContainer } from '@/shared/components/TerminalPanelContainer';
import { useDesktopShell } from '@/shared/components/ui-new/containers/DesktopShellContext';
import { useLogsPanel } from '@/shared/hooks/useLogsPanel';
import { useTerminal } from '@/shared/hooks/useTerminal';
import { getDesktopBridge, isMac } from '@vibe/ui/lib/platform';
import { isDirectWorkspaceRepos } from '@/shared/lib/directFolder';
import { useWorkspaceFileIndex } from '@/shared/hooks/useWorkspaceFileIndex';

export interface AuxiliaryPaneContainerProps {
  workspace: Workspace;
  repos: RepoWithTargetBranch[];
  activeMode: RightMainPanelMode;
  background?: boolean;
  className?: string;
}

export const AuxiliaryPaneContainer = memo(function AuxiliaryPaneContainer({
  workspace,
  repos,
  activeMode,
  background,
  className,
}: AuxiliaryPaneContainerProps) {
  const { gitPill, projectId, artifactsCount } = useWorkspaceChanges();
  const qaLabel = useQaStore(
    (s) => s.live.find((q) => q.workspaceId === workspace.id && !q.result)?.name
  );
  const desktopShell = useDesktopShell();
  const diffs = useDiffs();
  const diffViewMode = useDiffViewStore((s) => s.mode);
  const toggleDiffViewMode = useDiffViewStore((s) => s.toggle);
  const expandedMap = useUiPreferencesStore((s) => s.expanded);
  const setExpandedAll = useUiPreferencesStore((s) => s.setExpandedAll);
  const {
    openTabs,
    isLeftMainPanelVisible,
    setRightMainPanelMode,
    openAuxiliaryTab,
    closeAuxiliaryTab,
    setLeftMainPanelVisible,
  } = useWorkspacePanelState(workspace.id);

  const [showFileTree, setShowFileTree] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= 1400
  );
  const [changesTreeScope, setChangesTreeScope] = useState<'changed' | 'all'>(
    'changed'
  );
  const [showProcessDrawer, setShowProcessDrawer] = useState(true);
  const [showTerminalDrawer, setShowTerminalDrawer] = useState(false);
  const { isTerminalExpanded, collapseTerminal } = useLogsPanel();
  const { clearWorkspaceTabs } = useTerminal();

  const isDirectWorkspace = isDirectWorkspaceRepos(repos);
  const hiddenTabIds = useMemo<AuxiliaryPaneTabId[] | undefined>(
    () => (isDirectWorkspace ? ['changes'] : undefined),
    [isDirectWorkspace]
  );

  const effectiveActiveMode: RightMainPanelMode = useMemo(() => {
    if (isDirectWorkspace && activeMode === RIGHT_MAIN_PANEL_MODES.CHANGES) {
      const nonGitTab = openTabs.find(
        (t) => t !== RIGHT_MAIN_PANEL_MODES.CHANGES
      );
      return nonGitTab ?? RIGHT_MAIN_PANEL_MODES.INSPECTOR;
    }
    return activeMode;
  }, [activeMode, isDirectWorkspace, openTabs]);

  const handleSelectMode = useCallback(
    (mode: AuxiliaryPaneTabId) => {
      setRightMainPanelMode(mode);
    },
    [setRightMainPanelMode]
  );

  const handleOpenTab = useCallback(
    (mode: AuxiliaryPaneTabId) => {
      openAuxiliaryTab(mode);
    },
    [openAuxiliaryTab]
  );

  const handleCloseTab = useCallback(
    (mode: AuxiliaryPaneTabId) => {
      closeAuxiliaryTab(mode);
    },
    [closeAuxiliaryTab]
  );

  const handleToggleAllDiffs = useCallback(() => {
    const diffPaths = Array.from(useWorkspaceDiffStore.getState().diffPaths);
    const keys = diffPaths.map((p) => `diff:${p}`);
    const isAllExpanded =
      keys.length > 0 && keys.every((k) => expandedMap[k] !== false);
    setExpandedAll(keys, !isAllExpanded);
  }, [expandedMap, setExpandedAll]);

  const handleToggleMaximize = useCallback(() => {
    setLeftMainPanelVisible(!isLeftMainPanelVisible);
  }, [isLeftMainPanelVisible, setLeftMainPanelVisible]);

  const handleClose = useCallback(() => {
    if (!isLeftMainPanelVisible) {
      setLeftMainPanelVisible(true);
    }
    setRightMainPanelMode(null);
    useUiPreferencesStore.getState().setTerminalVisible(false);
  }, [isLeftMainPanelVisible, setLeftMainPanelVisible, setRightMainPanelMode]);

  const isPreview = effectiveActiveMode === RIGHT_MAIN_PANEL_MODES.PREVIEW;
  const isChanges = effectiveActiveMode === RIGHT_MAIN_PANEL_MODES.CHANGES;
  const isArtifacts = effectiveActiveMode === RIGHT_MAIN_PANEL_MODES.ARTIFACTS;
  const isLogs = effectiveActiveMode === RIGHT_MAIN_PANEL_MODES.LOGS;

  const isInspector = effectiveActiveMode === RIGHT_MAIN_PANEL_MODES.INSPECTOR;
  const isPreviewTabOpen = openTabs.includes(RIGHT_MAIN_PANEL_MODES.PREVIEW);

  const rawInspectorTabs = useWorkbenchInspectorStore(
    (s) => s.tabsByWorkspace[workspace.id]
  );
  const activeInspectorTabId = useWorkbenchInspectorStore(
    (s) => s.activeTabIdByWorkspace[workspace.id] ?? null
  );
  const headerInspectorTabs = useMemo<
    AuxiliaryInspectorTabItem[] | undefined
  >(() => {
    if (!rawInspectorTabs || rawInspectorTabs.length === 0) return undefined;
    return rawInspectorTabs.map((t) => ({
      id: t.id,
      title: t.title,
      iconKind:
        t.kind === 'image' || isImageFileOrMime(t.path, t.mime)
          ? 'image'
          : t.kind === 'file'
            ? 'code'
            : 'doc',
    }));
  }, [rawInspectorTabs]);

  const handleSelectInspectorTab = useCallback(
    (tabId: string) => {
      useWorkbenchInspectorStore
        .getState()
        .setActiveInspectorTab(workspace.id, tabId);
      setRightMainPanelMode(RIGHT_MAIN_PANEL_MODES.INSPECTOR);
    },
    [setRightMainPanelMode, workspace.id]
  );

  const isFolderExplorerManuallyOpen = useWorkbenchInspectorStore((s) =>
    Boolean(s.folderExplorerOpenByWorkspace[workspace.id])
  );
  const showFolderExplorerTab =
    isDirectWorkspace || isFolderExplorerManuallyOpen;

  const fileLookup = useWorkspaceFileIndex(
    showFolderExplorerTab ? workspace.id : undefined
  );
  const folderFilesCount = fileLookup ? fileLookup.exactSet.size : undefined;

  const handleSelectFolderExplorer = useCallback(() => {
    useWorkbenchInspectorStore
      .getState()
      .setActiveInspectorTab(workspace.id, '');
    setRightMainPanelMode(RIGHT_MAIN_PANEL_MODES.INSPECTOR);
  }, [setRightMainPanelMode, workspace.id]);

  const handleCloseInspectorTab = useCallback(
    (tabId: string) => {
      const store = useWorkbenchInspectorStore.getState();
      const currentTabs = store.tabsByWorkspace[workspace.id] ?? [];
      const isClosingLastTab =
        currentTabs.length === 1 && currentTabs[0]?.id === tabId;
      store.closeInspectorTab(workspace.id, tabId);
      if (showFolderExplorerTab && isClosingLastTab) {
        store.setActiveInspectorTab(workspace.id, '');
      }
    },
    [showFolderExplorerTab, workspace.id]
  );

  const rawBrowserTabs = useBrowserTabsStore(
    (s) => s.tabsByWorkspace[workspace.id]
  );
  const activeBrowserTabId = useBrowserTabsStore(
    (s) => s.activeTabIdByWorkspace[workspace.id] ?? null
  );
  const headerBrowserTabs = useMemo<
    AuxiliaryBrowserTabItem[] | undefined
  >(() => {
    if (!isPreviewTabOpen || !rawBrowserTabs || rawBrowserTabs.length === 0) {
      return undefined;
    }
    return rawBrowserTabs
      .filter((t) => !t.backgrounded)
      .map((t) => ({
        id: t.id,
        url: t.url,
        title: t.title,
        isLoading: t.isLoading,
        agentControlled: t.agentControlled,
      }));
  }, [isPreviewTabOpen, rawBrowserTabs]);

  const handleSelectBrowserTab = useCallback(
    (tabId: string) => {
      useBrowserTabsStore.getState().setActiveTab(workspace.id, tabId);
      setRightMainPanelMode(RIGHT_MAIN_PANEL_MODES.PREVIEW);
    },
    [setRightMainPanelMode, workspace.id]
  );

  const handleCloseBrowserTab = useCallback(
    (tabId: string) => {
      const current = useBrowserTabsStore
        .getState()
        .tabsByWorkspace[workspace.id]?.find((t) => t.id === tabId);
      if (current && keepsPreviewAlive(current)) {
        const store = useBrowserTabsStore.getState();
        const other = store.tabsByWorkspace[workspace.id]?.find(
          (t) => t.id !== tabId && !t.backgrounded
        );
        if (other) {
          store.updateTab(workspace.id, tabId, { backgrounded: true });
          if (store.activeTabIdByWorkspace[workspace.id] === tabId)
            store.setActiveTab(workspace.id, other.id);
        } else closeAuxiliaryTab(RIGHT_MAIN_PANEL_MODES.PREVIEW);
        return;
      }
      const remaining = useBrowserTabsStore
        .getState()
        .closeTab(workspace.id, tabId);
      if (remaining === 0) {
        closeAuxiliaryTab(RIGHT_MAIN_PANEL_MODES.PREVIEW);
      }
    },
    [closeAuxiliaryTab, workspace.id]
  );

  const handleLaunchBrowserUrl = useCallback(
    (rawUrl: string) => {
      const store = useBrowserTabsStore.getState();
      const trimmed = rawUrl.trim();
      const normalized = /^artifact:\/\//i.test(trimmed)
        ? `${window.location.origin}/api/artifact-preview/${workspace.id}/${trimmed.replace(/^artifact:\/\//i, '').replace(/^\/+/, '')}`
        : /^https?:\/\//i.test(trimmed)
          ? trimmed
          : /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?/i.test(
                trimmed
              )
            ? `http://${trimmed}`
            : /^[^\s]+\.[^\s]+$/.test(trimmed)
              ? `https://${trimmed}`
              : `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
      store.createTab(workspace.id, normalized, { activate: true });
      openAuxiliaryTab(RIGHT_MAIN_PANEL_MODES.PREVIEW);
    },
    [openAuxiliaryTab, workspace.id]
  );

  const lastCloseShortcutAtRef = useRef(0);

  const handleCloseActiveWorkbenchItem = useCallback((): boolean => {
    const now = Date.now();
    if (now - lastCloseShortcutAtRef.current < 80) return false;
    if (
      typeof document !== 'undefined' &&
      document.querySelector('[role="dialog"]')
    ) {
      return false;
    }

    if (effectiveActiveMode === RIGHT_MAIN_PANEL_MODES.INSPECTOR) {
      const list = rawInspectorTabs ?? [];
      if (activeInspectorTabId === '') {
        if (!isDirectWorkspace && isFolderExplorerManuallyOpen) {
          lastCloseShortcutAtRef.current = now;
          useWorkbenchInspectorStore
            .getState()
            .closeFolderExplorer(workspace.id);
          return true;
        }
        if (isDirectWorkspace && list.length === 0) {
          lastCloseShortcutAtRef.current = now;
          handleCloseTab(RIGHT_MAIN_PANEL_MODES.INSPECTOR);
          return true;
        }
        return false;
      }
      const target =
        (activeInspectorTabId
          ? list.find((t) => t.id === activeInspectorTabId)
          : list[0]) ?? list[0];
      lastCloseShortcutAtRef.current = now;
      if (target) {
        handleCloseInspectorTab(target.id);
      } else {
        handleCloseTab(RIGHT_MAIN_PANEL_MODES.INSPECTOR);
      }
      return true;
    }

    if (effectiveActiveMode === RIGHT_MAIN_PANEL_MODES.PREVIEW) {
      const bList = rawBrowserTabs ?? [];
      const targetBrowser =
        (activeBrowserTabId
          ? bList.find((t) => t.id === activeBrowserTabId)
          : bList[0]) ?? bList[0];
      lastCloseShortcutAtRef.current = now;
      if (targetBrowser) {
        handleCloseBrowserTab(targetBrowser.id);
      } else {
        handleCloseTab(RIGHT_MAIN_PANEL_MODES.PREVIEW);
      }
      return true;
    }

    lastCloseShortcutAtRef.current = now;
    handleCloseTab(effectiveActiveMode as AuxiliaryPaneTabId);
    return true;
  }, [
    activeBrowserTabId,
    activeInspectorTabId,
    effectiveActiveMode,
    handleCloseBrowserTab,
    handleCloseInspectorTab,
    handleCloseTab,
    isDirectWorkspace,
    isFolderExplorerManuallyOpen,
    rawBrowserTabs,
    rawInspectorTabs,
    workspace.id,
  ]);

  useEffect(() => {
    if (background) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = isMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (
        !mod ||
        e.shiftKey ||
        e.altKey ||
        e.key.toLowerCase() !== 'w' ||
        e.defaultPrevented
      ) {
        return;
      }
      if (!isMac() && (e.target as HTMLElement | null)?.closest?.('.xterm')) {
        return;
      }
      if (handleCloseActiveWorkbenchItem()) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    const bridge = getDesktopBridge();
    const unsubscribeDesktop = bridge?.onBrowserCommand((event) => {
      if (
        event.type === 'close_active_tab' &&
        (!event.workspaceId || event.workspaceId === workspace.id)
      ) {
        handleCloseActiveWorkbenchItem();
      }
    });

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      unsubscribeDesktop?.();
    };
  }, [background, handleCloseActiveWorkbenchItem, workspace.id]);

  const showTrafficLightClearance = Boolean(
    desktopShell?.isDesktopApp &&
      desktopShell.isMacWindowed &&
      !desktopShell.isSidebarOpen &&
      !isLeftMainPanelVisible
  );

  return (
    <div
      data-testid="unified-auxiliary-pane"
      className={cn(
        'flex flex-col h-full w-full overflow-hidden bg-primary animate-in fade-in-0 slide-in-from-right-3 duration-200 ease-out motion-reduce:animate-none',
        className
      )}
    >
      <AuxiliaryPaneHeader
        openTabs={openTabs as AuxiliaryPaneTabId[]}
        activeMode={effectiveActiveMode as AuxiliaryPaneTabId}
        hiddenTabIds={hiddenTabIds}
        showFolderExplorerTab={showFolderExplorerTab}
        folderFilesCount={folderFilesCount}
        isFolderExplorerActive={
          showFolderExplorerTab &&
          effectiveActiveMode === RIGHT_MAIN_PANEL_MODES.INSPECTOR &&
          !activeInspectorTabId
        }
        onSelectFolderExplorer={handleSelectFolderExplorer}
        canCloseFolderExplorerTab={!isDirectWorkspace}
        onCloseFolderExplorerTab={() =>
          useWorkbenchInspectorStore
            .getState()
            .closeFolderExplorer(workspace.id)
        }
        showFolderExplorerInMenu={!isDirectWorkspace}
        isFolderExplorerOpen={isFolderExplorerManuallyOpen}
        onOpenFolderExplorerFromMenu={() =>
          useWorkbenchInspectorStore.getState().openFolderExplorer(workspace.id)
        }
        onSelectMode={handleSelectMode}
        onOpenTab={handleOpenTab}
        onCloseTab={handleCloseTab}
        browserTabs={headerBrowserTabs}
        activeBrowserTabId={activeBrowserTabId}
        onSelectBrowserTab={handleSelectBrowserTab}
        onCloseBrowserTab={handleCloseBrowserTab}
        inspectorTabs={headerInspectorTabs}
        activeInspectorTabId={activeInspectorTabId}
        onSelectInspectorTab={handleSelectInspectorTab}
        onCloseInspectorTab={handleCloseInspectorTab}
        onLaunchBrowserUrl={handleLaunchBrowserUrl}
        diffCount={diffs.length}
        artifactsCount={artifactsCount}
        qaLabel={qaLabel ? 'QA · ' + qaLabel.slice(0, 24) : undefined}
        gitPill={gitPill}
        isMaximized={!isLeftMainPanelVisible}
        onToggleMaximize={handleToggleMaximize}
        onClose={handleClose}
        isDesktopDragEnabled={Boolean(desktopShell?.isDesktopApp)}
        showTrafficLightClearance={showTrafficLightClearance}
        onToggleLeftSidebar={desktopShell?.onToggleSidebar}
        leftSidebarShortcut={desktopShell?.sidebarShortcut}
      />

      {/* Keep PreviewBrowser mounted whenever the Browser tab is open so webview / debugger stay attached */}
      {(isPreviewTabOpen ||
        isPreview ||
        rawBrowserTabs?.some(keepsPreviewAlive)) && (
        <div
          className={cn(
            'flex-1 min-h-0 flex flex-col',
            isPreview
              ? 'animate-in fade-in-0 duration-150 ease-out motion-reduce:animate-none'
              : 'hidden'
          )}
        >
          <PreviewBrowserContainer
            workspaceId={workspace.id}
            projectKey={projectId ?? 'default'}
            className="flex-1 min-h-0"
          />
        </div>
      )}

      {/* Changes Tab: Diff view + collapsible File Tree + internal Diff controls */}
      {effectiveActiveMode === 'crew-live' && <CrewDock />}
      {effectiveActiveMode === 'qa' && (
        <QaWorkbench workspaceId={workspace.id} />
      )}
      {isChanges && (
        <div className="flex flex-1 min-h-0 overflow-hidden relative animate-in fade-in-0 duration-150 ease-out motion-reduce:animate-none">
          <div
            aria-hidden={!showFileTree}
            className={cn(
              'shrink-0 h-full overflow-hidden bg-secondary/40 transition-[width,opacity,border-color] duration-200 ease-out motion-reduce:transition-none',
              showFileTree
                ? 'w-[220px] opacity-100 border-r border-border'
                : 'w-0 opacity-0 border-r-0 pointer-events-none'
            )}
          >
            <div className="w-[220px] h-full flex flex-col overflow-hidden">
              <div className="flex items-center gap-1 border-b border-border/70 px-2 py-1.5 bg-secondary/60 shrink-0">
                <button
                  type="button"
                  onClick={() => setChangesTreeScope('changed')}
                  className={cn(
                    'flex-1 rounded-sm px-2 py-0.5 text-[11px] font-medium transition-colors truncate',
                    changesTreeScope === 'changed'
                      ? 'bg-primary text-high shadow-xs border border-border'
                      : 'text-low hover:text-normal'
                  )}
                >
                  Đã sửa ({diffs.length})
                </button>
                <button
                  type="button"
                  onClick={() => setChangesTreeScope('all')}
                  className={cn(
                    'flex-1 rounded-sm px-2 py-0.5 text-[11px] font-medium transition-colors truncate',
                    changesTreeScope === 'all'
                      ? 'bg-primary text-high shadow-xs border border-border'
                      : 'text-low hover:text-normal'
                  )}
                >
                  Tất cả
                </button>
              </div>
              {changesTreeScope === 'changed' ? (
                <div className="flex-1 min-h-0 overflow-auto">
                  <FileTreeContainer
                    key={workspace.id}
                    workspaceId={workspace.id}
                    diffs={diffs}
                    className=""
                  />
                </div>
              ) : (
                <WorkspaceFolderExplorer
                  workspaceId={workspace.id}
                  compact
                  className="flex-1 min-h-0"
                />
              )}
            </div>
          </div>
          <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-1 border-b border-border bg-secondary/30 shrink-0 whitespace-nowrap">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowFileTree((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs text-low hover:text-normal transition-[transform,color] duration-150 ease-out active:scale-95 shrink-0 motion-reduce:transition-none"
                >
                  <SidebarSimpleIcon className="size-3.5" />
                  <span>
                    {showFileTree ? 'Ẩn cây thư mục' : 'Hiện cây thư mục'}
                  </span>
                </button>
                <span className="text-[11px] font-ibm-plex-mono text-low shrink-0">
                  {diffs.length} files changed
                </span>
              </div>
              {diffs.length > 0 && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={toggleDiffViewMode}
                    title={
                      diffViewMode === 'split'
                        ? 'Switch to Unified Diff'
                        : 'Switch to Split Diff'
                    }
                    className="inline-flex items-center gap-1 rounded-sm border border-border bg-primary/70 px-1.5 py-0.5 text-[11px] text-low hover:text-normal transition-colors"
                  >
                    {diffViewMode === 'split' ? (
                      <RowsIcon className="size-3" />
                    ) : (
                      <ColumnsIcon className="size-3" />
                    )}
                    <span>
                      {diffViewMode === 'split' ? 'Split' : 'Unified'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleAllDiffs}
                    className="rounded-sm border border-border bg-primary/70 px-1.5 py-0.5 text-[11px] text-low hover:text-normal transition-colors"
                  >
                    Thu gọn / Mở tất cả
                  </button>
                </div>
              )}
            </div>
            <ChangesPanelContainer
              className="flex-1 min-h-0"
              workspaceId={workspace.id}
            />
          </div>
        </div>
      )}

      {/* Artifacts Tab */}
      {isArtifacts && (
        <WorkspaceArtifactsContainer
          workspaceId={workspace.id}
          className="flex-1 min-h-0 animate-in fade-in-0 duration-150 ease-out motion-reduce:animate-none"
        />
      )}

      {/* Dynamic Inspector Tab (Docs, Images, Code/Diff) */}
      {isInspector && (
        <WorkbenchInspectorContainer
          workspaceId={workspace.id}
          className="flex-1 min-h-0 animate-in fade-in-0 duration-150 ease-out motion-reduce:animate-none"
        />
      )}

      {/* Tasks & Terminal Tab */}
      {isLogs && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden animate-in fade-in-0 duration-150 ease-out motion-reduce:animate-none">
          <div className="flex items-center justify-between px-2 py-1 border-b border-border bg-secondary/30 text-xs shrink-0">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowProcessDrawer((v) => !v)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-sm transition-[transform,background-color,color,border-color] duration-150 ease-out active:scale-95 motion-reduce:transition-none',
                  showProcessDrawer
                    ? 'bg-primary text-high border border-border'
                    : 'text-low hover:text-normal'
                )}
              >
                <SidebarSimpleIcon className="size-3.5" />
                <span>
                  {showProcessDrawer ? 'Ẩn tiến trình' : 'Hiện tiến trình'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (isTerminalExpanded) {
                    collapseTerminal();
                    setShowTerminalDrawer(true);
                  } else {
                    setShowTerminalDrawer((v) => !v);
                  }
                }}
                className={cn(
                  'px-2 py-0.5 rounded-sm transition-[transform,background-color,color,border-color] duration-150 ease-out active:scale-95 motion-reduce:transition-none',
                  showTerminalDrawer && !isTerminalExpanded
                    ? 'bg-primary text-high border border-border'
                    : 'text-low hover:text-normal'
                )}
              >
                Khung Terminal phụ
              </button>
            </div>
          </div>

          <FlutterCompanionBar workspaceId={workspace.id} />

          <div className="flex flex-1 min-h-0 overflow-hidden">
            <div
              aria-hidden={!showProcessDrawer}
              className={cn(
                'shrink-0 h-full overflow-hidden bg-secondary/30 transition-[width,opacity,border-color] duration-200 ease-out motion-reduce:transition-none',
                showProcessDrawer
                  ? 'w-[240px] opacity-100 border-r border-border'
                  : 'w-0 opacity-0 border-r-0 pointer-events-none'
              )}
            >
              <div className="w-[240px] h-full overflow-y-auto">
                <ProcessListContainer />
              </div>
            </div>
            <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
              <LogsContentContainer className="flex-1 min-h-0" />
              {showTerminalDrawer && !isTerminalExpanded && (
                <div className="h-[240px] shrink-0 border-t border-border flex flex-col overflow-hidden bg-secondary animate-in fade-in-0 slide-in-from-bottom-2 duration-150 ease-out motion-reduce:animate-none">
                  <div className="h-7 px-3 flex items-center justify-between border-b border-border bg-secondary/80 shrink-0 text-[11px]">
                    <span className="font-medium text-normal">
                      Khung Terminal phụ
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setShowTerminalDrawer(false)}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-low hover:bg-primary hover:text-normal transition-colors"
                        title="Thu gọn khung Terminal phụ (giữ phiên chạy ngầm)"
                      >
                        <ArrowsInSimpleIcon className="size-3" weight="bold" />
                        <span>Thu gọn</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          clearWorkspaceTabs(workspace.id);
                          setShowTerminalDrawer(false);
                        }}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-rose-300/90 hover:bg-rose-500/15 hover:text-rose-200 transition-colors"
                        title="Đóng và dừng tất cả phiên Terminal"
                      >
                        <XIcon className="size-3" weight="bold" />
                        <span>Đóng &amp; Dừng</span>
                      </button>
                    </div>
                  </div>
                  <div className="flex-1 min-h-0">
                    <TerminalPanelContainer
                      onAllTabsClosed={() => setShowTerminalDrawer(false)}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
