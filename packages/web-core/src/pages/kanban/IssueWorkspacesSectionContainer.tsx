import { TaskOriginLinks } from '@/shared/components/TaskOriginLinks';
import { indexTaskLinks, workspaceTaskLinks } from '@/shared/lib/taskOrigin';
import { useMemo, useCallback, useSyncExternalStore } from 'react';
import { useParams } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { LinkIcon, PlusIcon } from '@phosphor-icons/react';
import { useProjectContext } from '@/shared/hooks/useProjectContext';
import { useWorkspacesContext } from '@/shared/hooks/useWorkspacesContext';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { useProjectWorkspaceCreateDraft } from '@/shared/hooks/useProjectWorkspaceCreateDraft';
import { kanbanApi, projectsApi, workspacesApi } from '@/shared/lib/api';
import {
  isDirectFolderBranch,
  isDirectWorkspaceRepos,
} from '@/shared/lib/directFolder';
import { CardRepoPicker } from '@/shared/components/CardRepoPicker';
import {
  cardRepoProblem,
  readCardRepos,
  type CardRepo,
} from '@/shared/lib/cardRepos';
import {
  flushCardRepos,
  pendingCardRepos,
  saveCardRepos,
  subscribeCardRepoSaves,
} from '@/shared/lib/cardRepoSaves';
import { readTaskOrigin } from '@/shared/lib/taskOrigin';
import { getWorkspaceDefaults } from '@/shared/lib/workspaceDefaults';
import {
  buildLinkedIssueCreateState,
  buildLocalWorkspaceIdSet,
  buildWorkspaceCreateInitialState,
  buildWorkspaceCreatePrompt,
  resolveExecutorConfigFromDescription,
} from '@/shared/lib/workspaceCreateState';
import { ConfirmDialog } from '@vibe/ui/components/ConfirmDialog';
import { DeleteWorkspaceDialog } from '@vibe/ui/components/DeleteWorkspaceDialog';
import {
  PROJECT_ISSUES_SHAPE,
  PROJECT_WORKSPACES_SHAPE,
} from 'shared/remote-types';
import { refreshShapeSource } from '@/shared/lib/electric/collections';
import type { WorkspaceWithStats } from '@vibe/ui/components/IssueWorkspaceCard';
import { IssueWorkspacesSection } from '@vibe/ui/components/IssueWorkspacesSection';
import type { SectionAction } from '@vibe/ui/components/CollapsibleSectionHeader';

interface IssueWorkspacesSectionContainerProps {
  issueId: string;
  /** Overrides the route projectId (for contexts without route params, e.g. the Create Issue modal). */
  projectId?: string;
  /** The host already renders the card's repo picker. */
  hideRepoPicker?: boolean;
}

/**
 * Container component for the workspaces section.
 * Fetches workspace data from ProjectContext and transforms it for display.
 */
