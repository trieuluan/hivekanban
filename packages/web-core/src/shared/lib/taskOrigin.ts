export function readTaskOrigin(metadata: unknown) {
  if (!metadata || typeof metadata !== 'object' || !('task_origin' in metadata))
    return null;
  const raw = metadata.task_origin;
  if (!raw || typeof raw !== 'object') return null;
  const {
    source_issue_id,
    source_key,
    source_branch,
    revision,
    mode,
    repo_id,
  } = raw as Record<string, unknown>;
  if (
    typeof source_issue_id !== 'string' ||
    typeof source_key !== 'string' ||
    typeof source_branch !== 'string' ||
    typeof repo_id !== 'string' ||
    typeof revision !== 'string' ||
    !/^[0-9a-f]{40}$/.test(revision) ||
    (mode !== 'verification' && mode !== 'follow_up')
  )
    return null;
  return {
    id: source_issue_id,
    key: source_key,
    branch: source_branch,
    revision,
    repoId: repo_id,
    verification: mode === 'verification',
  };
}
