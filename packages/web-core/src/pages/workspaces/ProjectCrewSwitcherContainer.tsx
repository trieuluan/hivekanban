import {
  requiresReviewAttention,
  usePlanRuns,
} from '@/shared/hooks/usePlanRuns';
import { TaskOriginLinks } from '@/shared/components/TaskOriginLinks';
import { indexTaskLinks, workspaceTaskLinks } from '@/shared/lib/taskOrigin';
import { useCallback, useEffect, useMemo } from 'react';
import {
  ProjectCrewSwitcherBar,
  type ProjectCrewSwitcherItem,
} from '@vibe/ui/components/ProjectCrewSwitcherBar';
import { PROJECT_ISSUES_SHAPE } from 'shared/remote-types';
import { SpawnOrchestratorDialog } from '@/shared/dialogs/orchestrator/SpawnOrchestratorDialog';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { useWorkspaceProjectContext } from '@/shared/hooks/useWorkspaceProjectContext';
import { useShape } from '@/shared/integrations/electric/hooks';

interface ProjectCrewSwitcherContainerProps {
  workspaceId: string | undefined;
  isCreateMode: boolean;
}

export function ProjectCrewSwitcherContainer({
  workspaceId,
  isCreateMode,
}: ProjectCrewSwitcherContainerProps) {
  const appNavigation = useAppNavigation();
  const {
    projectId,
    project,
    isCaptainWorkspace,
    linkedIssueId,
    captain,
    crewWorkspaces,
  } = useWorkspaceProjectContext(isCreateMode ? null : workspaceId);

  const shouldRender =
    !isCreateMode &&
    projectId !== null &&
    (isCaptainWorkspace ||
      captain?.workspaceId != null ||
      crewWorkspaces.length > 1);

  const { data: projectIssues = [] } = useShape(
    PROJECT_ISSUES_SHAPE,
    { project_id: projectId ?? '' },
    { enabled: Boolean(projectId && (shouldRender || linkedIssueId)) }
  );

  const { data: reviews } = usePlanRuns(projectId ?? '', shouldRender);
  const issueById = useMemo(() => {
    const map = new Map<string, (typeof projectIssues)[number]>();
    for (const issue of projectIssues) {
      map.set(issue.id, issue);
    }
    return map;
  }, [projectIssues]);

  const crewItems = useMemo<ProjectCrewSwitcherItem[]>(
    () =>
      crewWorkspaces.map(({ workspace, issueId }) => {
        const issue = issueId ? issueById.get(issueId) : undefined;
        const label = issue?.simple_id ?? workspace.name ?? workspace.branch;
        const title = issue?.title;
        const review = issueId ? reviews?.[issueId]?.continuation : undefined;
        const needsAttention =
          requiresReviewAttention(review) ||
          Boolean(workspace.hasPendingApproval) ||
          workspace.latestProcessStatus === 'failed' ||
          Boolean(workspace.hasUnseenActivity);
        const attentionLabel = workspace.hasPendingApproval
          ? 'Chờ duyệt'
          : workspace.latestProcessStatus === 'failed'
            ? 'Lỗi'
            : requiresReviewAttention(review)
              ? 'Cần xem lại'
              : undefined;

        return {
          id: workspace.id,
          label,
          title,
          isActive: workspace.id === workspaceId,
          isRunning: Boolean(workspace.isRunning),
          needsAttention,
          attentionLabel,
          isFailed: workspace.latestProcessStatus === 'failed',
        };
      }),
    [crewWorkspaces, issueById, workspaceId, reviews]
  );

  const activeIssue = linkedIssueId ? issueById.get(linkedIssueId) : undefined;

  const handleBackToBoard = useCallback(() => {
    if (!projectId) return;
    appNavigation.goToProject(projectId);
  }, [appNavigation, projectId]);

  const handleOpenIssue = useCallback(() => {
    if (!projectId || !linkedIssueId) return;
    appNavigation.goToProjectIssue(projectId, linkedIssueId);
  }, [appNavigation, projectId, linkedIssueId]);

  const handleSelectCaptain = useCallback(() => {
    if (captain?.workspaceId) {
      appNavigation.goToWorkspace(captain.workspaceId);
      return;
    }
    if (projectId) {
      void SpawnOrchestratorDialog.show({
        projectId,
        projectName: project?.name,
      });
    }
  }, [appNavigation, captain?.workspaceId, projectId, project?.name]);

  const handleSelectCrew = useCallback(
    (targetWorkspaceId: string) => {
      appNavigation.goToWorkspace(targetWorkspaceId);
    },
    [appNavigation]
  );

  // Alt+[ / Alt+] quick cycle across [Captain, ...crews]
  useEffect(() => {
    if (!shouldRender) return;
    const targets: string[] = [];
    if (captain?.workspaceId) targets.push(captain.workspaceId);
    for (const crew of crewItems) targets.push(crew.id);
    if (targets.length < 2 || !workspaceId) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
      if (e.key !== '[' && e.key !== ']') return;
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
      const currentIdx = targets.indexOf(workspaceId);
      if (currentIdx === -1) return;
      e.preventDefault();
      const delta = e.key === ']' ? 1 : -1;
      const nextIdx = (currentIdx + delta + targets.length) % targets.length;
      appNavigation.goToWorkspace(targets[nextIdx]);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    shouldRender,
    captain?.workspaceId,
    crewItems,
    workspaceId,
    appNavigation,
  ]);

  const taskLinks = useMemo(
    () => indexTaskLinks(projectIssues),
    [projectIssues]
  );
  if (!projectId) {
    return null;
  }

  return (
    <>
      {shouldRender && (
        <ProjectCrewSwitcherBar
          projectName={project?.name ?? 'Project'}
          onBackToBoard={handleBackToBoard}
          issueLabel={activeIssue?.simple_id ?? null}
          onOpenIssue={linkedIssueId ? handleOpenIssue : undefined}
          captain={
            captain
              ? {
                  workspaceId: captain.workspaceId,
                  state: captain.state,
                  isActive: isCaptainWorkspace,
                }
              : {
                  workspaceId: null,
                  state: 'stopped',
                  isActive: false,
                }
          }
          onSelectCaptain={handleSelectCaptain}
          crews={crewItems}
          onSelectCrew={handleSelectCrew}
        />
      )}
      {linkedIssueId && workspaceId && (
        <TaskOriginLinks
          surface="workspace"
          links={workspaceTaskLinks(taskLinks.get(linkedIssueId), workspaceId)}
          onOpen={(id) => appNavigation.goToProjectIssue(projectId, id)}
        />
      )}
    </>
  );
}
