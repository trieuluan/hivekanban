import { type RefObject, useEffect, useRef, useState } from 'react';
import {
  ArrowsInSimpleIcon,
  ArrowsOutSimpleIcon,
  CheckIcon,
  CodeIcon,
  FileTextIcon,
  FolderOpenIcon,
  GitBranchIcon,
  GitDiffIcon,
  GlobeIcon,
  ImageIcon,
  LightningIcon,
  TestTubeIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  SidebarSimpleIcon,
  SpinnerIcon,
  TerminalWindowIcon,
  WarningCircleIcon,
  XIcon,
} from '@phosphor-icons/react';
import { cn } from '../lib/cn';
import { Tooltip } from './Tooltip';

export type AuxiliaryPaneTabId =
  | 'preview'
  | 'qa'
  | 'crew-live'
  | 'changes'
  | 'artifacts'
  | 'logs'
  | 'inspector';

export interface AuxiliaryInspectorTabItem {
  id: string;
  title: string;
  iconKind: 'doc' | 'image' | 'code';
}

export interface AuxiliaryBrowserTabItem {
  id: string;
  url: string;
  title: string;
  isLoading?: boolean;
  agentControlled?: boolean;
}

export interface AuxiliaryGitPillState {
  branchName: string;
  shortSha?: string | null;
  uncommittedCount?: number;
  status: 'merged' | 'approved' | 'needs_approval' | 'dirty' | 'clean';
  isDirectFolder?: boolean;
  isTaskCompletionMode?: boolean;
  approving?: boolean;
  approveLabel?: string;
  approveTitle?: string;
  approvedLabel?: string;
  onApprove?: () => void;
  anchorRef?: RefObject<HTMLButtonElement>;
  onOpenGit?: (anchor: HTMLElement) => void;
}

export interface AuxiliaryPaneHeaderProps {
  openTabs: AuxiliaryPaneTabId[];
  activeMode: AuxiliaryPaneTabId;
  hiddenTabIds?: AuxiliaryPaneTabId[];
  onSelectMode: (mode: AuxiliaryPaneTabId) => void;
  onOpenTab: (mode: AuxiliaryPaneTabId) => void;
  onCloseTab: (mode: AuxiliaryPaneTabId) => void;
  browserTabs?: AuxiliaryBrowserTabItem[];
  activeBrowserTabId?: string | null;
  onSelectBrowserTab?: (tabId: string) => void;
  onCloseBrowserTab?: (tabId: string) => void;
  inspectorTabs?: AuxiliaryInspectorTabItem[];
  activeInspectorTabId?: string | null;
  onSelectInspectorTab?: (tabId: string) => void;
  onCloseInspectorTab?: (tabId: string) => void;
  onLaunchBrowserUrl?: (url: string) => void;
  showFolderExplorerTab?: boolean;
  folderFilesCount?: number;
  isFolderExplorerActive?: boolean;
  onSelectFolderExplorer?: () => void;
  canCloseFolderExplorerTab?: boolean;
  onCloseFolderExplorerTab?: () => void;
  showFolderExplorerInMenu?: boolean;
  isFolderExplorerOpen?: boolean;
  onOpenFolderExplorerFromMenu?: () => void;
  autoDetectedUrl?: string | null;
  diffCount?: number;
  artifactsCount?: number;
  browserErrorCount?: number;
  qaLabel?: string;
  gitPill?: AuxiliaryGitPillState;
  isMaximized: boolean;
  onToggleMaximize: () => void;
  onClose: () => void;
  isDesktopDragEnabled?: boolean;
  showTrafficLightClearance?: boolean;
  onToggleLeftSidebar?: () => void;
  leftSidebarShortcut?: string;
  className?: string;
}

interface TabDef {
  id: AuxiliaryPaneTabId;
  label: string;
  menuLabel: string;
  icon: typeof GlobeIcon;
}

const TABS: TabDef[] = [
  {
    id: 'preview',
    label: 'Browser',
    menuLabel: 'Tab Browser mới (Chromium 120fps)',
    icon: GlobeIcon,
  },
  {
    id: 'changes',
    label: 'Changes',
    menuLabel: 'Changes (Diff)',
    icon: GitDiffIcon,
  },
  {
    id: 'artifacts',
    label: 'Artifacts',
    menuLabel: 'Artifacts',
    icon: ImageIcon,
  },
  {
    id: 'logs',
    label: 'Tasks',
    menuLabel: 'Tasks & Terminal',
    icon: TerminalWindowIcon,
  },
];

