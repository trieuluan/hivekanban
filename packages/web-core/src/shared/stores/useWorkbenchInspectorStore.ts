import type { PlanMockupSnapshot } from '@/shared/components/PlanMockup';
import { create } from 'zustand';
import {
  RIGHT_MAIN_PANEL_MODES,
  useUiPreferencesStore,
} from '@/shared/stores/useUiPreferencesStore';
import { useBrowserTabsStore } from '@/shared/stores/useBrowserTabsStore';
import { useWorkspaceDiffStore } from '@/shared/stores/useWorkspaceDiffStore';
import { workspaceFileImageUrl } from '@/shared/lib/imagePath';
import { isPlanArtifactPath } from '@/shared/lib/planWorkflow';
import type { PlanMilestoneItem } from '@/shared/lib/planMilestones';
import type { BackgroundTaskGroup } from '@/shared/lib/backgroundTasks';
import type { WorkspacePlanExecutionSummary } from '@/shared/lib/planLifecycle';

export type WorkbenchInspectorKind =
  | 'plan_mockup'
  | 'artifact'
  | 'file'
  | 'image'
  | 'subagent'
  | 'todos'
  | 'bg_task';

export interface TodoChecklistSnapshot {
  key: string;
  timestamp?: string | null;
  toolName: string;
  todos: Array<{
    content: string;
    status: string;
    priority: string | null;
  }>;
}

export interface TodoInspectorPayload {
  expansionKey: string;
  todos: Array<{
    content: string;
    status: string;
    priority: string | null;
  }>;
  snapshots?: TodoChecklistSnapshot[];
  sessionId?: string;
}

export interface SubagentInspectorPayload {
  expansionKey: string;
  description: string;
  subagentType?: string | null;
  status: 'running' | 'success' | 'failed' | 'timed_out';
  steps?: Array<{
    id: string;
    kind: string;
    label: string;
    target: string | null;
    status: string | null;
  }> | null;
  resultContent?: string | null;
  sessionId?: string;
}

export interface WorkbenchInspectorTab {
  id: string;
  kind: WorkbenchInspectorKind;
  title: string;
  path: string;
  issueId?: string;
  sessionId?: string;
  imageUrl?: string;
  mime?: string;
  sizeBytes?: number;
  lineStart?: number;
  lineEnd?: number;
  codeSubMode?: 'diff' | 'code';
  docSubMode?: 'rendered' | 'raw';
  inlineContent?: string;
  isPlanDoc?: boolean;
  planApprovalId?: string;
  planExecutionProcessId?: string;
  planStatus?: 'pending_approval' | 'approved' | 'handed_off';
  planMilestones?: PlanMilestoneItem[];
  planVersion?: number;
  mockup?: PlanMockupSnapshot;
  activeMilestoneKey?: string;
  subagent?: SubagentInspectorPayload;
  todos?: TodoInspectorPayload;
  bgTask?: BackgroundTaskGroup;
  activeBgEventKey?: string;
}

export type WorkbenchOpenAction =
  | {
      type: 'artifact';
      planVersion?: number;
      issueId: string;
      path: string;
      name?: string;
      mime?: string;
      sizeBytes?: number;
      lineStart?: number;
      lineEnd?: number;
    }
  | {
      type: 'file';
      path: string;
      title?: string;
      sessionId?: string;
      lineStart?: number;
      lineEnd?: number;
      hasDiff?: boolean;
      preferCode?: boolean;
    }
  | {
      type: 'image';
      imageUrl: string;
      title?: string;
      path?: string;
      mime?: string;
      sizeBytes?: number;
    }
  | {
      type: 'plan';
      id?: string;
      title?: string;
      path?: string;
      issueId?: string;
      sessionId?: string;
      inlineContent?: string;
      planApprovalId?: string;
      planExecutionProcessId?: string;
      planStatus?: 'pending_approval' | 'approved' | 'handed_off';
      planMilestones?: PlanMilestoneItem[];
      planVersion?: number;
      activeMilestoneKey?: string;
    }
  | {
      type: 'subagent';
      payload: SubagentInspectorPayload;
    }
  | {
      type: 'todos';
      payload: TodoInspectorPayload;
    }
  | {
      type: 'bg_task';
      payload: BackgroundTaskGroup;
      activeEventKey?: string;
      sessionId?: string;
    };

const EMPTY_TABS: WorkbenchInspectorTab[] = [];

