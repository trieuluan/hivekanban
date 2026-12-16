import { useQuery } from '@tanstack/react-query';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';

export type PlanRunContinuation =
  | 'watcher_off'
  | 'budget'
  | 'queued'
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

export interface PlanRun {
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