const TAB_BY_ID: Record<Exclude<AuxiliaryPaneTabId, 'inspector'>, TabDef> = {
  'crew-live': { id: 'crew-live', label: 'Browser Live', menuLabel: 'Browser Live', icon: GlobeIcon },
  qa: { id: 'qa', label: 'QA', menuLabel: 'QA Browser', icon: TestTubeIcon },
  preview: TABS[0],
  changes: TABS[1],
  artifacts: TABS[2],
  logs: TABS[3],
};

export function AuxiliaryPaneHeader({
  openTabs,
  activeMode,
  hiddenTabIds,
  onSelectMode,
  onOpenTab,
  onCloseTab,
  browserTabs,
  activeBrowserTabId,
  onSelectBrowserTab,
  onCloseBrowserTab,
  inspectorTabs,
  activeInspectorTabId,
  onSelectInspectorTab,
  onCloseInspectorTab,
  onLaunchBrowserUrl,
  showFolderExplorerTab = false,
  folderFilesCount,
  isFolderExplorerActive = false,
  onSelectFolderExplorer,
  canCloseFolderExplorerTab = false,
  onCloseFolderExplorerTab,
  showFolderExplorerInMenu = false,
  isFolderExplorerOpen = false,
  onOpenFolderExplorerFromMenu,
  autoDetectedUrl,
  diffCount,
  artifactsCount,
  browserErrorCount,
  qaLabel,
  gitPill,
  isMaximized,
  onToggleMaximize,
  onClose,
  isDesktopDragEnabled = false,
  showTrafficLightClearance = false,
  onToggleLeftSidebar,
  leftSidebarShortcut,
  className,
}: AuxiliaryPaneHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [launcherInput, setLauncherInput] = useState('');
  const [gitPillOpen, setGitPillOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const launcherInputRef = useRef<HTMLInputElement>(null);
  const tabListRef = useRef<HTMLDivElement>(null);
  const gitPillTimerRef = useRef<number | null>(null);

  const openGitPillPopover = () => {
    if (gitPillTimerRef.current !== null) {
      window.clearTimeout(gitPillTimerRef.current);
      gitPillTimerRef.current = null;
    }
    setGitPillOpen(true);
  };

  const scheduleCloseGitPillPopover = () => {
    if (gitPillTimerRef.current !== null) {
      window.clearTimeout(gitPillTimerRef.current);
    }
    gitPillTimerRef.current = window.setTimeout(() => {
      gitPillTimerRef.current = null;
      setGitPillOpen(false);
    }, 120);
  };

  useEffect(() => {
    return () => {
      if (gitPillTimerRef.current !== null) {
        window.clearTimeout(gitPillTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const focusTimer = window.setTimeout(() => {
      launcherInputRef.current?.focus();
    }, 30);
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [menuOpen]);

  const hiddenSet = new Set(hiddenTabIds ?? []);
  const rawVisibleTabs = openTabs.length > 0 ? openTabs : [activeMode];
  const visibleTabs = rawVisibleTabs.filter((id) => !hiddenSet.has(id));
  const menuTabs = (qaLabel ? [TAB_BY_ID.qa, ...TABS] : TABS).filter(
    (tab) => !hiddenSet.has(tab.id)
  );
  const hasMultiBrowserTabs = Boolean(browserTabs && browserTabs.length > 0);

  useEffect(() => {
    const list = tabListRef.current;
    if (!list) return;
    const rafId = window.requestAnimationFrame(() => {
      const activeEl = list.querySelector<HTMLElement>(
        '[data-active-tab="true"]'
      );
      if (!activeEl) return;
      const listRect = list.getBoundingClientRect();
      const elRect = activeEl.getBoundingClientRect();
      if (listRect.width > 0 && elRect.width > 0) {
        const pad = 8;
        if (elRect.left < listRect.left + pad) {
          const targetLeft = Math.max(
            0,
            list.scrollLeft - (listRect.left + pad - elRect.left)
          );
          if (typeof list.scrollTo === 'function') {
            list.scrollTo({ left: targetLeft, behavior: 'smooth' });
          } else {
            list.scrollLeft = targetLeft;
          }
        } else if (elRect.right > listRect.right - pad) {
          const targetLeft =
            list.scrollLeft + (elRect.right - (listRect.right - pad));
          if (typeof list.scrollTo === 'function') {
            list.scrollTo({ left: targetLeft, behavior: 'smooth' });
          } else {
            list.scrollLeft = targetLeft;
          }
        }
      } else if (typeof activeEl.scrollIntoView === 'function') {
        activeEl.scrollIntoView({
          behavior: 'smooth',
          block: 'nearest',
          inline: 'nearest',
        });
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [
    activeMode,
    activeInspectorTabId,
    activeBrowserTabId,
    isFolderExplorerActive,
    inspectorTabs?.length,
    browserTabs?.length,
    visibleTabs.length,
  ]);

  const handleLauncherSubmit = () => {
    const trimmed = launcherInput.trim();
    if (!trimmed) return;
    if (onLaunchBrowserUrl) {
      onLaunchBrowserUrl(trimmed);
    } else {
      onOpenTab('preview');
    }
    setLauncherInput('');
    setMenuOpen(false);
  };

  return (
    <div
      data-desktop-drag-region={isDesktopDragEnabled ? '' : undefined}
      className={cn(
        'flex h-[40px] flex-nowrap items-center justify-between gap-1.5 border-b border-border bg-secondary px-2 shrink-0 min-w-0 select-none transition-[padding] duration-150',
        showTrafficLightClearance && 'pl-[80px]',
        className
      )}
    >
      {/* Dynamic Tabs + Antigravity Launcher (+) */}
      <div
        data-desktop-drag-region={isDesktopDragEnabled ? '' : undefined}
        className="flex flex-1 flex-nowrap items-center gap-1 min-w-0"
      >
        {showTrafficLightClearance && onToggleLeftSidebar && (
          <>
            <Tooltip content="Show Sidebar" shortcut={leftSidebarShortcut}>
              <button
                type="button"
                onClick={onToggleLeftSidebar}
                aria-label="Show Sidebar"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-low hover:bg-primary/60 hover:text-high transition-[transform,background-color,color] duration-150 ease-out active:scale-95 motion-reduce:transition-none"
              >
                <SidebarSimpleIcon
                  className="size-icon-base"
                  weight="regular"
                />
              </button>
            </Tooltip>
            <div className="mx-1 h-5 w-px shrink-0 bg-border" />
          </>
        )}
        <div
          ref={tabListRef}
          role="tablist"
          aria-label="Workspace auxiliary tabs"
          onWheel={(e) => {
            const list = tabListRef.current;
            if (!list || list.scrollWidth <= list.clientWidth) return;
            if (e.deltaY !== 0 && e.deltaX === 0) {
              list.scrollLeft += e.deltaY;
            }
          }}
          className="flex flex-nowrap items-center gap-1 min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {showFolderExplorerTab &&
            onSelectFolderExplorer &&
            (canCloseFolderExplorerTab && onCloseFolderExplorerTab ? (
              <div
                data-active-tab={isFolderExplorerActive ? 'true' : undefined}
                className={cn(
                  'group flex items-center rounded-sm border text-xs font-medium transition-[transform,background-color,color,border-color,box-shadow] duration-150 ease-out active:scale-[0.97] shrink-0 motion-reduce:transition-none',
                  isFolderExplorerActive
                    ? 'bg-primary text-high shadow-xs border-border'
                    : 'text-low hover:text-normal hover:bg-primary/50 border-transparent'
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isFolderExplorerActive}
                  data-testid="aux-tab-folder-explorer"
                  onClick={onSelectFolderExplorer}
                  className="flex items-center gap-1.5 pl-2 pr-1 py-1 whitespace-nowrap"
                  title="Danh sách tệp trong thư mục làm việc"
                >
                  <FolderOpenIcon
                    className={cn(
                      'size-icon-xs shrink-0',
                      isFolderExplorerActive ? 'text-sky-400' : 'text-low'
                    )}
                    weight={isFolderExplorerActive ? 'fill' : 'regular'}
                  />
                  <span>Tệp</span>
                  {folderFilesCount !== undefined && folderFilesCount > 0 && (
                    <span className="rounded bg-secondary px-1 py-px text-[10px] font-ibm-plex-mono text-low">
                      {folderFilesCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  data-testid="aux-close-folder-explorer"
                  aria-label="Đóng tab Tệp"
                  title="Đóng tab Tệp"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseFolderExplorerTab();
                  }}
                  className="mr-1 p-0.5 rounded-sm text-low hover:text-normal hover:bg-secondary transition-colors"
                >
                  <XIcon className="size-3" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                role="tab"
                aria-selected={isFolderExplorerActive}
                data-active-tab={isFolderExplorerActive ? 'true' : undefined}
                data-testid="aux-tab-folder-explorer"
                onClick={onSelectFolderExplorer}
                className={cn(
                  'flex items-center gap-1.5 rounded-sm border px-2 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-[transform,background-color,color,border-color,box-shadow] duration-150 ease-out active:scale-[0.97] motion-reduce:transition-none',
                  isFolderExplorerActive
                    ? 'bg-primary text-high shadow-xs border-border'
                    : 'text-low hover:text-normal hover:bg-primary/50 border-transparent'
                )}
                title="Danh sách tệp trong thư mục làm việc"
              >
                <FolderOpenIcon
                  className={cn(
                    'size-icon-xs shrink-0',
                    isFolderExplorerActive ? 'text-sky-400' : 'text-low'
                  )}
                  weight={isFolderExplorerActive ? 'fill' : 'regular'}
                />
                <span>Tệp</span>
                {folderFilesCount !== undefined && folderFilesCount > 0 && (
                  <span className="rounded bg-secondary px-1 py-px text-[10px] font-ibm-plex-mono text-low">
                    {folderFilesCount}
                  </span>
                )}
              </button>
            ))}
          {visibleTabs.map((tabId) => {
            if (tabId === 'preview' && hasMultiBrowserTabs && browserTabs) {
              return browserTabs.map((bTab, idx) => {
                const isBrowserActive =
                  activeMode === 'preview' &&
                  (activeBrowserTabId
                    ? activeBrowserTabId === bTab.id
                    : idx === 0);
                const isLocalhost =
                  bTab.url.includes('localhost') ||
                  bTab.url.includes('127.0.0.1');
                return (
                  <div
                    key={bTab.id}
                    data-active-tab={isBrowserActive ? 'true' : undefined}
                    className={cn(
                      'group flex items-center rounded-sm border text-xs font-medium transition-[transform,background-color,color,border-color,box-shadow] duration-150 ease-out active:scale-[0.97] shrink-0 motion-reduce:transition-none',
                      isBrowserActive
                        ? 'bg-primary text-high shadow-xs border-border'
                        : 'text-low hover:text-normal hover:bg-primary/50 border-transparent'
                    )}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isBrowserActive}
                      data-testid={
                        idx === 0 ? 'aux-tab-preview' : `aux-tab-${bTab.id}`
                      }
                      onClick={() => {
                        onSelectMode('preview');
                        onSelectBrowserTab?.(bTab.id);
                      }}
                      className="flex items-center gap-1.5 pl-2 pr-1 py-1 whitespace-nowrap max-w-[170px]"
                    >
                      {bTab.isLoading || bTab.agentControlled ? (
                        <SpinnerIcon className="size-icon-xs text-brand animate-spin shrink-0" />
                      ) : isLocalhost ? (
                        <LightningIcon
                          className={cn(
                            'size-icon-xs shrink-0',
                            isBrowserActive ? 'text-brand' : 'text-low'
                          )}
                          weight={isBrowserActive ? 'fill' : 'regular'}
                        />
                      ) : (
                        <GlobeIcon
                          className={cn(
                            'size-icon-xs shrink-0',
                            isBrowserActive ? 'text-brand' : 'text-low'
                          )}
                          weight={isBrowserActive ? 'bold' : 'regular'}
                        />
                      )}
                      <span className="truncate">
                        {bTab.title || 'Browser'}
                      </span>
                      {isBrowserActive &&
                        browserErrorCount !== undefined &&
                        browserErrorCount > 0 && (
                          <span className="inline-flex items-center justify-center rounded-full px-1 py-px text-[10px] font-ibm-plex-mono leading-tight bg-error/20 text-error shrink-0">
                            {browserErrorCount}
                          </span>
                        )}
                    </button>
                    <button
                      type="button"
                      data-testid={
                        idx === 0 ? 'aux-close-preview' : `aux-close-${bTab.id}`
                      }
                      aria-label={`Đóng tab ${bTab.title || 'Browser'}`}
                      title={`Đóng tab ${bTab.title || 'Browser'}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (onCloseBrowserTab) {
                          onCloseBrowserTab(bTab.id);
                        } else {
                          onCloseTab('preview');
                        }
                      }}
                      className="mr-1 p-0.5 rounded-sm text-low hover:text-normal hover:bg-secondary transition-colors"
                    >
                      <XIcon className="size-3" />
                    </button>
                  </div>
                );
              });
            }

            if (tabId === 'inspector') {
              return (inspectorTabs ?? []).map((iTab, idx) => {
                const isInspectorActive =
                  activeMode === 'inspector' &&
                  !isFolderExplorerActive &&
                  (activeInspectorTabId
                    ? activeInspectorTabId === iTab.id
                    : activeInspectorTabId !== '' && idx === 0);
                const InspectorIcon =
                  iTab.iconKind === 'image'
                    ? ImageIcon
                    : iTab.iconKind === 'code'
                      ? CodeIcon
                      : FileTextIcon;
                return (
                  <div
                    key={iTab.id}
                    data-active-tab={isInspectorActive ? 'true' : undefined}
                    className={cn(
                      'group flex items-center rounded-sm border text-xs font-medium transition-[transform,background-color,color,border-color,box-shadow] duration-150 ease-out active:scale-[0.97] shrink-0 motion-reduce:transition-none',
                      isInspectorActive
                        ? 'bg-primary text-high shadow-xs border-border'
                        : 'text-low hover:text-normal hover:bg-primary/50 border-transparent'
                    )}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isInspectorActive}
                      data-testid={`aux-inspector-tab-${iTab.id}`}
                      onClick={() => {
                        onSelectMode('inspector');
                        onSelectInspectorTab?.(iTab.id);
                      }}
                      className="flex items-center gap-1.5 pl-2 pr-1 py-1 whitespace-nowrap max-w-[190px]"
                    >
                      <InspectorIcon
                        className={cn(
                          'size-icon-xs shrink-0',
                          isInspectorActive ? 'text-brand' : 'text-low'
                        )}
                        weight={isInspectorActive ? 'bold' : 'regular'}
                      />
                      <span className="truncate font-ibm-plex-mono">
                        {iTab.title}
                      </span>
                    </button>
                    <button
                      type="button"
                      data-testid={`aux-close-inspector-${iTab.id}`}
                      aria-label={`Đóng tab ${iTab.title}`}
                      title={`Đóng tab ${iTab.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (onCloseInspectorTab) {
                          onCloseInspectorTab(iTab.id);
                        } else {
                          onCloseTab('inspector');
                        }
                      }}
                      className="mr-1 p-0.5 rounded-sm text-low hover:text-normal hover:bg-secondary transition-colors"
                    >
                      <XIcon className="size-3" />
                    </button>
                  </div>
                );
              });
            }

            const tab = TAB_BY_ID[tabId];
            if (!tab) return null;
            const Icon = tab.icon;
            const isActive = activeMode === tab.id;
            let badge: number | undefined;
            let badgeTone = 'bg-primary text-low';
            if (tab.id === 'changes' && diffCount && diffCount > 0) {
              badge = diffCount;
            } else if (
              tab.id === 'artifacts' &&
              artifactsCount &&
              artifactsCount > 0
            ) {
              badge = artifactsCount;
            } else if (
              tab.id === 'preview' &&
              browserErrorCount &&
              browserErrorCount > 0
            ) {
              badge = browserErrorCount;
              badgeTone = 'bg-error/20 text-error';
            }

            return (
              <div
                key={tab.id}
                data-active-tab={isActive ? 'true' : undefined}
                className={cn(
                  'group flex items-center rounded-sm border text-xs font-medium transition-[transform,background-color,color,border-color,box-shadow] duration-150 ease-out active:scale-[0.97] shrink-0 motion-reduce:transition-none',
                  isActive
                    ? 'bg-primary text-high shadow-xs border-border'
                    : 'text-low hover:text-normal hover:bg-primary/50 border-transparent'
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  data-testid={`aux-tab-${tab.id}`}
                  onClick={() => onSelectMode(tab.id)}
                  className="flex items-center gap-1 pl-2 pr-1 py-1 whitespace-nowrap"
                >
                  <Icon
                    className={cn(
                      'size-icon-xs shrink-0',
                      isActive ? 'text-brand' : 'text-low'
                    )}
                    weight={isActive ? 'bold' : 'regular'}
                  />
                  <span>
                    {tab.id === 'qa' && qaLabel ? qaLabel : tab.label}
                  </span>
                  {badge !== undefined && (
                    <span
                      className={cn(
                        'inline-flex items-center justify-center rounded-full px-1 py-px text-[10px] font-ibm-plex-mono leading-tight',
                        badgeTone
                      )}
                    >
                      {badge}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  data-testid={`aux-close-${tab.id}`}
                  aria-label={`Đóng tab ${tab.label}`}
                  title={`Đóng tab ${tab.label}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  className="mr-1 p-0.5 rounded-sm text-low hover:text-normal hover:bg-secondary transition-colors"
                >
                  <XIcon className="size-3" />
                </button>
              </div>
            );
          })}
        </div>

        {/* Add Tab (+) Trigger & Antigravity Launcher Popover */}
        <div ref={menuRef} data-no-drag className="relative shrink-0">
          <button
            type="button"
            data-testid="aux-add-tab"
            aria-label="Mở thêm tab"
            title="Mở tab Browser hoặc Panel mới"
            onClick={() => setMenuOpen((v) => !v)}
            className="inline-flex items-center justify-center size-6 rounded-sm border border-dashed border-border text-low hover:text-normal hover:border-brand/60 transition-[transform,color,border-color,background-color] duration-150 ease-out active:scale-95 motion-reduce:transition-none"
          >
            <PlusIcon className="size-3.5" weight="bold" />
          </button>

          {menuOpen && (
            <div
              role="menu"
              aria-label="Open workbench tab"
              className="absolute left-0 top-7 z-40 w-72 rounded-md border border-border bg-primary shadow-xl p-1.5 space-y-1.5 origin-top-left animate-in fade-in-0 zoom-in-95 slide-in-from-top-1 duration-150 ease-out motion-reduce:animate-none"
            >
              <div className="flex items-center gap-1.5 px-2 py-1 rounded-sm border border-border bg-secondary/40 focus-within:border-brand">
                <MagnifyingGlassIcon className="size-3.5 text-low shrink-0" />
                <input
                  ref={launcherInputRef}
                  type="text"
                  value={launcherInput}
                  onChange={(e) => setLauncherInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleLauncherSubmit();
                    } else if (e.key === 'Escape') {
                      setMenuOpen(false);
                    }
                  }}
                  placeholder="Nhập URL hoặc tìm kiếm web..."
                  className="flex-1 min-w-0 bg-transparent outline-none text-xs text-normal placeholder:text-low font-ibm-plex-mono"
                />
              </div>

              <div className="space-y-0.5">
                {autoDetectedUrl && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      if (onLaunchBrowserUrl) {
                        onLaunchBrowserUrl(autoDetectedUrl);
                      } else {
                        onOpenTab('preview');
                      }
                      setMenuOpen(false);
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-sm text-xs text-normal hover:bg-secondary/70 transition-colors"
                  >
                    <span className="flex items-center gap-1.5 truncate">
                      <LightningIcon
                        className="size-icon-xs text-emerald-400 shrink-0"
                        weight="fill"
                      />
                      <span className="truncate font-ibm-plex-mono">
                        {autoDetectedUrl}
                      </span>
                    </span>
                    <span className="text-[10px] text-emerald-400 shrink-0">
                      Dev Server
                    </span>
                  </button>
                )}

                {showFolderExplorerInMenu && onOpenFolderExplorerFromMenu && (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="aux-spawn-folder-explorer"
                    onClick={() => {
                      onOpenFolderExplorerFromMenu();
                      setMenuOpen(false);
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-sm text-xs text-normal hover:bg-secondary/70 transition-colors"
                  >
                    <span className="flex items-center gap-1.5 truncate">
                      <FolderOpenIcon
                        className="size-icon-xs text-sky-400 shrink-0"
                        weight="bold"
                      />
                      <span className="truncate">
                        Tệp trong thư mục (Explorer)
                      </span>
                    </span>
                    {isFolderExplorerOpen && (
                      <CheckIcon
                        className="size-3 text-brand shrink-0"
                        weight="bold"
                      />
                    )}
                  </button>
                )}

                {menuTabs.map((tab) => {
                  const Icon = tab.icon;
                  const isOpen = openTabs.includes(tab.id);
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="menuitem"
                      data-testid={`aux-spawn-${tab.id}`}
                      onClick={() => {
                        if (tab.id === 'preview' && onLaunchBrowserUrl) {
                          onLaunchBrowserUrl('https://www.google.com');
                        } else {
                          onOpenTab(tab.id);
                        }
                        setMenuOpen(false);
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-sm text-xs text-normal hover:bg-secondary/70 transition-colors"
                    >
                      <span className="flex items-center gap-1.5 truncate">
                        <Icon className="size-icon-xs text-low shrink-0" />
                        <span className="truncate">{tab.menuLabel}</span>
                      </span>
                      {tab.id !== 'preview' && isOpen && (
                        <CheckIcon
                          className="size-3 text-brand shrink-0"
                          weight="bold"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Remaining horizontal space serves as native desktop window drag handle */}
        <div
          data-desktop-drag-region={isDesktopDragEnabled ? '' : undefined}
          className="h-full flex-1 min-w-3"
        />
      </div>

      {/* Right side: Quick Git Pill + Maximize + Close */}
      <div data-no-drag className="flex items-center gap-1 shrink-0 ml-auto">
        {gitPill && (
          <div
            data-testid="aux-git-pill-container"
            className="relative shrink-0"
            onMouseEnter={openGitPillPopover}
            onMouseLeave={scheduleCloseGitPillPopover}
          >
            <button
              type="button"
              ref={gitPill.anchorRef}
              data-testid="aux-git-pill"
              aria-expanded={gitPillOpen}
              aria-label={
                gitPill.isDirectFolder
                  ? `Chế độ Folder trực tiếp: ${gitPill.branchName}`
                  : `Branch: ${gitPill.branchName}${gitPill.shortSha ? ` (${gitPill.shortSha})` : ''}`
              }
              onClick={(event) => {
                if (gitPill.onOpenGit) {
                  gitPill.onOpenGit(event.currentTarget);
                  setGitPillOpen(false);
                } else {
                  setGitPillOpen((v) => !v);
                }
              }}
              onFocus={openGitPillPopover}
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-sm border px-1.5 text-[11px] transition-colors',
                gitPill.status === 'needs_approval'
                  ? gitPill.isTaskCompletionMode
                    ? 'border-emerald-500/45 bg-emerald-500/12 hover:bg-emerald-500/20'
                    : 'border-amber-500/45 bg-amber-500/12 hover:bg-amber-500/20'
                  : 'border-border bg-primary/70 hover:bg-primary hover:border-border'
              )}
            >
              {gitPill.isDirectFolder ? (
                <FolderOpenIcon
                  className="size-3.5 shrink-0 text-sky-400"
                  weight="bold"
                />
              ) : (
                <GitBranchIcon className="size-3.5 shrink-0 text-low" />
              )}

              {(gitPill.status === 'merged' ||
                gitPill.status === 'approved') && (
                <CheckIcon
                  className="size-3 shrink-0 text-emerald-400"
                  weight="bold"
                />
              )}

              {gitPill.status === 'needs_approval' &&
                (gitPill.approving ? (
                  <SpinnerIcon className="size-3 shrink-0 animate-spin text-emerald-300" />
                ) : gitPill.isTaskCompletionMode ? (
                  <>
                    <span className="size-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    <CheckIcon
                      className="size-3 shrink-0 text-emerald-300"
                      weight="bold"
                    />
                  </>
                ) : (
                  <WarningCircleIcon
                    className="size-3 shrink-0 text-amber-300"
                    weight="bold"
                  />
                ))}

              {gitPill.status === 'dirty' &&
                !gitPill.isDirectFolder &&
                gitPill.uncommittedCount !== undefined &&
                gitPill.uncommittedCount > 0 && (
                  <span className="font-ibm-plex-mono text-[10px] font-medium text-warning">
                    +{gitPill.uncommittedCount}
                  </span>
                )}

              {gitPill.status === 'clean' && (
                <span className="size-1.5 rounded-full bg-emerald-400/70" />
              )}
            </button>

            {gitPillOpen && (
              <div className="absolute right-0 top-full z-50 pt-1.5">
                <div className="w-max min-w-[220px] max-w-[320px] rounded-md border border-border bg-primary p-2.5 shadow-xl space-y-2 origin-top-right animate-in fade-in-0 zoom-in-95 slide-in-from-top-1 duration-150 ease-out motion-reduce:animate-none">
                  <div className="flex items-center justify-between gap-2 text-[10.5px]">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {gitPill.isDirectFolder ? (
                        <FolderOpenIcon
                          className="size-3.5 shrink-0 text-sky-400"
                          weight="bold"
                        />
                      ) : (
                        <GitBranchIcon className="size-3.5 shrink-0 text-low" />
                      )}
                      <span className="font-medium text-low truncate">
                        {gitPill.isDirectFolder
                          ? 'Folder trực tiếp'
                          : 'Nhánh Git'}
                      </span>
                      {!gitPill.isDirectFolder && gitPill.shortSha && (
                        <span className="font-ibm-plex-mono text-[10px] text-low bg-secondary px-1 py-px rounded shrink-0">
                          {gitPill.shortSha}
                        </span>
                      )}
                    </div>

                    {gitPill.status === 'merged' && (
                      <span className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 bg-emerald-500/15 text-emerald-400 font-medium shrink-0">
                        <CheckIcon className="size-2.5" weight="bold" />
                        Merged
                      </span>
                    )}
                    {gitPill.status === 'approved' && (
                      <span className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 bg-emerald-500/15 text-emerald-400 font-medium shrink-0">
                        <CheckIcon className="size-2.5" weight="bold" />
                        {gitPill.approvedLabel ?? 'Approved'}
                      </span>
                    )}
                    {gitPill.status === 'dirty' &&
                      !gitPill.isDirectFolder &&
                      gitPill.uncommittedCount !== undefined &&
                      gitPill.uncommittedCount > 0 && (
                        <span className="inline-flex items-center rounded px-1.5 py-0.5 bg-amber-500/15 text-amber-300 font-medium shrink-0">
                          +{gitPill.uncommittedCount} thay đổi
                        </span>
                      )}
                  </div>

                  <div
                    className={cn(
                      'break-words font-ibm-plex-mono text-xs font-medium leading-snug',
                      gitPill.isDirectFolder ? 'text-sky-300' : 'text-high'
                    )}
                  >
                    {gitPill.branchName}
                  </div>

                  {((gitPill.status === 'needs_approval' &&
                    gitPill.onApprove) ||
                    gitPill.onOpenGit) && (
                    <div className="flex items-center gap-1.5 pt-1 border-t border-border/60">
                      {gitPill.status === 'needs_approval' &&
                        gitPill.onApprove && (
                          <button
                            type="button"
                            disabled={gitPill.approving}
                            onClick={gitPill.onApprove}
                            className={cn(
                              'inline-flex flex-1 items-center justify-center gap-1 rounded px-2 py-1 text-xs font-medium transition-[transform,background-color] duration-150 ease-out active:scale-95 disabled:opacity-60 motion-reduce:transition-none whitespace-nowrap',
                              gitPill.isTaskCompletionMode
                                ? 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300'
                                : 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-300'
                            )}
                            title={
                              gitPill.approveTitle ??
                              'Approve current HEAD revision'
                            }
                          >
                            {gitPill.approving ? (
                              <SpinnerIcon className="size-3 animate-spin" />
                            ) : gitPill.isTaskCompletionMode ? (
                              <CheckIcon className="size-3" weight="bold" />
                            ) : (
                              <WarningCircleIcon
                                className="size-3"
                                weight="bold"
                              />
                            )}
                            {gitPill.approveLabel ?? 'Approve'}
                          </button>
                        )}
                      {gitPill.onOpenGit && (
                        <button
                          type="button"
                          onClick={() => {
                            const trigger = gitPill.anchorRef?.current;
                            if (trigger) gitPill.onOpenGit?.(trigger);
                            setGitPillOpen(false);
                          }}
                          className="inline-flex items-center justify-center gap-1 rounded border border-border bg-secondary/70 hover:bg-secondary px-2 py-1 text-xs font-medium text-normal hover:text-high transition-colors whitespace-nowrap"
                        >
                          Git & thông tin workspace
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={onToggleMaximize}
          aria-label={isMaximized ? 'Restore layout' : 'Maximize pane'}
          title={isMaximized ? 'Restore layout' : 'Maximize pane'}
          className="p-1 rounded-sm text-low hover:text-normal hover:bg-primary/60 transition-[transform,background-color,color] duration-150 ease-out active:scale-95 motion-reduce:transition-none"
        >
          {isMaximized ? (
            <ArrowsInSimpleIcon className="size-icon-sm" />
          ) : (
            <ArrowsOutSimpleIcon className="size-icon-sm" />
          )}
        </button>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close auxiliary pane"
          title="Thu gọn Right Workbench"
          className="p-1 rounded-sm text-low hover:text-normal hover:bg-primary/60 transition-[transform,background-color,color] duration-150 ease-out active:scale-95 motion-reduce:transition-none"
        >
          <XIcon className="size-icon-sm" />
        </button>
      </div>
    </div>
  );
}
