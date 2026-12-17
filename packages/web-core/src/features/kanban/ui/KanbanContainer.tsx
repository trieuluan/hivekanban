import {
  usePlanRuns,
  type PlanRunContinuation,
} from '@/shared/hooks/usePlanRuns';
import {
  CaptainContinuationStrip,
  getContinuationTier,
  resolveVisibleContinuation,
} from './CaptainContinuationStrip';
import { SpawnOrchestratorDialog } from '@/shared/dialogs/orchestrator/SpawnOrchestratorDialog';
import { useOwnerRequests } from '../model/hooks/useOwnerRequests';
import { TaskOriginLinks } from '@/shared/components/TaskOriginLinks';
import {
  indexTaskLinks,
  isRedundantRelated,
  type TaskLink,
} from '@/shared/lib/taskOrigin';
import { stripRedundantIssuePrefix } from '@/shared/lib/stripRedundantIssuePrefix';
import {
  useMemo,
  useCallback,
  useState,
  useEffect,
  useRef,
  type MouseEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useProjectContext } from '@/shared/hooks/useProjectContext';
import { useProjects } from '@/shared/hooks/useProjects';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { useWorkspacesContext } from '@/shared/hooks/useWorkspacesContext';
import { useActions } from '@/shared/hooks/useActions';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { useIsMobile } from '@/shared/hooks/useIsMobile';
import { cn } from '@/shared/lib/utils';
import { useCurrentKanbanRouteState } from '@/shared/hooks/useCurrentKanbanRouteState';
import {
  useUiPreferencesStore,
  resolveKanbanProjectState,
  KANBAN_PROJECT_VIEW_IDS,
  RIGHT_MAIN_PANEL_MODES,
  type KanbanFilterState,
  type KanbanSortField,
} from '@/shared/stores/useUiPreferencesStore';
import { openInWorkbench } from '@/shared/stores/useWorkbenchInspectorStore';
import {
  doesSubIssueNeedAttention,
  useKanbanFilters,
  PRIORITY_ORDER,
} from '../model/hooks/useKanbanFilters';
import {
  computeKanbanSpotlight,
  type SpotlightTone,
} from '../model/kanbanSpotlight';
import { KanbanSpotlightOverlay } from './KanbanSpotlightOverlay';
import { type BulkUpdateIssueItem } from '@/shared/lib/remoteApi';
import { persistIssues, persistIssueSwap } from '@/shared/lib/persistIssues';
import {
  ArrowLeftIcon,
  ArrowSquareOutIcon,
  BrainIcon,
  ChartBarIcon,
  CheckIcon,
  ClipboardTextIcon,
  FlashlightIcon,
  HandIcon,
  LockSimpleIcon,
  PlusIcon,
  DotsThreeIcon,
  PaperclipIcon,
} from '@phosphor-icons/react';
import {
  ArchivedWorkspacesChip,
  type ArchivedWorkspaceItem,
} from './ArchivedWorkspacesChip';
import {
  isDoneStatus,
  useCollapsedStatuses,
  isCancelledStatusName,
} from '../model/useCollapsedStatuses';
import { findFinishedCleanableWorkspaceIds } from '../model/finishedWorkspaces';
import {
  getOpenSubIssues,
  getOpenSubIssuesForReviewOrDoneMove,
  isReviewMoveTargetStatus,
  showOpenSubIssuesBlockedDialog,
} from '../model/subIssueDoneGuard';
import { FlipBoard } from './FlipBoard';
import { sameGroups } from '../model/cardLayout';
import { Actions } from '@/shared/actions';
import {
  buildKanbanIssueComposerKey,
  closeKanbanIssueComposer,
  type ProjectIssueCreateOptions,
  useKanbanIssueComposer,
} from '@/shared/stores/useKanbanIssueComposerStore';
// ADR-019: User entity excised — no UserWithProfile import needed.
import {
  KanbanProvider,
  KanbanBoard,
  KanbanCard,
  KanbanCards,
  KanbanHeader,
  type DropResult,
} from '@vibe/ui/components/KanbanBoard';
import { DragDropContext } from '@hello-pangea/dnd';
import { KanbanCardContent } from '@vibe/ui/components/KanbanCardContent';
import { PriorityIcon } from '@vibe/ui/components/PriorityIcon';
import { KanbanWorkspaceDispatch } from '@vibe/ui/components/KanbanWorkspaceDispatch';
import { handleApiResponse } from '@/shared/lib/api';
import { getPlanWorkflowMeta } from '@/shared/lib/planWorkflow';
import { ConfirmDialog } from '@vibe/ui/components/ConfirmDialog';
import { workspaceSummaryKeys } from '@/shared/hooks/workspaceSummaryKeys';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useArtifacts } from '@/shared/hooks/useArtifacts';
import { useProjectTokenUsage } from '@/shared/hooks/useProjectTokenUsage';
import { ProjectTokenUsageDialog } from '@/shared/dialogs/ProjectTokenUsageDialog';
import {
  formatCompactTokens,
  formatRelativeRelease,
  getBudgetAlertTier,
} from '@vibe/ui/lib/tokenBudgetFormat';
import { memoriesApi, workspacesApi } from '@/shared/lib/api';
import { isDirectFolderBranch } from '@/shared/lib/directFolder';
import { useProjectWorkspaceLineage } from '@/shared/hooks/useWorkspaceLineage';
import { parsePipelineStages } from '@/shared/lib/pipeline/cardPipeline';
import {
  IssueWorkspaceCard,
  type WorkspaceWithStats,
  type WorkspacePr,
} from '@vibe/ui/components/IssueWorkspaceCard';
import { InReviewApprovalPopup } from './InReviewApprovalPopup';
import {
  resolveRelationshipsForIssue,
  type RelationshipDisplayType,
} from '@/shared/lib/resolveRelationships';
import { KanbanFilterBar } from '@vibe/ui/components/KanbanFilterBar';
import { ViewModeToggle, ViewNavTabs } from '@vibe/ui/components/ViewNavTabs';
import { IssueListView } from '@vibe/ui/components/IssueListView';
import type { IssueListChildItem } from '@vibe/ui/components/IssueListSection';
import type { RelationPreviewData } from '@vibe/ui/components/RelationPreviewTooltip';
import { useDragActive } from '@vibe/ui/components/outliner/dragState';
import { CommandBarDialog } from '@/shared/dialogs/command-bar/CommandBarDialog';
import { KanbanFiltersDialog } from '@/shared/dialogs/kanban/KanbanFiltersDialog';
import {
  KanbanDiffDialog,
  type KanbanDiffTarget,
} from '@/shared/dialogs/kanban/KanbanDiffDialog';
import { PlanReview } from '@/shared/components/PlanReview';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@vibe/ui/components/Dropdown';
import { SearchableTagDropdownContainer } from '@/shared/components/SearchableTagDropdownContainer';
import type { Issue, IssuePriority } from 'shared/remote-types';
import { PROJECT_WORKSPACES_SHAPE } from 'shared/remote-types';
import { refreshShapeSource } from '@/shared/lib/electric/collections';
import { useIssueMultiSelect } from '@/shared/hooks/useIssueMultiSelect';
import { useIssueSelectionStore } from '@/shared/stores/useIssueSelectionStore';
import { BulkActionBarContainer } from './BulkActionBarContainer';
import { computeKanbanMove } from '../model/computeKanbanMove';
import { buildKanbanMoveUpdates } from '../model/buildKanbanMoveUpdates';
import { createSyncGuard } from '../model/syncGuard';
import { buildProjectBreadcrumb } from '../model/buildProjectBreadcrumb';
import type { BreadcrumbEntry } from '../model/buildProjectBreadcrumb';
import {
  useKanbanDragHandler,
  type KanbanDragHandler,
  type KanbanMove,
} from '@/shared/components/ui-new/containers/KanbanDragHandlerContext';

const areStringSetsEqual = (left: string[], right: string[]): boolean => {
  if (left.length !== right.length) {
    return false;
  }

  const rightSet = new Set(right);
  return left.every((value) => rightSet.has(value));
};

const areKanbanFiltersEqual = (
  left: KanbanFilterState,
  right: KanbanFilterState
): boolean => {
  if (left.searchQuery.trim() !== right.searchQuery.trim()) {
    return false;
  }

  if (!areStringSetsEqual(left.priorities, right.priorities)) {
    return false;
  }

  if (!areStringSetsEqual(left.tagIds, right.tagIds)) {
    return false;
  }

  return (
    left.sortField === right.sortField &&
    left.sortDirection === right.sortDirection
  );
};

function LoadingState() {
  const { t } = useTranslation('common');
  return (
    <div className="flex items-center justify-center h-full">
      <p className="text-low">{t('states.loading')}</p>
    </div>
  );
}

/**
 * Renders the project breadcrumb inside the kanban header. Extracted from
 * the prior inline IIFE in `KanbanContainer` so the JSX stays linear and
 * the render logic is unit-addressable. Last segment is plain text;
 * earlier segments are buttons that call `onNavigateProject(id)`; segments
 * are separated by `/`. When `entries` is empty, `fallback` is shown
 * instead (the single-project / data-not-yet-loaded case).
 */
function ProjectBreadcrumb({
  entries,
  fallback,
  onNavigateProject,
}: {
  entries: readonly BreadcrumbEntry[];
  fallback: string;
  onNavigateProject: (id: string) => void;
}) {
  if (entries.length === 0) {
    return <>{fallback}</>;
  }
  return (
    <>
      {entries.map((entry, index) => {
        const isLast = index === entries.length - 1;
        return (
          <span key={entry.id} className="inline-flex items-center">
            {index > 0 && <span className="px-half text-low">/</span>}
            {isLast ? (
              <span className="truncate">{entry.name}</span>
            ) : (
              <button
                type="button"
                className="text-low hover:text-normal truncate cursor-pointer"
                onClick={() => onNavigateProject(entry.id)}
              >
                {entry.name}
              </button>
            )}
          </span>
        );
      })}
    </>
  );
}

function getSpotlightRingClass(tone: SpotlightTone): string {
  switch (tone) {
    case 'focus':
      return 'ring-2 ring-brand ring-offset-1 ring-offset-primary';
    case 'blocking':
      return 'ring-1 ring-rose-500/70';
    case 'verification':
      return 'ring-1 ring-sky-400/70';
    case 'follow_up':
      return 'ring-1 ring-violet-400/70';
    case 'hierarchy':
      return 'ring-1 ring-emerald-400/70';
  }
}

function getRelationshipPolicyNote(
  displayType: RelationshipDisplayType,
  isResolved: boolean
): string {
  switch (displayType) {
    case 'blocked_by':
      return isResolved
        ? 'Thẻ chặn đã hoàn tất — thẻ này đã được mở khóa.'
        : 'Phải hoàn tất thẻ chặn trước khi triển khai thẻ này.';
    case 'blocks':
      return isResolved
        ? 'Thẻ này đã hoàn tất và mở khóa thẻ đích.'
        : 'Hoàn tất thẻ này để mở khóa thẻ đích.';
    case 'related':
      return 'Thẻ có liên quan về ngữ cảnh hoặc phạm vi kỹ thuật.';
    case 'duplicate_of':
    case 'duplicated_by':
      return 'Hai thẻ đang trùng lặp nội dung hoặc phạm vi xử lý.';
  }
}

/**
 * KanbanContainer displays the kanban board using data from ProjectContext
 * (per-project issues/statuses/tags) plus the flat ProjectProvider
 * (project list). Must be rendered within both ProjectProvider layers
 * — the per-project one (issues) AND the flat one (project list).
 */
