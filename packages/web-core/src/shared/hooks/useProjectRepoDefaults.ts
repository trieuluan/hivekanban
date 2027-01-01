import { projectsApi, scratchApi } from '@/shared/lib/api';
import { ScratchType, type DraftWorkspaceRepo } from 'shared/types';

const SCRATCH_TYPE = ScratchType.PROJECT_REPO_DEFAULTS;

/** Every linked repository, including those that inherit their branch. */
export async function getProjectRepoDefaults(
  projectId: string
): Promise<DraftWorkspaceRepo[] | null> {
  try {
    const { repos, branches } =
      await projectsApi.listReposWithBranches(projectId);
    return repos.map((r) => ({
      repo_id: r.id,
      target_branch: branches[r.id] ?? '',
    }));
  } catch (error) {
    console.error('[useProjectRepoDefaults] Failed to read defaults:', error);
    return null;
  }
}

/**
 * Store explicit project overrides only. Membership lives in project_repos.
 */
export async function saveProjectRepoDefaults(
  projectId: string,
  repos: DraftWorkspaceRepo[]
): Promise<void> {
  await scratchApi.update(SCRATCH_TYPE, projectId, {
    payload: {
      type: 'PROJECT_REPO_DEFAULTS',
      data: { repos: repos.filter((r) => r.target_branch.trim()) },
    },
  });
}

/**
 * Read project repo defaults and filter out repos that no longer exist.
 * Returns an empty array if no defaults are saved or all saved repos are stale.
 */
export async function getValidProjectRepoDefaults(
  projectId: string,
  availableRepoIds: Set<string>
): Promise<DraftWorkspaceRepo[]> {
  const defaults = await getProjectRepoDefaults(projectId);
  if (!defaults) {
    return [];
  }
  return defaults.filter((repo) => availableRepoIds.has(repo.repo_id));
}
