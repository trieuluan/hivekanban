import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Workspace } from 'shared/remote-types';
import type { SidebarWorkspace } from '@/shared/hooks/useWorkspaces';
import { workspacesApi, sessionsApi } from '@/shared/lib/api';
import { orchestratorStatusKey } from '@/shared/dialogs/orchestrator/SpawnOrchestratorDialog';
import { workspaceSessionKeys } from '@/shared/hooks/workspaceSessionKeys';
import { useHostId } from '@/shared/providers/HostIdProvider';
import {
  usePendingGitQueue,
  type ParsedPendingGitConfirmation,
} from '@/shared/hooks/usePendingGitConfirmations';
import {
  type RequestRow,
  needsAttention,
  useCaptainInbox,
} from '@/shared/hooks/useCaptainInbox';

export function useOwnerRequests(
  projectId: string,
  enabled: boolean,
  links: Workspace[],
  active: SidebarWorkspace[]
) {
  // Reuse Captain's project-level queries even when chat is closed.
  const { data: captain } = useQuery({
    queryKey: orchestratorStatusKey(projectId),
    queryFn: () => workspacesApi.orchestratorStatus(projectId),
    enabled,
    staleTime: 10000,
    refetchInterval: 10000,
  });
  const id = enabled ? (captain?.workspace_id ?? undefined) : undefined;
  const host = useHostId();
  const { data: sessions } = useQuery({
    queryKey: workspaceSessionKeys.byWorkspace(id, host),
    queryFn: () => sessionsApi.getByWorkspace(id!),
    enabled: !!id,
  });
  const { data: decisions } = useCaptainInbox(
    id ? (sessions?.[0]?.id ?? '') : ''
  );
  const { data: git } = usePendingGitQueue(id, !!id);
  return useMemo(
    () =>
      enabled
        ? collectOwnerRequests(projectId, links, active, decisions, git)
        : new Set<string>(),
    [enabled, projectId, links, active, decisions, git]
  );
}

export function collectOwnerRequests(
  projectId: string,
  links: Workspace[],
  active: SidebarWorkspace[],
  decisions?: RequestRow[],
  git?: ParsedPendingGitConfirmation[]
) {
  const ids = new Set<string>();
  for (const row of decisions ?? []) {
    if (needsAttention(row.finding)) ids.add(row.issue);
  }
  const waiting = new Set(
    active.filter((w) => w.hasPendingApproval && !w.isArchived).map((w) => w.id)
  );
  for (const { confirmation, gitAction } of git ?? []) {
    if (
      confirmation.status !== 'pending' ||
      (confirmation.project_id && confirmation.project_id !== projectId)
    )
      continue;
    const issue = confirmation.issue_id ?? gitAction.issueId;
    if (issue) ids.add(issue);
    else if (confirmation.workspace_id) waiting.add(confirmation.workspace_id);
  }
  for (const link of links) {
    if (
      link.project_id === projectId &&
      !link.archived &&
      link.issue_id &&
      link.local_workspace_id &&
      waiting.has(link.local_workspace_id)
    )
      ids.add(link.issue_id);
  }
  return ids;
}
