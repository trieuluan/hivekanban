import { useQuery } from '@tanstack/react-query';
import type { GitBranch, Repo } from 'shared/types';
import { projectsApi, repoApi } from '@/shared/lib/api';
import { DIRECT_FOLDER_BRANCH, isDirectRepo } from '@/shared/lib/directFolder';

export interface BranchOptions {
  branches: string[];
  remoteBranches?: string[];
}

export function branchOptions(refs: GitBranch[]): BranchOptions {
  return {
    branches: refs.filter((b) => !b.is_remote).map((b) => b.name),
    remoteBranches: refs.filter((b) => b.is_remote).map((b) => b.name),
  };
}

export interface RepoDetail extends BranchOptions {
  repo: Repo;
  name: string;
  isGit: boolean;
  /** Project default branch. */
  branch: string;
  inheritedBranch: string;
  override?: string;
  missing: boolean;
}

export async function loadRepoDetail(
  repo: Repo,
  projectBranch?: string,
  override?: string
): Promise<RepoDetail> {
  const info = await repoApi.inspect(repo.path);
  const isGit = info.is_git_repo;
  const inheritedBranch =
    repo.default_target_branch || info.default_branch || 'main';
  return {
    repo,
    name: repo.display_name || repo.name,
    isGit,
    ...branchOptions(info.branches),
    inheritedBranch,
    override,
    branch:
      !isGit || (!projectBranch && isDirectRepo(repo))
        ? DIRECT_FOLDER_BRANCH
        : projectBranch || inheritedBranch,
    missing: !info.exists,
  };
}

/** Linked repos, primary first, with what is on disk. */
export function useProjectRepoDetails(projectId: string) {
  return useQuery({
    queryKey: ['projects', projectId, 'repos', 'details'],
    queryFn: async () => {
      const { repos, branches, overrides } =
        await projectsApi.listReposWithBranches(projectId);
      return Promise.all(
        repos.map((r) => loadRepoDetail(r, branches[r.id], overrides?.[r.id]))
      );
    },
  });
}

export function repoError(
  detail: Pick<RepoDetail, 'missing' | 'isGit' | 'branches' | 'remoteBranches'>,
  branch: string
): 'missing_path' | 'missing_branch' | null {
  // A registered Git repo whose folder vanished must not pass as a folder.
  if (detail.missing) return 'missing_path';
  if (
    detail.isGit &&
    branch !== DIRECT_FOLDER_BRANCH &&
    (detail.branches.length > 0 || !!detail.remoteBranches?.length) &&
    !detail.branches.includes(branch)
  ) {
    return 'missing_branch';
  }
  return null;
}
