import { beforeEach, expect, it, vi } from 'vitest';
import { prepareProjectRepo } from './projectFolder';
import {
  getProjectRepoDefaults,
  saveProjectRepoDefaults,
} from '../hooks/useProjectRepoDefaults';

const { inspect, register, listReposWithBranches, update } = vi.hoisted(() => ({
  inspect: vi.fn(),
  register: vi.fn(),
  listReposWithBranches: vi.fn(),
  update: vi.fn(),
}));
vi.mock('@/i18n', () => ({ default: { t: (key: string) => key } }));
vi.mock('@/shared/lib/api', () => ({
  repoApi: { inspect, register },
  projectsApi: { listReposWithBranches },
  scratchApi: { update },
}));

const repo = { id: 'r', default_target_branch: 'main' };
const info = {
  exists: true,
  path: '/sample',
  is_git_repo: true,
  default_branch: 'dev',
  branches: [
    { name: 'main', is_remote: false },
    { name: 'dev', is_remote: false },
    { name: 'origin/release', is_remote: true },
  ],
};

beforeEach(() => {
  vi.resetAllMocks();
  inspect.mockResolvedValue(info);
  register.mockResolvedValue(repo);
});

it('uses the selected local branch as a new default without pinning the project', async () => {
  expect(await prepareProjectRepo('/sample', 'main')).toEqual({
    repo,
    override: '',
  });
  expect(register).toHaveBeenCalledWith({
    path: '/sample',
    mode: 'git',
    default_target_branch: 'main',
  });
});

it('inherits a registered repo or pins even an equal branch without registering again', async () => {
  inspect.mockResolvedValue({ ...info, existing_repo: repo });
  for (const choice of ['', 'main', 'dev']) {
    expect(await prepareProjectRepo('/sample', choice)).toEqual({
      repo,
      override: choice,
    });
  }
  expect(register).not.toHaveBeenCalled();
});

it('rejects stale and untracked remote choices before registering', async () => {
  for (const choice of ['deleted', 'origin/release'])
    await expect(prepareProjectRepo('/sample', choice)).rejects.toThrow(
      'missingBranch'
    );
  expect(register).not.toHaveBeenCalled();
});

it('keeps plain folders direct', async () => {
  inspect.mockResolvedValue({ ...info, is_git_repo: false, branches: [] });
  await prepareProjectRepo('/sample', '');
  expect(register).toHaveBeenCalledWith({
    path: '/sample',
    mode: 'direct',
    default_target_branch: '__direct__',
  });
});

it('reads all effective bases but only writes explicit choices', async () => {
  listReposWithBranches.mockResolvedValue({
    repos: [repo, { id: 'second' }],
    branches: { r: 'main', second: 'dev' },
    overrides: { second: 'dev' },
  });
  const pinned = { repo_id: 'second', target_branch: 'dev' };
  expect(await getProjectRepoDefaults('p')).toEqual([
    { repo_id: 'r', target_branch: 'main' },
    pinned,
  ]);
  await saveProjectRepoDefaults('p', [
    { repo_id: 'r', target_branch: '' },
    pinned,
  ]);
  expect(update).toHaveBeenCalledWith('PROJECT_REPO_DEFAULTS', 'p', {
    payload: { type: 'PROJECT_REPO_DEFAULTS', data: { repos: [pinned] } },
  });
});
