import { useQuery } from '@tanstack/react-query';
import type { Finding } from '@/shared/lib/captainDecision';

export const inboxKey = (id: string) => ['captain-decisions', id] as const;
export type RequestRow = {
  id: string;
  issue: string;
  simple_id: string;
  finding: Finding;
  captain_loop: boolean;
};

// Visibility is conservative. Only the original action checks may enable a decision.
export const needsAttention = (f: Finding) =>
  f.waiting ||
  f.authority === 'owner' ||
  !!f.inspection_plan ||
  f.coordination === 'awaiting_owner';

export function useCaptainInbox(id: string) {
  return useQuery({
    enabled: !!id,
    queryKey: inboxKey(id),
    retry: false,
    networkMode: 'always',
    refetchInterval: 15000,
    queryFn: async ({ signal }): Promise<RequestRow[]> => {
      const r = await fetch(
        '/api/sessions/' + encodeURIComponent(id) + '/remediation/inbox',
        { signal, cache: 'no-store' }
      );
      const result = await r.json();
      if (!r.ok || !result.success)
        throw new Error('Decision inbox unavailable');
      return result.data;
    },
  });
}