function baseName(pathOrName: string): string {
  const clean = pathOrName.split(/[?#]/)[0] ?? pathOrName;
  const parts = clean.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? clean;
}

export function canonicalPlanTabId(workspaceId: string): string {
  return `plan:${workspaceId}`;
}

export function isSyntheticInlinePlanPath(path: string | undefined): boolean {
  if (!path) return true;
  const trimmed = path.trim();
  return (
    trimmed === '' || trimmed === 'plan.md' || trimmed === 'inline-plan-flow.md'
  );
}

export function isImageFileOrMime(nameOrPath: string, mime?: string): boolean {
  if (mime?.startsWith('image/') && !mime.includes('svg')) return true;
  return /\.(png|jpe?g|gif|webp|avif|bmp|ico|tiff?)$/i.test(nameOrPath);
}

interface WorkbenchInspectorState {
  tabsByWorkspace: Record<string, WorkbenchInspectorTab[]>;
  activeTabIdByWorkspace: Record<string, string>;
  folderExplorerOpenByWorkspace: Record<string, boolean>;
  planExecutionByWorkspace: Record<string, WorkspacePlanExecutionSummary>;
  openInspectorTab: (
    workspaceId: string,
    tab: Omit<WorkbenchInspectorTab, 'id'> & { id?: string }
  ) => string;
  closeInspectorTab: (workspaceId: string, tabId: string) => void;
  setActiveInspectorTab: (workspaceId: string, tabId: string | null) => void;
  openFolderExplorer: (workspaceId: string) => void;
  closeFolderExplorer: (workspaceId: string) => void;
  updateInspectorTab: (
    workspaceId: string,
    tabId: string,
    patch: Partial<WorkbenchInspectorTab>
  ) => void;
  setWorkspacePlanExecutionSummary: (
    workspaceId: string,
    summary: WorkspacePlanExecutionSummary
  ) => void;
}

export const useWorkbenchInspectorStore = create<WorkbenchInspectorState>(
  (set, get) => ({
    tabsByWorkspace: {},
    activeTabIdByWorkspace: {},
    folderExplorerOpenByWorkspace: {},
    planExecutionByWorkspace: {},

    openInspectorTab: (workspaceId, tabInput) => {
      const canonicalId = canonicalPlanTabId(workspaceId);
      const isPlanTabInput = Boolean(
        tabInput.isPlanDoc ||
          tabInput.id === canonicalId ||
          tabInput.id?.startsWith('plan-flow:') ||
          (tabInput.kind === 'artifact' && isPlanArtifactPath(tabInput.path))
      );
      const id = isPlanTabInput
        ? canonicalId
        : (tabInput.id ??
          (tabInput.kind === 'artifact'
            ? `artifact:${tabInput.issueId ?? workspaceId}:${tabInput.path}`
            : tabInput.kind === 'image'
              ? `image:${tabInput.imageUrl ?? tabInput.path}`
              : `file:${tabInput.path}`));
      const current = get().tabsByWorkspace[workspaceId] ?? EMPTY_TABS;
      const existing = current.find(
        (t) =>
          t.id === id ||
          (isPlanTabInput && (t.isPlanDoc || t.id.startsWith('plan-flow:')))
      );

      if (existing) {
        set((s) => {
          const list = s.tabsByWorkspace[workspaceId] ?? EMPTY_TABS;
          let replaced = false;
          const nextList: WorkbenchInspectorTab[] = [];
          for (const t of list) {
            const matchesPlan =
              isPlanTabInput && (t.isPlanDoc || t.id.startsWith('plan-flow:'));
            if (t.id === id || t.id === existing.id || matchesPlan) {
              if (replaced) continue;
              replaced = true;
              if (isPlanTabInput) {
                const mergedPath = !isSyntheticInlinePlanPath(tabInput.path)
                  ? tabInput.path
                  : !isSyntheticInlinePlanPath(t.path)
                    ? t.path
                    : 'plan.md';
                const mergedTitle = 'Kế hoạch';
                nextList.push({
                  ...t,
                  ...tabInput,
                  id,
                  isPlanDoc: true,
                  path: mergedPath,
                  title: mergedTitle,
                  issueId: tabInput.issueId ?? t.issueId,
                  sessionId: tabInput.sessionId ?? t.sessionId,
                  inlineContent: tabInput.inlineContent ?? t.inlineContent,
                  planApprovalId: tabInput.planApprovalId,
                  planExecutionProcessId: tabInput.planExecutionProcessId,
                  planStatus: tabInput.planStatus ?? t.planStatus,
                  planVersion: tabInput.planVersion,
                  planMilestones: tabInput.planMilestones ?? t.planMilestones,
                  activeMilestoneKey: tabInput.activeMilestoneKey,
                  mime: tabInput.mime ?? t.mime,
                  sizeBytes: tabInput.sizeBytes ?? t.sizeBytes,
                  codeSubMode: tabInput.codeSubMode ?? t.codeSubMode,
                  docSubMode: tabInput.docSubMode ?? t.docSubMode,
                });
              } else {
                nextList.push({
                  ...t,
                  ...tabInput,
                  id,
                  // Preserve existing sub-mode unless explicitly overridden by caller
                  codeSubMode: tabInput.codeSubMode ?? t.codeSubMode,
                  docSubMode: tabInput.docSubMode ?? t.docSubMode,
                });
              }
            } else {
              nextList.push(t);
            }
          }
          return {
            tabsByWorkspace: {
              ...s.tabsByWorkspace,
              [workspaceId]: nextList,
            },
            activeTabIdByWorkspace: {
              ...s.activeTabIdByWorkspace,
              [workspaceId]: id,
            },
          };
        });
      } else {
        const nextPath = isPlanTabInput
          ? !isSyntheticInlinePlanPath(tabInput.path)
            ? tabInput.path
            : 'plan.md'
          : tabInput.path;
        const nextTitle = isPlanTabInput ? 'Kế hoạch' : tabInput.title;
        const nextTab: WorkbenchInspectorTab = {
          ...tabInput,
          id,
          path: nextPath,
          title: nextTitle,
          ...(isPlanTabInput ? { isPlanDoc: true } : {}),
        };
        set((s) => ({
          tabsByWorkspace: {
            ...s.tabsByWorkspace,
            [workspaceId]: [
              ...(s.tabsByWorkspace[workspaceId] ?? EMPTY_TABS),
              nextTab,
            ],
          },
          activeTabIdByWorkspace: {
            ...s.activeTabIdByWorkspace,
            [workspaceId]: id,
          },
        }));
      }

      useUiPreferencesStore
        .getState()
        .openAuxiliaryTab(RIGHT_MAIN_PANEL_MODES.INSPECTOR, workspaceId);

      return id;
    },

    closeInspectorTab: (workspaceId, tabId) => {
      const current = get().tabsByWorkspace[workspaceId] ?? EMPTY_TABS;
      const idx = current.findIndex((t) => t.id === tabId);
      if (idx < 0) return;

      const remaining = current.filter((t) => t.id !== tabId);
      const currentActive = get().activeTabIdByWorkspace[workspaceId];
      const nextActive =
        currentActive === tabId
          ? ((current[idx].kind === 'plan_mockup'
              ? remaining.find(
                  (t) => t.isPlanDoc && t.issueId === current[idx].issueId
                )?.id
              : undefined) ??
            remaining[Math.min(idx, Math.max(remaining.length - 1, 0))]?.id ??
            '')
          : currentActive;

      set((s) => ({
        tabsByWorkspace: {
          ...s.tabsByWorkspace,
          [workspaceId]: remaining,
        },
        activeTabIdByWorkspace: {
          ...s.activeTabIdByWorkspace,
          [workspaceId]: nextActive,
        },
      }));

      if (
        remaining.length === 0 &&
        !get().folderExplorerOpenByWorkspace[workspaceId]
      ) {
        useUiPreferencesStore
          .getState()
          .closeAuxiliaryTab(RIGHT_MAIN_PANEL_MODES.INSPECTOR, workspaceId);
      }
    },

    setActiveInspectorTab: (workspaceId, tabId) => {
      set((s) => ({
        activeTabIdByWorkspace: {
          ...s.activeTabIdByWorkspace,
          [workspaceId]: tabId ?? '',
        },
      }));
      useUiPreferencesStore
        .getState()
        .openAuxiliaryTab(RIGHT_MAIN_PANEL_MODES.INSPECTOR, workspaceId);
    },

    openFolderExplorer: (workspaceId) => {
      set((s) => ({
        folderExplorerOpenByWorkspace: {
          ...s.folderExplorerOpenByWorkspace,
          [workspaceId]: true,
        },
        activeTabIdByWorkspace: {
          ...s.activeTabIdByWorkspace,
          [workspaceId]: '',
        },
      }));
      useUiPreferencesStore
        .getState()
        .openAuxiliaryTab(RIGHT_MAIN_PANEL_MODES.INSPECTOR, workspaceId);
    },

    closeFolderExplorer: (workspaceId) => {
      const tabs = get().tabsByWorkspace[workspaceId] ?? EMPTY_TABS;
      const currentActive = get().activeTabIdByWorkspace[workspaceId];
      const nextActive =
        currentActive === '' ? (tabs[0]?.id ?? '') : (currentActive ?? '');

      set((s) => ({
        folderExplorerOpenByWorkspace: {
          ...s.folderExplorerOpenByWorkspace,
          [workspaceId]: false,
        },
        activeTabIdByWorkspace: {
          ...s.activeTabIdByWorkspace,
          [workspaceId]: nextActive,
        },
      }));

      if (tabs.length === 0) {
        useUiPreferencesStore
          .getState()
          .closeAuxiliaryTab(RIGHT_MAIN_PANEL_MODES.INSPECTOR, workspaceId);
      }
    },

    updateInspectorTab: (workspaceId, tabId, patch) => {
      set((s) => ({
        tabsByWorkspace: {
          ...s.tabsByWorkspace,
          [workspaceId]: (s.tabsByWorkspace[workspaceId] ?? EMPTY_TABS).map(
            (t) => (t.id === tabId ? { ...t, ...patch } : t)
          ),
        },
      }));
    },

    setWorkspacePlanExecutionSummary: (workspaceId, summary) => {
      const prev = get().planExecutionByWorkspace[workspaceId];
      if (
        prev &&
        prev.totalSteps === summary.totalSteps &&
        prev.completedSteps === summary.completedSteps &&
        prev.activeStepTitle === summary.activeStepTitle &&
        prev.hasExecutionWorkAfterPlan === summary.hasExecutionWorkAfterPlan &&
        prev.hasSourceFileEditAfterPlan ===
          summary.hasSourceFileEditAfterPlan &&
        prev.latestAgentProcessStatus === summary.latestAgentProcessStatus &&
        prev.hasCompletedAgentProcess === summary.hasCompletedAgentProcess &&
        prev.todosPayload?.expansionKey === summary.todosPayload?.expansionKey
      ) {
        return;
      }
      set((s) => ({
        planExecutionByWorkspace: {
          ...s.planExecutionByWorkspace,
          [workspaceId]: summary,
        },
      }));
    },
  })
);

function fallbackCheckDiffPath(path: string): boolean {
  const diffPaths = useWorkspaceDiffStore.getState().diffPaths;
  if (diffPaths.has(path)) return true;
  for (const dp of diffPaths) {
    if (dp.endsWith('/' + path) || path.endsWith('/' + dp)) {
      return true;
    }
  }
  return false;
}

export function notifyKanbanDrawerExpand(workspaceId: string): void {
  if (
    typeof window !== 'undefined' &&
    window.location?.pathname?.startsWith('/projects/')
  ) {
    window.dispatchEvent(
      new CustomEvent('hivekanban:expand-full-workspace', {
        detail: { workspaceId },
      })
    );
  }
}

export function openInWorkbench(
  workspaceId: string,
  action: WorkbenchOpenAction
): void {
  if (!workspaceId) return;

  if (action.type === 'subagent') {
    const p = action.payload;
    const label = p.subagentType
      ? `${p.subagentType}: ${p.description}`
      : p.description;
    const title =
      label.length > 36 ? `${label.slice(0, 36)}…` : label || 'Subagent';
    useWorkbenchInspectorStore.getState().openInspectorTab(workspaceId, {
      id: `subagent:${p.expansionKey}`,
      kind: 'subagent',
      title,
      path: p.expansionKey,
      sessionId: p.sessionId,
      subagent: p,
    });
    notifyKanbanDrawerExpand(workspaceId);
    return;
  }

  if (action.type === 'todos') {
    const p = action.payload;
    const total = p.todos.length;
    const completed = p.todos.filter((t) => {
      const s = t.status.toLowerCase();
      return s === 'completed' || s === 'done';
    }).length;
    useWorkbenchInspectorStore.getState().openInspectorTab(workspaceId, {
      id: `todos:${p.sessionId ?? workspaceId}`,
      kind: 'todos',
      title: total > 0 ? `Tiến độ (${completed}/${total})` : 'Tiến độ các bước',
      path: p.expansionKey,
      sessionId: p.sessionId,
      todos: p,
    });
    notifyKanbanDrawerExpand(workspaceId);
    return;
  }

  if (action.type === 'bg_task') {
    const g = action.payload;
    useWorkbenchInspectorStore.getState().openInspectorTab(workspaceId, {
      id: `bg-task:${action.sessionId ?? workspaceId}:${g.taskKey}`,
      kind: 'bg_task',
      title: g.shortId ? `⚡ Tiến trình #${g.shortId}` : '⚡ Tiến trình nền',
      path: g.taskKey,
      sessionId: action.sessionId,
      bgTask: g,
      activeBgEventKey: action.activeEventKey,
    });
    notifyKanbanDrawerExpand(workspaceId);
    return;
  }

  if (action.type === 'artifact') {
    const filename = action.name || baseName(action.path);
    if (/\.html?$/i.test(filename) || /\.html?$/i.test(action.path)) {
      const cleanRel = action.path.replace(/^\/+/, '');
      const origin =
        typeof window !== 'undefined' ? window.location.origin : '';
      const previewUrl = `${origin}/api/artifact-preview/${workspaceId}/${cleanRel}`;
      useBrowserTabsStore.getState().createTab(workspaceId, previewUrl, {
        title: filename,
        activate: true,
        preferredScreenSize: 'desktop',
      });
      useUiPreferencesStore
        .getState()
        .openAuxiliaryTab(RIGHT_MAIN_PANEL_MODES.PREVIEW, workspaceId);
      notifyKanbanDrawerExpand(workspaceId);
      return;
    }

    const title = action.lineStart
      ? `${filename}:${action.lineStart}`
      : filename;
    const isPlan = isPlanArtifactPath(action.path);
    useWorkbenchInspectorStore.getState().openInspectorTab(workspaceId, {
      id: isPlan ? canonicalPlanTabId(workspaceId) : undefined,
      kind: 'artifact',
      title,
      path: action.path,
      planVersion: action.planVersion,
      issueId: action.issueId,
      mime: action.mime,
      sizeBytes: action.sizeBytes,
      lineStart: action.lineStart,
      lineEnd: action.lineEnd,
      docSubMode: 'rendered',
      isPlanDoc: isPlan,
    });
    notifyKanbanDrawerExpand(workspaceId);
    return;
  }

  if (action.type === 'plan') {
    const planPath =
      action.path && !isSyntheticInlinePlanPath(action.path)
        ? action.path
        : 'plan.md';
    useWorkbenchInspectorStore.getState().openInspectorTab(workspaceId, {
      id: canonicalPlanTabId(workspaceId),
      kind: 'artifact',
      title: 'Kế hoạch',
      path: planPath,
      planVersion: action.planVersion,
      issueId: action.issueId,
      sessionId: action.sessionId,
      inlineContent: action.inlineContent,
      isPlanDoc: true,
      planApprovalId: action.planApprovalId,
      planExecutionProcessId: action.planExecutionProcessId,
      planStatus: action.planStatus,
      planMilestones: action.planMilestones,
      activeMilestoneKey: action.activeMilestoneKey,
      docSubMode: 'rendered',
    });
    notifyKanbanDrawerExpand(workspaceId);
    return;
  }

  if (action.type === 'image') {
    const title = action.title || baseName(action.path || action.imageUrl);
    useWorkbenchInspectorStore.getState().openInspectorTab(workspaceId, {
      kind: 'image',
      title,
      path: action.path || title,
      imageUrl: action.imageUrl,
      mime: action.mime,
      sizeBytes: action.sizeBytes,
    });
    notifyKanbanDrawerExpand(workspaceId);
    return;
  }

  // Code / Workspace file
  const filename = action.title || baseName(action.path);
  const title = action.lineStart ? `${filename}:${action.lineStart}` : filename;

  if (
    !action.preferCode &&
    !action.lineStart &&
    isImageFileOrMime(action.path)
  ) {
    useWorkbenchInspectorStore.getState().openInspectorTab(workspaceId, {
      id: `file:${action.path}`,
      kind: 'image',
      title,
      path: action.path,
      sessionId: action.sessionId,
      imageUrl: workspaceFileImageUrl(
        workspaceId,
        action.path,
        action.sessionId
      ),
    });
    notifyKanbanDrawerExpand(workspaceId);
    return;
  }

  const hasDiff = action.hasDiff ?? fallbackCheckDiffPath(action.path);
  const codeSubMode: 'diff' | 'code' | undefined = action.preferCode
    ? 'code'
    : hasDiff
      ? 'diff'
      : undefined;

  useWorkbenchInspectorStore.getState().openInspectorTab(workspaceId, {
    kind: 'file',
    title,
    path: action.path,
    sessionId: action.sessionId,
    lineStart: action.lineStart,
    lineEnd: action.lineEnd,
    codeSubMode,
  });
  notifyKanbanDrawerExpand(workspaceId);
}
