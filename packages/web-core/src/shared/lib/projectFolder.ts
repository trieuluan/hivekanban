import { repoApi, type InspectFolderResponse } from './api';
import i18n from '@/i18n';
import { DIRECT_FOLDER_BRANCH } from './directFolder';
export function folderDefault(info: InspectFolderResponse) {
  return info.is_git_repo
    ? info.existing_repo?.default_target_branch || info.default_branch || 'main'
    : DIRECT_FOLDER_BRANCH;
}

// A new Git registration can set its default here. Once registered, only
// Settings may change that shared default. A project choice stays local.
export async function prepareProjectRepo(
  path: string,
  choice: string,
  initGit = false
) {
  const info = await repoApi.inspect(path);
  if (!info.exists)
    throw new Error(i18n.t('common:cardRepos.missingPath', { path }));
  const branch = info.is_git_repo && choice ? choice : folderDefault(info);
  if (
    !initGit &&
    info.is_git_repo &&
    branch !== DIRECT_FOLDER_BRANCH &&
    info.branches.length &&
    !info.branches.some((b) => !b.is_remote && b.name === branch)
  ) {
    throw new Error(i18n.t('common:cardRepos.missingBranch', { branch }));
  }
  if (info.existing_repo && !initGit) {
    return {
      repo: info.existing_repo,
      override: info.is_git_repo ? choice : '',
    };
  }
  const repo = await repoApi.register({
    path: info.path,
    mode: initGit
      ? 'init_git'
      : branch === DIRECT_FOLDER_BRANCH
        ? 'direct'
        : 'git',
    default_target_branch: initGit ? 'main' : branch,
  });
  return { repo, override: '' };
}
