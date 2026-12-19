import { TaskOriginLinks } from '@/shared/components/TaskOriginLinks';
import { indexTaskLinks, workspaceTaskLinks } from '@/shared/lib/taskOrigin';
import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowDownIcon,
  ArrowsOutIcon,
  GlobeIcon,
  XIcon,
} from '@phosphor-icons/react';
import { getDesktopBridge } from '@vibe/ui/lib/platform';
import { openLocalApiWebSocket } from '@/shared/lib/localApiTransport';
import {
  preparePreviewTab,
  useBrowserTabsStore,
} from '@/shared/stores/useBrowserTabsStore';
import {
  RIGHT_MAIN_PANEL_MODES,
  useUiPreferencesStore,
} from '@/shared/stores/useUiPreferencesStore';
import { useProjectContext } from '@/shared/hooks/useProjectContext';
import { useWorkspacesContext } from '@/shared/hooks/useWorkspacesContext';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { ExecutionProcessesProvider } from '@/shared/providers/ExecutionProcessesProvider';
import { EntriesProvider } from '@/features/workspace-chat/model/contexts/EntriesContext';
import { MessageEditProvider } from '@/features/workspace-chat/model/contexts/MessageEditContext';
import { CreateModeProvider } from '@/features/create-mode/model/CreateModeProvider';
import { useWorkspaceSessions } from '@/shared/hooks/useWorkspaceSessions';
import { useWorkspaceRecord } from '@/shared/hooks/useWorkspaceRecord';
import { SessionChatBoxContainer } from '@/features/workspace-chat/ui/SessionChatBoxContainer';
import { ChatSuggestionPlugin } from '@/features/workspace-chat/ui/ChatSuggestionPlugin';
import {
  CreateChatBoxContainer,
  type CreateSuggestionPluginProps,
} from '@/shared/components/CreateChatBoxContainer';
import { KanbanIssuePanelContainer } from './KanbanIssuePanelContainer';
import { HeadedSessionIds } from './HeadedSessionIds';
import {
  ConversationList,
  type ConversationListHandle,
} from '@/features/workspace-chat/ui/ConversationListContainer';
import { RetryUiProvider } from '@/features/workspace-chat/model/contexts/RetryUiContext';
import { createWorkspaceWithSession } from '@/shared/types/attempt';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { isDirectFolderBranch } from '@/shared/lib/directFolder';
import { useCurrentKanbanRouteState } from '@/shared/hooks/useCurrentKanbanRouteState';
import {
  buildKanbanIssueComposerKey,
  closeKanbanIssueComposer,
  useKanbanIssueComposer,
} from '@/shared/stores/useKanbanIssueComposerStore';

export interface WorkspaceSessionPanelProps {
  selectCachedOnMount?: boolean;
  sessionOverlay?: React.ReactNode;
  workspaceId: string;
  onClose: () => void;
  /** Hide the Issue / Workspace breadcrumb bar (the captain column has its
   *  own header). */
  hideHeader?: boolean;
  handoff?: { marker: string; text: string; sent: () => void };
  disableSuggestions?: boolean;
  /** Fallback repo IDs for workspaces without workspace_repos (e.g. Captain). */
  fallbackRepoIds?: string[];
}

interface WorkspaceCreatePanelProps {
  linkedIssueId: string | null;
  linkedIssueSimpleId: string | null;
  onOpenIssue: (issueId: string) => void;
  onClose: () => void;
  children: ReactNode;
}

type IssuePanelResolution = 'resolving' | 'ready' | 'missing';

type RightPanelState =
  | { kind: 'closed' }
  | { kind: 'create-issue' }
  | { kind: 'issue'; issueId: string; resolution: IssuePanelResolution }
  | { kind: 'issue-workspace'; workspaceId: string }
  | { kind: 'workspace-create'; draftId: string; issueId: string | null };

function resolveIssuePanelResolution({
  issueId,
  hasIssue,
  isProjectLoading,
  expectedIssueId,
}: {
  issueId: string;
  hasIssue: boolean;
  isProjectLoading: boolean;
  expectedIssueId: string | null;
}): IssuePanelResolution {
  if (isProjectLoading) {
    return 'resolving';
  }

  if (hasIssue) {
    return 'ready';
  }

  if (expectedIssueId === issueId) {
    return 'resolving';
  }

  return 'missing';
}

