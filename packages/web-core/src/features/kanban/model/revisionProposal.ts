import type { Issue } from 'shared/remote-types';

export function revisionProposal(issue: Issue) {
  const metadata = issue.extension_metadata;
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))
    return null;
  const proposal =
    metadata.hivekanban_approval_proposal ??
    metadata.hivedeck_approval_proposal;
  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal))
    return null;
  if (
    typeof proposal.id !== 'string' ||
    typeof proposal.revision !== 'string' ||
    typeof proposal.reason !== 'string'
  )
    return null;
  return {
    id: proposal.id,
    revision: proposal.revision,
    reason: proposal.reason,
  };
}
