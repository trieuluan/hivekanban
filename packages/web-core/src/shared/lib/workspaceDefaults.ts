import { readTaskOrigin } from './taskOrigin';
import { projectsApi, workspacesApi } from '@/shared/lib/api';
import { cardSelection, readCardRepos } from './cardRepos';
import type { Workspace } from 'shared/remote-types';
import { isDirectFolderBranch } from '@/shared/lib/directFolder';

export interface WorkspaceDefaults {
  preferredRepos: Array<{ repo_id: string; target_branch: string | null }>;
}

/**
 * Fetches workspace creation defaults using a project-aware priority chain:
 * 1. Scratch project-repo defaults (if projectId provided and valid repos exist)
 * 2. Most recent workspace for the same project (if projectId provided)
 * 3. Globally most recent workspace only outside a project
 * 4. null (no defaults)
 */
export async function getWorkspaceDefaults(
  remoteWorkspaces: Workspace[],
  localWorkspaceIds: Set<string>,
  projectId?: string | null,
  parentIssueId?: string | null,
  metadata?: unknown,
  issueId?: string
): Promise<WorkspaceDefaults | null> {
  const origin = readTaskOrigin(metadata);
  let parentPreferredRepos: Array<{
    repo_id: string;
    target_branch: string;
  }> | null = null;

  if (parentIssueId) {
    const candidates = remoteWorkspaces.filter(
      (w) =>
        w.issue_id === parentIssueId &&
        !w.archived &&
        w.local_workspace_id !== null &&
        localWorkspaceIds.has(w.local_workspace_id)
    );
    const parentActiveWs = candidates.length === 1 ? candidates[0] : undefined;

    if (parentActiveWs?.local_workspace_id) {
      try {
        const [parentRepos, parentLocalWs] = await Promise.all([
          workspacesApi.getRepos(parentActiveWs.local_workspace_id),
          workspacesApi.get(parentActiveWs.local_workspace_id),
        ]);
        if (
          parentLocalWs.branch &&
          !isDirectFolderBranch(parentLocalWs.branch)
        ) {
          parentPreferredRepos = parentRepos
            .filter((r) => !isDirectFolderBranch(r.target_branch))
            .map((r) => ({
              repo_id: r.id,
              target_branch: parentLocalWs.branch,
            }));
        }
      } catch (err) {
        console.warn('Failed to fetch parent issue workspace defaults:', err);
      }
    }
  }

  // Priority 1: the card's repos, else the project's primary repo only.
  if (projectId) {
    try {
      const { repos, branches } =
        await projectsApi.listReposWithBranches(projectId);
      if (origin) {
        const base =
          branches[origin.repoId] ??
          repos.find((r) => r.id === origin.repoId)?.default_target_branch ??
          null;
        return {
          preferredRepos: [
            {
              repo_id: origin.repoId,
              target_branch:
                origin.verification && issueId
                  ? ['hivedeck', 'verify', issueId, origin.revision].join('/')
                  : base,
            },
          ],
        };
      }
      const card = readCardRepos(metadata);
      if (repos.length > 0 || card) {
        const linked = repos.map((r) => r.id);
        const parentBranchByRepo = new Map(
          (parentPreferredRepos ?? []).map((r) => [r.repo_id, r.target_branch])
        );
        return {
          preferredRepos: cardSelection(card, linked)
            .filter((r) => linked.includes(r.repo_id))
            .map((r) => {
              const project = branches[r.repo_id] ?? null;
              return {
                repo_id: r.repo_id,
                target_branch: isDirectFolderBranch(project)
                  ? project
                  : r.target_branch ||
                    parentBranchByRepo.get(r.repo_id) ||
                    project,
              };
            }),
        };
      }
    } catch (err) {
      console.warn('Failed to fetch card repo defaults:', err);
    }

    if (parentPreferredRepos && parentPreferredRepos.length > 0) {
      return { preferredRepos: parentPreferredRepos };
    }

    // Priority 2: Most recent workspace for the same project
    const projectRecent = remoteWorkspaces
      .filter(
        (w) =>
          w.project_id === projectId &&
          w.local_workspace_id !== null &&
          localWorkspaceIds.has(w.local_workspace_id)
      )
      .sort(
        (a, b) =>
          new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
      )[0];

    if (projectRecent?.local_workspace_id) {
      try {
        const [repos] = await Promise.all([
          workspacesApi.getRepos(projectRecent.local_workspace_id),
          workspacesApi.get(projectRecent.local_workspace_id),
        ]);
        return {
          preferredRepos: repos.map((r) => ({
            repo_id: r.id,
            target_branch: r.default_target_branch,
          })),
        };
      } catch (err) {
        console.warn('Failed to fetch project workspace defaults:', err);
      }
    }
  }

  if (projectId) return null;
  // Priority 3: Globally most recent workspace
  const mostRecent = remoteWorkspaces
    .filter(
      (w) =>
        w.local_workspace_id !== null &&
        localWorkspaceIds.has(w.local_workspace_id)
    )
    .sort(
      (a, b) =>
        new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
    )[0];

  if (!mostRecent?.local_workspace_id) {
    return null;
  }

  try {
    const [repos] = await Promise.all([
      workspacesApi.getRepos(mostRecent.local_workspace_id),
      workspacesApi.get(mostRecent.local_workspace_id),
    ]);

    return {
      preferredRepos: repos.map((r) => ({
        repo_id: r.id,
        target_branch: r.default_target_branch,
      })),
    };
  } catch (err) {
    console.warn('Failed to fetch workspace defaults:', err);
    return null;
  }
}