function WorkspaceCreatePanel({
  linkedIssueId,
  linkedIssueSimpleId,
  onOpenIssue,
  onClose,
  children,
}: WorkspaceCreatePanelProps) {
  const { t } = useTranslation('tasks');
  const breadcrumbButtonClass =
    'min-w-0 text-sm text-normal truncate rounded-sm px-1 py-0.5 hover:bg-panel hover:text-high transition-colors';

  const handleOpenIssue = useCallback(() => {
    if (linkedIssueId) {
      onOpenIssue(linkedIssueId);
      return;
    }
    onClose();
  }, [linkedIssueId, onOpenIssue, onClose]);

  return (
    <div className="ship-chat relative flex h-full flex-1 flex-col bg-primary">
      <div className="flex items-center justify-between px-base py-half border-b shrink-0">
        <div className="flex items-center gap-half min-w-0 font-ibm-plex-mono">
          <button
            type="button"
            onClick={handleOpenIssue}
            className={`${breadcrumbButtonClass} shrink-0`}
            aria-label={t('common:ui.openLinkedIssue')}
          >
            {linkedIssueSimpleId ?? 'Issue'}
          </button>
          <span className="text-low text-sm shrink-0">/</span>
          <span className={breadcrumbButtonClass}>
            {t('createWorkspaceFromPr.createWorkspace')}
          </span>
        </div>
        <div className="flex items-center gap-half">
          <button
            type="button"
            onClick={onClose}
            className="p-half rounded-sm text-low hover:text-normal hover:bg-panel transition-colors"
            aria-label={t('common:ui.closeCreateWorkspaceView')}
          >
            <XIcon className="size-icon-sm" weight="bold" />
          </button>
        </div>
      </div>
      <div className="flex-1 min-h-0">{children}</div>
    </div>
  );
}

