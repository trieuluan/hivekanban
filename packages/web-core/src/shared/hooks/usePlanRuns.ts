import { useQuery } from '@tanstack/react-query';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';

export interface PlanRun {
  continuation?:
    | 'watcher_off'
    | 'budget'
    | 'queued'
    | 'recheck'
    | 'reviewing'
    | 'overdue'
    | 'stalled'
    | 'schema_only'
    | 'stopped'
    | 'awaiting_plan'
    | 'turn_failed';
  phase:
    | 'review_only'
    | 'planning'
    | 'plan_only'
    | 'awaiting_scope'
    | 'running'
    | 'verified'
    | 'failed'
    | 'interrupted';
  eligible: boolean;
  revision: string | null;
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
