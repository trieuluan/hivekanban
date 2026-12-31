import { useOperationsNavigation } from '@/shared/hooks/useOperations';
import { useTranslation } from 'react-i18next';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Outlet, useLocation } from '@tanstack/react-router';
import { XIcon } from '@phosphor-icons/react';
import { SyncErrorProvider } from '@/shared/providers/SyncErrorProvider';
import { useIsMobile } from '@/shared/hooks/useIsMobile';
import { useUiPreferencesStore } from '@/shared/stores/useUiPreferencesStore';
import { cn } from '@/shared/lib/utils';
import {
  memoriesApi,
  workspacesApi,
  type ProjectMemoryCountEntry,
} from '@/shared/lib/api';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useWorkspacesContext } from '@/shared/hooks/useWorkspacesContext';
import { SelectedWorkspaceProject } from '@/shared/hooks/usePlanRuns';
import { useWorkspaceProjectContext } from '@/shared/hooks/useWorkspaceProjectContext';
import { orchestratorStatusKey } from '@/shared/dialogs/orchestrator/SpawnOrchestratorDialog';
import type { CaptainState } from '@vibe/ui/components/outliner/types';
import { setTitleBadge } from '@/shared/hooks/usePageTitle';
import { isWorkspaceNeedsAttention } from '@vibe/ui/lib/workspaceStatus';
import {
  getModifierKey,
  isDesktopApp as detectDesktopApp,
  isDesktopMac,
} from '@/shared/lib/platform';
import { useDesktopFullscreen } from '@/shared/hooks/useDesktopFullscreen';
import { useDesktopHistoryNavigation } from '@/shared/hooks/useDesktopHistoryNavigation';

import { DesktopSidebarHeader } from '@vibe/ui/components/DesktopSidebarHeader';
import { QaMonitor } from './QaMonitor';
import { DesktopShellContext } from './DesktopShellContext';
import { DesktopTitlebarContainer } from './DesktopTitlebarContainer';
import { NavbarContainer } from './NavbarContainer';
import { Sidebar } from '@vibe/ui/components/Sidebar';
import { MobileDrawer } from '@vibe/ui/components/MobileDrawer';
import { ProjectColorTransformContext } from '@vibe/ui/lib/projectColor';
import {
  SidebarBottomActions,
  SidebarRailFooter,
  SidebarRailHeader,
  SidebarRailNav,
} from './SidebarBottomActions';
import { useActions } from '@/shared/hooks/useActions';
import { useShowAdvanced } from '@/shared/stores/useUiPreferencesStore';
import { Actions } from '@/shared/actions';
import { SidebarProjectTasksRegistry } from '@/shared/components/sidebar/SidebarProjectTasksRegistry';

import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { useCurrentAppDestination } from '@/shared/hooks/useCurrentAppDestination';
import { useCurrentKanbanRouteState } from '@/shared/hooks/useCurrentKanbanRouteState';
import {
  type ProjectTasksData,
  type OutlinerWorkspace,
  UNASSIGNED_PROJECT_ID,
} from '@vibe/ui/components/outliner/types';
import { getProjectDestination } from '@/shared/lib/routes/appNavigation';
import { useThemedProjectColor } from '@/shared/lib/projectColorTheme';
import { CommandBarDialog } from '@/shared/dialogs/command-bar/CommandBarDialog';
import {
  CreateProjectDialog,
  type CreateProjectResult,
} from '@/shared/dialogs/CreateProjectDialog';
import { CreateProjectButton } from './CreateProjectButton';
import { DeleteRemoteProjectDialog } from '@/shared/dialogs/org/DeleteRemoteProjectDialog';
import { ProjectReposDialog } from '@/shared/dialogs/ProjectReposDialog';
import { SpawnOrchestratorDialog } from '@/shared/dialogs/orchestrator/SpawnOrchestratorDialog';
import { useCommandBarShortcut } from '@/shared/hooks/useCommandBarShortcut';
import { useShape } from '@/shared/integrations/electric/hooks';
import { useProjects } from '@/shared/hooks/useProjects';
import { ProjectProvider } from '@/shared/providers/ProjectProvider';
import {
  sortProjectsByOrder,
  swapProjectSiblings,
} from '@/shared/lib/projectOrder';
import {
  PROJECT_ISSUES_SHAPE,
  PROJECT_PROJECT_STATUSES_SHAPE,
  type Project as RemoteProject,
} from 'shared/remote-types';
import { useWorkspaceProjectMembership } from '@/shared/hooks/useWorkspaceProjectMembership';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import type { SidebarWorkspace } from '@/shared/hooks/useWorkspaces';
import { DragProvider, type DragCompletion } from '@vibe/ui/components/dnd';
import { resolveDragEnd } from '@/shared/lib/resolveDragEnd';
import {
  persistIssues,
  persistIssueSwap,
  persistProjectReorder,
} from '@/shared/lib/persistIssues';
import {
  getOpenSubIssuesForReviewOrDoneMove,
  isReviewMoveTargetStatus,
  showOpenSubIssuesBlockedDialog,
} from '@/features/kanban/model/subIssueDoneGuard';
import {
  buildIssueDragLookup,
  type IssueDragLookupRow,
} from '@/shared/lib/issueLookup';
import { useIssueSelectionStore } from '@/shared/stores/useIssueSelectionStore';
import {
  KanbanDragHandlerProvider,
  type KanbanDragHandler,
} from './KanbanDragHandlerContext';

