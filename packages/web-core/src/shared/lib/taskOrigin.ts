export function readTaskOrigin(metadata: unknown) {
  if (!metadata || typeof metadata !== 'object' || !('task_origin' in metadata))
    return null;
  const raw = metadata.task_origin;
  if (!raw || typeof raw !== 'object') return null;
  const {
    source_issue_id,
    source_workspace_id,
    source_key,
    source_branch,
    revision,
    mode,
    repo_id,
  } = raw as Record<string, unknown>;
  if (
    typeof source_issue_id !== 'string' ||
    !source_issue_id.trim() ||
    typeof source_workspace_id !== 'string' ||
    !source_workspace_id.trim() ||
    typeof source_key !== 'string' ||
    !source_key.trim() ||
    typeof source_branch !== 'string' ||
    typeof repo_id !== 'string' ||
    typeof revision !== 'string' ||
    !/^[0-9a-f]{40}$/.test(revision) ||
    (mode !== 'verification' && mode !== 'follow_up')
  )
    return null;
  return {
    id: source_issue_id,
    sourceWorkspaceId: source_workspace_id,
    key: source_key,
    branch: source_branch,
    revision,
    repoId: repo_id,
    verification: mode === 'verification',
  };
}

type OriginIssue = {
  id: string;
  simple_id: string;
  project_id: string;
  parent_issue_id: string | null;
  extension_metadata: unknown;
};

export type TaskLink = NonNullable<ReturnType<typeof readTaskOrigin>> & {
  direction: 'from' | 'to';
  available: boolean;
};

// Keep provenance out of the dependency graph. Build both directions once per project.
export function indexTaskLinks(issues: readonly OriginIssue[]) {
  const byId = new Map(issues.map((i) => [i.id, i]));
  const index = new Map<string, TaskLink[]>();
  for (const issue of issues) {
    if (issue.parent_issue_id) continue;
    const origin = readTaskOrigin(issue.extension_metadata);
    if (!origin || origin.id === issue.id) continue;
    const source = byId.get(origin.id);
    if (
      source &&
      (source.project_id !== issue.project_id ||
        source.parent_issue_id === issue.id)
    )
      continue;
    const links = index.get(issue.id) ?? [];
    links.unshift({
      ...origin,
      direction: 'from',
      available: !!source,
      key: source?.simple_id ?? origin.key,
    });
    index.set(issue.id, links);
    if (source) {
      const outgoing = index.get(source.id) ?? [];
      outgoing.push({
        ...origin,
        direction: 'to',
        id: issue.id,
        key: issue.simple_id,
        available: true,
      });
      index.set(source.id, outgoing);
    }
  }
  return index;
}

export function workspaceTaskLinks(
  links: readonly TaskLink[] | undefined,
  workspaceId: string
) {
  return links?.filter(
    (link) =>
      link.direction === 'from' || link.sourceWorkspaceId === workspaceId
  );
}

export function isRedundantRelated(
  links: readonly TaskLink[] | undefined,
  rel: { displayType: string; relatedIssueId: string }
) {
  return (
    rel.displayType === 'related' &&
    !!links?.some((link) => link.id === rel.relatedIssueId)
  );
}