export function IssueWorkspacesSectionContainer({
  issueId,
  projectId: projectIdProp,
  hideRepoPicker,
}: IssueWorkspacesSectionContainerProps) {
  const { t } = useTranslation('common');
  const { projectId: routeProjectId } = useParams({ strict: false });
  const projectId = projectIdProp ?? routeProjectId;
  const queryClient = useQueryClient();
  const appNavigation = useAppNavigation();
  const { openWorkspaceCreateFromState } = useProjectWorkspaceCreateDraft();
  const { workspaces } = useWorkspacesContext();

  const {
    pullRequests,
    getIssue,
    getWorkspacesForIssue,
    issues,
    isLoading: projectLoading,
  } = useProjectContext();
  const { activeWorkspaces, archivedWorkspaces } = useWorkspaceContext();

  const localWorkspacesById = useMemo(() => {
    const map = new Map<string, (typeof activeWorkspaces)[number]>();

    for (const workspace of activeWorkspaces) {
      map.set(workspace.id, workspace);
    }

    for (const workspace of archivedWorkspaces) {
      map.set(workspace.id, workspace);
    }

    return map;
  }, [activeWorkspaces, archivedWorkspaces]);

  // Get workspaces for the issue, with PR info
  const workspacesWithStats: WorkspaceWithStats[] = useMemo(() => {
    const rawWorkspaces = getWorkspacesForIssue(issueId);

    return rawWorkspaces.map((workspace) => {
      const localWorkspace = workspace.local_workspace_id
        ? localWorkspacesById.get(workspace.local_workspace_id)
        : undefined;

      // Find all linked PRs for this workspace
      const linkedPrs = pullRequests
        .filter((pr) => pr.workspace_id === workspace.id)
        .map((pr) => ({
          number: pr.number,
          url: pr.url,
          status: pr.status as 'open' | 'merged' | 'closed',
        }));

      // Get owner
      const owner = null;

      return {
        id: workspace.id,
        localWorkspaceId: workspace.local_workspace_id,
        name: workspace.name,
        archived: workspace.archived,
        filesChanged: workspace.files_changed ?? 0,
        linesAdded: workspace.lines_added ?? 0,
        linesRemoved: workspace.lines_removed ?? 0,
        prs: linkedPrs,
        owner,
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
      };
    });
  }, [issueId, getWorkspacesForIssue, pullRequests, localWorkspacesById]);

  const links = useMemo(
    () => indexTaskLinks(issues).get(issueId),
    [issues, issueId]
  );
  const isLoading = projectLoading;
  const shouldAnimateCreateButton = useMemo(() => {
    if (issues.length !== 1) {
      return false;
    }

    return issues.every(
      (issue) => getWorkspacesForIssue(issue.id).length === 0
    );
  }, [issues, getWorkspacesForIssue]);

  // Handle clicking '+' to create and link a new workspace directly
  const handleAddWorkspace = useCallback(async () => {
    if (!projectId) {
      return;
    }

    // Run with what the picker shows: wait for its writes first.
    let saved: CardRepo[] | undefined;
    try {
      saved = await flushCardRepos(issueId);
    } catch {
      return; // saveRepos already reported it.
    }
    const issue = getIssue(issueId);
    const metadata = saved
      ? { ...(issue?.extension_metadata as object), repos: saved }
      : issue?.extension_metadata;
    const card = readCardRepos(metadata);
    if (card) {
      const linked = await projectsApi.listRepos(projectId);
      const problem = cardRepoProblem(
        card,
        linked.map((r) => r.id)
      );
      if (problem) {
        await ConfirmDialog.show({
          title: t('common:error'),
          message: t(
            problem === 'empty'
              ? 'common:cardRepos.none'
              : 'common:cardRepos.blocked'
          ),
          confirmText: t('common:ok'),
          showCancelButton: false,
        });
        return;
      }
    }
    const initialPrompt = buildWorkspaceCreatePrompt(
      issue?.title ?? null,
      issue?.description ?? null
    );
    const localWorkspaceIds = buildLocalWorkspaceIdSet(
      activeWorkspaces,
      archivedWorkspaces
    );

    const defaults = await getWorkspaceDefaults(
      workspaces,
      localWorkspaceIds,
      projectId,
      issue?.parent_issue_id,
      metadata,
      issue?.id
    );
    const createState = buildWorkspaceCreateInitialState({
      prompt: initialPrompt,
      defaults,
      linkedIssue: buildLinkedIssueCreateState(issue, projectId),
      executorConfig: resolveExecutorConfigFromDescription(issue?.description),
    });

    const draftId = await openWorkspaceCreateFromState(createState, {
      issueId,
    });
    if (!draftId) {
      await ConfirmDialog.show({
        title: t('common:error'),
        message: t(
          'workspaces.createDraftError',
          'Failed to prepare workspace draft. Please try again.'
        ),
        confirmText: t('common:ok'),
        showCancelButton: false,
      });
    }
  }, [
    projectId,
    openWorkspaceCreateFromState,
    getIssue,
    issueId,
    activeWorkspaces,
    archivedWorkspaces,
    workspaces,
    t,
  ]);

  // Handle clicking link action to link an existing workspace
  const handleLinkWorkspace = useCallback(async () => {
    if (!projectId) {
      return;
    }

    const { WorkspaceSelectionDialog } = await import(
      '@/shared/dialogs/command-bar/WorkspaceSelectionDialog'
    );
    await WorkspaceSelectionDialog.show({ projectId, issueId });
  }, [projectId, issueId]);

  // Workspace links only surface through the workspaces shape, which the
  // local build polls on a slow interval. Force a refresh so the section (and
  // the kanban card) picks up link changes immediately instead of on the next
  // poll.
  const refreshWorkspaceLinks = useCallback(() => {
    if (projectId) {
      refreshShapeSource(PROJECT_WORKSPACES_SHAPE, { project_id: projectId });
    }
  }, [projectId]);

  // Handle "Send issue here": dispatch the issue to an existing workspace's
  // session as a follow-up (context retained), then refresh the workspace state.
  const handleRunIssue = useCallback(
    async (localWorkspaceId: string) => {
      try {
        await workspacesApi.dispatchIssueToWorkspace(issueId, localWorkspaceId);
        // Full invalidation: a dispatch fans out to many caches (issue's
        // workspaces, workspace session, execution processes, branch status),
        // each keyed differently; a partial scope would leave stale UI.
        await queryClient.invalidateQueries();
      } catch (error) {
        ConfirmDialog.show({
          title: t('common:error'),
          message:
            error instanceof Error
              ? error.message
              : t('workspaces.dispatchError'),
          confirmText: t('common:ok'),
          showCancelButton: false,
        });
      }
    },
    [issueId, queryClient, t]
  );

  // Handle clicking a workspace card to open it
  const handleWorkspaceClick = useCallback(
    (localWorkspaceId: string | null) => {
      if (projectId && localWorkspaceId) {
        appNavigation.goToProjectIssueWorkspace(
          projectId,
          issueId,
          localWorkspaceId
        );
      }
    },
    [projectId, issueId, appNavigation]
  );

  // Handle unlinking a workspace from the issue
  const handleUnlinkWorkspace = useCallback(
    async (localWorkspaceId: string) => {
      const result = await ConfirmDialog.show({
        title: t('workspaces.unlinkFromIssue'),
        message: t('workspaces.unlinkConfirmMessage'),
        confirmText: t('workspaces.unlink'),
        variant: 'destructive',
      });

      if (result === 'confirmed') {
        try {
          await workspacesApi.unlinkFromIssue(localWorkspaceId);
          refreshWorkspaceLinks();
        } catch (error) {
          ConfirmDialog.show({
            title: t('common:error'),
            message:
              error instanceof Error
                ? error.message
                : t('workspaces.unlinkError'),
            confirmText: t('common:ok'),
            showCancelButton: false,
          });
        }
      }
    },
    [t, refreshWorkspaceLinks]
  );

  // Handle deleting a workspace (unlinks first, then deletes local)
  const handleDeleteWorkspace = useCallback(
    async (localWorkspaceId: string) => {
      const localWorkspace = localWorkspacesById.get(localWorkspaceId);
      if (!localWorkspace) {
        ConfirmDialog.show({
          title: t('common:error'),
          message: t('workspaces.deleteError'),
          confirmText: t('common:ok'),
          showCancelButton: false,
        });
        return;
      }

      const repos = await workspacesApi
        .getRepos(localWorkspaceId)
        .catch(() => []);
      const isDirectFolder =
        isDirectFolderBranch(localWorkspace.branch) ||
        isDirectWorkspaceRepos(repos);

      const result = await DeleteWorkspaceDialog.show({
        branchName: localWorkspace.branch,
        workspaceName: localWorkspace.name,
        hasOpenPR:
          !isDirectFolder &&
          (workspacesWithStats
            .find(
              (workspace) => workspace.localWorkspaceId === localWorkspaceId
            )
            ?.prs.some((pr) => pr.status === 'open') ??
            false),
        isDirectFolder,
        isLinkedToIssue: true,
        linkedIssueSimpleId: getIssue(issueId)?.simple_id,
      });

      if (result.action !== 'confirmed') {
        return;
      }

      try {
        await workspacesApi.delete(localWorkspaceId, result.deleteBranches);
        refreshWorkspaceLinks();
        // Unlink from remote after successful deletion
        if (result.unlinkFromIssue) {
          await workspacesApi.unlinkFromIssue(localWorkspaceId);
        }
      } catch (error) {
        ConfirmDialog.show({
          title: t('common:error'),
          message:
            error instanceof Error
              ? error.message
              : t('workspaces.deleteError'),
          confirmText: t('common:ok'),
          showCancelButton: false,
        });
      }
    },
    [
      localWorkspacesById,
      workspacesWithStats,
      t,
      issueId,
      getIssue,
      refreshWorkspaceLinks,
    ]
  );

  // Actions for the section header
  const actions: SectionAction[] = useMemo(
    () => [
      {
        icon: PlusIcon,
        onClick: handleAddWorkspace,
      },
      {
        icon: LinkIcon,
        onClick: handleLinkWorkspace,
      },
    ],
    [handleAddWorkspace, handleLinkWorkspace]
  );

  const cardIssue = getIssue(issueId);

  // Only `repos` is sent: the server merges by top-level key, so a stale copy
  // of the other keys would overwrite them.
  const draft = useSyncExternalStore(subscribeCardRepoSaves, () =>
    pendingCardRepos(issueId)
  );
  const saveRepos = async (repos: CardRepo[]) => {
    try {
      await saveCardRepos(
        issueId,
        repos,
        () => kanbanApi.updateIssue(issueId, { extension_metadata: { repos } }),
        async () => {
          if (!projectId) return;
          const params = { project_id: projectId };
          await refreshShapeSource(PROJECT_ISSUES_SHAPE, params);
          await refreshShapeSource(PROJECT_ISSUES_SHAPE, params);
        }
      );
    } catch (error) {
      await ConfirmDialog.show({
        title: t('common:error'),
        message: error instanceof Error ? error.message : String(error),
        confirmText: t('common:ok'),
        showCancelButton: false,
      });
    }
  };

  return (
    <>
      {!hideRepoPicker &&
        projectId &&
        cardIssue &&
        !readTaskOrigin(cardIssue.extension_metadata) && (
          <div className="px-3 py-2">
            <CardRepoPicker
              projectId={projectId}
              value={draft ?? readCardRepos(cardIssue.extension_metadata)}
              onChange={(repos) => void saveRepos(repos)}
              onRun={() => void handleAddWorkspace()}
            />
          </div>
        )}
      <IssueWorkspacesSection
        workspaces={workspacesWithStats}
        renderOrigin={
          projectId && links
            ? (ws) => (
                <TaskOriginLinks
                  surface="workspace"
                  links={workspaceTaskLinks(
                    links,
                    ws.localWorkspaceId ?? ws.id
                  )}
                  onOpen={(id) => appNavigation.goToProjectIssue(projectId, id)}
                />
              )
            : undefined
        }
        isLoading={isLoading}
        actions={actions}
        onWorkspaceClick={handleWorkspaceClick}
        onRunIssue={handleRunIssue}
        onCreateWorkspace={handleAddWorkspace}
        onUnlinkWorkspace={handleUnlinkWorkspace}
        onDeleteWorkspace={handleDeleteWorkspace}
        shouldAnimateCreateButton={shouldAnimateCreateButton}
      />
    </>
  );
}
