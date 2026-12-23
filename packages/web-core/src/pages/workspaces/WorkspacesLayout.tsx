import { CrewBrowserProvider } from '@/features/workspace-chat/ui/CrewBrowser';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Group, Layout, Panel, Separator } from 'react-resizable-panels';
import type { CreateModeInitialState } from '@/shared/types/createMode';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { usePageTitle } from '@/shared/hooks/usePageTitle';
import { useIsMobile } from '@/shared/hooks/useIsMobile';
import { useMobileActiveTab } from '@/shared/stores/useUiPreferencesStore';
import { cn } from '@/shared/lib/utils';
import { CreateModeProvider } from '@/features/create-mode/model/CreateModeProvider';
import {
  consumeCreateModeSeedState,
  getCreateModeSeedVersion,
  subscribeCreateModeSeedState,
} from '@/features/create-mode/model/createModeSeedStore';
import { ReviewProvider } from '@/shared/hooks/ReviewProvider';
import { ChangesViewProvider } from '@/shared/hooks/ChangesViewProvider';
import { LogsContentContainer } from './LogsContentContainer';
import {
  WorkspacesMainContainer,
  type WorkspacesMainContainerHandle,
} from './WorkspacesMainContainer';
import { QaCoordinator } from './QaWorkbench';
import { WorkspaceChanges } from './WorkspaceChanges';
import { useWorkspaceChanges } from '@/shared/hooks/WorkspaceChangesContext';
import { RightSidebar } from './RightSidebar';
import { AuxiliaryPaneContainer } from './AuxiliaryPaneContainer';
import { WorkspaceQuickFileOpenDialog } from './WorkspaceQuickFileOpenDialog';
import { WorkspaceArtifactsContainer } from './WorkspaceArtifactsContainer';
import { ChangesPanelContainer } from './ChangesPanelContainer';
import { ChatSuggestionPlugin } from '@/features/workspace-chat/ui/ChatSuggestionPlugin';
import {
  CreateChatBoxContainer,
  type CreateSuggestionPluginProps,
} from '@/shared/components/CreateChatBoxContainer';
import { PreviewBrowserContainer } from './PreviewBrowserContainer';
import { ProjectCrewSwitcherContainer } from './ProjectCrewSwitcherContainer';
import { useDesktopShell } from '@/shared/components/ui-new/containers/DesktopShellContext';

import {
  PERSIST_KEYS,
  usePaneSize,
  useWorkspacePanelState,
} from '@/shared/stores/useUiPreferencesStore';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { useManagedPreview } from './useManagedPreview';
import { isMac } from '@vibe/ui/lib/platform';

function WorkspaceFloatingIslandSlot() {
  const { floatingIsland } = useWorkspaceChanges();
  return <>{floatingIsland ?? null}</>;
}

