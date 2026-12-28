import type { Repo, Snapshot } from './model';

type Policy = Pick<
  Snapshot['projects'][number],
  'configured' | 'observation' | 'enabled' | 'learningConfigured'
>;

export function selectable(repo: Repo) {
  return (
    !!repo.path &&
    (repo.trustState === 'trusted' ||
      repo.trustState === 'changed' ||
      repo.trustState === 'pending')
  );
}

export function repositoryStatus(repo: Repo) {
  switch (repo.trustState) {
    case 'trusted':
      return 'Authorized';
    case 'changed':
      return 'Reauthorize repository';
    case 'no_git':
      return 'No Git repository';
    case 'unavailable':
      return 'Cannot verify repository';
    case 'pending':
      return 'Awaiting permission';
    default:
      return 'Unknown status';
  }
}

export function verificationStatus(
  project: Policy,
  repos: Repo[],
  defaultOn?: boolean
) {
  if (project.configured) return 'Project settings';
  const enabled = project.observation ?? defaultOn;
  if (enabled === false) return 'Verification off';
  if (!repos.length) return 'No linked repository';
  if (project.learningConfigured !== false && !project.enabled)
    return 'Local learning disabled';
  const count = repos.filter((r) => r.trustState === 'trusted').length;
  if (count && count < repos.length) return 'Partially enabled';
  const blocker = repos.find((r) => r.trustState !== 'trusted');
  if (blocker) return repositoryStatus(blocker);
  if (enabled == null) return 'Unknown status';
  return 'Verification on';
}

export function verificationHint(state: ReturnType<typeof verificationStatus>) {
  switch (state) {
    case 'Verification on':
      return 'Observation only';
    case 'No Git repository':
      return 'This folder has no Git metadata. Automatic tests are skipped.';
    case 'Awaiting permission':
    case 'Reauthorize repository':
    case 'Partially enabled':
      return 'Check repository permissions in Trust scope below.';
    default:
      return null;
  }
}