// Give Radio a paint between mounting the transcript and initializing
// the rich-text editor. Keep the editor mounted across subsequent updates.
function SessionComposer({
  staged,
  children,
}: {
  staged?: boolean;
  children: ReactNode;
}) {
  const [ready, setReady] = useState(!staged);
  useEffect(() => {
    if (ready) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() =>
        startTransition(() => setReady(true))
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [ready]);
  return ready ? children : <div className="h-24" aria-busy="true" />;
}

export function WorkspaceSessionPanel({
  sessionOverlay,
  selectCachedOnMount,
  workspaceId,
  onClose,
  handoff,
  disableSuggestions,
  hideHeader = false,
  fallbackRepoIds,
}: WorkspaceSessionPanelProps) {
  const { t } = useTranslation();
  const appNavigation = useAppNavigation();
  const { projectId, getIssue, issues } = useProjectContext();
  const taskLinks = useMemo(() => indexTaskLinks(issues), [issues]);
  const routeState = useCurrentKanbanRouteState();
  const { workspaces: remoteWorkspaces } = useWorkspacesContext();
  const { activeWorkspaces, archivedWorkspaces } = useWorkspaceContext();
  const conversationListRef = useRef<ConversationListHandle>(null);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [hasNewMessages, setHasNewMessages] = useState(false);
  const [agentBrowserNotice, setAgentBrowserNotice] = useState<{
    label: string;
    active: boolean;
  } | null>(null);
  const { data: workspace, isLoading: isWorkspaceLoading } = useWorkspaceRecord(
    workspaceId,
    { enabled: !!workspaceId }
  );
  const {
    sessions,
    selectedSession,
    selectedSessionId,
    selectSession,
    isLoading: isSessionsLoading,
    isNewSessionMode,
    startNewSession,
  } = useWorkspaceSessions(workspaceId, {
    enabled: !!workspaceId,
    selectCachedOnMount,
  });

  useEffect(() => {
    setIsAtBottom(true);
    setHasNewMessages(false);
    setAgentBrowserNotice(null);
  }, [workspaceId, selectedSessionId]);

  // Expand smoothly into Full Workspace when user clicks a file/image/artifact inside Kanban drawer
  useEffect(() => {
    const onExpand = (event: Event) => {
      const detail = (event as CustomEvent<{ workspaceId?: string }>).detail;
      if (detail?.workspaceId === workspaceId) {
        appNavigation.goToWorkspace(workspaceId);
      }
    };
    window.addEventListener('hivekanban:expand-full-workspace', onExpand);
    return () => {
      window.removeEventListener('hivekanban:expand-full-workspace', onExpand);
    };
  }, [appNavigation, workspaceId]);

  // Listen passively for Agent Browser activity (non-intrusive notice pill — only navigates on click)
  useEffect(() => {
    if (!workspaceId) return;

    const formatUrlLabel = (rawUrl?: string | null) => {
      const trimmed = rawUrl?.trim();
      if (!trimmed || trimmed === 'about:blank') return 'Chromium Browser';
      try {
        const parsed = new URL(trimmed);
        if (parsed.pathname && parsed.pathname !== '/') {
          const seg = parsed.pathname.split('/').filter(Boolean).pop();
          return seg || parsed.host;
        }
        return parsed.host || trimmed;
      } catch {
        return trimmed.slice(0, 32);
      }
    };

    const bridge = getDesktopBridge();
    const unsubscribeDesktop = bridge?.onBrowserCommand((event) => {
      if (event.workspaceId && event.workspaceId !== workspaceId) return;
      if (event.type === 'open_tab' && event.agentControlled) {
        if (event.tabId && event.projectKey)
          preparePreviewTab(workspaceId, event.tabId, event.projectKey, false);
        else
          useBrowserTabsStore.getState().openFromAgent(workspaceId, event.url);
        useUiPreferencesStore
          .getState()
          .openAuxiliaryTab(RIGHT_MAIN_PANEL_MODES.PREVIEW, workspaceId);
        setAgentBrowserNotice({
          label: formatUrlLabel(event.url),
          active: true,
        });
      } else if (event.type === 'agent_cursor') {
        setAgentBrowserNotice((prev) => ({
          label: prev?.label || 'Chromium Browser',
          active: true,
        }));
      } else if (event.type === 'agent_state') {
        if (event.agentActive) {
          setAgentBrowserNotice((prev) => ({
            label: prev?.label || 'Chromium Browser',
            active: true,
          }));
        } else {
          setAgentBrowserNotice((prev) =>
            prev ? { ...prev, active: false } : null
          );
        }
      }
    });

    let disposed = false;
    let reconnectTimer: number | undefined;
    let activeSocket: WebSocket | null = null;

    const connectWs = async () => {
      if (disposed) return;
      try {
        const ws = await openLocalApiWebSocket(
          `/api/workspaces/${workspaceId}/browser/ws`
        );
        if (disposed) {
          ws.close();
          return;
        }
        activeSocket = ws;
        ws.onmessage = (e) => {
          if (typeof e.data !== 'string') return;
          try {
            const msg = JSON.parse(e.data);
            if (msg.type === 'reveal_browser_tab') {
              useUiPreferencesStore
                .getState()
                .openAuxiliaryTab(RIGHT_MAIN_PANEL_MODES.PREVIEW, workspaceId);
              if (typeof msg.url === 'string' && msg.url.trim()) {
                useBrowserTabsStore
                  .getState()
                  .openFromAgent(workspaceId, msg.url.trim());
              }
              setAgentBrowserNotice({
                label: formatUrlLabel(msg.url),
                active: true,
              });
            } else if (msg.type === 'browser_state') {
              if (msg.agent_active) {
                setAgentBrowserNotice({
                  label: formatUrlLabel(msg.url),
                  active: true,
                });
              } else {
                setAgentBrowserNotice((prev) =>
                  prev ? { ...prev, active: false } : null
                );
              }
            }
          } catch {
            // ignore malformed JSON
          }
        };
        ws.onclose = () => {
          if (!disposed) {
            reconnectTimer = window.setTimeout(() => {
              void connectWs();
            }, 3000);
          }
        };
      } catch {
        if (!disposed) {
          reconnectTimer = window.setTimeout(() => {
            void connectWs();
          }, 3000);
        }
      }
    };

    void connectWs();

    return () => {
      disposed = true;
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      activeSocket?.close();
      unsubscribeDesktop?.();
    };
  }, [workspaceId]);

  const workspaceSummary = useMemo(
    () =>
      [...activeWorkspaces, ...archivedWorkspaces].find(
        (workspace) => workspace.id === workspaceId
      ),
    [activeWorkspaces, archivedWorkspaces, workspaceId]
  );

  const linkedWorkspace = useMemo(
    () =>
      remoteWorkspaces.find(
        (ws) =>
          ws.local_workspace_id === workspaceId && ws.project_id === projectId
      ) ?? null,
    [remoteWorkspaces, workspaceId, projectId]
  );

  const linkedIssueId = linkedWorkspace?.issue_id ?? null;
  const breadcrumbIssueId = routeState.issueId ?? linkedIssueId;

  const issueSimpleId = useMemo(() => {
    if (!breadcrumbIssueId) return null;
    return getIssue(breadcrumbIssueId)?.simple_id ?? null;
  }, [breadcrumbIssueId, getIssue]);

  const workspaceBranch = workspace?.branch ?? workspaceSummary?.branch ?? null;

  const handleOpenIssuePanel = useCallback(() => {
    if (projectId && breadcrumbIssueId) {
      appNavigation.goToProjectIssue(projectId, breadcrumbIssueId);
      return;
    }
    onClose();
  }, [projectId, breadcrumbIssueId, appNavigation, onClose]);

  const handleOpenWorkspaceView = useCallback(() => {
    appNavigation.goToWorkspace(workspaceId);
  }, [appNavigation, workspaceId]);

  const breadcrumbButtonClass =
    'min-w-0 text-sm text-normal truncate rounded-sm px-1 py-0.5 hover:bg-panel hover:text-high transition-colors';

  const workspaceWithSession = useMemo(() => {
    if (!workspace) return undefined;
    return createWorkspaceWithSession(workspace, selectedSession);
  }, [workspace, selectedSession]);

  const handleScrollToPreviousMessage = useCallback(() => {
    conversationListRef.current?.scrollToPreviousUserMessage();
  }, []);

  const handleScrollToUserMessage = useCallback((patchKey: string) => {
    conversationListRef.current?.scrollToEntryByPatchKey(patchKey);
  }, []);

  const handleGetActiveTurnPatchKey = useCallback(() => {
    return conversationListRef.current?.getVisibleUserMessagePatchKey() ?? null;
  }, []);

  const handleScrollToBottom = useCallback(
    (behavior: 'auto' | 'smooth' = 'smooth') => {
      conversationListRef.current?.scrollToBottom(behavior);
    },
    []
  );

  const handleAtBottomChange = useCallback((atBottom: boolean) => {
    setIsAtBottom(atBottom);
    if (atBottom) setHasNewMessages(false);
  }, []);

  const handleNewMessages = useCallback(() => {
    setHasNewMessages(true);
  }, []);

  return (
    <ExecutionProcessesProvider
      key={`${workspaceId}-${selectedSessionId ?? 'new'}`}
      sessionId={selectedSessionId}
    >
      <EntriesProvider key={`${workspaceId}-${selectedSessionId ?? 'new'}`}>
        <MessageEditProvider>
          {sessionOverlay}
          <div className="ship-chat relative flex h-full flex-1 flex-col bg-primary">
            <div
              className={`flex items-center justify-between px-base py-half border-b shrink-0${hideHeader ? ' hidden' : ''}`}
            >
              <div className="flex items-center gap-half min-w-0 font-ibm-plex-mono">
                <button
                  type="button"
                  onClick={handleOpenIssuePanel}
                  className={`${breadcrumbButtonClass} shrink-0`}
                  aria-label={t('common:ui.openLinkedIssue')}
                >
                  {issueSimpleId ?? 'Issue'}
                </button>
                <span className="text-low text-sm shrink-0">/</span>
                <button
                  type="button"
                  onClick={handleOpenWorkspaceView}
                  className={breadcrumbButtonClass}
                  aria-label={t('common:ui.openWorkspace')}
                >
                  {isDirectFolderBranch(workspaceBranch)
                    ? workspace?.name ||
                      workspaceSummary?.name ||
                      'Folder trực tiếp'
                    : (workspaceBranch ?? 'Workspace')}
                </button>
              </div>

              <div className="flex items-center gap-half">
                <button
                  type="button"
                  onClick={handleOpenWorkspaceView}
                  className="p-half rounded-sm text-low hover:text-normal hover:bg-panel transition-colors"
                  aria-label={t('common:ui.openInWorkspaceView')}
                >
                  <ArrowsOutIcon className="size-icon-sm" weight="bold" />
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="p-half rounded-sm text-low hover:text-normal hover:bg-panel transition-colors"
                  aria-label={t('common:ui.closeConversationView')}
                >
                  <XIcon className="size-icon-sm" weight="bold" />
                </button>
              </div>
            </div>

            {projectId && linkedIssueId && (
              <TaskOriginLinks
                surface="workspace"
                links={workspaceTaskLinks(
                  taskLinks.get(linkedIssueId),
                  workspaceId
                )}
                onOpen={(id) => appNavigation.goToProjectIssue(projectId, id)}
              />
            )}
            <HeadedSessionIds workspace={workspaceWithSession} />

            {agentBrowserNotice && (
              <div className="mx-3 mt-2 flex items-center justify-between gap-2 rounded-md border border-brand/40 bg-secondary/80 px-2.5 py-1.5 text-xs shadow-xs shrink-0 animate-in fade-in-0 slide-in-from-top-1 duration-150">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`size-2 rounded-full shrink-0 ${
                      agentBrowserNotice.active
                        ? 'bg-emerald-400 animate-pulse'
                        : 'bg-brand'
                    }`}
                  />
                  <GlobeIcon className="size-3.5 text-brand shrink-0" />
                  <span className="truncate font-medium text-high">
                    {agentBrowserNotice.active
                      ? 'Agent đang chạy Browser'
                      : 'Agent vừa mở Browser'}
                    <span className="ml-1.5 font-ibm-plex-mono text-low">
                      {agentBrowserNotice.label}
                    </span>
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      useUiPreferencesStore
                        .getState()
                        .openAuxiliaryTab(
                          RIGHT_MAIN_PANEL_MODES.PREVIEW,
                          workspaceId
                        );
                      appNavigation.goToWorkspace(workspaceId);
                    }}
                    className="rounded-sm bg-brand px-2 py-0.5 text-[11px] font-medium text-white hover:opacity-90 transition-opacity"
                  >
                    Xem trực tiếp ↗
                  </button>
                  <button
                    type="button"
                    onClick={() => setAgentBrowserNotice(null)}
                    aria-label="Đóng thông báo Browser"
                    className="p-0.5 rounded-sm text-low hover:text-normal hover:bg-panel transition-colors"
                  >
                    <XIcon className="size-3" />
                  </button>
                </div>
              </div>
            )}

            {workspaceWithSession ? (
              <div className="flex flex-1 min-h-0 overflow-hidden justify-center">
                <div className="w-chat max-w-full h-full">
                  <RetryUiProvider workspaceId={workspaceWithSession.id}>
                    <ConversationList
                      key={`${workspaceId}-${selectedSessionId ?? 'new'}`}
                      ref={conversationListRef}
                      attempt={workspaceWithSession}
                      onAtBottomChange={handleAtBottomChange}
                      onNewMessages={handleNewMessages}
                      sessionScopeId={selectedSessionId}
                    />
                  </RetryUiProvider>
                </div>
              </div>
            ) : (
              <div className="flex-1" />
            )}

            {workspaceWithSession && !isAtBottom && (
              <div className="flex justify-center pointer-events-none">
                <div className="w-chat max-w-full relative">
                  <button
                    type="button"
                    onClick={() => {
                      setHasNewMessages(false);
                      handleScrollToBottom('auto');
                    }}
                    className="hd-scroll-end absolute bottom-2 right-4 z-10 pointer-events-auto flex min-h-10 max-w-full items-center justify-center gap-half rounded-full border border-brand/40 bg-panel px-base py-half text-base font-medium text-normal shadow-lg transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    aria-label={t('common:ui.scrollToBottom')}
                  >
                    <ArrowDownIcon className="size-icon-base" weight="bold" />
                    {hasNewMessages ? (
                      <span className="flex items-center gap-half">
                        <span className="size-1.5 animate-pulse rounded-full bg-brand motion-reduce:animate-none" />
                        <span>{t('common:ui.newMessages')}</span>
                      </span>
                    ) : (
                      <span>{t('common:ui.scrollToBottom')}</span>
                    )}
                  </button>
                </div>
              </div>
            )}

            <div className="flex justify-center @container pl-px">
              <SessionComposer staged={selectCachedOnMount}>
                <SessionChatBoxContainer
                  handoff={handoff}
                  disableSuggestions={disableSuggestions}
                  {...(isSessionsLoading || isWorkspaceLoading
                    ? {
                        mode: 'placeholder' as const,
                      }
                    : isNewSessionMode
                      ? {
                          mode: 'new-session' as const,
                          workspaceId,
                          onSelectSession: selectSession,
                        }
                      : selectedSession
                        ? {
                            mode: 'existing-session' as const,
                            session: selectedSession,
                            onSelectSession: selectSession,
                            onStartNewSession: startNewSession,
                          }
                        : {
                            mode: 'placeholder' as const,
                          })}
                  sessions={sessions}
                  filesChanged={workspaceSummary?.filesChanged ?? 0}
                  linesAdded={workspaceSummary?.linesAdded ?? 0}
                  linesRemoved={workspaceSummary?.linesRemoved ?? 0}
                  fallbackRepoIds={fallbackRepoIds}
                  disableViewCode
                  showOpenWorkspaceButton
                  onScrollToPreviousMessage={handleScrollToPreviousMessage}
                  onScrollToBottom={handleScrollToBottom}
                  onScrollToUserMessage={handleScrollToUserMessage}
                  getActiveTurnPatchKey={handleGetActiveTurnPatchKey}
                />
              </SessionComposer>
            </div>
          </div>
        </MessageEditProvider>
      </EntriesProvider>
    </ExecutionProcessesProvider>
  );
}