export function WorkspacesLayout() {
  const desktopShell = useDesktopShell();
  const appNavigation = useAppNavigation();
  const {
    workspaceId,
    workspace: selectedWorkspace,
    isLoading,
    isCreateMode,
    selectedSession,
    selectedSessionId,
    sessions,
    isSessionsLoading,
    selectSession,
    repos,
    isNewSessionMode,
    startNewSession,
  } = useWorkspaceContext();

  const { t } = useTranslation('common');
  usePageTitle(
    isCreateMode ? t('workspaces.newWorkspace') : selectedWorkspace?.name
  );

  const seedVersion = useSyncExternalStore(
    subscribeCreateModeSeedState,
    getCreateModeSeedVersion,
    getCreateModeSeedVersion
  );
  const consumedSeedVersionRef = useRef(0);
  const [createModeSeed, setCreateModeSeed] = useState<{
    version: number;
    state: CreateModeInitialState | null;
  }>({
    version: 0,
    state: null,
  });

  useEffect(() => {
    if (!isCreateMode) {
      consumedSeedVersionRef.current = 0;
      setCreateModeSeed((current) =>
        current.version === 0 && current.state === null
          ? current
          : { version: 0, state: null }
      );
      return;
    }

    if (seedVersion === 0 || seedVersion === consumedSeedVersionRef.current) {
      return;
    }

    consumedSeedVersionRef.current = seedVersion;
    setCreateModeSeed({
      version: seedVersion,
      state: consumeCreateModeSeedState(),
    });
  }, [isCreateMode, seedVersion]);

  const createModeProviderKey =
    createModeSeed.version > 0
      ? `create-mode-seed-${createModeSeed.version}`
      : 'create-mode-seed-default';

  const isMobile = useIsMobile();
  const [mobileTab, setMobileTab] = useMobileActiveTab();
  const keepPreview = useManagedPreview(
    isCreateMode ? undefined : selectedWorkspace?.id,
    isMobile,
    setMobileTab
  );
  const mainContainerRef = useRef<WorkspacesMainContainerHandle>(null);

  const handleWorkspaceCreated = useCallback(
    (workspaceId: string) => {
      appNavigation.goToWorkspace(workspaceId);
    },
    [appNavigation]
  );

  // Use workspace-specific panel state (pass undefined when in create mode).
  // ADR-007: the view-local outliner that previously gated on
  // `isLeftSidebarVisible` has moved to the global sidebar; the panel state
  // itself stays intact (the `ToggleLeftSidebar` action still toggles the
  // flag in case a future panel reuses it).
  const {
    isLeftMainPanelVisible,
    rightMainPanelMode,
    setLeftMainPanelVisible,
  } = useWorkspacePanelState(isCreateMode ? undefined : workspaceId);

  // Ensure left panel visible when right main panel hidden.
  useEffect(() => {
    if (rightMainPanelMode === null && !isLeftMainPanelVisible) {
      setLeftMainPanelVisible(true);
    }
  }, [isLeftMainPanelVisible, rightMainPanelMode, setLeftMainPanelVisible]);

  const [rightMainPanelSize, setRightMainPanelSize] = usePaneSize(
    PERSIST_KEYS.rightMainPanel,
    50
  );
  const [quickOpenVisible, setQuickOpenVisible] = useState(false);

  useEffect(() => {
    if (isCreateMode || !selectedWorkspace?.id) {
      setQuickOpenVisible(false);
      return;
    }
    const targetWorkspaceId = selectedWorkspace.id;

    const onKeyDown = (e: KeyboardEvent) => {
      const mod = isMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (
        !mod ||
        e.shiftKey ||
        e.altKey ||
        e.key.toLowerCase() !== 'p' ||
        e.defaultPrevented
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      e.stopPropagation();
      setQuickOpenVisible((v) => !v);
    };

    const onOpenPicker = (ev: Event) => {
      const detail = (ev as CustomEvent<{ workspaceId?: string }>).detail;
      if (detail?.workspaceId && detail.workspaceId !== targetWorkspaceId) {
        return;
      }
      setQuickOpenVisible(true);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('hivekanban:open-quick-file-picker', onOpenPicker);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener(
        'hivekanban:open-quick-file-picker',
        onOpenPicker
      );
    };
  }, [isCreateMode, selectedWorkspace?.id]);

  const defaultLayout: Layout =
    typeof rightMainPanelSize === 'number'
      ? {
          'left-main': 100 - rightMainPanelSize,
          'right-main': rightMainPanelSize,
        }
      : { 'left-main': 50, 'right-main': 50 };

  const layoutTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (layoutTimerRef.current) clearTimeout(layoutTimerRef.current);
    };
  }, []);

  const onLayoutChange = useCallback(
    (layout: Layout) => {
      if (isLeftMainPanelVisible && rightMainPanelMode !== null) {
        if (layoutTimerRef.current) clearTimeout(layoutTimerRef.current);
        layoutTimerRef.current = setTimeout(() => {
          setRightMainPanelSize(layout['right-main']);
        }, 150);
      }
    },
    [isLeftMainPanelVisible, rightMainPanelMode, setRightMainPanelSize]
  );

  // ── Mobile layout ──────────────────────────────────────────────────
  // Uses `hidden` CSS class (NOT conditional rendering) to preserve
  // WebSocket connections and scroll positions across tab switches.
  if (isMobile) {
    const mobileContent = (
      <ReviewProvider workspaceId={selectedWorkspace?.id}>
        <ChangesViewProvider>
          <div className="flex flex-col h-full min-h-0">
            {/* Chat tab — the Workspaces tab from ADR-006 has been removed
                along with the view-local outliner; navigation lives in the
                global sidebar now (ADR-007). */}
            <div
              className={cn(
                'flex flex-1 flex-col min-h-0 overflow-hidden',
                mobileTab !== 'chat' && 'hidden'
              )}
            >
              {!isCreateMode && (
                <ProjectCrewSwitcherContainer
                  workspaceId={workspaceId}
                  isCreateMode={isCreateMode}
                />
              )}
              <div className="flex-1 min-h-0 overflow-hidden">
                {isCreateMode ? (
                  <CreateChatBoxContainer
                    onWorkspaceCreated={handleWorkspaceCreated}
                    renderSuggestionPlugin={(
                      props: CreateSuggestionPluginProps
                    ) => (
                      <ChatSuggestionPlugin
                        workspace={props.workspace}
                        role="crew"
                        preferences={props.preferences}
                        vi={props.vi}
                        next={false}
                        inline={props.inline}
                        delay={props.delay}
                      />
                    )}
                  />
                ) : (
                  <WorkspacesMainContainer
                    ref={mainContainerRef}
                    selectedWorkspace={selectedWorkspace ?? null}
                    selectedSession={selectedSession}
                    selectedSessionId={selectedSessionId}
                    sessions={sessions}
                    repos={repos}
                    onSelectSession={selectSession}
                    isLoading={isLoading}
                    isSessionsLoading={isSessionsLoading}
                    isNewSessionMode={isNewSessionMode}
                    onStartNewSession={startNewSession}
                  />
                )}
              </div>
            </div>

            {/* Changes tab */}
            <div
              className={cn(
                'flex-1 min-h-0 overflow-hidden',
                mobileTab !== 'changes' && 'hidden'
              )}
            >
              {selectedWorkspace?.id && (
                <ChangesPanelContainer
                  className=""
                  workspaceId={selectedWorkspace.id}
                />
              )}
            </div>

            {/* Logs tab */}
            <div
              className={cn(
                'flex-1 min-h-0 overflow-hidden',
                mobileTab !== 'logs' && 'hidden'
              )}
            >
              <LogsContentContainer className="" />
            </div>

            {/* Preview tab */}
            <div
              className={cn(
                'flex-1 min-h-0 overflow-hidden',
                mobileTab !== 'preview' && 'hidden'
              )}
            >
              {selectedWorkspace?.id && (
                <PreviewBrowserContainer
                  workspaceId={selectedWorkspace.id}
                  className=""
                />
              )}
            </div>

            {/* Artifacts tab */}
            <div
              className={cn(
                'flex-1 min-h-0 overflow-hidden',
                mobileTab !== 'artifacts' && 'hidden'
              )}
            >
              {selectedWorkspace?.id && (
                <WorkspaceArtifactsContainer
                  workspaceId={selectedWorkspace.id}
                  className=""
                />
              )}
            </div>

            {/* Git tab */}
            <div
              className={cn(
                'flex-1 min-h-0 overflow-hidden',
                mobileTab !== 'git' && 'hidden'
              )}
            >
              {selectedWorkspace && !isCreateMode && (
                <RightSidebar
                  rightMainPanelMode={rightMainPanelMode}
                  selectedWorkspace={selectedWorkspace}
                  repos={repos}
                />
              )}
            </div>
          </div>
        </ChangesViewProvider>
      </ReviewProvider>
    );

    return (
      <div className="flex flex-1 min-h-0 h-full">
        <div className="flex-1 min-w-0 h-full">
          {isCreateMode ? (
            <CreateModeProvider
              key={createModeProviderKey}
              initialState={createModeSeed.state}
            >
              {mobileContent}
            </CreateModeProvider>
          ) : (
            mobileContent
          )}
        </div>
      </div>
    );
  }

  const isRightPanelVisible =
    rightMainPanelMode !== null && !isCreateMode && Boolean(selectedWorkspace);
  const effectiveLeftMainVisible =
    isLeftMainPanelVisible || !isRightPanelVisible;

  const mainContent = (
    <ReviewProvider workspaceId={selectedWorkspace?.id}>
      <ChangesViewProvider>
        <WorkspaceChanges
          workspace={
            isCreateMode ? undefined : (selectedWorkspace ?? undefined)
          }
          repos={repos}
        >
          {selectedWorkspace && !isCreateMode && (
            <QaCoordinator
              key={selectedWorkspace.id}
              workspaceId={selectedWorkspace.id}
            />
          )}
          <div className="flex h-full">
            <Group
              orientation="horizontal"
              className={cn(
                'flex-1 min-w-0 h-full',
                keepPreview && !isRightPanelVisible && '[&>#right-main]:!hidden'
              )}
              defaultLayout={defaultLayout}
              onLayoutChange={onLayoutChange}
            >
              {effectiveLeftMainVisible && (
                <Panel
                  id="left-main"
                  minSize="20%"
                  className="flex flex-col min-w-0 h-full overflow-hidden"
                >
                  {desktopShell?.ownsCenterHeader
                    ? desktopShell.centerHeader
                    : null}
                  {!isCreateMode && (
                    <ProjectCrewSwitcherContainer
                      workspaceId={workspaceId}
                      isCreateMode={isCreateMode}
                    />
                  )}
                  <div className="relative flex-1 min-h-0 overflow-hidden">
                    {isCreateMode ? (
                      <CreateChatBoxContainer
                        onWorkspaceCreated={handleWorkspaceCreated}
                        renderSuggestionPlugin={(
                          props: CreateSuggestionPluginProps
                        ) => (
                          <ChatSuggestionPlugin
                            workspace={props.workspace}
                            role="crew"
                            preferences={props.preferences}
                            vi={props.vi}
                            next={false}
                            inline={props.inline}
                            delay={props.delay}
                          />
                        )}
                      />
                    ) : (
                      <WorkspacesMainContainer
                        ref={mainContainerRef}
                        selectedWorkspace={selectedWorkspace ?? null}
                        selectedSession={selectedSession}
                        selectedSessionId={selectedSessionId}
                        sessions={sessions}
                        repos={repos}
                        onSelectSession={selectSession}
                        isLoading={isLoading}
                        isSessionsLoading={isSessionsLoading}
                        isNewSessionMode={isNewSessionMode}
                        onStartNewSession={startNewSession}
                      />
                    )}
                    {!isCreateMode && <WorkspaceFloatingIslandSlot />}
                  </div>
                </Panel>
              )}

              {effectiveLeftMainVisible && isRightPanelVisible && (
                <Separator
                  id="main-separator"
                  className="relative z-20 w-px bg-border transition-colors hover:bg-brand after:absolute after:inset-y-0 after:-inset-x-1.5 after:cursor-col-resize after:hover:bg-brand/25 cursor-col-resize"
                />
              )}

              {(isRightPanelVisible || keepPreview) && selectedWorkspace && (
                <Panel
                  id="right-main"
                  minSize="25%"
                  className="min-w-0 h-full overflow-hidden"
                >
                  <AuxiliaryPaneContainer
                    workspace={selectedWorkspace}
                    repos={repos}
                    activeMode={rightMainPanelMode ?? 'preview'}
                    background={!isRightPanelVisible}
                  />
                </Panel>
              )}
            </Group>
          </div>
        </WorkspaceChanges>
      </ChangesViewProvider>
    </ReviewProvider>
  );

  return (
    <div className="flex flex-1 min-h-0 h-full">
      <div className="flex-1 min-w-0 h-full">
        {isCreateMode ? (
          <CreateModeProvider
            key={createModeProviderKey}
            initialState={createModeSeed.state}
          >
            {mainContent}
          </CreateModeProvider>
        ) : (
          <CrewBrowserProvider workspace={workspaceId} workbench>
            {mainContent}
          </CrewBrowserProvider>
        )}
      </div>
      {!isCreateMode && selectedWorkspace && (
        <WorkspaceQuickFileOpenDialog
          workspaceId={selectedWorkspace.id}
          open={quickOpenVisible}
          onOpenChange={setQuickOpenVisible}
        />
      )}
    </div>
  );
}
