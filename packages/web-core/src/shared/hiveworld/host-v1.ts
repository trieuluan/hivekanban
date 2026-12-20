// Runtime contract for the lazy HiveWorld package. Keep process and approval
// mutations inside the same session components as Classic.
import {
  handleApiResponse,
  projectsApi,
  workspacesApi,
  sessionsApi,
  nineRouterApi,
} from '@/shared/lib/api';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';
import { useSnapshot as useOperationsSnapshot } from '@/shared/hooks/useOperations';
import { useInvalidationSocket } from '@/shared/hooks/useInvalidationSocket';
import type { Artifact } from '@/shared/components/IssueArtifacts';

export const captainStatus = (project: string) =>
  workspacesApi.orchestratorStatus(project);
export const projectRepos = (project: string) => projectsApi.listRepos(project);
export const workspace = (id: string) => workspacesApi.get(id);
export const workspaceSessions = (id: string) => sessionsApi.getByWorkspace(id);
export const routerStatus = () => nineRouterApi.getStatus();

export function useSnapshot<T>(
  scope: 'mission' | 'resources',
  enabled: boolean
) {
  return useOperationsSnapshot<T>(scope, enabled);
}
export function useMissionUpdates(refresh: () => void, active: boolean) {
  useInvalidationSocket('/api/operations/stream/ws', refresh, active);
}
export async function artifactSummary(signal: AbortSignal) {
  return handleApiResponse<
    { issue_id: string; count: number; total: number }[]
  >(await makeLocalApiRequest('/api/artifacts/summary', { signal }));
}
export async function issueArtifacts(id: string, signal: AbortSignal) {
  return handleApiResponse<Artifact[]>(
    await makeLocalApiRequest(
      '/api/issues/' + encodeURIComponent(id) + '/artifacts',
      { signal }
    )
  );
}

export { CreateModeProvider } from '@/features/create-mode/model/CreateModeProvider';
export {
  isCancelledStatusName,
  isDoneStatus,
} from '@/features/kanban/model/useCollapsedStatuses';
export { useEntries } from '@/features/workspace-chat/model/contexts/EntriesContext';
export { useTodos } from '@/features/workspace-chat/model/hooks/useTodos';
export {
  CrewPlanBanner,
  CrewTranscript,
  RadioApprovalSlot,
  RadioPlanWorkspace,
} from '@/features/workspace-chat/ui/crewTranscript';
export {
  ArtifactLightbox,
  fileUrl,
  previewKind,
  size,
  type Artifact,
} from '@/shared/components/IssueArtifacts';
export { WorkspaceSessionPanel } from '@/pages/kanban/ProjectRightSidebarContainer';
export { CreateChatBoxContainer } from '@/shared/components/CreateChatBoxContainer';
export { PlanReview } from '@/shared/components/PlanReview';
export { useDesktopShell } from '@/shared/components/ui-new/containers/DesktopShellContext';
export { KanbanDiffDialog } from '@/shared/dialogs/kanban/KanbanDiffDialog';
export { orchestratorStatusKey } from '@/shared/dialogs/orchestrator/SpawnOrchestratorDialog';
export { SettingsDialog } from '@/shared/dialogs/settings/SettingsDialog';
export { useAppNavigation } from '@/shared/hooks/useAppNavigation';
export { artifactKey, useArtifacts } from '@/shared/hooks/useArtifacts';
export { type PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
export { useExecutionProcessesContext } from '@/shared/hooks/useExecutionProcessesContext';
export {
  type Board,
  useOperationsNavigation,
} from '@/shared/hooks/useOperations';
export {
  CaptainAttentionContext,
  attentionGroups,
  type PlanRun,
  useLivePlanRuns,
} from '@/shared/hooks/usePlanRuns';
export { useProjectContext } from '@/shared/hooks/useProjectContext';
export { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
export { workspaceRecordKeys } from '@/shared/hooks/useWorkspaceRecord';
export { type SidebarWorkspace } from '@/shared/hooks/useWorkspaces';
export { workspaceSessionKeys } from '@/shared/hooks/workspaceSessionKeys';
export {
  getPlanWorkflowMeta,
  type PlanWorkflowMeta,
  type PlanWorkflowStatus,
} from '@/shared/lib/planWorkflow';
export {
  buildLinkedIssueCreateState,
  buildLocalWorkspaceIdSet,
  buildWorkspaceCreateInitialState,
  buildWorkspaceCreatePrompt,
  resolveExecutorConfigFromDescription,
} from '@/shared/lib/workspaceCreateState';
export { getWorkspaceDefaults } from '@/shared/lib/workspaceDefaults';
export { useHostId } from '@/shared/providers/HostIdProvider';
export { useProjectsContext } from '@/shared/providers/ProjectProvider';
export { ProjectProvider } from '@/shared/providers/remote/ProjectProvider';
export { type Issue } from 'shared/remote-types';
export {
  type ActionType,
  type ExecutionProcess,
  type NormalizedEntryType,
  type ToolStatus,
} from 'shared/types';