export function SharedAppLayout() {
  const { t } = useTranslation();
  const appNavigation = useAppNavigation();
  const ops = useOperationsNavigation();
  // Keep the full-screen scene mounted across sidebar and mobile breakpoints.
  const orbit = useLocation({
    select: (location) => location.pathname === '/operations/orbit',
  });
  const currentDestination = useCurrentAppDestination();
  const { issueId: activeIssueId } = useCurrentKanbanRouteState();
  const isMobile = useIsMobile();
  const mobileFontScale = useUiPreferencesStore((s) => s.mobileFontScale);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const drawerTriggerRef = useRef<HTMLButtonElement>(null);
  // `selectedIssueIds.size > 1` matches `useIssueMultiSelect`'s
  // `isMultiSelectActive` definition. We don't call the hook from web-core
  // here because it lives in web-core already — we just need the boolean
  // to gate tree card drag.
  const selectedIssueCount = useIssueSelectionStore(
    (s) => s.selectedIssueIds.size
  );
  const isMultiSelectActive = selectedIssueCount > 1;
  // Register CMD+K shortcut globally for all routes under SharedAppLayout
  useCommandBarShortcut(() => CommandBarDialog.show());

  // Apply mobile font scale CSS variable
  useEffect(() => {
    if (!isMobile) {
      document.documentElement.style.removeProperty('--mobile-font-scale');
      return;
    }
    const scaleMap = { default: '1', small: '0.9', smaller: '0.8' } as const;
    document.documentElement.style.setProperty(
      '--mobile-font-scale',
      scaleMap[mobileFontScale]
    );
    return () => {
      document.documentElement.style.removeProperty('--mobile-font-scale');
    };
  }, [isMobile, mobileFontScale]);

  // Sidebar state - projects (ADR-018: tenant-less, no org selection)
  const {
    data: projects = [],
    isLoading,
    remove: removeProject,
  } = useProjects();
  const sortedProjects = useMemo(
    () => sortProjectsByOrder(projects),
    [projects]
  );
  const [orderedProjects, setOrderedProjects] =
    useState<RemoteProject[]>(sortedProjects);
  // Collapse-by-default (2026-08-07): the per-project Tasks loaders run for
  // ALL live projects (see SidebarProjectTasksRegistry) so the open-task
  // count badges render while sections are collapsed. The previous
  // open-state-gated loader set is no longer needed.
  const [tasksByProject, setTasksByProject] = useState<
    ReadonlyMap<string, ProjectTasksData>
  >(() => new Map());
  const [loadingTasksProjectIds, setLoadingTasksProjectIds] = useState<
    ReadonlySet<string>
  >(() => new Set());

  useEffect(() => {
    setOrderedProjects(sortedProjects);
  }, [sortedProjects]);

  // Navigation state for the left sidebar.
  const projectDestination = useMemo(
    () => getProjectDestination(currentDestination),
    [currentDestination]
  );
  const activeProjectId = projectDestination?.projectId ?? null;
  // ADR-016: when the editor pane is open, light up the prompt row in
  // the tree (drives `aria-current` + the active styling). Always
  // piggy-backs on `projectDestination` — the editor is scoped to a
  // single project.
  const activeProjectPromptId =
    currentDestination?.kind === 'project-orchestrator-prompt'
      ? currentDestination.projectId
      : null;
  const activeProjectMemoriesId =
    currentDestination?.kind === 'project-memories'
      ? currentDestination.projectId
      : null;

  // Persist last selected project to scratch store
  const setSelectedProjectId = useUiPreferencesStore(
    (s) => s.setSelectedProjectId
  );
  useEffect(() => {
    if (activeProjectId) {
      setSelectedProjectId(activeProjectId);
    }
  }, [activeProjectId, setSelectedProjectId]);

  const handleTasksByProject = useCallback(
    (map: ReadonlyMap<string, ProjectTasksData>) => setTasksByProject(map),
    []
  );
  const handleLoadingTasks = useCallback(
    (projectIds: ReadonlySet<string>) => setLoadingTasksProjectIds(projectIds),
    []
  );
  const handleSelectIssue = useCallback(
    (projectId: string, issueId: string, parentIssueId?: string | null) => {
      // Clicking a sub-issue in the left pane opens it on its PARENT's board
      // (the sub-board route — the regular board filtered to the parent's
      // children), so the user sees the sub-issue in context with its
      // siblings. A top-level issue opens its own panel on the main board.
      if (parentIssueId) {
        appNavigation.goToProjectIssueSubBoard(
          projectId,
          parentIssueId,
          issueId
        );
      } else {
        appNavigation.goToProjectIssue(projectId, issueId);
      }
    },
    [appNavigation]
  );

  const handleProjectClick = useCallback(
    (projectId: string) => {
      appNavigation.goToProject(projectId);
    },
    [appNavigation]
  );

  // Collapse-by-default (2026-08-07): the Workspaces section's open-page icon
  // opens the workspaces dashboard scoped to that project. The Unassigned
  // pseudo-project opens the unfiltered (all-workspaces) dashboard.
  const setWorkspacesDashboardProjectId = useUiPreferencesStore(
    (s) => s.setWorkspacesDashboardProjectId
  );
  const handleOpenWorkspacesPage = useCallback(
    (projectId: string) => {
      setWorkspacesDashboardProjectId(
        projectId === UNASSIGNED_PROJECT_ID ? null : projectId
      );
      appNavigation.goToWorkspaces();
    },
    [appNavigation, setWorkspacesDashboardProjectId]
  );

  // ADR-016: open the per-project orchestrator-prompt editor pane.
  // Triggered by the sidebar tree's `+` menu item and the prompt row's
  // click. The editor IS the page (sidebar mode: 'closed').
  const handleSelectOrchestratorPrompt = useCallback(
    (projectId: string) => {
      appNavigation.goToProjectOrchestratorPrompt(projectId);
    },
    [appNavigation]
  );

  const handleSelectProjectMemories = useCallback(
    (projectId: string) => {
      appNavigation.goToProjectMemories(projectId);
    },
    [appNavigation]
  );

  const { data: memoryCounts } = useQuery({
    queryKey: ['memories', 'counts'],
    queryFn: memoriesApi.getCounts,
    staleTime: 30_000,
  });

  const memoryCountByProjectId = useMemo(() => {
    const map = new Map<string, ProjectMemoryCountEntry>();
    for (const entry of memoryCounts?.projects ?? []) {
      map.set(entry.project_id, entry);
    }
    return map;
  }, [memoryCounts]);

  const handleCreateProject = useCallback(async () => {
    try {
      const result: CreateProjectResult = await CreateProjectDialog.show({});

      if (result.action === 'created' && result.project) {
        appNavigation.goToProject(result.project.id);
      }
    } catch {
      // Dialog cancelled — no-op.
    }
  }, [appNavigation]);

  // Workspace row menu in the sidebar: reuse the W A / W X actions (archive
  // toggles; delete asks for confirmation and navigates away if needed).
  const { executeAction } = useActions();
  // ADR-034: child boards and the global captain are advanced features.
  const [showAdvanced] = useShowAdvanced();
  const handleArchiveWorkspace = useCallback(
    (workspaceId: string) =>
      void executeAction(Actions.ArchiveWorkspace, workspaceId),
    [executeAction]
  );
  const handleDeleteWorkspace = useCallback(
    (workspaceId: string) =>
      void executeAction(Actions.DeleteWorkspace, workspaceId),
    [executeAction]
  );

  // Link repositories to a project (the captain dispatches into the first).
  const handleManageRepos = useCallback(
    (projectId: string) => {
      const project = projects.find((p) => p.id === projectId);
      if (!project) return;
      void ProjectReposDialog.show({ projectId, projectName: project.name });
    },
    [projects]
  );

  // Delete a project (and its cards, statuses and repo links) after
  // confirmation. Refused while it still has child boards. Leaves the
  // project's board if it was open.
  const handleDeleteProject = useCallback(
    async (projectId: string) => {
      const project = projects.find((p) => p.id === projectId);
      if (!project) return;
      const childBoardCount = projects.filter(
        (p) => p.parent_id === projectId
      ).length;
      const result = await DeleteRemoteProjectDialog.show({
        projectName: project.name,
        childBoardCount,
        onConfirm: async () => {
          await removeProject(projectId).persisted;
        },
      });
      if (
        result === 'deleted' &&
        currentDestination &&
        'projectId' in currentDestination &&
        currentDestination.projectId === projectId
      ) {
        appNavigation.goToWorkspaces();
      }
    },
    [projects, removeProject, currentDestination, appNavigation]
  );

  // ADR-015: open the project-create dialog with `parentId` set so the new
  // project is created as a child board of the supplied project id. The
  // returned project is the child (regardless of depth), so navigation
  // targets the child's kanban directly.
  const handleCreateChildBoard = useCallback(
    async (parentId: string) => {
      try {
        const result: CreateProjectResult = await CreateProjectDialog.show({
          parentId,
        });

        if (result.action === 'created' && result.project) {
          appNavigation.goToProject(result.project.id);
        }
      } catch {
        // Dialog cancelled — no-op.
      }
    },
    [appNavigation]
  );

  // ADR-007: project reorder is disabled tree-wide (see PLAN-sidebar-kanban-cross-dnd);
  // project order is set by the sorted-projects effect below only.

  // ---------------------------------------------------------------------
  // Cross-surface drag-and-drop (ADR-012)
  // ---------------------------------------------------------------------
  //
  // `<DragProvider>` mounts here so its `DragController` can resolve a
  // single drag between the sidebar tree (sidebar contains
  // SidebarProjectTree) and the kanban board (Outlet: KanbanContainer).
  // `resolveDragEnd` classifies each drop; the kanban-internal path
  // delegates to the handler registered through
  // KanbanDragHandlerContext, while cross-surface / tree-internal moves
  // fire `bulkUpdateIssues` directly.
  //
  // `activeProjectId` and `issuesById` are read as values (not closures
  // over stale state) so each render gets a fresh dep array.
  const kanbanHandlerRef = useRef<KanbanDragHandler | null>(null);
  const registerKanbanHandler = useCallback((handler: KanbanDragHandler) => {
    kanbanHandlerRef.current = handler;
    return () => {
      kanbanHandlerRef.current = null;
    };
  }, []);
  const providerValue = useMemo(
    () => ({ registerHandler: registerKanbanHandler }),
    [registerKanbanHandler]
  );

  // Subscribe the active project's issues for the DnD resolver. The
  // shape collection dedupes with the kanban's ProjectProvider, so this
  // doesn't add network cost — it just lifts the project→id index up so
  // resolveDragEnd can verify the source issue and disambiguate
  // bare-UUID kanban columns from card targets.
  const activeProjectParams = useMemo<Record<string, string>>(
    () =>
      activeProjectId
        ? { project_id: activeProjectId as string }
        : ({ project_id: '' } as Record<string, string>),
    [activeProjectId]
  );
  const activeProjectIssues = useShape(
    PROJECT_ISSUES_SHAPE,
    activeProjectParams,
    {
      enabled: Boolean(activeProjectId),
    }
  );
  const activeProjectStatuses = useShape(
    PROJECT_PROJECT_STATUSES_SHAPE,
    activeProjectParams,
    {
      enabled: Boolean(activeProjectId),
    }
  );
  const issuesById = useMemo(() => {
    if (!activeProjectId) return new Map<string, IssueDragLookupRow>();
    return buildIssueDragLookup(activeProjectIssues.data, activeProjectId);
  }, [activeProjectIssues.data, activeProjectId]);
  // The active project's visible status-id set. The resolver threads
  // this through to `resolveDragEnd` so a stale `data-drop-target-id`
  // attr pointing at a deleted status is rejected instead of routing
  // a move into a `status_id` that no longer exists.
  const statusIds = useMemo<ReadonlySet<string>>(() => {
    const set = new Set<string>();
    if (!activeProjectId) return set;
    for (const status of activeProjectStatuses.data) {
      set.add(status.id);
    }
    return set;
  }, [activeProjectStatuses.data, activeProjectId]);

  // Latest-value refs for the cross-surface handler. Reading
  // activeProjectId / issuesById / statusIds through refs (not
  // useCallback deps) keeps the handler identity STABLE across renders.
  const dndContextRef = useRef({
    activeProjectId,
    activeIssues: activeProjectIssues.data,
    activeStatuses: activeProjectStatuses.data,
    issuesById,
    statusIds,
  });
  dndContextRef.current = {
    activeProjectId,
    activeIssues: activeProjectIssues.data,
    activeStatuses: activeProjectStatuses.data,
    issuesById,
    statusIds,
  };

  // Mirror of orderedProjects as a ref so the drag-end callback reads
  // the live post-swap state without re-creating the callback when
  // orderedProjects changes.
  const orderedProjectsRef = useRef(orderedProjects);
  orderedProjectsRef.current = orderedProjects;

  const handleCrossSurfaceDragEnd = useCallback(
    (completion: DragCompletion) => {
      const {
        activeProjectId: projectId,
        activeIssues,
        activeStatuses,
        issuesById: byId,
        statusIds: statusIdsForResolve,
      } = dndContextRef.current;
      const outcome = resolveDragEnd(
        completion,
        projectId,
        byId,
        statusIdsForResolve
      );
      switch (outcome.type) {
        case 'no-op':
          return;
        case 'invalid':
          // Snap-back is automatic when no state change fires; console
          // for now so devs see why a drop was rejected during smoke.
          console.debug('[dnd] drop rejected:', outcome.reason);
          return;
        case 'kanban-internal':
          kanbanHandlerRef.current?.({
            issueId: outcome.issueId,
            fromStatusId: outcome.fromStatusId,
            toStatusId: outcome.toStatusId,
            index: outcome.index ?? undefined,
          });
          return;
        case 'issue-swap': {
          const sourceIssue = byId.get(outcome.sourceIssueId);
          const targetIssue = byId.get(outcome.targetIssueId);
          if (!sourceIssue || !targetIssue) return;
          // Prefer the kanban board's handler: it commits the swap to the
          // local items map optimistically, so the drop doesn't flash back
          // to the old order while the shape refresh round-trips. Fall back
          // to a direct bulkUpdate when no board is mounted (tree-only view).
          //
          // P5-E6: the tree-only fallback is intentionally NOT gated on the
          // sort field. `issue-swap` candidates come from the card-on-card
          // (same-column swap) target path; the controller filters card
          // targets to `data-drop-target-status === source.statusId`, so a
          // and b necessarily share the same column. The kanban handler
          // already applies its own `isManualSort` gate inside
          // `handleKanbanMove` (P4-D2). The fallback below is ONLY
          // reachable when no board is mounted (tree-only view) — i.e. the
          // sort field lives in the board's filter store, which isn't
          // accessible here. Without a board, there's no sort-mode state to
          // gate on. The kanban handler is responsible for the
          // non-manual-sort no-op; this fallback just writes the swap.
          //
          // Log label matches `KanbanContainer.tsx:809`'s `'[dnd] kanban
          // swap failed:'` so a developer grep-ing for swap failures sees
          // both paths under the same label.
          if (kanbanHandlerRef.current) {
            kanbanHandlerRef.current({
              issueId: sourceIssue.id,
              fromStatusId: sourceIssue.status_id,
              toStatusId: targetIssue.status_id,
              swapWithIssueId: targetIssue.id,
            });
            return;
          }
          persistIssueSwap(sourceIssue, targetIssue, outcome.projectId, {
            onError: (err) => console.error('[dnd] kanban swap failed:', err),
          });
          return;
        }
        case 'move-issue':
          {
            const openSubIssues = getOpenSubIssuesForReviewOrDoneMove(
              outcome.issueId,
              outcome.targetStatusId,
              activeIssues,
              activeStatuses
            );
            if (openSubIssues.length > 0) {
              const targetStatus = activeStatuses.find(
                (s) => s.id === outcome.targetStatusId
              );
              void showOpenSubIssuesBlockedDialog(
                openSubIssues,
                t,
                isReviewMoveTargetStatus(targetStatus) ? 'review' : 'done'
              );
              return;
            }
          }
          persistIssues(
            [
              {
                id: outcome.issueId,
                changes: { status_id: outcome.targetStatusId },
              },
            ],
            outcome.projectId,
            {
              onError: (err) =>
                console.error(
                  '[dnd] cross-surface move failed:',
                  err,
                  'issue',
                  outcome.issueId,
                  '→ status',
                  outcome.targetStatusId
                ),
            }
          );
          return;
        case 'project-reorder': {
          const aId = outcome.projectId;
          const bId = outcome.targetProjectId;
          const cur = orderedProjectsRef.current;
          const a = cur.find((p) => p.id === aId);
          const b = cur.find((p) => p.id === bId);
          // F-8: cross-parent reorder is out of scope (DnD's
          // `collectTargets` sibling filter currently screens this, but
          // a future relaxed filter would otherwise flow into a no-op
          // optimistic update + wasted DB write). Bail before the swap.
          if (!a || !b || (a.parent_id ?? null) !== (b.parent_id ?? null)) {
            return;
          }
          const swappedAll = swapProjectSiblings(cur, aId, bId);
          // Belt-and-suspenders: `swapProjectSiblings` always returns a
          // fresh array (see `projectOrder.test.ts`), so this identity
          // check is currently dead. Kept so a future change to its
          // contract (return-on-no-op) keeps the no-op behaviour intact.
          if (swappedAll === cur) return;
          orderedProjectsRef.current = swappedAll;
          setOrderedProjects(swappedAll);
          // ADR-013 / F-7: persist ONLY the swapped sibling group, not the
          // whole project list. Reassigning every project's sort_order
          // would rewrite unrelated sibling groups (other parents'
          // children) with a fresh i*STEP ladder and drift them away
          // from what the user actually moved. Slice to siblings of the
          // swapped pair's shared parent.
          const parentId =
            swappedAll.find((p) => p.id === aId)?.parent_id ?? null;
          const siblingGroup = swappedAll.filter(
            (p) => (p.parent_id ?? null) === parentId
          );
          // Renumber the sibling group's sort_order to a fresh ladder
          // (i*STEP). The default sort_order=0 on every project makes a
          // pairwise swap a no-op under the created_at tiebreak in
          // `sortProjectsByOrder`; rewriting just this group's rows
          // normalises the field and lets the tiebreak yield to the
          // swap. (P4-D3.)
          // ADR-018 — projects are tenant-less, no orgId param.
          persistProjectReorder(siblingGroup, {
            onError: (err) =>
              console.error(
                '[dnd] project reorder failed:',
                err,
                aId,
                '↔',
                bId
              ),
          });
          return;
        }
      }
    },
    []
  );

  // Workspace tree data: derive membership from the remote-shape workspaces
  // exposed by WorkspacesContext, then surface active/archived lists from the
  // local workspace context so the tree stays in sync with live status.
  const membership = useWorkspaceProjectMembership();
  const {
    workspaceId,
    activeWorkspaces,
    archivedWorkspaces,
    isWorkspacesListLoading,
  } = useWorkspaceContext();
  const { projectId: workspaceProjectId } =
    useWorkspaceProjectContext(workspaceId);

  const sidebarProjects = useMemo(
    () =>
      orderedProjects.map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        parentId: p.parent_id ?? null,
        sortOrder: p.sort_order,
        // ADR-016: mirror wire `has_orchestrator_prompt` so the tree's
        // brand-coloured dot tracks the row on every refresh. The body
        // never ships on the list shape — the editor's `resolve` GET
        // fetches the resolved value with provenance.
        hasOrchestratorPrompt: p.has_orchestrator_prompt,
        activeMemoryCount: memoryCountByProjectId.get(p.id)?.active_count ?? 0,
        pendingMemoryProposalsCount:
          memoryCountByProjectId.get(p.id)?.pending_proposals_count ?? 0,
      })),
    [orderedProjects, memoryCountByProjectId]
  );
  const realProjectIds = useMemo(
    () => sidebarProjects.map((project) => project.id),
    [sidebarProjects]
  );

  // Single mapper used by both active and archived OutlinerWorkspace memos.
  // SidebarWorkspace is the union element type for both source arrays.
  const toOutlinerWorkspace = (ws: SidebarWorkspace): OutlinerWorkspace => ({
    id: ws.id,
    name: ws.name,
    createdAt: ws.createdAt,
    filesChanged: ws.filesChanged,
    linesAdded: ws.linesAdded,
    linesRemoved: ws.linesRemoved,
    isRunning: ws.isRunning,
    isPinned: ws.isPinned,
    isArchived: ws.isArchived,
    kind: ws.kind,
    hasPendingApproval: ws.hasPendingApproval,
    hasRunningDevServer: ws.hasRunningDevServer,
    hasUnseenActivity: ws.hasUnseenActivity,
    latestProcessCompletedAt: ws.latestProcessCompletedAt,
    latestProcessStartedAt: ws.latestProcessStartedAt,
    latestProcessStatus: ws.latestProcessStatus,
    prStatus: ws.prStatus,
  });

  // Captain (orchestrator) workspaces are not listed in the tree: a project's
  // captain lives in its board's captain column, and since it is linked to
  // no card the tree would otherwise file it under "Other workspaces".
  const outlinerWorkspaces = useMemo<OutlinerWorkspace[]>(
    () =>
      activeWorkspaces
        .filter((ws) => ws.kind !== 'orchestrator')
        .map(toOutlinerWorkspace),
    [activeWorkspaces]
  );

  // Captains stay out of the tree but reach the attention inbox when blocked.
  const captainOutlinerWorkspaces = useMemo<OutlinerWorkspace[]>(
    () =>
      activeWorkspaces
        .filter((ws) => ws.kind === 'orchestrator')
        .map(toOutlinerWorkspace),
    [activeWorkspaces]
  );

  const outlinerArchivedWorkspaces = useMemo<OutlinerWorkspace[]>(
    () =>
      archivedWorkspaces
        .filter((ws) => ws.kind !== 'orchestrator')
        .map(toOutlinerWorkspace),
    [archivedWorkspaces]
  );

  // Card → the workspace working on it, so the tree can show the agent's
  // live state on the card (and not list that workspace twice).
  const { workspaces: workspaceLinks } = useWorkspacesContext();
  const workspaceByIssueId = useMemo(() => {
    const byId = new Map<string, OutlinerWorkspace>();
    for (const ws of outlinerWorkspaces) byId.set(ws.id, ws);
    const archivedById = new Map<string, OutlinerWorkspace>();
    for (const ws of outlinerArchivedWorkspaces) archivedById.set(ws.id, ws);
    const map = new Map<string, OutlinerWorkspace>();
    for (const link of workspaceLinks) {
      if (!link.issue_id || !link.local_workspace_id) continue;
      const active = byId.get(link.local_workspace_id);
      const archived = archivedById.get(link.local_workspace_id);
      // An active workspace wins over an archived one for the same card.
      if (active) map.set(link.issue_id, active);
      else if (archived && !map.has(link.issue_id))
        map.set(link.issue_id, archived);
    }
    return map;
  }, [workspaceLinks, outlinerWorkspaces, outlinerArchivedWorkspaces]);

  // Each project's captain, for its row in the tree.
  const captainStatuses = useQueries({
    queries: orderedProjects.map((project) => ({
      queryKey: orchestratorStatusKey(project.id),
      queryFn: () => workspacesApi.orchestratorStatus(project.id),
      refetchInterval: 10_000,
    })),
  });
  const { captainByProject, captainWorkspaceByProject } = useMemo(() => {
    const captains = new Map(
      captainOutlinerWorkspaces.map((ws) => [ws.id, ws] as const)
    );
    const map = new Map<string, CaptainState>();
    const wsMap = new Map<string, string>();
    orderedProjects.forEach((project, index) => {
      const status = captainStatuses[index]?.data;
      if (!status?.workspace_id) return;
      wsMap.set(project.id, status.workspace_id);
      const ws = captains.get(status.workspace_id);
      map.set(
        project.id,
        ws?.hasPendingApproval
          ? 'waiting'
          : ws?.latestProcessStatus === 'failed'
            ? 'error'
            : !status.active
              ? 'stopped'
              : ws?.isRunning
                ? 'running'
                : 'watching'
      );
    });
    return { captainByProject: map, captainWorkspaceByProject: wsMap };
  }, [orderedProjects, captainStatuses, captainOutlinerWorkspaces]);

  // "(3) …" in the browser tab while things wait on you.
  const attentionCount = useMemo(
    () =>
      [...outlinerWorkspaces, ...captainOutlinerWorkspaces].filter(
        isWorkspaceNeedsAttention
      ).length,
    [outlinerWorkspaces, captainOutlinerWorkspaces]
  );
  useEffect(() => {
    setTitleBadge(attentionCount);
  }, [attentionCount]);

  const handleMarkSeen = useCallback((ids: string[]) => {
    for (const id of ids) {
      void workspacesApi.markSeen(id).catch((error: unknown) => {
        console.error('Failed to mark workspace seen', error);
      });
    }
  }, []);

  // Orchestrator ⚡ icon: open the Spawn / Close orchestrator dialog (the
  // same as the navbar robot), so the captain is started, reopened or reset
  // from where it is listed. The orchestrator's workspaces stay reachable by
  // expanding the row.
  const handleOrchestratorQuickAction = useCallback(() => {
    void SpawnOrchestratorDialog.show({});
  }, []);

  // Theme-aware sidebar project colour (phosphor-duotone transform + the
  // orchestrator accent). Provided to sidebar project dots via context; the
  // accent is mirrored onto :root as --vk-theme-main by the hook itself.
  const themedProjectColor = useThemedProjectColor();

  const isDesktopApp = detectDesktopApp();
  const isFullscreen = useDesktopFullscreen();
  const isMacWindowed =
    isDesktopApp && !isMobile && isDesktopMac() && !isFullscreen;
  const sidebarShortcut = `${getModifierKey()}B`;
  const { canGoBack, canGoForward, onGoBack, onGoForward } =
    useDesktopHistoryNavigation();
  const isSplitWorkspaceRoute =
    !isMobile &&
    (currentDestination?.kind === 'workspace' ||
      currentDestination?.kind === 'workspaces-create');
  const isSplitDesktopWorkspaceRoute = isDesktopApp && isSplitWorkspaceRoute;
  const surfaceTransitionKey = currentDestination?.kind?.startsWith('project')
    ? `project-${activeProjectId ?? 'none'}`
    : (currentDestination?.kind ?? 'root');

  const [isDesktopSidebarOpen, setIsDesktopSidebarOpen] = useState<boolean>(
    () => {
      try {
        return (
          localStorage.getItem('hivekanban-desktop-sidebar-open') !== 'false'
        );
      } catch {
        return true;
      }
    }
  );

  const toggleDesktopSidebar = useCallback(() => {
    setIsDesktopSidebarOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('hivekanban-desktop-sidebar-open', String(next));
      } catch {
        // localStorage may be unavailable
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!isDesktopApp || isMobile) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        !(e.metaKey || e.ctrlKey) ||
        e.shiftKey ||
        e.altKey ||
        e.key.toLowerCase() !== 'b'
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      toggleDesktopSidebar();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isDesktopApp, isMobile, toggleDesktopSidebar]);

  const desktopSidebar = (
    <ProjectColorTransformContext.Provider value={themedProjectColor.transform}>
      <Sidebar
        projects={sidebarProjects}
        activeProjectId={activeProjectId}
        workspaceProjectId={workspaceProjectId}
        activeProjectPromptId={activeProjectPromptId}
        activeProjectMemoriesId={activeProjectMemoriesId}
        activeWorkspaceId={workspaceId ?? null}
        activeIssueId={activeIssueId}
        tasksByProject={tasksByProject}
        loadingTasksProjectIds={loadingTasksProjectIds}
        onSelectIssue={handleSelectIssue}
        workspaces={outlinerWorkspaces}
        workspaceByIssueId={workspaceByIssueId}
        captainByProject={captainByProject}
        captainWorkspaceByProject={captainWorkspaceByProject}
        attentionOnlyWorkspaces={captainOutlinerWorkspaces}
        onMarkSeen={handleMarkSeen}
        archivedWorkspaces={outlinerArchivedWorkspaces}
        membership={membership}
        isLoadingProjects={isLoading}
        isLoadingWorkspaces={isWorkspacesListLoading}
        onSelectWorkspace={(id) => appNavigation.goToWorkspace(id)}
        onOpenProjectPage={handleProjectClick}
        onOpenWorkspacesPage={handleOpenWorkspacesPage}
        onOpenLastWorkspace={
          showAdvanced ? handleOrchestratorQuickAction : undefined
        }
        onSelectOrchestratorPrompt={handleSelectOrchestratorPrompt}
        onPlaybooks={(id) => ops('playbooks', id)}
        onSelectProjectMemories={handleSelectProjectMemories}
        onCreateChildBoard={showAdvanced ? handleCreateChildBoard : undefined}
        onDeleteProject={handleDeleteProject}
        onManageRepos={handleManageRepos}
        onArchiveWorkspace={handleArchiveWorkspace}
        onDeleteWorkspace={handleDeleteWorkspace}
        isMultiSelectActive={isMultiSelectActive}
        headerActions={<CreateProjectButton onClick={handleCreateProject} />}
        railHeader={isDesktopApp ? undefined : <SidebarRailHeader />}
        railNav={<SidebarRailNav activeProjectId={activeProjectId} />}
        railFooter={<SidebarRailFooter />}
        bottomActions={<SidebarBottomActions />}
        className={
          isDesktopApp && !isMobile
            ? 'border-r-0 h-auto flex-1 min-h-0'
            : undefined
        }
      />
    </ProjectColorTransformContext.Provider>
  );

  const effectiveSidebarOpen = isMobile ? isDrawerOpen : isDesktopSidebarOpen;
  const handleEffectiveToggleSidebar = useCallback(() => {
    if (isMobile) {
      setIsDrawerOpen((prev) => !prev);
    } else {
      toggleDesktopSidebar();
    }
  }, [isMobile, toggleDesktopSidebar]);

  const desktopCenterHeader = useMemo(
    () =>
      isDesktopApp ? (
        <DesktopTitlebarContainer
          isSidebarOpen={effectiveSidebarOpen}
          onToggleSidebar={handleEffectiveToggleSidebar}
          hideNavigationCluster={!isMobile && isDesktopSidebarOpen}
        />
      ) : null,
    [
      isDesktopApp,
      effectiveSidebarOpen,
      handleEffectiveToggleSidebar,
      isMobile,
      isDesktopSidebarOpen,
    ]
  );

  const webCenterHeader = useMemo(
    () =>
      !isDesktopApp && !isMobile ? (
        <NavbarContainer onOpenDrawer={() => setIsDrawerOpen(true)} />
      ) : null,
    [isDesktopApp, isMobile]
  );

  const desktopShellValue = useMemo(
    () => ({
      isDesktopApp,
      isMacWindowed,
      isSidebarOpen: isDesktopSidebarOpen,
      sidebarShortcut,
      onToggleSidebar: toggleDesktopSidebar,
      ownsCenterHeader: isSplitWorkspaceRoute,
      centerHeader: isDesktopApp ? desktopCenterHeader : webCenterHeader,
    }),
    [
      isDesktopApp,
      isMacWindowed,
      isDesktopSidebarOpen,
      sidebarShortcut,
      toggleDesktopSidebar,
      isSplitWorkspaceRoute,
      desktopCenterHeader,
      webCenterHeader,
    ]
  );

  const selectedProject = useMemo(
    () =>
      workspaceId && workspaceProjectId
        ? { workspaceId, projectId: workspaceProjectId }
        : null,
    [workspaceId, workspaceProjectId]
  );
  const routeContent = (
    <SelectedWorkspaceProject.Provider value={selectedProject}>
      <Outlet />
    </SelectedWorkspaceProject.Provider>
  );
  return (
    <SyncErrorProvider>
      <DragProvider onDrop={handleCrossSurfaceDragEnd}>
        <KanbanDragHandlerProvider value={providerValue}>
          <SidebarProjectTasksRegistry
            projectIds={realProjectIds}
            onTasksByProject={handleTasksByProject}
            onLoadingTasksProjectIds={handleLoadingTasks}
          />
          <ProjectProvider>
            <DesktopShellContext.Provider value={desktopShellValue}>
              <div
                className={cn(
                  'bg-primary',
                  isDesktopApp
                    ? isMobile
                      ? 'flex h-screen flex-col overflow-hidden'
                      : 'flex h-screen w-screen flex-row overflow-hidden'
                    : isMobile
                      ? 'flex fixed inset-0 pb-[env(safe-area-inset-bottom)]'
                      : 'grid grid-cols-[304px_1fr] grid-rows-[minmax(0,1fr)] h-screen'
                )}
              >
                {isDesktopApp && (
                  <QaMonitor
                    key={
                      currentDestination?.kind === 'workspace'
                        ? currentDestination.workspaceId
                        : 'background'
                    }
                    workspaceId={
                      currentDestination?.kind === 'workspace'
                        ? currentDestination.workspaceId
                        : null
                    }
                  />
                )}
                {orbit ? (
                  routeContent
                ) : isDesktopApp ? (
                  !isMobile ? (
                    <>
                      <div
                        aria-hidden={!isDesktopSidebarOpen}
                        className={cn(
                          'flex h-full shrink-0 flex-col overflow-hidden bg-secondary transition-[width,opacity,border-color] duration-200 ease-out motion-reduce:transition-none',
                          isDesktopSidebarOpen
                            ? 'w-[304px] border-r border-border opacity-100'
                            : 'w-0 border-r-0 border-transparent opacity-0 pointer-events-none select-none'
                        )}
                      >
                        <div
                          className={cn(
                            'flex h-full w-[304px] shrink-0 flex-col overflow-hidden transition-transform duration-200 ease-out motion-reduce:transition-none',
                            isDesktopSidebarOpen
                              ? 'translate-x-0'
                              : '-translate-x-3'
                          )}
                        >
                          <DesktopSidebarHeader
                            isMacWindowed={isMacWindowed}
                            isSidebarOpen={isDesktopSidebarOpen}
                            onToggleSidebar={toggleDesktopSidebar}
                            sidebarShortcut={sidebarShortcut}
                            canGoBack={canGoBack}
                            canGoForward={canGoForward}
                            onGoBack={onGoBack}
                            onGoForward={onGoForward}
                          />
                          {desktopSidebar}
                        </div>
                      </div>
                      <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                        {isSplitDesktopWorkspaceRoute ? (
                          routeContent
                        ) : (
                          <>
                            {desktopCenterHeader}
                            <div
                              key={surfaceTransitionKey}
                              className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden animate-in fade-in-0 duration-150 ease-out motion-reduce:animate-none"
                            >
                              {routeContent}
                            </div>
                          </>
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      {desktopCenterHeader}
                      <div className="relative flex-1 min-h-0 overflow-hidden pb-[env(safe-area-inset-bottom)]">
                        {routeContent}
                      </div>
                    </>
                  )
                ) : (
                  <>
                    {!isMobile && (
                      <>
                        {desktopSidebar}
                        {/* Content column: Navbar on top (except split workspace route where Navbar sits above Chat so Right Workbench runs 100vh), Outlet below. */}
                        <div className="flex flex-col h-full min-h-0 min-w-0 overflow-hidden">
                          {!isSplitWorkspaceRoute && (
                            <NavbarContainer
                              onOpenDrawer={() => setIsDrawerOpen(true)}
                            />
                          )}
                          <div className="relative flex-1 min-h-0 overflow-hidden">
                            {routeContent}
                          </div>
                        </div>
                      </>
                    )}

                    {isMobile && (
                      <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
                        <NavbarContainer
                          mobileMode={isMobile}
                          drawerTriggerRef={drawerTriggerRef}
                          onOpenDrawer={() => setIsDrawerOpen(true)}
                        />
                        <div className="flex-1 min-h-0 overflow-hidden">
                          {routeContent}
                        </div>
                      </div>
                    )}
                  </>
                )}

                {/* Mobile project navigation drawer (rebuilt on the same Sidebar
            primitives). */}
                {/* Mounted on mobile only: its Sidebar holds a second tree, and
                  two trees can't each own a drag-and-drop backend. */}
                {!orbit && isMobile && (
                  <MobileDrawer
                    returnFocusRef={drawerTriggerRef}
                    open={isDrawerOpen}
                    onClose={() => setIsDrawerOpen(false)}
                  >
                    <div className="flex flex-col h-full">
                      {/* Header: drawer close button. ADR-018 — no org name display. */}
                      <div className="flex items-center justify-end p-4 border-b border-border">
                        <button
                          type="button"
                          onClick={() => setIsDrawerOpen(false)}
                          className="p-1 rounded-sm text-low hover:text-normal cursor-pointer"
                          aria-label={t('common:ui.close')}
                        >
                          <XIcon className="h-4 w-4" weight="bold" />
                        </button>
                      </div>

                      <div className="flex-1 min-h-0 overflow-y-auto">
                        <ProjectColorTransformContext.Provider
                          value={themedProjectColor.transform}
                        >
                          <Sidebar
                            projects={sidebarProjects}
                            activeProjectId={activeProjectId}
                            workspaceProjectId={workspaceProjectId}
                            activeProjectPromptId={activeProjectPromptId}
                            activeProjectMemoriesId={activeProjectMemoriesId}
                            activeWorkspaceId={workspaceId ?? null}
                            activeIssueId={activeIssueId}
                            tasksByProject={tasksByProject}
                            loadingTasksProjectIds={loadingTasksProjectIds}
                            onSelectIssue={handleSelectIssue}
                            workspaces={outlinerWorkspaces}
                            workspaceByIssueId={workspaceByIssueId}
                            captainByProject={captainByProject}
                            captainWorkspaceByProject={
                              captainWorkspaceByProject
                            }
                            attentionOnlyWorkspaces={captainOutlinerWorkspaces}
                            onMarkSeen={handleMarkSeen}
                            archivedWorkspaces={outlinerArchivedWorkspaces}
                            membership={membership}
                            isLoadingProjects={isLoading}
                            isLoadingWorkspaces={isWorkspacesListLoading}
                            onSelectWorkspace={(id) =>
                              appNavigation.goToWorkspace(id)
                            }
                            onOpenProjectPage={(id) => {
                              handleProjectClick(id);
                              setIsDrawerOpen(false);
                            }}
                            onOpenWorkspacesPage={(projectId) => {
                              handleOpenWorkspacesPage(projectId);
                              setIsDrawerOpen(false);
                            }}
                            onOpenLastWorkspace={
                              showAdvanced
                                ? () => {
                                    handleOrchestratorQuickAction();
                                    setIsDrawerOpen(false);
                                  }
                                : undefined
                            }
                            onSelectOrchestratorPrompt={(id) => {
                              handleSelectOrchestratorPrompt(id);
                              setIsDrawerOpen(false);
                            }}
                            onPlaybooks={(id) => ops('playbooks', id)}
                            onSelectProjectMemories={(id) => {
                              handleSelectProjectMemories(id);
                              setIsDrawerOpen(false);
                            }}
                            onCreateChildBoard={
                              showAdvanced ? handleCreateChildBoard : undefined
                            }
                            onDeleteProject={handleDeleteProject}
                            onManageRepos={handleManageRepos}
                            onArchiveWorkspace={handleArchiveWorkspace}
                            onDeleteWorkspace={handleDeleteWorkspace}
                            isMultiSelectActive={isMultiSelectActive}
                            headerActions={
                              <CreateProjectButton
                                onClick={handleCreateProject}
                              />
                            }
                            railHeader={
                              isDesktopApp ? undefined : <SidebarRailHeader />
                            }
                            railNav={
                              <SidebarRailNav
                                activeProjectId={activeProjectId}
                              />
                            }
                            railFooter={<SidebarRailFooter />}
                            bottomActions={<SidebarBottomActions />}
                          />
                        </ProjectColorTransformContext.Provider>
                      </div>
                    </div>
                  </MobileDrawer>
                )}
              </div>
            </DesktopShellContext.Provider>
          </ProjectProvider>
        </KanbanDragHandlerProvider>
      </DragProvider>
    </SyncErrorProvider>
  );
}