export function ProjectRightSidebarContainer() {
  const appNavigation = useAppNavigation();
  const {
    projectId,
    getIssue,
    isLoading: isProjectLoading,
    issuesById,
  } = useProjectContext();
  const routeState = useCurrentKanbanRouteState();
  const { issueId, workspaceId, draftId, isWorkspaceCreateMode, hostId } =
    routeState;
  const issueComposerKey = useMemo(() => {
    if (!projectId) {
      return null;
    }

    return buildKanbanIssueComposerKey(hostId, projectId);
  }, [hostId, projectId]);
  const issueComposer = useKanbanIssueComposer(issueComposerKey);
  const isCreateMode = issueComposer !== null;
  const openIssue = useCallback(
    (targetIssueId: string) => {
      if (!projectId) {
        return;
      }

      if (isCreateMode && issueComposerKey) {
        closeKanbanIssueComposer(issueComposerKey);
      }

      appNavigation.goToProjectIssue(projectId, targetIssueId);
    },
    [projectId, isCreateMode, issueComposerKey, appNavigation]
  );
  const openIssueWorkspace = useCallback(
    (targetIssueId: string, targetWorkspaceId: string) => {
      if (!projectId) {
        return;
      }

      appNavigation.goToProjectIssueWorkspace(
        projectId,
        targetIssueId,
        targetWorkspaceId
      );
    },
    [projectId, appNavigation]
  );
  const closePanel = useCallback(() => {
    if (!projectId) {
      return;
    }

    if (isCreateMode && issueComposerKey) {
      closeKanbanIssueComposer(issueComposerKey);
    }

    appNavigation.goToProject(projectId);
  }, [projectId, isCreateMode, issueComposerKey, appNavigation]);
  // Esc closes the drawer, unless you're typing or a dialog is open.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest('input, textarea, select, [contenteditable="true"]') ||
        document.querySelector('[role="dialog"], [role="menu"]')
      ) {
        return;
      }
      closePanel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closePanel]);
  const [expectedIssueId, setExpectedIssueId] = useState<string | null>(null);

  const markExpectedIssue = useCallback((nextIssueId: string) => {
    setExpectedIssueId(nextIssueId);
  }, []);

  // Keep transient create expectations scoped to the current issue route only.
  useEffect(() => {
    if (!expectedIssueId) {
      return;
    }

    if (!issueId || issueId !== expectedIssueId) {
      setExpectedIssueId(null);
      return;
    }

    if (issuesById.has(expectedIssueId)) {
      setExpectedIssueId(null);
    }
  }, [expectedIssueId, issueId, issuesById]);

  const issuePanelResolution = useMemo<IssuePanelResolution | null>(() => {
    if (!issueId || isCreateMode || workspaceId || isWorkspaceCreateMode) {
      return null;
    }

    return resolveIssuePanelResolution({
      issueId,
      hasIssue: issuesById.has(issueId),
      isProjectLoading,
      expectedIssueId,
    });
  }, [
    issueId,
    isCreateMode,
    workspaceId,
    isWorkspaceCreateMode,
    issuesById,
    isProjectLoading,
    expectedIssueId,
  ]);

  const rightPanelState = useMemo<RightPanelState>(() => {
    if (isCreateMode) {
      return { kind: 'create-issue' };
    }

    if (isWorkspaceCreateMode) {
      if (draftId) {
        return {
          kind: 'workspace-create',
          draftId,
          issueId,
        };
      }
      return { kind: 'closed' };
    }

    if (workspaceId) {
      return { kind: 'issue-workspace', workspaceId };
    }

    if (issueId) {
      return {
        kind: 'issue',
        issueId,
        resolution: issuePanelResolution ?? 'resolving',
      };
    }

    return { kind: 'closed' };
  }, [
    isWorkspaceCreateMode,
    draftId,
    issueId,
    workspaceId,
    isCreateMode,
    issuePanelResolution,
  ]);

  const handleOpenIssueFromCreate = useCallback(
    (targetIssueId: string) => {
      openIssue(targetIssueId);
    },
    [openIssue]
  );

  const handleWorkspaceCreated = useCallback(
    (createdWorkspaceId: string) => {
      if (issueId) {
        openIssueWorkspace(issueId, createdWorkspaceId);
        return;
      }

      appNavigation.goToWorkspace(createdWorkspaceId);
    },
    [issueId, openIssueWorkspace, appNavigation]
  );

  useEffect(() => {
    if (rightPanelState.kind !== 'issue') {
      return;
    }

    if (rightPanelState.resolution !== 'missing') {
      return;
    }

    closePanel();
  }, [rightPanelState, closePanel]);

  if (rightPanelState.kind === 'workspace-create') {
    const linkedIssueId = rightPanelState.issueId;
    const linkedIssueSimpleId = linkedIssueId
      ? (getIssue(linkedIssueId)?.simple_id ?? null)
      : null;

    return (
      <WorkspaceCreatePanel
        linkedIssueId={linkedIssueId}
        linkedIssueSimpleId={linkedIssueSimpleId}
        onOpenIssue={handleOpenIssueFromCreate}
        onClose={closePanel}
      >
        <CreateModeProvider
          key={rightPanelState.draftId}
          draftId={rightPanelState.draftId}
        >
          <CreateChatBoxContainer
            onWorkspaceCreated={handleWorkspaceCreated}
            renderSuggestionPlugin={(props: CreateSuggestionPluginProps) => (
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
        </CreateModeProvider>
      </WorkspaceCreatePanel>
    );
  }

  if (rightPanelState.kind === 'issue-workspace') {
    return (
      <WorkspaceSessionPanel
        workspaceId={rightPanelState.workspaceId}
        onClose={closePanel}
      />
    );
  }

  if (rightPanelState.kind === 'closed') {
    return null;
  }

  return (
    <KanbanIssuePanelContainer
      issueResolution={
        rightPanelState.kind === 'issue' ? rightPanelState.resolution : null
      }
      onExpectIssueOpen={markExpectedIssue}
    />
  );
}
