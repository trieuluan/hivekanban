import { useQuery } from '@tanstack/react-query';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';

export type PlanRunContinuation =
  | 'watcher_off'
  | 'budget'
  | 'queued'
  | 'recheck'
  | 'reviewing'
  | 'overdue'
  | 'stalled'
  | 'stopped'
  | 'awaiting_plan'
  | 'turn_failed';

export interface PlanRun {
  continuation?: PlanRunContinuation;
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
