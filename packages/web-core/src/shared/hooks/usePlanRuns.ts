import { createContext } from 'react';
import { useInvalidationSocket } from './useInvalidationSocket';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';

export type PlanRunContinuation =
  | 'watcher_off'
  | 'budget'
  | 'queued'
  | 'captain_review'
  | 'recheck'
  | 'reviewing'
  | 'overdue'
  | 'unconfirmed'
  | 'awaiting_owner'
  | 'blocked'
  | 'stopped'
  | 'awaiting_plan'
  | 'turn_failed';

export function requiresReviewAttention(state?: PlanRunContinuation) {
  return (
    state === 'awaiting_owner' ||
    state === 'blocked' ||
    state === 'unconfirmed' ||
    state === 'turn_failed'
  );
}

export interface AttentionCard {
  reason?: string;
  plan_revision?: string;
  plan_workspace?: string;
  id: string;
  simple_id: string;
  title: string;
  group: 'decision' | 'review' | 'suggestion' | null;
  workspaces: string[];
}
export function attentionGroups(
  runs: Record<string, PlanRun> | undefined,
  pending: Set<string>
) {
  const groups: {
    decision: AttentionCard[];
    review: AttentionCard[];
    suggestion: AttentionCard[];
  } = { decision: [], review: [], suggestion: [] };
  for (const { attention: card } of Object.values(runs ?? {})) {
    if (!card) continue;
    const group = card.workspaces.some((id) => pending.has(id))
      ? 'decision'
      : card.group;
    if (group) groups[group].push(card);
  }
  return groups;
}

export const SelectedWorkspaceProject = createContext<{
  workspaceId: string;
  projectId: string;
} | null>(null);
export const CaptainAttentionContext = createContext<
  | (ReturnType<typeof attentionGroups> & {
      runs?: Record<string, PlanRun>;
      projectId: string;
    })
  | null
>(null);

// Mount once in the Captain panel. The normal query interval also covers
// disconnected sockets, external writers and time-based transitions.
export function useLivePlanRuns(project: string) {
  const client = useQueryClient();
  useInvalidationSocket(
    '/api/plan-runs/stream/ws',
    () => void client.invalidateQueries({ queryKey: planRunsKey(project) }),
    !!project
  );
  return usePlanRuns(project, true);
}
export interface PlanRun {
  visits?: {
    id: string;
    workspace: string;
    facility: 'library' | 'qa' | 'archive';
  }[];
  deliveries?: { id: string; from: string; to: string }[];
  attention?: AttentionCard;
  continuation?: PlanRunContinuation;
  review_summary?: string | null;
}
export const planRunsKey = (project: string) => ['plan-runs', project] as const;
export function usePlanRuns(project: string, enabled: boolean) {
  return useQuery<Record<string, PlanRun>>({
    queryKey: planRunsKey(project),
    enabled: enabled && !!project,
    staleTime: 5000,
    refetchInterval: 10000,
    retry: false,
    queryFn: async ({ signal }) => {
      const res = await makeLocalApiRequest(
        '/v1/plan-runs?' + new URLSearchParams({ project_id: project }),
        { signal, cache: 'no-store' }
      );
      if (!res.ok) throw new Error('Plan status unavailable');
      return res.json();
    },
  });
}