export function KanbanContainer({
  onOpenCaptain,
}: {
  onOpenCaptain?: (continuation?: PlanRunContinuation) => void;
} = {}) {
  const { data: artifacts } = useArtifacts();
  const isMobile = useIsMobile();
  const { t, i18n } = useTranslation('common');
  const locale = i18n?.language || 'vi';
  const isVi = locale.startsWith('vi');
  const appNavigation = useAppNavigation();
  const routeState = useCurrentKanbanRouteState();

  // Get data from contexts (set up by WorkspacesLayout)
  const {
    projectId,
    issues,
    statuses,
    tags,
    issueTags,
    issueRelationships,
    getTagObjectsForIssue,
    getTagsForIssue,
    getPullRequestsForIssue,
    getWorkspacesForIssue,
    workspaces: projectWorkspaces,
    getRelationshipsForIssue,
    updateIssue,
    issuesById,
    insertIssueTag,
    removeIssueTag,
    insertTag,
    pullRequests,
    isLoading: projectLoading,
  } = useProjectContext();

  const handleContinuationAction = useCallback(
    (continuation: PlanRunContinuation) => {
      if (onOpenCaptain) {
        onOpenCaptain(continuation);
        return;
      }
      if (projectId) {
        void SpawnOrchestratorDialog.show({ projectId });
      }
    },
    [onOpenCaptain, projectId]
  );

  // Flat projects layer.
  const { data: projects } = useProjects();
  const { activeWorkspaces, archivedWorkspaces } = useWorkspaceContext();
  const { workspaces: remoteWorkspaces } = useWorkspacesContext();

  // Get project name by finding the project matching current projectId
  const projectName = projects.find((p) => p.id === projectId)?.name ?? '';
  const { data: memoryCounts } = useQuery({
    queryKey: ['memories', 'counts'],
    queryFn: memoriesApi.getCounts,
    staleTime: 30_000,
  });
  const projectMemoryCount = useMemo(
    () =>
      memoryCounts?.projects.find((entry) => entry.project_id === projectId),
    [memoryCounts, projectId]
  );
  const { isCollapsed: isColumnCollapsed } = useCollapsedStatuses(projectId);

  const selectedKanbanIssueId = routeState.issueId;
  // Sub-issue board mode (2026-08-07): when on the sub-board route, the
  // board is filtered to show only the children of the parent issue. The
  // regular KanbanContainer UI (columns, drag-and-drop, etc.) is reused —
  // only the candidate issue set is narrowed.
  const taskLinks = useMemo(() => indexTaskLinks(issues), [issues]);
  const parentIssueId = routeState.parentIssueId;
  const boardIssues = useMemo(
    () =>
      parentIssueId
        ? issues.filter((i) => i.parent_issue_id === parentIssueId)
        : issues,
    [issues, parentIssueId]
  );
  const issueComposerKey = useMemo(
    () => buildKanbanIssueComposerKey(routeState.hostId, projectId),
    [routeState.hostId, projectId]
  );
  const issueComposer = useKanbanIssueComposer(issueComposerKey);
  const isIssueComposerOpen = issueComposer !== null;
  const openIssue = useCallback(
    (issueId: string) => {
      if (isIssueComposerOpen) {
        closeKanbanIssueComposer(issueComposerKey);
      }

      // On the sub-board, selecting a card stays on the sub-board (keeps the
      // parent filter) and just swaps the open child via the `?issue=` search
      // param. Otherwise navigate to the main issue route.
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
    [
      isIssueComposerOpen,
      issueComposerKey,
      appNavigation,
      projectId,
      parentIssueId,
    ]
  );
  const openIssueWorkspace = useCallback(
    (issueId: string, workspaceAttemptId: string) => {
      appNavigation.goToProjectIssueWorkspace(
        projectId,
        issueId,
        workspaceAttemptId
      );
    },
    [appNavigation, projectId]
  );
  // Get setter and executor from ActionsContext
  const {
    setDefaultCreateStatusId,
    executeAction,
    openPrioritySelection,
    createIssue,
  } = useActions();
  const startCreate = useCallback(
    (options?: ProjectIssueCreateOptions) => {
      void createIssue(options);
    },
    [createIssue]
  );
  const openProjectsGuide = useCallback(() => {
    executeAction(Actions.ProjectsGuide);
  }, [executeAction]);

  const projectViewSelection = useUiPreferencesStore(
    (s) => s.kanbanProjectViewSelections[projectId]
  );
  const projectViewPreferencesById = useUiPreferencesStore(
    (s) => s.kanbanProjectViewPreferences[projectId]
  );
  const setKanbanProjectView = useUiPreferencesStore(
    (s) => s.setKanbanProjectView
  );
  const setKanbanProjectViewFilters = useUiPreferencesStore(
    (s) => s.setKanbanProjectViewFilters
  );
  const setKanbanProjectViewShowSubIssues = useUiPreferencesStore(
    (s) => s.setKanbanProjectViewShowSubIssues
  );
  const setKanbanProjectViewShowWorkspaces = useUiPreferencesStore(
    (s) => s.setKanbanProjectViewShowWorkspaces
  );
  const setKanbanProjectViewHideBlocked = useUiPreferencesStore(
    (s) => s.setKanbanProjectViewHideBlocked
  );
  const clearKanbanProjectViewPreferences = useUiPreferencesStore(
    (s) => s.clearKanbanProjectViewPreferences
  );
  const resolvedProjectState = useMemo(
    () => resolveKanbanProjectState(projectViewSelection),
    [projectViewSelection]
  );
  const {
    activeViewId,
    filters: defaultKanbanFilters,
    showSubIssues: defaultShowSubIssues,
    showWorkspaces: defaultShowWorkspaces,
    hideBlocked: defaultHideBlocked,
  } = resolvedProjectState;
  const projectViewPreferences = projectViewPreferencesById?.[activeViewId];
  const kanbanFilters = projectViewPreferences?.filters ?? defaultKanbanFilters;
  const showSubIssues =
    projectViewPreferences?.showSubIssues ?? defaultShowSubIssues;
  const showWorkspaces =
    projectViewPreferences?.showWorkspaces ?? defaultShowWorkspaces;
  const hideBlocked = projectViewPreferences?.hideBlocked ?? defaultHideBlocked;
  const [onlyWithWorkspace, setOnlyWithWorkspace] = useState(false);

  const hasActiveFilters = useMemo(
    () =>
      !areKanbanFiltersEqual(kanbanFilters, defaultKanbanFilters) ||
      showSubIssues !== defaultShowSubIssues ||
      showWorkspaces !== defaultShowWorkspaces ||
      hideBlocked !== defaultHideBlocked ||
      onlyWithWorkspace,
    [
      kanbanFilters,
      defaultKanbanFilters,
      showSubIssues,
      defaultShowSubIssues,
      showWorkspaces,
      defaultShowWorkspaces,
      hideBlocked,
      defaultHideBlocked,
      onlyWithWorkspace,
    ]
  );
  const shouldAnimateCreateButton = issues.length === 0;

  // Compute resolved status IDs for the blocked filter.
  // A blocking issue is considered resolved when it's in a terminal column —
  // the backend marks those explicitly via `is_terminal` (reordering columns
  // can no longer change which one is "done").
  const doneStatusIds = useMemo(() => {
    const ids = new Set<string>();
    for (const s of statuses) {
      if (s.is_terminal) ids.add(s.id);
    }
    return ids;
  }, [statuses]);

  // Sub-issue board (parentIssueId set): every candidate already has a
  // `parent_issue_id`. The `showSubIssues` filter DROPS exactly those, so if
  // the user has it off (the default) the board would be empty. Force it on
  // here so the children always pass through the filter pipeline.
  const effectiveShowSubIssues = showSubIssues || !!parentIssueId;

  // In Review is identified dynamically; it is used for card highlighting and
  // workspace quick actions. Review/Merge buttons have been removed.
  const reviewStatusId = useMemo(
    () =>
      statuses.find((s) => s.name.trim().toLowerCase() === 'in review')?.id ??
      null,
    [statuses]
  );

  const { data: planRuns } = usePlanRuns(projectId, boardIssues.length > 0);
  const {
    data: projectTokenUsage,
    issueUsageById,
    highestAlertTier: tokenBudgetAlertTier,
  } = useProjectTokenUsage(projectId);
  const pendingRequests = useOwnerRequests(
    projectId,
    !effectiveShowSubIssues &&
      boardIssues.some(
        (i) => i.parent_issue_id && !doneStatusIds.has(i.status_id)
      ),
    projectWorkspaces,
    activeWorkspaces
  );

  const ownerRequests = useMemo(() => {
    const ids = new Set(pendingRequests);
    for (const [id, run] of Object.entries(planRuns ?? {})) {
      if (run.continuation && getContinuationTier(run.continuation) !== 'auto')
        ids.add(id);
    }
    return ids;
  }, [pendingRequests, planRuns]);
  const { filteredIssues } = useKanbanFilters({
    issues: boardIssues,
    ownerRequests,
    reviewStatusId,
    issueTags,
    issueRelationships,
    issuesById,
    doneStatusIds,
    filters: kanbanFilters,
    showSubIssues: effectiveShowSubIssues,
    hideBlocked,
  });

  const setKanbanSearchQuery = useCallback(
    (searchQuery: string) => {
      setKanbanProjectViewFilters(projectId, activeViewId, {
        ...kanbanFilters,
        searchQuery,
      });
    },
    [activeViewId, kanbanFilters, projectId, setKanbanProjectViewFilters]
  );

  const setKanbanPriorities = useCallback(
    (priorities: IssuePriority[]) => {
      setKanbanProjectViewFilters(projectId, activeViewId, {
        ...kanbanFilters,
        priorities,
      });
    },
    [activeViewId, kanbanFilters, projectId, setKanbanProjectViewFilters]
  );

  const setKanbanTags = useCallback(
    (tagIds: string[]) => {
      setKanbanProjectViewFilters(projectId, activeViewId, {
        ...kanbanFilters,
        tagIds,
      });
    },
    [activeViewId, kanbanFilters, projectId, setKanbanProjectViewFilters]
  );

  const setKanbanSort = useCallback(
    (sortField: KanbanSortField, sortDirection: 'asc' | 'desc') => {
      setKanbanProjectViewFilters(projectId, activeViewId, {
        ...kanbanFilters,
        sortField,
        sortDirection,
      });
    },
    [activeViewId, kanbanFilters, projectId, setKanbanProjectViewFilters]
  );

  const setShowSubIssues = useCallback(
    (show: boolean) => {
      setKanbanProjectViewShowSubIssues(projectId, activeViewId, show);
    },
    [activeViewId, projectId, setKanbanProjectViewShowSubIssues]
  );

  const setShowWorkspaces = useCallback(
    (show: boolean) => {
      setKanbanProjectViewShowWorkspaces(projectId, activeViewId, show);
    },
    [activeViewId, projectId, setKanbanProjectViewShowWorkspaces]
  );

  const setHideBlocked = useCallback(
    (hide: boolean) => {
      setKanbanProjectViewHideBlocked(projectId, activeViewId, hide);
    },
    [activeViewId, projectId, setKanbanProjectViewHideBlocked]
  );

  const clearKanbanFilters = useCallback(() => {
    setOnlyWithWorkspace(false);
    clearKanbanProjectViewPreferences(projectId, activeViewId);
  }, [activeViewId, clearKanbanProjectViewPreferences, projectId]);

  const handleKanbanProjectViewChange = useCallback(
    (viewId: string) => {
      setKanbanProjectView(projectId, viewId);
    },
    [projectId, setKanbanProjectView]
  );
  const kanbanViewMode = useUiPreferencesStore((s) => s.kanbanViewMode);
  const listViewStatusFilter = useUiPreferencesStore(
    (s) => s.listViewStatusFilter
  );
  const setKanbanViewMode = useUiPreferencesStore((s) => s.setKanbanViewMode);
  const setListViewStatusFilter = useUiPreferencesStore(
    (s) => s.setListViewStatusFilter
  );
  // Reset view mode when navigating projects
  const prevProjectIdRef = useRef<string | null>(null);

  // Track when drag-drop sync is in progress to prevent flicker
  const isSyncingCountRef = useRef(0);

  // Single source of truth for `sortField === 'sort_order'`. Used by the
  // swap branch gate, the move branch gate (P4-B1), and the
  // `positionalReorderEnabled` prop. Plain string compare — no memo.
  const isManualSort = kanbanFilters.sortField === 'sort_order';

  useEffect(() => {
    if (
      prevProjectIdRef.current !== null &&
      prevProjectIdRef.current !== projectId
    ) {
      setKanbanViewMode('kanban');
      setListViewStatusFilter(null);
    }

    prevProjectIdRef.current = projectId;
  }, [projectId, setKanbanViewMode, setListViewStatusFilter]);

  // Sort all statuses for display settings
  const sortedStatuses = useMemo(
    () => [...statuses].sort((a, b) => a.sort_order - b.sort_order),
    [statuses]
  );

  // Status filter tabs come from non-hidden statuses. Hidden statuses still
  // render as board columns, but get no quick-filter tab.
  const quickFilterStatuses = useMemo(
    () => sortedStatuses.filter((s) => !s.hidden),
    [sortedStatuses]
  );

  // Map status ID to 1-based column index for sort_order calculation
  const statusColumnIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    sortedStatuses.forEach((status, index) => {
      map.set(status.id, index + 1);
    });
    return map;
  }, [sortedStatuses]);

  // All statuses render as fixed-width horizontally-scrollable Kanban columns.
  const boardStatuses = sortedStatuses;
  const boardStatusesFiltered = boardStatuses;

  const [columnLimits, setColumnLimits] = useState<Record<string, number>>({});
  const [liveTelemetry, setLiveTelemetry] = useState<
    Record<
      string,
      {
        executor: string | null;
        started_at: string;
        context_percent: number | null;
      }
    >
  >({});

  const defaultCreateStatusId = useMemo(() => {
    if (listViewStatusFilter) {
      return listViewStatusFilter;
    }
    return quickFilterStatuses[0]?.id;
  }, [quickFilterStatuses, listViewStatusFilter]);

  // Update default create status for command bar based on current tab
  useEffect(() => {
    setDefaultCreateStatusId(defaultCreateStatusId);
  }, [defaultCreateStatusId, setDefaultCreateStatusId]);

  // Get statuses to display in list view (all or filtered to one)
  const listViewStatuses = useMemo(() => {
    if (listViewStatusFilter) {
      return sortedStatuses.filter((s) => s.id === listViewStatusFilter);
    }
    return sortedStatuses;
  }, [sortedStatuses, listViewStatusFilter]);

  // Track items as arrays of IDs grouped by status
  const [items, setItems] = useState<Record<string, string[]>>({});
  // Items mirror, used by the move handler to compute the next state
  // outside the React updater (the previous implementation mutated a `let`
  // inside the setItems updater, which is fragile under concurrent React).
  const itemsRef = useRef<Record<string, string[]>>({});
  itemsRef.current = items;
  const [isFiltersDialogOpen, setIsFiltersDialogOpen] = useState(false);
  const [diffTarget, setDiffTarget] = useState<KanbanDiffTarget | null>(null);
  const [planReviewModalIssue, setPlanReviewModalIssue] = useState<{
    id: string;
    simpleId: string;
    title: string;
    workspaceId?: string;
  } | null>(null);

  // Sync items from filtered issues when they change
  const localWorkspacesById = useMemo(() => {
    const map = new Map<string, (typeof activeWorkspaces)[number]>();

    for (const workspace of activeWorkspaces) {
      map.set(workspace.id, workspace);
    }

    return map;
  }, [activeWorkspaces]);

  const retainedIssueIds = useMemo(() => {
    const ids = new Set<string>();
    for (const issue of issues) {
      const hasLive = getWorkspacesForIssue(issue.id).some(
        (workspace) =>
          !workspace.archived &&
          !!workspace.local_workspace_id &&
          localWorkspacesById.has(workspace.local_workspace_id)
      );
      if (hasLive) ids.add(issue.id);
    }
    return ids;
  }, [issues, getWorkspacesForIssue, localWorkspacesById]);

  useEffect(() => {
    // Skip rebuild during drag-drop sync to prevent flicker
    if (isSyncingCountRef.current > 0) {
      return;
    }

    const { sortField, sortDirection } = kanbanFilters;
    const grouped: Record<string, string[]> = {};

    for (const status of statuses) {
      // Filter issues for this status
      let statusIssues = filteredIssues.filter(
        (i) => i.status_id === status.id
      );
      if (onlyWithWorkspace) {
        statusIssues = statusIssues.filter((i) => retainedIssueIds.has(i.id));
      }

      // Sort within column based on user preference
      statusIssues = [...statusIssues].sort((a, b) => {
        let comparison = 0;
        switch (sortField) {
          case 'priority':
            comparison =
              (a.priority ? PRIORITY_ORDER[a.priority] : Infinity) -
              (b.priority ? PRIORITY_ORDER[b.priority] : Infinity);
            break;
          case 'created_at':
            comparison =
              new Date(a.created_at).getTime() -
              new Date(b.created_at).getTime();
            break;
          case 'updated_at':
            comparison =
              new Date(a.updated_at).getTime() -
              new Date(b.updated_at).getTime();
            break;
          case 'title':
            comparison = a.title.localeCompare(b.title);
            break;
          case 'sort_order':
          default:
            comparison = a.sort_order - b.sort_order;
        }
        return sortDirection === 'desc' ? -comparison : comparison;
      });

      grouped[status.id] = statusIssues.map((i) => i.id);
    }
    setItems((prev) => (sameGroups(prev, grouped) ? prev : grouped));
  }, [
    filteredIssues,
    statuses,
    kanbanFilters,
    onlyWithWorkspace,
    retainedIssueIds,
  ]);

  // Full-Issue Record intentionally stays local: rendering needs fields beyond
  // the shared drag lookup projection.
  const issueMap = useMemo(() => {
    const map: Record<string, (typeof issues)[0]> = {};
    for (const issue of issues) {
      map[issue.id] = issue;
    }
    return map;
  }, [issues]);

  // Sub-issue expansion on the board (2026-08-07): parent cards that have
  // children show an expandable "↳ N" badge; expanding reveals the children
  // inline. Computed from the FULL issues list (not the filtered one) so the
  // badge appears even when the Sub-issues filter hides standalone sub-issue
  // cards. A sub-issue lives under its parent regardless of which status
  // column the child itself sits in.
  const childrenByParentId = useMemo(() => {
    const map = new Map<string, Issue[]>();
    for (const issue of issues) {
      const pid = issue.parent_issue_id;
      if (!pid) continue;
      const arr = map.get(pid);
      if (arr) arr.push(issue);
      else map.set(pid, [issue]);
    }
    for (const arr of map.values()) {
      arr.sort(
        (a, b) =>
          (a.parent_issue_sort_order ?? 0) - (b.parent_issue_sort_order ?? 0)
      );
    }
    return map;
  }, [issues]);

  const statusById = useMemo(() => {
    const map = new Map<string, (typeof statuses)[number]>();
    for (const s of statuses) map.set(s.id, s);
    return map;
  }, [statuses]);

  const statusNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of statuses) map.set(s.id, s.name);
    return map;
  }, [statuses]);

  const [subIssueExpansionOverrides, setSubIssueExpansionOverrides] = useState<
    Record<string, 'all' | 'collapsed'>
  >({});

  // Map local workspace id -> project id so the per-card dispatch dropdown
  // only offers workspaces linked to the current project.
  const workspaceProjectIdByLocalId = useMemo(() => {
    const map = new Map<string, string>();

    for (const workspace of remoteWorkspaces) {
      if (workspace.local_workspace_id) {
        map.set(workspace.local_workspace_id, workspace.project_id);
      }
    }

    return map;
  }, [remoteWorkspaces]);

  const queryClient = useQueryClient();
  const [isCleaningFinished, setIsCleaningFinished] = useState(false);

  const finishedCleanableWorkspaceIds = useMemo(
    () =>
      findFinishedCleanableWorkspaceIds({
        issues,
        statuses,
        remoteWorkspaces,
        localWorkspaces: [...activeWorkspaces, ...archivedWorkspaces],
      }),
    [issues, statuses, remoteWorkspaces, activeWorkspaces, archivedWorkspaces]
  );

  const refreshWorkspaceCaches = useCallback(() => {
    refreshShapeSource(PROJECT_WORKSPACES_SHAPE, { project_id: projectId });
    queryClient.invalidateQueries({ queryKey: workspaceSummaryKeys.all });
  }, [projectId, queryClient]);

  const cleanableIdsForStatus = useCallback(
    (statusId: string) =>
      findFinishedCleanableWorkspaceIds({
        issues,
        statuses,
        remoteWorkspaces,
        localWorkspaces: [...activeWorkspaces, ...archivedWorkspaces],
        statusIdFilter: statusId,
      }),
    [issues, statuses, remoteWorkspaces, activeWorkspaces, archivedWorkspaces]
  );

  const handleCleanupFinishedWorkspaces = useCallback(
    async (statusFilter?: { id: string; name: string }) => {
      const targetIds = statusFilter
        ? cleanableIdsForStatus(statusFilter.id)
        : finishedCleanableWorkspaceIds;
      const count = targetIds.length;
      if (count === 0 || isCleaningFinished) return;
      const scopeLabel = statusFilter ? statusFilter.name : 'Done or Cancelled';
      const confirmed = await ConfirmDialog.show({
        title: t('kanban.cleanupFinishedConfirmTitle', {
          count,
          defaultValue: 'Clean up {{count}} finished workspace(s)?',
        }),
        message: statusFilter
          ? `Thao tác này sẽ xóa ${count} workspace (không ghim) thuộc các card ở cột ${scopeLabel}, bao gồm worktree và git branch. Các workspace đã ghim vẫn được giữ lại.`
          : t('kanban.cleanupFinishedConfirmMessage', {
              count,
              defaultValue:
                'This deletes {{count}} non-pinned workspace(s) linked to Done or Cancelled cards, including their worktrees and git branches. Pinned workspaces are kept.',
            }),
        confirmText: t('kanban.cleanupFinishedConfirmButton', {
          defaultValue: 'Clean up',
        }),
        cancelText: t('common:buttons.cancel'),
        variant: 'destructive',
      });
      if (confirmed !== 'confirmed') return;

      setIsCleaningFinished(true);
      try {
        if (statusFilter) {
          const runningIds = new Set(
            activeWorkspaces.filter((w) => w.isRunning).map((w) => w.id)
          );
          let deleted = 0;
          let skipped = 0;
          for (const id of targetIds) {
            if (runningIds.has(id)) {
              skipped += 1;
              continue;
            }
            await workspacesApi.delete(id, true);
            deleted += 1;
          }
          refreshWorkspaceCaches();
          if (skipped > 0) {
            await ConfirmDialog.show({
              title: t('kanban.cleanupFinishedPartialTitle', {
                defaultValue: 'Cleanup completed with skipped workspaces',
              }),
              message: t('kanban.cleanupFinishedPartialMessage', {
                deleted,
                skipped,
                defaultValue:
                  'Deleted {{deleted}} workspace(s). Skipped {{skipped}} workspace(s) with running processes.',
              }),
              confirmText: t('common:ok'),
              showCancelButton: false,
              variant: 'info',
            });
          }
        } else {
          const res = await workspacesApi.cleanupFinished({
            project_id: projectId,
            dry_run: false,
          });
          refreshWorkspaceCaches();
          if (res.skipped_running_count + res.skipped_usage_count > 0) {
            await ConfirmDialog.show({
              title: t('kanban.cleanupFinishedPartialTitle', {
                defaultValue: 'Cleanup completed with skipped workspaces',
              }),
              message: t('kanban.cleanupFinishedPartialMessage', {
                deleted: res.deleted_count,
                skipped: res.skipped_running_count + res.skipped_usage_count,
                defaultValue:
                  'Deleted {{deleted}} workspace(s). Skipped {{skipped}} workspace(s) with running processes.',
              }),
              confirmText: t('common:ok'),
              showCancelButton: false,
              variant: 'info',
            });
          }
        }
      } catch (error) {
        await ConfirmDialog.show({
          title: t('common:error'),
          message: error instanceof Error ? error.message : String(error),
          confirmText: t('common:ok'),
          showCancelButton: false,
          variant: 'destructive',
        });
      } finally {
        setIsCleaningFinished(false);
      }
    },
    [
      activeWorkspaces,
      cleanableIdsForStatus,
      finishedCleanableWorkspaceIds,
      isCleaningFinished,
      projectId,
      refreshWorkspaceCaches,
      t,
    ]
  );

  // Every dispatchable workspace (active, with a local id) for the per-card
  // quick-dispatch dropdown. Orchestrator/recurrent workspaces are excluded:
  // dispatching a card into them would corrupt their orchestration loop.
  const dispatchWorkspaces = useMemo(
    () =>
      activeWorkspaces
        .filter(
          (workspace) =>
            !!workspace.id &&
            workspace.kind !== 'orchestrator' &&
            workspace.kind !== 'recurrent'
        )
        .map((workspace) => ({
          id: workspace.id,
          name: workspace.name,
          projectId: workspaceProjectIdByLocalId.get(workspace.id),
        })),
    [activeWorkspaces, workspaceProjectIdByLocalId]
  );

  const handleDispatchIssueToWorkspace = useCallback(
    async (issueId: string, workspaceId: string) => {
      const targetWs = localWorkspacesById.get(workspaceId);
      if (isDirectFolderBranch(targetWs?.branch)) {
        const runningDirect = activeWorkspaces.find(
          (w) =>
            w.id !== workspaceId &&
            w.isRunning &&
            isDirectFolderBranch(w.branch)
        );
        if (runningDirect) {
          const confirmRes = await ConfirmDialog.show({
            title: 'Đang có Agent chạy trên Folder trực tiếp',
            message: `Workspace "${runningDirect.name || 'Đang chạy'}" hiện vẫn đang chỉnh sửa trên chế độ Folder trực tiếp (không tách worktree riêng). Gửi thêm thẻ chạy song song có thể ghi đè file của nhau.`,
            confirmText: 'Vẫn gửi chạy',
            cancelText: 'Chờ làm xong',
            variant: 'destructive',
          });
          if (confirmRes !== 'confirmed') return;
        }
      }

      try {
        await workspacesApi.dispatchIssueToWorkspace(issueId, workspaceId);
        // A dispatch touches many disparate caches (board, workspace session,
        // execution processes, branch status, the issue's Workspaces section),
        // all keyed differently. Scoping to a subset would leave stale UI; the
        // local SQLite backing store makes a full invalidation cheap.
        await queryClient.invalidateQueries();
      } catch (error) {
        ConfirmDialog.show({
          title: t('common:error'),
          message: error instanceof Error ? error.message : String(error),
          confirmText: t('common:ok'),
          showCancelButton: false,
        });
      }
    },
    [queryClient, t, localWorkspacesById, activeWorkspaces]
  );

  const handleLinkIssueWorkspace = useCallback(
    async (issueId: string, workspaceId: string) => {
      try {
        await workspacesApi.linkToIssue(workspaceId, projectId, issueId);
        refreshShapeSource(PROJECT_WORKSPACES_SHAPE, { project_id: projectId });
        await queryClient.invalidateQueries();
      } catch (error) {
        ConfirmDialog.show({
          title: t('common:error'),
          message: error instanceof Error ? error.message : String(error),
          confirmText: t('common:ok'),
          showCancelButton: false,
        });
      }
    },
    [queryClient, t, projectId]
  );

  const prsByWorkspaceId = useMemo(() => {
    const map = new Map<string, WorkspacePr[]>();

    for (const pr of pullRequests) {
      if (!pr.workspace_id) continue;

      const prs = map.get(pr.workspace_id) ?? [];
      prs.push({
        number: pr.number,
        url: pr.url,
        status: pr.status as 'open' | 'merged' | 'closed',
        targetBranchName: pr.target_branch_name,
      });
      map.set(pr.workspace_id, prs);
    }

    return map;
  }, [pullRequests]);

  const doneStatusId = useMemo(
    () =>
      sortedStatuses.find(
        (s) => isDoneStatus(s) && !isCancelledStatusName(s.name)
      )?.id ?? null,
    [sortedStatuses]
  );

  const retainedWorkspacesByIssueId = useMemo(() => {
    const map = new Map<string, WorkspaceWithStats[]>();

    for (const issue of issues) {
      const nonArchivedWorkspaces = getWorkspacesForIssue(issue.id)
        .filter(
          (workspace) =>
            !workspace.archived &&
            !!workspace.local_workspace_id &&
            localWorkspacesById.has(workspace.local_workspace_id)
        )
        .map((workspace) => {
          const localWorkspace = localWorkspacesById.get(
            workspace.local_workspace_id!
          );
          const currentPipelineStage = (
            workspace as unknown as {
              current_pipeline_stage?: number | bigint | null;
            }
          ).current_pipeline_stage;

          return {
            id: workspace.id,
            localWorkspaceId: workspace.local_workspace_id,
            name: workspace.name,
            archived: workspace.archived,
            filesChanged:
              workspace.files_changed ?? localWorkspace?.filesChanged ?? 0,
            linesAdded:
              workspace.lines_added ?? localWorkspace?.linesAdded ?? 0,
            linesRemoved:
              workspace.lines_removed ?? localWorkspace?.linesRemoved ?? 0,
            prs: prsByWorkspaceId.get(workspace.id) ?? [],
            owner: null,
            updatedAt: workspace.updated_at,
            isRunning: localWorkspace?.isRunning,
            hasPendingApproval: localWorkspace?.hasPendingApproval,
            hasRunningDevServer: localWorkspace?.hasRunningDevServer,
            hasUnseenActivity: localWorkspace?.hasUnseenActivity,
            latestProcessCompletedAt: localWorkspace?.latestProcessCompletedAt,
            latestProcessStartedAt: localWorkspace?.latestProcessStartedAt,
            latestProcessStatus: localWorkspace?.latestProcessStatus,
            pendingWakeupAt: localWorkspace?.pendingWakeupAt,
            pendingWakeupReason: localWorkspace?.pendingWakeupReason,
            currentPipelineStage:
              currentPipelineStage == null
                ? null
                : Number(currentPipelineStage),
          };
        });

      if (nonArchivedWorkspaces.length > 0) {
        map.set(issue.id, nonArchivedWorkspaces);
      }
    }

    return map;
  }, [issues, getWorkspacesForIssue, localWorkspacesById, prsByWorkspaceId]);

  const { data: lineageNodes = [] } = useProjectWorkspaceLineage(projectId);

  const lineageByWorkspaceId = useMemo(
    () => new Map(lineageNodes.map((n) => [n.workspaceId, n])),
    [lineageNodes]
  );

  const lineageOrderByWorkspaceId = useMemo(
    () => new Map(lineageNodes.map((n, idx) => [n.workspaceId, idx])),
    [lineageNodes]
  );

  const allEnrichedWorkspacesByIssueId = useMemo(() => {
    if (lineageByWorkspaceId.size === 0) {
      return retainedWorkspacesByIssueId;
    }
    const enriched = new Map<string, WorkspaceWithStats[]>();
    for (const [issueId, list] of retainedWorkspacesByIssueId.entries()) {
      const next = list
        .map((ws) => {
          const key = ws.localWorkspaceId ?? ws.id;
          const node = lineageByWorkspaceId.get(key);
          if (!node) return ws;
          return {
            ...ws,
            branch: node.branch,
            targetBranch: node.targetBranch,
            parentWorkspaceId: node.parentWorkspaceId,
            rootBranch: node.rootBranch,
            depth: node.depth,
            relationKind: node.relationKind,
            isLeafTip: node.isLeafTip,
            childWorkspaceIds: node.childWorkspaceIds,
            targetWorkspaceIssueId: node.targetWorkspaceIssueId ?? null,
            targetWorkspaceIssueKey: node.targetWorkspaceIssueKey ?? null,
          };
        })
        .sort((a, b) => {
          const idxA =
            lineageOrderByWorkspaceId.get(a.localWorkspaceId ?? a.id) ??
            Number.MAX_SAFE_INTEGER;
          const idxB =
            lineageOrderByWorkspaceId.get(b.localWorkspaceId ?? b.id) ??
            Number.MAX_SAFE_INTEGER;
          return idxA - idxB;
        });
      enriched.set(issueId, next);
    }
    return enriched;
  }, [
    retainedWorkspacesByIssueId,
    lineageByWorkspaceId,
    lineageOrderByWorkspaceId,
  ]);

  const workspacesByIssueId = useMemo(() => {
    if (!showWorkspaces) {
      return new Map<string, WorkspaceWithStats[]>();
    }
    return allEnrichedWorkspacesByIssueId;
  }, [showWorkspaces, allEnrichedWorkspacesByIssueId]);

  const archivedWorkspacesById = useMemo(
    () => new Map(archivedWorkspaces.map((w) => [w.id, w])),
    [archivedWorkspaces]
  );

  const archivedWorkspacesByIssueId = useMemo(() => {
    const map = new Map<string, ArchivedWorkspaceItem[]>();
    if (!showWorkspaces) return map;
    for (const issue of issues) {
      const items: ArchivedWorkspaceItem[] = [];
      for (const workspace of getWorkspacesForIssue(issue.id)) {
        if (!workspace.archived || !workspace.local_workspace_id) continue;
        const local = archivedWorkspacesById.get(workspace.local_workspace_id);
        if (!local) continue;
        const prs = prsByWorkspaceId.get(workspace.id) ?? [];
        const hasMergedPr = prs.some((p) => p.status === 'merged');
        items.push({
          id: local.id,
          name: workspace.name ?? local.name,
          branch: local.branch,
          updatedAt: workspace.updated_at ?? local.updatedAt,
          linesAdded: workspace.lines_added ?? local.linesAdded,
          linesRemoved: workspace.lines_removed ?? local.linesRemoved,
          latestProcessStatus: local.latestProcessStatus,
          prStatus: hasMergedPr ? 'merged' : local.prStatus,
        });
      }
      if (items.length > 0) {
        map.set(issue.id, items);
      }
    }
    return map;
  }, [
    showWorkspaces,
    issues,
    getWorkspacesForIssue,
    archivedWorkspacesById,
    prsByWorkspaceId,
  ]);

  const hasAnyRunningWorkspace = useMemo(
    () =>
      Array.from(workspacesByIssueId.values()).some((list) =>
        list.some((ws) => ws.isRunning)
      ),
    [workspacesByIssueId]
  );

  useEffect(() => {
    let cancelled = false;
    const fetchTelemetry = async () => {
      try {
        const resp = await fetch('/api/workspaces/live-telemetry');
        const data = await handleApiResponse<
          Record<
            string,
            {
              executor: string | null;
              started_at: string;
              context_percent: number | null;
            }
          >
        >(resp);
        if (!cancelled) setLiveTelemetry(data ?? {});
      } catch {
        // Non-fatal
      }
    };
    void fetchTelemetry();
    if (!hasAnyRunningWorkspace) return;
    const timer = window.setInterval(() => void fetchTelemetry(), 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [hasAnyRunningWorkspace]);

  // Calculate sort_order based on column index and issue position
  // Formula: 1000 * [COLUMN_INDEX] + [ISSUE_INDEX] (both 1-based)
  const calculateSortOrder = useCallback(
    (statusId: string, issueIndex: number): number => {
      const columnIndex = statusColumnIndexMap.get(statusId) ?? 1;
      return 1000 * columnIndex + (issueIndex + 1);
    },
    [statusColumnIndexMap]
  );

  // Fire the REST + shape refresh. `isSyncingCountRef` gates the items-rebuild
  // effect so the optimistic local order isn't trampled by a slow shape
  // sync; decremented in both branches once the shape refresh resolves (or
  // the catch runs). On failure we just log + force a shape refresh — the
  // failed bulkUpdateIssues left the backend untouched, so the next shape
  // sync restores authoritative state.
  //
  // P4-BUG1: a 10s safety net decrements the counter if `onSettled` never
  // fires (network drop, suspended tab). Without it the counter would stay
  // >0 forever and the items-rebuild effect would freeze the board.
  const applyKanbanMove = useCallback(
    (updates: BulkUpdateIssueItem[], projectIdArg: string) => {
      isSyncingCountRef.current += 1;
      const guard = createSyncGuard({
        decrement: () => {
          isSyncingCountRef.current -= 1;
        },
      });
      persistIssues(updates, projectIdArg, {
        onError: (err) =>
          console.error('Failed to bulk update sort order:', err),
        onSettled: guard.bind(() => {
          isSyncingCountRef.current -= 1;
        }),
      });
    },
    []
  );

  // Move-based handler. Called from two paths:
  //   1. The shared custom drag system via KanbanDragHandlerProvider.
  //      Cross-surface drops land here when the drop target resolves
  //      to a bare-UUID kanban column (column move → append).
  //   2. The legacy list-view adapter (IssueListView) which still uses
  //      hello-pangea for positional reordering inside columns.
  // Thin orchestrator: guard → compute next state → build updates →
  // apply (REST + shape refresh).
  const handleKanbanMove = useCallback(
    (move: KanbanMove) => {
      const { swapWithIssueId } = move;
      // Same-column SWAP of two cards: exchange their status_id +
      // sort_order optimistically (no round-trip flash — the visual
      // preview already reordered the DOM, so committing immediately in
      // the local items map prevents the "updated → old → correct" flicker
      // the user saw on successful swaps).
      // Only same-status swaps are reachable: the drag controller filters
      // card candidates by `data-drop-target-status === source.statusId`,
      // so a and b necessarily share the same column. The cross-status
      // branch below is defensive against a future controller change.
      if (swapWithIssueId) {
        // P4-D2: gate the swap on the single `isManualSort` const. Under
        // priority/created_at/title sort, swapping two cards touches only
        // sort_order — the active sort field would re-derive order on the
        // next shape sync, so the swap is a no-op for the user.
        if (!isManualSort) return;
        const a = issueMap[move.issueId];
        const b = issueMap[swapWithIssueId];
        if (!a || !b) return;
        if (move.swapWithIssueId === move.issueId) return;
        // Defensive: a cross-status swap is not implementable here (we
        // would need to rewrite both `status_id` and the new column's
        // neighbouring sort_orders). The controller never produces one,
        // so just bail.
        if (a.status_id !== b.status_id) return;
        setItems((prev) => {
          const next = { ...prev };
          const aCol = [...(next[a.status_id] ?? [])];
          const ai = aCol.indexOf(a.id);
          const bi = aCol.indexOf(b.id);
          if (ai !== -1 && bi !== -1) {
            [aCol[ai], aCol[bi]] = [aCol[bi], aCol[ai]];
            next[a.status_id] = aCol;
          }
          return next;
        });
        isSyncingCountRef.current += 1;
        // P4-BUG1: same 10s safety net as the move branch — a swap
        // whose `bulkUpdateIssues` never settles must NOT freeze the
        // items-rebuild gate.
        const guard = createSyncGuard({
          decrement: () => {
            isSyncingCountRef.current -= 1;
          },
        });
        persistIssueSwap(a, b, projectId, {
          onError: (err) => console.error('[dnd] kanban swap failed:', err),
          onSettled: guard.bind(() => {
            isSyncingCountRef.current -= 1;
          }),
        });
        return;
      }

      const { fromStatusId: from, toStatusId: to } = move;
      // Same-status drop is a no-op when EITHER:
      //   (a) no explicit insertion index is supplied — the custom DnD
      //       controller never produces a same-status column target (it
      //       filters cards by `data-drop-target-status === source.statusId`),
      //       so the only same-status-with-index path is the legacy
      //       list-view adapter — a positional reorder inside the same
      //       column.
      //   (b) the sort field is non-positional (priority/created_at/
      //       title). Under non-manual sort a same-status list-view
      //       reorder (explicit index) would otherwise fire a useless
      //       `{status_id: to}` write (to === from) and hold the
      //       items-rebuild gate open for 10s. The legacy adapter only
      //       emits an explicit index when its `onDragEnd` ran; bail
      //       here so the commit short-circuits before the gate holds
      //       and the backend round-trips a no-op (P5-E1).
      if (from === to && (move.index === undefined || !isManualSort)) return;
      if (from !== to) {
        const openSubIssues = getOpenSubIssuesForReviewOrDoneMove(
          move.issueId,
          to,
          issues,
          statuses
        );
        if (openSubIssues.length > 0) {
          const targetStatus = statuses.find((s) => s.id === to);
          void showOpenSubIssuesBlockedDialog(
            openSubIssues,
            t,
            isReviewMoveTargetStatus(targetStatus) ? 'review' : 'done'
          );
          return;
        }
      }

      // P4-B1: under non-manual sort, the column is ordered by a
      // non-positional field (priority/created_at/title). The custom
      // drop controller's resolved slot is OPTIMISTIC — the next shape
      // sync re-derives order from the active sort. Drop the index so
      // `computeKanbanMove` appends, and ask `buildKanbanMoveUpdates`
      // for a status-only update (no sort_order rewrite).
      const effectiveMove = isManualSort ? move : { ...move, index: undefined };

      const newItems = computeKanbanMove(itemsRef.current, effectiveMove);
      setItems(newItems);

      const updates = buildKanbanMoveUpdates({
        newItems,
        move,
        isManualSort,
        calculateSortOrder,
        statusColumnIndexMap,
      });

      applyKanbanMove(updates, projectId);
    },
    [
      projectId,
      calculateSortOrder,
      statusColumnIndexMap,
      applyKanbanMove,
      issueMap,
      isManualSort,
      issues,
      statuses,
      t,
    ]
  );

  // Legacy list-view adapter (positional reorder still uses
  // hello-pangea). Translates the DropResult into a KanbanMove.
  const handleLegacyListDragEnd = useCallback(
    (result: DropResult) => {
      if (!result.destination) return;
      const fromStatusId = result.source.droppableId;
      const toStatusId = result.destination.droppableId;
      if (
        fromStatusId === toStatusId &&
        result.source.index === result.destination.index
      ) {
        return;
      }
      handleKanbanMove({
        issueId: result.draggableId,
        fromStatusId,
        toStatusId,
        index: result.destination.index,
      });
    },
    [handleKanbanMove]
  );

  // Register the move-based handler with the SharedAppLayout bridge so the
  // shared DragProvider can delegate kanban-internal drops back here.
  //
  // The handler is registered ONCE on mount and reads the latest
  // `handleKanbanMove` through a ref. This is deliberate: handler identity
  // churns whenever `statuses` refetches via the ~30s fallback poll
  // (the chained `useMemo`s — `sortedStatuses` → `quickFilterStatuses` →
  // `statusColumnIndexMap` → `calculateSortOrder` — produce fresh
  // identities even for content-equal data), and re-registering on every
  // churn means the bridge cleanup nulls `kanbanHandlerRef.current` and
  // the next run sets it back. The ref pattern keeps the bridge handler
  // stable for the component's lifetime and always invokes the
  // freshest closure.
  const handleKanbanMoveRef = useRef(handleKanbanMove);
  handleKanbanMoveRef.current = handleKanbanMove;
  const { registerHandler: registerKanbanHandler } = useKanbanDragHandler();
  useEffect(() => {
    const stableHandler: KanbanDragHandler = (move) =>
      handleKanbanMoveRef.current(move);
    return registerKanbanHandler(stableHandler);
  }, [registerKanbanHandler]);

  // Multi-select support
  const {
    selectedIssueIds,
    isMultiSelectActive,
    handleIssueClick,
    handleCheckboxChange,
    clearSelection,
  } = useIssueMultiSelect();
  const setOrderedIssueIds = useIssueSelectionStore(
    (s) => s.setOrderedIssueIds
  );
  const setAnchor = useIssueSelectionStore((s) => s.setAnchor);

  // Compute ordered issue IDs for range selection
  const orderedIssueIds = useMemo(() => {
    const statusOrder =
      kanbanViewMode === 'kanban' ? boardStatusesFiltered : listViewStatuses;
    return statusOrder.flatMap((status) => items[status.id] ?? []);
  }, [kanbanViewMode, boardStatusesFiltered, listViewStatuses, items]);

  // Keep the store's ordered IDs in sync
  useEffect(() => {
    setOrderedIssueIds(orderedIssueIds);
  }, [orderedIssueIds, setOrderedIssueIds]);

  // Clear multi-selection when project or view mode changes
  useEffect(() => {
    clearSelection();
  }, [projectId, kanbanViewMode, clearSelection]);

  // Keep anchor in sync with the currently opened issue (e.g. from URL on
  // page load) so Shift/Cmd+Click on another issue includes it.
  useEffect(() => {
    if (selectedKanbanIssueId) {
      setAnchor(selectedKanbanIssueId);
    }
  }, [selectedKanbanIssueId, setAnchor]);

  const handleCardClick = useCallback(
    (issueId: string, e?: MouseEvent) => {
      if (e && (e.metaKey || e.ctrlKey || e.shiftKey)) {
        handleIssueClick(issueId, e);
      } else {
        if (selectedIssueIds.size > 0) {
          clearSelection();
        }
        // Set as anchor so Shift+Click from this issue works
        setAnchor(issueId);
        openIssue(issueId);
      }
    },
    [
      openIssue,
      handleIssueClick,
      selectedIssueIds.size,
      clearSelection,
      setAnchor,
    ]
  );

  const handleAddTask = useCallback(
    (statusId?: string) => {
      const createPayload = {
        statusId: statusId ?? defaultCreateStatusId,
      };
      startCreate(createPayload);
    },
    [defaultCreateStatusId, startCreate]
  );

  // Inline editing callbacks for kanban cards
  // When multi-select is active, apply to all selected issues
  const handleCardPriorityClick = useCallback(
    (issueId: string) => {
      const ids = isMultiSelectActive ? [...selectedIssueIds] : [issueId];
      openPrioritySelection(projectId, ids);
    },
    [projectId, openPrioritySelection, selectedIssueIds, isMultiSelectActive]
  );

  const handleCardMoreActionsClick = useCallback(
    (issueId: string) => {
      const ids = isMultiSelectActive ? [...selectedIssueIds] : [issueId];
      CommandBarDialog.show({
        page: 'issueActions',
        projectId,
        issueIds: ids,
      });
    },
    [projectId, selectedIssueIds, isMultiSelectActive]
  );

  const handleCardTagToggle = useCallback(
    (issueId: string, tagId: string) => {
      const currentIssueTags = getTagsForIssue(issueId);
      const existing = currentIssueTags.find((it) => it.tag_id === tagId);
      if (existing) {
        removeIssueTag(existing.id);
      } else {
        insertIssueTag({ issue_id: issueId, tag_id: tagId });
      }
    },
    [getTagsForIssue, insertIssueTag, removeIssueTag]
  );

  const spotlightStageRef = useRef<HTMLDivElement>(null);
  const isDragActive = useDragActive();
  const columns = useMemo(
    () =>
      boardStatusesFiltered.map((status) => {
        const allIssueIds = items[status.id] ?? [];
        const isTerminalColumn =
          isDoneStatus(status) || isCancelledStatusName(status.name);
        const limit =
          columnLimits[status.id] ??
          (isTerminalColumn ? 20 : allIssueIds.length);
        const issueIds = allIssueIds.slice(0, limit);
        const remainingCount = allIssueIds.length - issueIds.length;

        return {
          id: status.id,
          status,
          issueIds,
          limit,
          remainingCount,
          total: allIssueIds.length,
        };
      }),
    [items, boardStatusesFiltered, columnLimits]
  );
  const [hoveredSpotlightIssueId, setHoveredSpotlightIssueId] = useState<
    string | null
  >(null);
  const [pinnedSpotlightIssueId, setPinnedSpotlightIssueId] = useState<
    string | null
  >(null);
  const [pulsedIssueId, setPulsedIssueId] = useState<string | null>(null);
  const hoverSpotlightTimerRef = useRef<number | null>(null);
  const pulseTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (hoverSpotlightTimerRef.current !== null) {
        window.clearTimeout(hoverSpotlightTimerRef.current);
      }
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (isDragActive) {
      if (hoverSpotlightTimerRef.current !== null) {
        window.clearTimeout(hoverSpotlightTimerRef.current);
        hoverSpotlightTimerRef.current = null;
      }
      setHoveredSpotlightIssueId(null);
    }
  }, [isDragActive]);

  useEffect(() => {
    if (!pinnedSpotlightIssueId) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]'
        )
      ) {
        return;
      }
      setPinnedSpotlightIssueId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pinnedSpotlightIssueId]);

  const handleCardMouseEnter = useCallback(
    (issueId: string) => {
      if (isMobile || isDragActive || pinnedSpotlightIssueId) return;
      if (hoverSpotlightTimerRef.current !== null) {
        window.clearTimeout(hoverSpotlightTimerRef.current);
      }
      hoverSpotlightTimerRef.current = window.setTimeout(() => {
        setHoveredSpotlightIssueId(issueId);
      }, 120);
    },
    [isMobile, isDragActive, pinnedSpotlightIssueId]
  );

  const handleCardMouseLeave = useCallback((issueId: string) => {
    if (hoverSpotlightTimerRef.current !== null) {
      window.clearTimeout(hoverSpotlightTimerRef.current);
      hoverSpotlightTimerRef.current = null;
    }
    setHoveredSpotlightIssueId((prev) => (prev === issueId ? null : prev));
  }, []);

  const togglePinSpotlight = useCallback((issueId: string) => {
    setPinnedSpotlightIssueId((prev) => (prev === issueId ? null : issueId));
  }, []);

  const activeSpotlight = useMemo(() => {
    if (kanbanViewMode !== 'kanban' || isMobile) return null;
    const focusId =
      pinnedSpotlightIssueId ?? (isDragActive ? null : hoveredSpotlightIssueId);
    return computeKanbanSpotlight({
      focusIssueId: focusId,
      isPinned: Boolean(pinnedSpotlightIssueId),
      issuesById,
      childrenByParentId,
      issueRelationships,
      taskLinks,
    });
  }, [
    kanbanViewMode,
    isMobile,
    pinnedSpotlightIssueId,
    isDragActive,
    hoveredSpotlightIssueId,
    issuesById,
    childrenByParentId,
    issueRelationships,
    taskLinks,
  ]);

  const focusAndOpenIssue = useCallback(
    (targetId: string) => {
      const nodeEl = document.querySelector<HTMLElement>(
        `[data-kanban-issue-node="${targetId}"]`
      );
      nodeEl?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
        inline: 'center',
      });
      setPulsedIssueId(targetId);
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
      pulseTimerRef.current = window.setTimeout(() => {
        setPulsedIssueId((prev) => (prev === targetId ? null : prev));
      }, 1200);
      if (parentIssueId) {
        appNavigation.goToProjectIssue(projectId, targetId);
      } else {
        openIssue(targetId);
      }
    },
    [appNavigation, openIssue, parentIssueId, projectId]
  );

  const buildRelationPreview = useCallback(
    (
      targetIssueId: string,
      policyNote?: string
    ): RelationPreviewData | null => {
      const target = issuesById.get(targetIssueId);
      if (!target) return null;
      const wsList = allEnrichedWorkspacesByIssueId.get(targetIssueId) ?? [];
      const primaryWs = wsList[0];
      const live = primaryWs?.localWorkspaceId
        ? liveTelemetry[primaryWs.localWorkspaceId]
        : undefined;
      let linesAdded = 0;
      let linesRemoved = 0;
      for (const ws of wsList) {
        linesAdded += ws.linesAdded;
        linesRemoved += ws.linesRemoved;
      }
      const telemetryLabel = primaryWs?.isRunning
        ? primaryWs.hasPendingApproval
          ? 'Chờ duyệt quyền'
          : [
              live?.executor ?? 'Agent',
              'đang chạy',
              live?.context_percent != null
                ? `Ctx ${live.context_percent}%`
                : null,
            ]
              .filter(Boolean)
              .join(' · ')
        : (primaryWs?.name ?? primaryWs?.branch ?? null);
      return {
        issueKey: target.simple_id,
        title: target.title,
        statusName: statusNameById.get(target.status_id),
        isResolved: doneStatusIds.has(target.status_id),
        telemetryLabel,
        linesAdded,
        linesRemoved,
        policyNote,
      };
    },
    [
      issuesById,
      allEnrichedWorkspacesByIssueId,
      liveTelemetry,
      statusNameById,
      doneStatusIds,
    ]
  );

  const getTaskOriginPreview = useCallback(
    (issueId: string, link: TaskLink): RelationPreviewData | null => {
      const policyNote = link.verification
        ? 'Nhánh ghim nghiệm thu độc lập — không merge và không chặn thẻ nguồn.'
        : 'Việc tiếp nối — chờ bản nguồn vào nhánh mặc định rồi merge độc lập.';
      return buildRelationPreview(issueId, policyNote);
    },
    [buildRelationPreview]
  );

  const getResolvedRelationshipsForIssue = useCallback(
    (issueId: string) =>
      resolveRelationshipsForIssue(
        issueId,
        getRelationshipsForIssue(issueId),
        issuesById,
        {
          statusNameById,
          doneStatusIds,
        }
      ).map((rel) => ({
        ...rel,
        preview: buildRelationPreview(
          rel.relatedIssueId,
          getRelationshipPolicyNote(rel.displayType, rel.isResolved ?? false)
        ),
      })),
    [
      getRelationshipsForIssue,
      issuesById,
      statusNameById,
      doneStatusIds,
      buildRelationPreview,
    ]
  );

  const listIssueMap = useMemo(() => {
    const map: Record<string, (typeof issues)[number]> = {};
    for (const issue of issues) {
      const parentRecord = issue.parent_issue_id
        ? issuesById.get(issue.parent_issue_id)
        : undefined;
      const links = taskLinks.get(issue.id);
      const contextKeys = [
        parentRecord?.simple_id,
        ...(links?.filter((l) => l.direction === 'from').map((l) => l.key) ??
          []),
      ];
      map[issue.id] = {
        ...issue,
        title: stripRedundantIssuePrefix(issue.title, contextKeys),
      };
    }
    return map;
  }, [issues, issuesById, taskLinks]);

  const getSubIssuesForIssue = useCallback(
    (parentId: string): IssueListChildItem[] => {
      const parentRecord = issuesById.get(parentId);
      const children = childrenByParentId.get(parentId) ?? [];
      return children.map((child) => {
        const st = statusById.get(child.status_id);
        const childWorkspaces =
          allEnrichedWorkspacesByIssueId.get(child.id) ?? [];
        let linesAdded = 0;
        let linesRemoved = 0;
        for (const ws of childWorkspaces) {
          linesAdded += ws.linesAdded;
          linesRemoved += ws.linesRemoved;
        }
        const planMeta = getPlanWorkflowMeta(child.extension_metadata);
        const childFinished = st
          ? isDoneStatus(st) || isCancelledStatusName(st.name)
          : false;
        return {
          issue: {
            ...child,
            title: stripRedundantIssuePrefix(child.title, [
              parentRecord?.simple_id,
            ]),
          },
          statusName: st?.name ?? '',
          statusColor: st?.color ?? '0 0% 50%',
          needsAttention: doesSubIssueNeedAttention(child, {
            doneStatusIds,
            reviewStatusId,
            ownerRequests,
          }),
          planAwaitingApproval:
            !childFinished && planMeta?.status === 'awaiting_approval',
          linesAdded,
          linesRemoved,
          isRunning: childWorkspaces.some((ws) => ws.isRunning),
        };
      });
    },
    [
      issuesById,
      childrenByParentId,
      statusById,
      allEnrichedWorkspacesByIssueId,
      doneStatusIds,
      reviewStatusId,
      ownerRequests,
    ]
  );

  const renderIssueExtraBadges = useCallback(
    (issueId: string) => {
      const issue = issuesById.get(issueId);
      if (!issue) return null;
      const st = statusById.get(issue.status_id);
      const finished = st
        ? isDoneStatus(st) || isCancelledStatusName(st.name)
        : false;
      const planMeta = getPlanWorkflowMeta(issue.extension_metadata);
      const awaitingPlan =
        !finished && planMeta?.status === 'awaiting_approval';
      const links = taskLinks.get(issueId);
      if (!awaitingPlan && (!links || links.length === 0)) return null;
      return (
        <div
          className="flex items-center gap-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          {awaitingPlan && (
            <span className="inline-flex items-center gap-1.5 rounded border border-amber-500/45 bg-amber-500/15 px-1.5 py-0.5 text-xs font-medium text-amber-300">
              <span
                className="size-1.5 rounded-full bg-amber-400 shrink-0"
                aria-hidden="true"
              />
              <span>Chờ duyệt Plan</span>
            </span>
          )}
          {links && links.length > 0 && (
            <TaskOriginLinks
              links={links}
              onOpen={focusAndOpenIssue}
              getPreviewForIssue={getTaskOriginPreview}
            />
          )}
        </div>
      );
    },
    [issuesById, statusById, taskLinks, focusAndOpenIssue, getTaskOriginPreview]
  );

  const handleCreateTag = useCallback(
    (data: { name: string; color: string }): string => {
      const { data: newTag } = insertTag({
        project_id: projectId,
        name: data.name,
        color: data.color,
      });
      return newTag.id;
    },
    [insertTag, projectId]
  );

  const isLoading = projectLoading;

  const breadcrumb = useMemo(
    () => buildProjectBreadcrumb(projects, projectId),
    [projects, projectId]
  );

  // Keyboard: j / k move between cards (top to bottom, left to right
  // across unfolded columns), Enter opens the highlighted card.
  const [keyboardIssueId, setKeyboardIssueId] = useState<string | null>(null);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!['j', 'k', 'Enter'].includes(event.key)) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]'
        )
      ) {
        return;
      }
      const order = boardStatusesFiltered
        .filter((status) => !isColumnCollapsed(status))
        .flatMap((status) => items[status.id] ?? []);
      if (order.length === 0) return;
      if (event.key === 'Enter') {
        if (!keyboardIssueId) return;
        event.preventDefault();
        openIssue(keyboardIssueId);
        return;
      }
      event.preventDefault();
      const current = keyboardIssueId ? order.indexOf(keyboardIssueId) : -1;
      const nextIndex =
        event.key === 'j'
          ? Math.min(order.length - 1, current + 1)
          : Math.max(0, current - 1);
      const nextId = order[nextIndex] ?? null;
      setKeyboardIssueId(nextId);
      if (nextId) {
        document
          .querySelector(`[data-dnd-card-issue-id="${nextId}"]`)
          ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    boardStatusesFiltered,
    isColumnCollapsed,
    items,
    keyboardIssueId,
    openIssue,
  ]);

  const tabStatusesWithCounts = useMemo(
    () =>
      quickFilterStatuses.map((s) => ({
        id: s.id,
        name: s.name,
        color: s.color,
        count: items[s.id]?.length ?? 0,
      })),
    [quickFilterStatuses, items]
  );

  if (isLoading) {
    return <LoadingState />;
  }

  return (
    <div className="flex flex-col h-full space-y-base">
      <div
        className={cn(
          'px-double pt-double space-y-2.5',
          isMobile && 'px-base pt-base'
        )}
      >
        <div
          className={cn(
            'flex items-center justify-between gap-2',
            isMobile ? 'flex-wrap' : 'flex-nowrap'
          )}
        >
          <div className="flex items-center gap-half min-w-0">
            <h2 className={cn('text-xl font-semibold', isMobile && 'text-lg')}>
              <ProjectBreadcrumb
                entries={breadcrumb}
                fallback={projectName}
                onNavigateProject={(id) => appNavigation.goToProject(id)}
              />
            </h2>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="p-half rounded-sm text-low hover:text-normal hover:bg-secondary transition-colors"
                  aria-label={t('common:ui.projectMenu')}
                >
                  <DotsThreeIcon className="size-icon-sm" weight="bold" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={openProjectsGuide}>
                  {t('kanban.openProjectsGuide', 'Projects guide')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => executeAction(Actions.ProjectSettings)}
                >
                  {t('kanban.editProjectSettings', 'Edit project settings')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => appNavigation.goToProjectMemories(projectId)}
                >
                  {t('common:sidebar.projectMemory', 'Project memory')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={
                    finishedCleanableWorkspaceIds.length === 0 ||
                    isCleaningFinished
                  }
                  onClick={() => void handleCleanupFinishedWorkspaces()}
                >
                  {t('kanban.cleanupFinishedMenuItem', {
                    count: finishedCleanableWorkspaceIds.length,
                    defaultValue: 'Clean up finished workspaces ({{count}})',
                  })}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <ViewModeToggle
              activeView={kanbanViewMode}
              onViewChange={setKanbanViewMode}
            />

            <button
              type="button"
              onClick={() =>
                void ProjectTokenUsageDialog.show({ projectId, projectName })
              }
              className={cn(
                'inline-flex items-center gap-1.5 whitespace-nowrap rounded border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
                tokenBudgetAlertTier === 'exhausted100' ||
                  tokenBudgetAlertTier === 'critical95'
                  ? 'border-error/45 bg-error/10 text-error hover:bg-error/20'
                  : tokenBudgetAlertTier === 'warning80'
                    ? 'border-amber-500/45 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                    : 'border-border bg-secondary text-normal hover:border-brand/50 hover:text-high'
              )}
              title={t('tokenUsage.toolbarTitle')}
            >
              <ChartBarIcon
                className={cn(
                  'size-icon-xs shrink-0',
                  tokenBudgetAlertTier === 'normal' ||
                    tokenBudgetAlertTier === 'unlimited'
                    ? 'text-brand'
                    : ''
                )}
                weight="duotone"
              />
              <span>{t('tokenUsage.toolbarButton')}</span>
              {projectTokenUsage && (
                <span className="font-ibm-plex-mono text-[11px] tabular-nums text-low">
                  {formatCompactTokens(
                    projectTokenUsage.project_total.used_tokens,
                    locale
                  )}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => appNavigation.goToProjectMemories(projectId)}
              className="inline-flex items-center gap-1.5 rounded border border-border bg-secondary px-2.5 py-1 text-xs font-medium text-normal hover:border-brand/50 hover:text-high transition-colors cursor-pointer"
              title={t('common:sidebar.projectMemory', 'Project memory')}
            >
              <BrainIcon className="size-icon-xs text-brand" weight="duotone" />
              <span>{t('common:sidebar.projectMemory', 'Project memory')}</span>
              {(projectMemoryCount?.active_count ?? 0) > 0 && (
                <span className="font-ibm-plex-mono text-[11px] text-low">
                  {projectMemoryCount?.active_count}
                </span>
              )}
              {(projectMemoryCount?.pending_proposals_count ?? 0) > 0 && (
                <span className="rounded bg-amber-500/20 px-1 font-ibm-plex-mono text-[11px] text-amber-300">
                  +{projectMemoryCount?.pending_proposals_count}
                </span>
              )}
            </button>

            {pinnedSpotlightIssueId && (
              <button
                type="button"
                onClick={() => setPinnedSpotlightIssueId(null)}
                className="inline-flex items-center gap-1.5 rounded border border-brand/45 bg-brand/15 px-2.5 py-1 text-xs font-medium text-brand hover:bg-brand/25 transition-colors cursor-pointer"
                title="Nhấn hoặc bấm Esc để tắt Spotlight"
              >
                <FlashlightIcon className="size-icon-xs" weight="fill" />
                <span>
                  Đang soi chuỗi{' '}
                  {issuesById.get(pinnedSpotlightIssueId)?.simple_id ?? ''}
                </span>
                <span className="text-low">· Bỏ ghim</span>
              </button>
            )}
          </div>

          <KanbanFilterBar
            isFiltersDialogOpen={isFiltersDialogOpen}
            onFiltersDialogOpenChange={setIsFiltersDialogOpen}
            tags={tags}
            activeViewId={activeViewId}
            onViewChange={handleKanbanProjectViewChange}
            viewIds={KANBAN_PROJECT_VIEW_IDS}
            projectId={projectId}
            filters={kanbanFilters}
            showSubIssues={showSubIssues}
            showWorkspaces={showWorkspaces}
            hasActiveFilters={hasActiveFilters}
            onSearchQueryChange={setKanbanSearchQuery}
            onPrioritiesChange={setKanbanPriorities}
            onTagsChange={setKanbanTags}
            onSortChange={setKanbanSort}
            onShowSubIssuesChange={setShowSubIssues}
            onShowWorkspacesChange={setShowWorkspaces}
            hideBlocked={hideBlocked}
            onHideBlockedChange={setHideBlocked}
            onlyWithWorkspace={onlyWithWorkspace}
            onOnlyWithWorkspaceChange={setOnlyWithWorkspace}
            withWorkspaceCount={retainedWorkspacesByIssueId.size}
            finishedCleanableCount={finishedCleanableWorkspaceIds.length}
            isCleaningFinished={isCleaningFinished}
            onCleanupFinished={() => void handleCleanupFinishedWorkspaces()}
            onClearFilters={clearKanbanFilters}
            onCreateIssue={handleAddTask}
            shouldAnimateCreateButton={shouldAnimateCreateButton}
            renderFiltersDialog={(props) => <KanbanFiltersDialog {...props} />}
            isMobile={isMobile}
          />
        </div>

        {kanbanViewMode === 'list' && (
          <ViewNavTabs
            activeView={kanbanViewMode}
            onViewChange={setKanbanViewMode}
            statuses={tabStatusesWithCounts}
            selectedStatusId={listViewStatusFilter}
            onStatusSelect={setListViewStatusFilter}
            showViewSwitcher={false}
          />
        )}
      </div>

      {parentIssueId && (
        <div className="flex shrink-0 items-center gap-base border-b border-border px-double py-half">
          <button
            type="button"
            onClick={() =>
              appNavigation.goToProjectIssue(projectId, parentIssueId)
            }
            className="flex items-center gap-half rounded-sm p-half text-low hover:bg-secondary hover:text-normal transition-colors"
            aria-label={t('kanban.subIssueBoardBack')}
          >
            <ArrowLeftIcon className="size-icon-sm" weight="bold" />
          </button>
          <div className="flex min-w-0 items-center gap-half text-sm">
            <span className="shrink-0 text-low">{projectName}</span>
            <span className="shrink-0 text-low">/</span>
            <span className="shrink-0 font-ibm-plex-mono text-low">
              {issuesById.get(parentIssueId)?.simple_id ?? ''}
            </span>
            <span className="truncate text-normal">
              {issuesById.get(parentIssueId)?.title ??
                t('kanban.subIssueBoardTitle')}
            </span>
          </div>
        </div>
      )}

      {kanbanViewMode === 'kanban' ? (
        boardStatusesFiltered.length === 0 ? (
          <div className="flex-1 flex items-center justify-center">
            <p className="text-low">{t('kanban.noVisibleStatuses')}</p>
          </div>
        ) : (
          <FlipBoard
            columns={columns}
            disabled={isDragActive}
            className="flex-1 min-h-0 overflow-x-auto overflow-y-hidden px-double"
          >
            <div
              ref={spotlightStageRef}
              className="relative w-max min-w-full h-full min-h-0"
            >
              <KanbanSpotlightOverlay
                containerRef={spotlightStageRef}
                spotlight={activeSpotlight}
                disabled={isMobile || isDragActive}
              />
              <KanbanProvider
                className="w-max min-w-full h-full min-h-0 gap-3 divide-x-0 border-x-0 pb-4"
                style={{
                  gridTemplateColumns: `repeat(${boardStatusesFiltered.length}, 380px)`,
                }}
              >
                {columns.map((column) => {
                  const { status, issueIds, limit, remainingCount, total } =
                    column;
                  return (
                    <KanbanBoard
                      key={status.id}
                      className="rounded-xl border border-border/80 bg-secondary/35 overflow-hidden"
                    >
                      <KanbanHeader>
                        <div
                          className="h-[2px] w-full shrink-0"
                          style={{ backgroundColor: `hsl(${status.color})` }}
                        />
                        <div className="sticky top-0 z-20 flex shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-secondary/60 px-3 py-2.5">
                          <div className="flex min-w-0 items-center gap-2">
                            <p
                              className="m-0 truncate whitespace-nowrap text-sm font-semibold text-high"
                              title={status.name}
                            >
                              {status.name}
                            </p>
                            <span className="rounded-full bg-primary/70 px-2 py-0.5 text-[11px] font-medium text-low tabular-nums">
                              {total}
                            </span>
                          </div>
                          {!parentIssueId && (
                            <button
                              type="button"
                              onClick={() => handleAddTask(status.id)}
                              className="rounded-md p-1 text-low transition-colors hover:bg-primary hover:text-high"
                              aria-label={t('common:ui.addTask')}
                              title={t('common:ui.addTask')}
                            >
                              <PlusIcon
                                className="size-icon-xs"
                                weight="bold"
                              />
                            </button>
                          )}
                        </div>
                      </KanbanHeader>
                      <KanbanCards
                        id={status.id}
                        activeProjectId={projectId}
                        issueIds={issueIds}
                        positionalReorderEnabled={isManualSort}
                      >
                        {issueIds.length === 0 && (
                          <div
                            data-kanban-empty-state=""
                            className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-12 text-center text-low select-none"
                          >
                            <ClipboardTextIcon
                              className="size-8 text-low/50"
                              weight="duotone"
                            />
                            <p className="text-xs font-medium text-normal">
                              {t(
                                'kanban.emptyColumnTitle',
                                'Chưa có issue nào'
                              )}
                            </p>
                            <p className="max-w-[180px] text-[11px] leading-relaxed text-low">
                              {t(
                                'kanban.emptyColumnHint',
                                'Thêm issue mới hoặc kéo thẻ vào cột này.'
                              )}
                            </p>
                          </div>
                        )}
                        {issueIds.map((issueId) => {
                          const issue = issueMap[issueId];
                          if (!issue) return null;
                          const links = taskLinks.get(issue.id);
                          const issueWorkspaces =
                            workspacesByIssueId.get(issue.id) ?? [];
                          const archivedWorkspaceItems =
                            archivedWorkspacesByIssueId.get(issue.id) ?? [];
                          const workspaceIdsShownOnCard = new Set(
                            issueWorkspaces.map((workspace) => workspace.id)
                          );
                          const issueCardPullRequests = getPullRequestsForIssue(
                            issue.id
                          ).filter((pr) => {
                            if (!pr.workspace_id) {
                              return true;
                            }

                            // Compact IssueWorkspaceCard renders workspace PRs inside
                            // the unified PR + Workspace block, so avoid duplicating here.
                            return !workspaceIdsShownOnCard.has(
                              pr.workspace_id
                            );
                          });

                          const subIssueChildren =
                            childrenByParentId.get(issue.id) ?? [];
                          const subIssueIdSet = new Set(
                            subIssueChildren.map((child) => child.id)
                          );
                          const cardOpenSubIssues = getOpenSubIssues(
                            issue.id,
                            issues,
                            statuses
                          );
                          const urgentSubIssues = subIssueChildren.filter(
                            (child) =>
                              doesSubIssueNeedAttention(child, {
                                doneStatusIds,
                                reviewStatusId,
                                ownerRequests,
                              })
                          );
                          const subIssueStats = (() => {
                            if (subIssueChildren.length === 0) return null;
                            let doneCount = 0;
                            let runningCount = 0;
                            let reviewCount = 0;
                            let totalAdded = 0;
                            let totalRemoved = 0;
                            const segments: Array<
                              'done' | 'urgent' | 'running' | 'idle'
                            > = [];
                            for (const child of subIssueChildren) {
                              const st = statusById.get(child.status_id);
                              const finished = st
                                ? isDoneStatus(st) ||
                                  isCancelledStatusName(st.name)
                                : false;
                              if (finished) doneCount += 1;
                              if (
                                !finished &&
                                child.status_id === reviewStatusId
                              )
                                reviewCount += 1;
                              const cws =
                                allEnrichedWorkspacesByIssueId.get(child.id) ??
                                [];
                              const childRunning = cws.some((w) => w.isRunning);
                              if (childRunning) runningCount += 1;
                              for (const w of cws) {
                                totalAdded += w.linesAdded;
                                totalRemoved += w.linesRemoved;
                              }
                              const childNeedsAttention =
                                doesSubIssueNeedAttention(child, {
                                  doneStatusIds,
                                  reviewStatusId,
                                  ownerRequests,
                                });
                              if (finished) segments.push('done');
                              else if (childNeedsAttention)
                                segments.push('urgent');
                              else if (childRunning) segments.push('running');
                              else segments.push('idle');
                            }
                            return {
                              doneCount,
                              runningCount,
                              reviewCount,
                              urgentCount: urgentSubIssues.length,
                              segments,
                              totalAdded,
                              totalRemoved,
                            };
                          })();
                          const readyStackedSubIssueCount = (() => {
                            if (cardOpenSubIssues.length === 0) return 0;
                            const openSet = new Set(
                              cardOpenSubIssues.map((s) => s.id)
                            );
                            let ready = 0;
                            for (const child of subIssueChildren) {
                              if (!openSet.has(child.id)) continue;
                              if (child.status_id !== reviewStatusId) continue;
                              const cws =
                                allEnrichedWorkspacesByIssueId.get(child.id) ??
                                [];
                              const primary = cws[0];
                              if (
                                primary?.localWorkspaceId &&
                                primary.targetWorkspaceIssueId === issue.id
                              ) {
                                ready += 1;
                              }
                            }
                            return ready;
                          })();
                          const pipelineStages = parsePipelineStages(
                            issue.description ?? null
                          );
                          const inReviewGitWorkspace = (() => {
                            if (issue.status_id !== reviewStatusId) {
                              return undefined;
                            }
                            const isGitWorkspace = (
                              workspace: WorkspaceWithStats
                            ) => {
                              const localWorkspace = workspace.localWorkspaceId
                                ? localWorkspacesById.get(
                                    workspace.localWorkspaceId
                                  )
                                : undefined;
                              return (
                                !!localWorkspace?.branch &&
                                localWorkspace.kind !== 'orchestrator'
                              );
                            };
                            return (
                              issueWorkspaces.find(
                                (w) => isGitWorkspace(w) && w.filesChanged > 0
                              ) ?? issueWorkspaces.find(isGitWorkspace)
                            );
                          })();
                          const inReviewGitLocalWorkspace =
                            inReviewGitWorkspace?.localWorkspaceId
                              ? localWorkspacesById.get(
                                  inReviewGitWorkspace.localWorkspaceId
                                )
                              : undefined;
                          const planWorkflow = getPlanWorkflowMeta(
                            issue.extension_metadata
                          );
                          const cardPlanWorkflowStatus =
                            planWorkflow?.enabled &&
                            !isDoneStatus(status) &&
                            !isCancelledStatusName(status.name)
                              ? planWorkflow.status
                              : null;
                          const parentRecord = issue.parent_issue_id
                            ? issuesById.get(issue.parent_issue_id)
                            : undefined;
                          const titleContextKeys = [
                            parentRecord?.simple_id,
                            ...(links
                              ?.filter((l) => l.direction === 'from')
                              .map((l) => l.key) ?? []),
                          ];
                          const displayTitle = stripRedundantIssuePrefix(
                            issue.title,
                            titleContextKeys
                          );
                          const resolvedCardRelationships =
                            getResolvedRelationshipsForIssue(issue.id).filter(
                              (rel) =>
                                !isRedundantRelated(links, rel) &&
                                !(
                                  (rel.displayType === 'blocked_by' ||
                                    rel.displayType === 'blocks') &&
                                  subIssueIdSet.has(rel.relatedIssueId)
                                )
                            );
                          const hasConnections = Boolean(
                            parentRecord ||
                              subIssueChildren.length > 0 ||
                              (links && links.length > 0) ||
                              resolvedCardRelationships.length > 0
                          );
                          const spotlightNodeRole =
                            activeSpotlight?.roles.get(issue.id) ?? null;
                          const hasLitChild = subIssueChildren.some((c) =>
                            activeSpotlight?.roles.has(c.id)
                          );
                          const isCardDimmed = Boolean(
                            activeSpotlight &&
                              !spotlightNodeRole &&
                              !hasLitChild
                          );
                          const isSpotlightPinned =
                            pinnedSpotlightIssueId === issue.id;
                          const expansionOverride =
                            subIssueExpansionOverrides[issue.id];
                          const autoShowUrgent =
                            !effectiveShowSubIssues &&
                            urgentSubIssues.length > 0;
                          const visibleInlineSubIssues =
                            expansionOverride === 'all'
                              ? subIssueChildren
                              : expansionOverride === 'collapsed'
                                ? []
                                : autoShowUrgent
                                  ? urgentSubIssues
                                  : [];
                          const isSubIssuesExpanded =
                            visibleInlineSubIssues.length > 0;
                          const isTerminalCardStatus =
                            isDoneStatus(status) ||
                            isCancelledStatusName(status.name);
                          const visibleCardContinuation =
                            resolveVisibleContinuation({
                              continuation: planRuns?.[issue.id]?.continuation,
                              isTerminalStatus: isTerminalCardStatus,
                              suppressAwaitingPlan:
                                !effectiveShowSubIssues &&
                                urgentSubIssues.length > 0,
                            });
                          const continuationTier = visibleCardContinuation
                            ? getContinuationTier(visibleCardContinuation)
                            : null;
                          const hasRunningCardWorkspace = issueWorkspaces.some(
                            (w) => w.isRunning
                          );
                          const leftBorderAccentClass = isCancelledStatusName(
                            status.name
                          )
                            ? 'border-l-2 border-l-rose-500/70 opacity-75 hover:opacity-100'
                            : continuationTier === 'error'
                              ? 'border-l-2 border-l-rose-500'
                              : cardPlanWorkflowStatus === 'awaiting_approval'
                                ? 'border-l-2 border-l-amber-400'
                                : cardPlanWorkflowStatus === 'captain_review'
                                  ? 'border-l-2 border-l-indigo-400'
                                  : hasRunningCardWorkspace ||
                                      visibleCardContinuation === 'reviewing'
                                    ? 'border-l-2 border-l-sky-500'
                                    : status.id === reviewStatusId ||
                                        continuationTier === 'warning'
                                      ? 'border-l-2 border-l-amber-500'
                                      : null;

                          const issueUsage = issueUsageById.get(issue.id);
                          const tokenLimits = projectTokenUsage?.limits;
                          const cardTokenUsage =
                            issueUsage &&
                            tokenLimits &&
                            (issueUsage.crew_used_tokens > 0 ||
                              issueUsage.card_used_tokens > 0)
                              ? (() => {
                                  const crewExhausted =
                                    tokenLimits.crew_tokens > 0 &&
                                    issueUsage.crew_used_tokens >=
                                      tokenLimits.crew_tokens;
                                  const cardExhausted =
                                    tokenLimits.card_tokens > 0 &&
                                    issueUsage.card_used_tokens >=
                                      tokenLimits.card_tokens;
                                  const unblockIso =
                                    crewExhausted && cardExhausted
                                      ? issueUsage.crew_unblocks_at &&
                                        issueUsage.card_unblocks_at
                                        ? Date.parse(
                                            issueUsage.crew_unblocks_at
                                          ) >=
                                          Date.parse(
                                            issueUsage.card_unblocks_at
                                          )
                                          ? issueUsage.crew_unblocks_at
                                          : issueUsage.card_unblocks_at
                                        : (issueUsage.crew_unblocks_at ??
                                          issueUsage.card_unblocks_at)
                                      : crewExhausted
                                        ? issueUsage.crew_unblocks_at
                                        : cardExhausted
                                          ? issueUsage.card_unblocks_at
                                          : null;
                                  const unblockIn = formatRelativeRelease(
                                    unblockIso,
                                    locale
                                  );
                                  const exhaustedLabel =
                                    crewExhausted || cardExhausted
                                      ? unblockIn
                                        ? t('tokenUsage.cardExhausted', {
                                            time: unblockIn,
                                          })
                                        : t('tokenUsage.cardExhaustedNoEta')
                                      : null;
                                  return {
                                    crewUsedTokens: issueUsage.crew_used_tokens,
                                    cardUsedTokens: issueUsage.card_used_tokens,
                                    crewLimitTokens: tokenLimits.crew_tokens,
                                    cardLimitTokens: tokenLimits.card_tokens,
                                    exhaustedLabel,
                                    onClick: () =>
                                      void ProjectTokenUsageDialog.show({
                                        projectId,
                                        projectName,
                                        focusIssueId: issue.id,
                                      }),
                                  };
                                })()
                              : null;

                          return (
                            <KanbanCard
                              key={issue.id}
                              source={{
                                kind: 'issue-move',
                                issueId: issue.id,
                                projectId,
                                statusId: issue.status_id,
                              }}
                              name={issue.title}
                              className={cn(
                                'group',
                                leftBorderAccentClass,
                                keyboardIssueId === issue.id &&
                                  'ring-2 ring-brand/60 ring-offset-1 ring-offset-primary',
                                isCardDimmed &&
                                  'opacity-30 hover:opacity-90 transition-opacity duration-150',
                                spotlightNodeRole &&
                                  getSpotlightRingClass(spotlightNodeRole.tone),
                                pulsedIssueId === issue.id &&
                                  'ring-2 ring-brand animate-pulse'
                              )}
                              onClick={(e) => handleCardClick(issue.id, e)}
                              onMouseEnter={() =>
                                handleCardMouseEnter(issue.id)
                              }
                              onMouseLeave={() =>
                                handleCardMouseLeave(issue.id)
                              }
                              isOpen={selectedKanbanIssueId === issue.id}
                              isMobile={isMobile}
                              isSelected={selectedIssueIds.has(issue.id)}
                              dragDisabled={isMultiSelectActive}
                            >
                              <KanbanCardContent
                                displayId={issue.simple_id}
                                title={displayTitle}
                                statusName={status.name}
                                planWorkflowStatus={cardPlanWorkflowStatus}
                                pendingWakeupAt={
                                  issueWorkspaces.find(
                                    (ws) => !ws.isRunning && ws.pendingWakeupAt
                                  )?.pendingWakeupAt ?? null
                                }
                                pendingWakeupReason={
                                  issueWorkspaces.find(
                                    (ws) => !ws.isRunning && ws.pendingWakeupAt
                                  )?.pendingWakeupReason ?? null
                                }
                                tokenUsage={cardTokenUsage}
                                cancelReason={
                                  (
                                    issue.extension_metadata as {
                                      cancel_reason?: string;
                                    } | null
                                  )?.cancel_reason ?? null
                                }
                                compact
                                description={issue.description}
                                priority={issue.priority}
                                tags={getTagObjectsForIssue(issue.id)}
                                pullRequests={issueCardPullRequests}
                                relationships={resolvedCardRelationships}
                                onRelationshipClick={focusAndOpenIssue}
                                originLinks={
                                  links ? (
                                    <TaskOriginLinks
                                      links={links}
                                      getPreviewForIssue={getTaskOriginPreview}
                                      onOpen={focusAndOpenIssue}
                                    />
                                  ) : null
                                }
                                isSubIssue={!!issue.parent_issue_id}
                                parentIssue={
                                  parentRecord
                                    ? {
                                        displayId: parentRecord.simple_id,
                                        title: parentRecord.title,
                                        onClick: () =>
                                          focusAndOpenIssue(parentRecord.id),
                                      }
                                    : null
                                }
                                spotlightRole={
                                  spotlightNodeRole
                                    ? {
                                        label: spotlightNodeRole.roleLabel,
                                        tone: spotlightNodeRole.tone,
                                      }
                                    : null
                                }
                                subIssueCount={subIssueChildren.length}
                                subIssueSummary={
                                  subIssueStats
                                    ? {
                                        doneCount: subIssueStats.doneCount,
                                        runningCount:
                                          subIssueStats.runningCount,
                                        reviewCount: subIssueStats.reviewCount,
                                        urgentCount: subIssueStats.urgentCount,
                                        segments: subIssueStats.segments,
                                      }
                                    : null
                                }
                                isSubIssuesExpanded={isSubIssuesExpanded}
                                onToggleSubIssues={() =>
                                  setSubIssueExpansionOverrides((prev) => ({
                                    ...prev,
                                    [issue.id]:
                                      visibleInlineSubIssues.length > 0
                                        ? 'collapsed'
                                        : 'all',
                                  }))
                                }
                                onOpenSubBoard={() =>
                                  appNavigation.goToProjectIssueSubBoard(
                                    projectId,
                                    issue.id
                                  )
                                }
                                isMobile={isMobile}
                                onPriorityClick={(e) => {
                                  e.stopPropagation();
                                  handleCardPriorityClick(issue.id);
                                }}
                                onMoreActionsClick={() =>
                                  handleCardMoreActionsClick(issue.id)
                                }
                                headerMeta={
                                  hasConnections ||
                                  Boolean(artifacts?.[issue.id]?.length) ? (
                                    <div className="flex items-center gap-1">
                                      {hasConnections && !isMobile && (
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            togglePinSpotlight(issue.id);
                                          }}
                                          onMouseDown={(e) =>
                                            e.stopPropagation()
                                          }
                                          onPointerDown={(e) =>
                                            e.stopPropagation()
                                          }
                                          title={
                                            isSpotlightPinned
                                              ? 'Bỏ ghim Spotlight liên kết'
                                              : 'Ghim Spotlight chuỗi liên kết'
                                          }
                                          aria-label={
                                            isSpotlightPinned
                                              ? 'Bỏ ghim Spotlight liên kết'
                                              : 'Ghim Spotlight chuỗi liên kết'
                                          }
                                          className={cn(
                                            'rounded border p-1 transition-all',
                                            isSpotlightPinned
                                              ? 'border-brand/50 bg-brand/20 text-brand opacity-100'
                                              : 'border-transparent text-low opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:border-border hover:bg-secondary hover:text-high'
                                          )}
                                        >
                                          <FlashlightIcon
                                            className="size-3"
                                            weight={
                                              isSpotlightPinned
                                                ? 'fill'
                                                : 'regular'
                                            }
                                          />
                                        </button>
                                      )}
                                      {artifacts?.[issue.id]?.length ? (
                                        <span
                                          className="inline-flex items-center gap-1 rounded bg-secondary px-1.5 py-0.5 text-xs font-medium text-normal"
                                          aria-label={`${artifacts[issue.id].length} artifacts`}
                                          title={`${artifacts[issue.id].length} artifacts`}
                                        >
                                          <PaperclipIcon className="size-3" />
                                          {artifacts[issue.id].length}
                                        </span>
                                      ) : null}
                                    </div>
                                  ) : null
                                }
                                retainedWorkspace={(() => {
                                  if (issueWorkspaces.length > 0) {
                                    return null;
                                  }
                                  const retained =
                                    retainedWorkspacesByIssueId.get(issue.id);
                                  if (!retained || retained.length === 0) {
                                    return null;
                                  }
                                  const newest = retained[0];
                                  const localId = newest?.localWorkspaceId;
                                  return {
                                    count: retained.length,
                                    linesAdded: newest?.linesAdded,
                                    linesRemoved: newest?.linesRemoved,
                                    onOpen: localId
                                      ? () =>
                                          openIssueWorkspace(issue.id, localId)
                                      : undefined,
                                  };
                                })()}
                                tagEditProps={{
                                  allTags: tags,
                                  selectedTagIds: getTagsForIssue(issue.id).map(
                                    (it) => it.tag_id
                                  ),
                                  onTagToggle: (tagId) =>
                                    handleCardTagToggle(issue.id, tagId),
                                  onCreateTag: handleCreateTag,
                                  renderTagEditor: ({
                                    allTags,
                                    selectedTagIds,
                                    onTagToggle,
                                    onCreateTag,
                                    trigger,
                                  }) => (
                                    <SearchableTagDropdownContainer
                                      tags={allTags}
                                      selectedTagIds={selectedTagIds}
                                      onTagToggle={onTagToggle}
                                      onCreateTag={onCreateTag}
                                      disabled={false}
                                      contentClassName=""
                                      trigger={trigger}
                                    />
                                  ),
                                }}
                              />
                              {/* Inline sub-issues (expanded or auto-surfaced urgent children).
                                Rendered under the parent card with live workspace telemetry & diff. */}
                              {visibleInlineSubIssues.length > 0 && (
                                <div className="mt-1.5 flex flex-col gap-1.5 border-l-2 border-border pl-2">
                                  {subIssueStats &&
                                    (subIssueStats.totalAdded > 0 ||
                                      subIssueStats.totalRemoved > 0) && (
                                      <div className="flex items-center justify-between text-[10px] text-low px-0.5">
                                        <span>
                                          {subIssueStats.doneCount}/
                                          {subIssueChildren.length} hoàn tất
                                        </span>
                                        <span className="font-ibm-plex-mono tabular-nums">
                                          <span className="text-success">
                                            +{subIssueStats.totalAdded}
                                          </span>{' '}
                                          <span className="text-error">
                                            -{subIssueStats.totalRemoved}
                                          </span>
                                        </span>
                                      </div>
                                    )}
                                  {visibleInlineSubIssues.map((child) => {
                                    const childStatus = statusById.get(
                                      child.status_id
                                    );
                                    const childFinished = childStatus
                                      ? isDoneStatus(childStatus) ||
                                        isCancelledStatusName(childStatus.name)
                                      : false;
                                    const childWorkspaces =
                                      allEnrichedWorkspacesByIssueId.get(
                                        child.id
                                      ) ?? [];
                                    const childPrimaryWs = childWorkspaces[0];
                                    const childLocalWs =
                                      childPrimaryWs?.localWorkspaceId
                                        ? localWorkspacesById.get(
                                            childPrimaryWs.localWorkspaceId
                                          )
                                        : undefined;
                                    const childLive =
                                      childPrimaryWs?.localWorkspaceId
                                        ? liveTelemetry[
                                            childPrimaryWs.localWorkspaceId
                                          ]
                                        : undefined;
                                    const childTargetsParent = Boolean(
                                      childPrimaryWs?.targetWorkspaceIssueId &&
                                        childPrimaryWs.targetWorkspaceIssueId ===
                                          issue.id
                                    );
                                    const childBaseLabel = childTargetsParent
                                      ? (childPrimaryWs?.targetWorkspaceIssueKey ??
                                        issue.simple_id)
                                      : (childPrimaryWs?.targetBranch ?? null);
                                    const childHasDiff = Boolean(
                                      childPrimaryWs &&
                                        (childPrimaryWs.linesAdded > 0 ||
                                          childPrimaryWs.linesRemoved > 0 ||
                                          childPrimaryWs.filesChanged > 0)
                                    );
                                    const childPlanMeta = getPlanWorkflowMeta(
                                      child.extension_metadata
                                    );
                                    const childAwaitingPlan =
                                      !childFinished &&
                                      childPlanMeta?.status ===
                                        'awaiting_approval';
                                    const childNeedsAttention =
                                      childAwaitingPlan ||
                                      (!childFinished &&
                                        (child.status_id === reviewStatusId ||
                                          ownerRequests.has(child.id)));
                                    const childSpotlightRole =
                                      activeSpotlight?.roles.get(child.id) ??
                                      null;
                                    const childDisplayTitle =
                                      stripRedundantIssuePrefix(child.title, [
                                        issue.simple_id,
                                      ]);
                                    const childInReviewReady =
                                      child.status_id === reviewStatusId &&
                                      Boolean(
                                        childPrimaryWs?.localWorkspaceId &&
                                          childLocalWs?.branch &&
                                          childLocalWs.kind !== 'orchestrator'
                                      ) &&
                                      getOpenSubIssues(
                                        child.id,
                                        issues,
                                        statuses
                                      ).length === 0;

                                    return (
                                      <div
                                        key={child.id}
                                        data-kanban-issue-node={child.id}
                                        role="button"
                                        tabIndex={0}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          openIssue(child.id);
                                        }}
                                        onKeyDown={(e) => {
                                          if (
                                            e.key === 'Enter' ||
                                            e.key === ' '
                                          ) {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            openIssue(child.id);
                                          }
                                        }}
                                        onMouseDown={(e) => e.stopPropagation()}
                                        onPointerDown={(e) =>
                                          e.stopPropagation()
                                        }
                                        aria-label={`${child.simple_id} ${child.title}${
                                          childStatus
                                            ? `, ${childStatus.name}`
                                            : ''
                                        }`}
                                        title={child.title}
                                        className={cn(
                                          'flex w-full min-w-0 cursor-pointer flex-col gap-1 rounded border px-2 py-1.5 text-left text-sm text-normal transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand',
                                          childNeedsAttention
                                            ? 'border-amber-500/45 bg-amber-500/10 hover:bg-amber-500/15'
                                            : childPrimaryWs?.isRunning
                                              ? 'border-sky-500/45 bg-sky-500/10 hover:bg-sky-500/15'
                                              : childFinished
                                                ? 'border-border/50 bg-secondary/25 opacity-80 hover:bg-secondary/50'
                                                : 'border-border/70 bg-secondary/40 hover:bg-secondary',
                                          childSpotlightRole &&
                                            getSpotlightRingClass(
                                              childSpotlightRole.tone
                                            ),
                                          pulsedIssueId === child.id &&
                                            'ring-2 ring-brand animate-pulse'
                                        )}
                                      >
                                        <div className="flex w-full items-center justify-between gap-1.5 min-w-0">
                                          <span className="flex min-w-0 items-center gap-1.5 font-ibm-plex-mono text-xs text-low">
                                            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
                                              <PriorityIcon
                                                priority={child.priority}
                                              />
                                              <span className="font-semibold text-normal">
                                                {child.simple_id}
                                              </span>
                                            </span>
                                            {!childTargetsParent &&
                                              childBaseLabel && (
                                                <span className="rounded px-1 py-0.5 text-[10px] border border-border/70 bg-primary/60 text-low truncate max-w-[7.5rem]">
                                                  {`← ${childBaseLabel}`}
                                                </span>
                                              )}
                                          </span>
                                          <span className="flex items-center gap-1.5 shrink-0">
                                            {childPrimaryWs && childHasDiff && (
                                              <span className="font-ibm-plex-mono text-[10px] tabular-nums">
                                                <span className="text-success">
                                                  +{childPrimaryWs.linesAdded}
                                                </span>{' '}
                                                <span className="text-error">
                                                  -{childPrimaryWs.linesRemoved}
                                                </span>
                                              </span>
                                            )}
                                            {childAwaitingPlan ? (
                                              <span className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-500/45 bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                                                <span
                                                  className="size-1.5 rounded-full bg-amber-400 shrink-0"
                                                  aria-hidden="true"
                                                />
                                                <span>Chờ duyệt Plan</span>
                                              </span>
                                            ) : (
                                              childStatus && (
                                                <span
                                                  className={cn(
                                                    'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium',
                                                    childFinished
                                                      ? 'bg-emerald-500/15 text-emerald-300'
                                                      : child.status_id ===
                                                          reviewStatusId
                                                        ? 'bg-amber-500/20 text-amber-300'
                                                        : childPrimaryWs?.isRunning
                                                          ? 'bg-sky-500/20 text-sky-300'
                                                          : 'bg-primary text-normal'
                                                  )}
                                                  title={childStatus.name}
                                                >
                                                  {childFinished ? '✓ ' : ''}
                                                  {childStatus.name}
                                                </span>
                                              )
                                            )}
                                            {childPrimaryWs?.localWorkspaceId &&
                                              !childAwaitingPlan && (
                                                <button
                                                  type="button"
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    openIssueWorkspace(
                                                      child.id,
                                                      childPrimaryWs.localWorkspaceId!
                                                    );
                                                  }}
                                                  onMouseDown={(e) =>
                                                    e.stopPropagation()
                                                  }
                                                  title="Mở workspace của issue con"
                                                  aria-label="Mở workspace của issue con"
                                                  className="rounded p-0.5 text-low hover:bg-primary hover:text-high transition-colors"
                                                >
                                                  <ArrowSquareOutIcon
                                                    className="size-3"
                                                    weight="bold"
                                                  />
                                                </button>
                                              )}
                                          </span>
                                        </div>

                                        <span className="w-full line-clamp-2 break-words text-xs font-medium leading-snug text-high">
                                          {childDisplayTitle}
                                        </span>

                                        {(() => {
                                          const childUsage = issueUsageById.get(
                                            child.id
                                          );
                                          const limits =
                                            projectTokenUsage?.limits;
                                          if (
                                            !childUsage ||
                                            !limits ||
                                            (childUsage.crew_used_tokens <= 0 &&
                                              childUsage.card_used_tokens <= 0)
                                          ) {
                                            return null;
                                          }
                                          const crewTier = getBudgetAlertTier(
                                            childUsage.crew_used_tokens,
                                            limits.crew_tokens
                                          );
                                          const cardTier = getBudgetAlertTier(
                                            childUsage.card_used_tokens,
                                            limits.card_tokens
                                          );
                                          const isCrit =
                                            crewTier === 'exhausted100' ||
                                            crewTier === 'critical95' ||
                                            cardTier === 'exhausted100' ||
                                            cardTier === 'critical95';
                                          const isWarn =
                                            crewTier === 'warning80' ||
                                            cardTier === 'warning80';
                                          return (
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                void ProjectTokenUsageDialog.show(
                                                  {
                                                    projectId,
                                                    projectName,
                                                    focusIssueId: child.id,
                                                  }
                                                );
                                              }}
                                              onMouseDown={(e) =>
                                                e.stopPropagation()
                                              }
                                              onPointerDown={(e) =>
                                                e.stopPropagation()
                                              }
                                              className={cn(
                                                'self-start inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-ibm-plex-mono text-[10px] tabular-nums transition-colors cursor-pointer',
                                                isCrit
                                                  ? 'border-error/45 bg-error/10 text-error'
                                                  : isWarn
                                                    ? 'border-amber-500/45 bg-amber-500/10 text-amber-300'
                                                    : 'border-border/70 bg-primary/50 text-low hover:text-normal'
                                              )}
                                            >
                                              <span>
                                                {limits.crew_tokens > 0
                                                  ? `${formatCompactTokens(childUsage.crew_used_tokens, locale)}/${formatCompactTokens(limits.crew_tokens, locale)}`
                                                  : `24h: ${formatCompactTokens(childUsage.card_used_tokens, locale)}`}
                                              </span>
                                            </button>
                                          );
                                        })()}

                                        {(() => {
                                          const visibleChildContinuation =
                                            resolveVisibleContinuation({
                                              continuation:
                                                planRuns?.[child.id]
                                                  ?.continuation,
                                              isTerminalStatus: childFinished,
                                              suppressAwaitingPlan:
                                                childAwaitingPlan,
                                            });
                                          if (!visibleChildContinuation) {
                                            return null;
                                          }
                                          return (
                                            <CaptainContinuationStrip
                                              summary={
                                                planRuns?.[child.id]
                                                  ?.review_summary
                                              }
                                              continuation={
                                                visibleChildContinuation
                                              }
                                              compact
                                              onAction={
                                                handleContinuationAction
                                              }
                                            />
                                          );
                                        })()}
                                        {childPrimaryWs?.isRunning && (
                                          <div className="flex items-center justify-between gap-2 text-[10px] text-sky-300">
                                            <span className="flex items-center gap-1 truncate">
                                              {childPrimaryWs.hasPendingApproval ? (
                                                <>
                                                  <HandIcon
                                                    className="size-3 text-brand shrink-0"
                                                    weight="fill"
                                                  />
                                                  <span>Chờ duyệt quyền</span>
                                                </>
                                              ) : (
                                                <>
                                                  <span className="size-1.5 rounded-full bg-sky-400 animate-pulse shrink-0" />
                                                  <span className="truncate">
                                                    {[
                                                      childLive?.executor ??
                                                        'Agent',
                                                      'đang chạy',
                                                      childLive?.context_percent !=
                                                      null
                                                        ? `Ctx ${childLive.context_percent}%`
                                                        : null,
                                                    ]
                                                      .filter(Boolean)
                                                      .join(' · ')}
                                                  </span>
                                                </>
                                              )}
                                            </span>
                                            {childPrimaryWs.filesChanged >
                                              0 && (
                                              <span className="font-ibm-plex-mono text-low shrink-0">
                                                {childPrimaryWs.filesChanged}{' '}
                                                files
                                              </span>
                                            )}
                                          </div>
                                        )}

                                        {childAwaitingPlan && (
                                          <div
                                            className="mt-1 flex items-center justify-between gap-2 border-t border-amber-500/20 pt-1.5"
                                            onClick={(e) => e.stopPropagation()}
                                            onMouseDown={(e) =>
                                              e.stopPropagation()
                                            }
                                            onPointerDown={(e) =>
                                              e.stopPropagation()
                                            }
                                          >
                                            <span className="truncate text-[11px] text-amber-200/80">
                                              {childPlanMeta?.workspace
                                                ? `Plan sẵn sàng duyệt (${childPlanMeta.workspace.slice(0, 8)})`
                                                : 'Plan sẵn sàng duyệt'}
                                            </span>
                                            <div className="flex shrink-0 items-center gap-1.5">
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  setPlanReviewModalIssue({
                                                    id: child.id,
                                                    simpleId: child.simple_id,
                                                    title: child.title,
                                                    workspaceId:
                                                      childPlanMeta?.workspace ??
                                                      childPrimaryWs?.localWorkspaceId ??
                                                      undefined,
                                                  });
                                                }}
                                                className="inline-flex h-6 shrink-0 items-center rounded bg-brand px-2.5 text-[11px] font-semibold text-on-brand hover:bg-brand-hover transition-colors"
                                              >
                                                Xem &amp; Duyệt Plan
                                              </button>
                                            </div>
                                          </div>
                                        )}

                                        {childInReviewReady &&
                                          childPrimaryWs?.localWorkspaceId &&
                                          childLocalWs && (
                                            <div
                                              className="mt-0.5 flex items-center justify-end"
                                              onClick={(e) =>
                                                e.stopPropagation()
                                              }
                                              onMouseDown={(e) =>
                                                e.stopPropagation()
                                              }
                                              onPointerDown={(e) =>
                                                e.stopPropagation()
                                              }
                                            >
                                              <InReviewApprovalPopup
                                                compactLabel
                                                issue={child}
                                                projectId={projectId}
                                                workspaceId={
                                                  childPrimaryWs.localWorkspaceId
                                                }
                                                branch={childLocalWs.branch}
                                                hasCodeChanges={
                                                  childPrimaryWs.filesChanged >
                                                  0
                                                }
                                                workspaces={childWorkspaces}
                                                targetIssueKey={
                                                  childTargetsParent
                                                    ? (childPrimaryWs.targetWorkspaceIssueKey ??
                                                      issue.simple_id)
                                                    : childPrimaryWs.targetWorkspaceIssueKey
                                                }
                                                onOpenWorkspace={(wsId) =>
                                                  openIssueWorkspace(
                                                    child.id,
                                                    wsId
                                                  )
                                                }
                                                onApprovedWithoutChanges={
                                                  doneStatusId
                                                    ? () => {
                                                        updateIssue(child.id, {
                                                          status_id:
                                                            doneStatusId,
                                                        });
                                                      }
                                                    : undefined
                                                }
                                                onMerged={
                                                  doneStatusId
                                                    ? () => {
                                                        updateIssue(child.id, {
                                                          status_id:
                                                            doneStatusId,
                                                        });
                                                      }
                                                    : undefined
                                                }
                                              />
                                            </div>
                                          )}
                                      </div>
                                    );
                                  })}
                                  {expansionOverride !== 'all' &&
                                    subIssueChildren.length >
                                      visibleInlineSubIssues.length && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setSubIssueExpansionOverrides(
                                            (prev) => ({
                                              ...prev,
                                              [issue.id]: 'all',
                                            })
                                          );
                                        }}
                                        onMouseDown={(e) => e.stopPropagation()}
                                        onPointerDown={(e) =>
                                          e.stopPropagation()
                                        }
                                        className="self-start rounded px-1.5 py-0.5 text-[11px] font-medium text-low hover:bg-secondary hover:text-normal transition-colors"
                                      >
                                        Xem thêm{' '}
                                        {subIssueChildren.length -
                                          visibleInlineSubIssues.length}{' '}
                                        issue con khác…
                                      </button>
                                    )}
                                </div>
                              )}
                              {cardPlanWorkflowStatus === 'captain_review' && (
                                <div
                                  className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-indigo-500/35 bg-indigo-500/10 px-2.5 py-1.5"
                                  onClick={(e) => e.stopPropagation()}
                                  onMouseDown={(e) => e.stopPropagation()}
                                  onPointerDown={(e) => e.stopPropagation()}
                                >
                                  <span className="truncate text-xs font-medium text-indigo-200">
                                    Captain đang rà plan…
                                  </span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setPlanReviewModalIssue({
                                        id: issue.id,
                                        simpleId: issue.simple_id,
                                        title: issue.title,
                                        workspaceId:
                                          planWorkflow?.workspace ??
                                          issueWorkspaces[0]
                                            ?.localWorkspaceId ??
                                          undefined,
                                      });
                                    }}
                                    className="shrink-0 rounded border border-indigo-400/40 bg-indigo-500/15 px-2 py-0.5 text-xs font-semibold text-indigo-100 hover:bg-indigo-500/25 transition-colors"
                                  >
                                    Xem
                                  </button>
                                </div>
                              )}
                              {cardPlanWorkflowStatus ===
                                'awaiting_approval' && (
                                <div
                                  className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5"
                                  onClick={(e) => e.stopPropagation()}
                                  onMouseDown={(e) => e.stopPropagation()}
                                  onPointerDown={(e) => e.stopPropagation()}
                                >
                                  <span className="truncate text-xs font-medium text-amber-200">
                                    Plan sẵn sàng duyệt
                                  </span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setPlanReviewModalIssue({
                                        id: issue.id,
                                        simpleId: issue.simple_id,
                                        title: issue.title,
                                        workspaceId:
                                          planWorkflow?.workspace ??
                                          issueWorkspaces[0]
                                            ?.localWorkspaceId ??
                                          undefined,
                                      });
                                    }}
                                    className="inline-flex h-6 shrink-0 items-center rounded bg-brand px-2.5 text-xs font-semibold text-on-brand hover:bg-brand-hover transition-colors"
                                  >
                                    Xem &amp; Duyệt Plan
                                  </button>
                                </div>
                              )}
                              {visibleCardContinuation && (
                                <div className="mt-2">
                                  <CaptainContinuationStrip
                                    summary={
                                      planRuns?.[issue.id]?.review_summary
                                    }
                                    continuation={visibleCardContinuation}
                                    onAction={handleContinuationAction}
                                    onViewSubIssues={
                                      subIssueChildren.length > 0
                                        ? () => {
                                            if (!effectiveShowSubIssues) {
                                              setSubIssueExpansionOverrides(
                                                (prev) => ({
                                                  ...prev,
                                                  [issue.id]: 'all',
                                                })
                                              );
                                            } else {
                                              appNavigation.goToProjectIssueSubBoard(
                                                projectId,
                                                issue.id
                                              );
                                            }
                                          }
                                        : undefined
                                    }
                                  />
                                </div>
                              )}
                              {issueWorkspaces.length > 0 && (
                                <div
                                  className={cn(
                                    visibleCardContinuation ? 'mt-1.5' : 'mt-2',
                                    'flex flex-col gap-1'
                                  )}
                                >
                                  {issueWorkspaces.map((workspace) => {
                                    const live = workspace.localWorkspaceId
                                      ? liveTelemetry[
                                          workspace.localWorkspaceId
                                        ]
                                      : undefined;
                                    return (
                                      <IssueWorkspaceCard
                                        key={workspace.id}
                                        workspace={{
                                          ...workspace,
                                          executor: live?.executor ?? null,
                                          contextPercent:
                                            live?.context_percent ?? null,
                                          latestProcessStartedAt:
                                            workspace.latestProcessStartedAt ??
                                            live?.started_at,
                                        }}
                                        compact
                                        onClick={
                                          workspace.localWorkspaceId
                                            ? () =>
                                                openIssueWorkspace(
                                                  issue.id,
                                                  workspace.localWorkspaceId!
                                                )
                                            : undefined
                                        }
                                        showOwner={false}
                                        showStatusBadge={false}
                                        showNoPrText={false}
                                        showBasePill={
                                          issueWorkspaces.length >= 2 ||
                                          !!workspace.targetBranch?.startsWith(
                                            'hivedeck/verify/'
                                          )
                                        }
                                        parentLabel={(() => {
                                          const baseParentLabel =
                                            workspace.parentWorkspaceId
                                              ? (() => {
                                                  const pIdx =
                                                    issueWorkspaces.findIndex(
                                                      (w) =>
                                                        (w.localWorkspaceId ??
                                                          w.id) ===
                                                        workspace.parentWorkspaceId
                                                    );
                                                  return pIdx >= 0
                                                    ? `từ #${pIdx + 1}`
                                                    : undefined;
                                                })()
                                              : undefined;
                                          const isPlanOwner =
                                            issueWorkspaces.length >= 2 &&
                                            Boolean(planWorkflow?.workspace) &&
                                            workspace.localWorkspaceId ===
                                              planWorkflow?.workspace;
                                          if (isPlanOwner) {
                                            return baseParentLabel
                                              ? `📌 Plan · ${baseParentLabel}`
                                              : '📌 Plan';
                                          }
                                          return baseParentLabel;
                                        })()}
                                        pipelineStage={
                                          workspace.currentPipelineStage
                                        }
                                        pipelineTotal={pipelineStages.length}
                                      />
                                    );
                                  })}
                                </div>
                              )}
                              {archivedWorkspaceItems.length > 0 && (
                                <ArchivedWorkspacesChip
                                  items={archivedWorkspaceItems}
                                  onOpen={(wsId) =>
                                    openIssueWorkspace(issue.id, wsId)
                                  }
                                />
                              )}
                              {(() => {
                                const isDoneOrCancelled =
                                  isDoneStatus(status) ||
                                  isCancelledStatusName(status.name);
                                const restoreTargetStatusId =
                                  sortedStatuses.find(
                                    (s) =>
                                      !isDoneStatus(s) &&
                                      !isCancelledStatusName(s.name)
                                  )?.id;
                                const showQuickDispatch =
                                  !isDoneOrCancelled &&
                                  issue.status_id !== reviewStatusId &&
                                  issueWorkspaces.length === 0 &&
                                  dispatchWorkspaces.length > 0;
                                const primaryInReviewWs =
                                  issue.status_id === reviewStatusId
                                    ? (inReviewGitWorkspace ??
                                      issueWorkspaces[0])
                                    : undefined;
                                const singleInReviewWs = primaryInReviewWs;
                                const singleDiffWs =
                                  issue.status_id === reviewStatusId
                                    ? primaryInReviewWs?.localWorkspaceId &&
                                      primaryInReviewWs.filesChanged > 0
                                      ? primaryInReviewWs
                                      : undefined
                                    : isDoneStatus(status)
                                      ? issueWorkspaces.find(
                                          (w) =>
                                            w.localWorkspaceId &&
                                            w.filesChanged > 0
                                        )
                                      : undefined;
                                const hasOpenWorkspaceBtn =
                                  !!singleInReviewWs?.localWorkspaceId;
                                const hasInReviewApproval = Boolean(
                                  inReviewGitWorkspace?.localWorkspaceId &&
                                    inReviewGitLocalWorkspace
                                );
                                const hasLockedEpicSubIssues = Boolean(
                                  issue.status_id === reviewStatusId &&
                                    !hasInReviewApproval &&
                                    cardOpenSubIssues.length > 0
                                );
                                const isCompletedWithoutMerge =
                                  isDoneStatus(status) &&
                                  !isCancelledStatusName(status.name) &&
                                  issue.approval_scope === 'issue';

                                if (
                                  !showQuickDispatch &&
                                  !hasOpenWorkspaceBtn &&
                                  !hasInReviewApproval &&
                                  !hasLockedEpicSubIssues &&
                                  !singleDiffWs &&
                                  !isCompletedWithoutMerge &&
                                  !(isDoneOrCancelled && restoreTargetStatusId)
                                ) {
                                  return null;
                                }
                                return (
                                  <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-border/70 pt-2 min-w-0">
                                    {inReviewGitWorkspace?.localWorkspaceId &&
                                      inReviewGitLocalWorkspace && (
                                        <InReviewApprovalPopup
                                          issue={issue}
                                          projectId={projectId}
                                          workspaceId={
                                            inReviewGitWorkspace.localWorkspaceId
                                          }
                                          branch={
                                            inReviewGitLocalWorkspace.branch
                                          }
                                          hasCodeChanges={
                                            inReviewGitWorkspace.filesChanged >
                                            0
                                          }
                                          workspaces={issueWorkspaces}
                                          targetIssueKey={
                                            inReviewGitWorkspace.targetWorkspaceIssueKey
                                          }
                                          openSubIssues={cardOpenSubIssues}
                                          readyStackedSubIssueCount={
                                            readyStackedSubIssueCount
                                          }
                                          onOpenIssue={openIssue}
                                          onOpenWorkspace={(wsId) =>
                                            openIssueWorkspace(issue.id, wsId)
                                          }
                                          onApprovedWithoutChanges={
                                            doneStatusId
                                              ? () => {
                                                  updateIssue(issue.id, {
                                                    status_id: doneStatusId,
                                                  });
                                                }
                                              : undefined
                                          }
                                          onMerged={
                                            doneStatusId
                                              ? () => {
                                                  updateIssue(issue.id, {
                                                    status_id: doneStatusId,
                                                  });
                                                }
                                              : undefined
                                          }
                                        />
                                      )}
                                    {hasLockedEpicSubIssues && (
                                      <span
                                        className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded border border-amber-500/45 bg-amber-500/15 px-2.5 text-xs font-semibold text-amber-200"
                                        title="Hoàn tất các issue con trước khi hoàn thành thẻ cha"
                                      >
                                        <LockSimpleIcon
                                          className="size-3.5 shrink-0"
                                          weight="bold"
                                        />
                                        Chờ {cardOpenSubIssues.length} issue con
                                      </span>
                                    )}
                                    {isCompletedWithoutMerge && (
                                      <span
                                        className="inline-flex min-h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded border border-emerald-500/30 bg-emerald-500/15 px-2 text-xs font-medium text-emerald-300"
                                        title="Thẻ đã hoàn thành không qua git merge"
                                      >
                                        <CheckIcon
                                          className="size-3.5"
                                          weight="bold"
                                        />
                                        Đã hoàn thành
                                      </span>
                                    )}
                                    {isDoneOrCancelled &&
                                      restoreTargetStatusId && (
                                        <button
                                          type="button"
                                          onMouseDown={(event) =>
                                            event.stopPropagation()
                                          }
                                          onPointerDown={(event) =>
                                            event.stopPropagation()
                                          }
                                          onClick={(event) => {
                                            event.stopPropagation();
                                            updateIssue(issue.id, {
                                              status_id: restoreTargetStatusId,
                                            });
                                          }}
                                          className={cn(
                                            'min-h-7 rounded border px-2.5 text-xs font-medium transition-colors',
                                            isCancelledStatusName(status.name)
                                              ? 'border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                                              : 'border-border bg-secondary/70 text-normal hover:text-high hover:bg-secondary'
                                          )}
                                        >
                                          {isCancelledStatusName(status.name)
                                            ? 'Restore'
                                            : 'Reopen'}
                                        </button>
                                      )}
                                    {singleDiffWs?.localWorkspaceId && (
                                      <button
                                        type="button"
                                        onMouseDown={(event) =>
                                          event.stopPropagation()
                                        }
                                        onPointerDown={(event) =>
                                          event.stopPropagation()
                                        }
                                        onClick={(event) => {
                                          event.stopPropagation();
                                          setDiffTarget({
                                            issueId: issue.id,
                                            issueKey: issue.simple_id,
                                            issueTitle: issue.title,
                                            workspaceId:
                                              singleDiffWs.localWorkspaceId!,
                                            workspaceName: singleDiffWs.name,
                                            workspaces: issueWorkspaces,
                                          });
                                        }}
                                        className="min-h-7 rounded border border-border bg-secondary/70 px-2.5 text-xs font-medium text-normal transition-colors hover:bg-secondary hover:text-high"
                                      >
                                        View diff
                                      </button>
                                    )}
                                    {hasOpenWorkspaceBtn &&
                                      (() => {
                                        const leafTips = issueWorkspaces.filter(
                                          (w) =>
                                            w.isLeafTip !== false &&
                                            Boolean(w.localWorkspaceId)
                                        );
                                        if (leafTips.length >= 2) {
                                          return (
                                            <DropdownMenu>
                                              <DropdownMenuTrigger asChild>
                                                <button
                                                  type="button"
                                                  onMouseDown={(event) =>
                                                    event.stopPropagation()
                                                  }
                                                  onPointerDown={(event) =>
                                                    event.stopPropagation()
                                                  }
                                                  onClick={(event) =>
                                                    event.stopPropagation()
                                                  }
                                                  className="min-h-7 rounded border border-border bg-secondary/70 px-2.5 text-xs font-medium text-normal transition-colors hover:bg-secondary hover:text-high"
                                                >
                                                  {t('tasks:followUp.title', {
                                                    defaultValue: 'Chạy tiếp',
                                                  })}{' '}
                                                  ▾
                                                </button>
                                              </DropdownMenuTrigger>
                                              <DropdownMenuContent align="end">
                                                {leafTips.map((tip) => (
                                                  <DropdownMenuItem
                                                    key={tip.id}
                                                    onClick={(event) => {
                                                      event.stopPropagation();
                                                      openIssueWorkspace(
                                                        issue.id,
                                                        tip.localWorkspaceId!
                                                      );
                                                    }}
                                                  >
                                                    {tip.name ??
                                                      tip.branch ??
                                                      'Workspace'}
                                                  </DropdownMenuItem>
                                                ))}
                                              </DropdownMenuContent>
                                            </DropdownMenu>
                                          );
                                        }
                                        const targetFollowUpId =
                                          leafTips[0]?.localWorkspaceId ??
                                          singleInReviewWs!.localWorkspaceId!;
                                        return (
                                          <button
                                            type="button"
                                            onMouseDown={(event) =>
                                              event.stopPropagation()
                                            }
                                            onPointerDown={(event) =>
                                              event.stopPropagation()
                                            }
                                            onClick={(event) => {
                                              event.stopPropagation();
                                              openIssueWorkspace(
                                                issue.id,
                                                targetFollowUpId
                                              );
                                            }}
                                            className="min-h-7 rounded border border-border bg-secondary/70 px-2.5 text-xs font-medium text-normal transition-colors hover:bg-secondary hover:text-high"
                                          >
                                            {t('tasks:followUp.title', {
                                              defaultValue: 'Chạy tiếp',
                                            })}
                                          </button>
                                        );
                                      })()}
                                    {showQuickDispatch && (
                                      <KanbanWorkspaceDispatch
                                        className="min-w-[160px] flex-1"
                                        workspaces={dispatchWorkspaces}
                                        currentWorkspaceIds={
                                          workspaceIdsShownOnCard
                                        }
                                        issueStatusIsDone={false}
                                        currentProjectId={projectId}
                                        onDispatch={(workspaceId) =>
                                          handleDispatchIssueToWorkspace(
                                            issue.id,
                                            workspaceId
                                          )
                                        }
                                        onLink={(workspaceId) =>
                                          handleLinkIssueWorkspace(
                                            issue.id,
                                            workspaceId
                                          )
                                        }
                                      />
                                    )}
                                  </div>
                                );
                              })()}
                            </KanbanCard>
                          );
                        })}
                        {remainingCount > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setColumnLimits((prev) => ({
                                ...prev,
                                [status.id]: limit + 25,
                              }))
                            }
                            className="mt-1 w-full rounded-md border border-border/70 bg-secondary/40 py-2 text-xs font-medium text-low hover:bg-secondary hover:text-normal transition-colors"
                          >
                            Hiển thị thêm (còn {remainingCount} thẻ)…
                          </button>
                        )}
                      </KanbanCards>
                    </KanbanBoard>
                  );
                })}
              </KanbanProvider>
            </div>
          </FlipBoard>
        )
      ) : (
        <div className="flex-1 overflow-y-auto px-double">
          <KanbanProvider className="!block !w-full">
            <DragDropContext onDragEnd={handleLegacyListDragEnd}>
              <IssueListView
                statuses={listViewStatuses}
                items={items}
                issueMap={listIssueMap}
                getTagObjectsForIssue={getTagObjectsForIssue}
                getResolvedRelationshipsForIssue={
                  getResolvedRelationshipsForIssue
                }
                getSubIssuesForIssue={getSubIssuesForIssue}
                renderIssueExtraBadges={renderIssueExtraBadges}
                onRelationshipClick={focusAndOpenIssue}
                onIssueClick={handleCardClick}
                selectedIssueId={selectedKanbanIssueId}
                selectedIssueIds={selectedIssueIds}
                isMultiSelectActive={isMultiSelectActive}
                onIssueCheckboxChange={handleCheckboxChange}
              />
            </DragDropContext>
          </KanbanProvider>
        </div>
      )}

      {isMultiSelectActive && <BulkActionBarContainer projectId={projectId} />}

      <KanbanDiffDialog
        target={diffTarget}
        onOpenChange={(open) => {
          if (!open) setDiffTarget(null);
        }}
        onOpenWorkspace={(issueId, wsId) => {
          useUiPreferencesStore.getState().setWorkspacePanelState(wsId, {
            rightMainPanelMode: RIGHT_MAIN_PANEL_MODES.CHANGES,
          });
          openIssueWorkspace(issueId, wsId);
        }}
      />
      {planReviewModalIssue && (
        <PlanReview
          key={planReviewModalIssue.id}
          issue={planReviewModalIssue.id}
          label={planReviewModalIssue.simpleId}
          title={planReviewModalIssue.title}
          workspaceId={planReviewModalIssue.workspaceId}
          vi={isVi}
          variant="modal_only"
          openInitially
          onOpenWorkbench={(wsId, issId) => {
            openInWorkbench(wsId, {
              type: 'artifact',
              issueId: issId,
              path: `${wsId}/plan.md`,
              name: 'plan.md',
            });
            openIssueWorkspace(issId, wsId);
          }}
          onClose={() => setPlanReviewModalIssue(null)}
        />
      )}
    </div>
  );
}
