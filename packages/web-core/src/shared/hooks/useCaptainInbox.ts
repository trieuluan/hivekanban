import { useQuery } from '@tanstack/react-query';

export const inboxKey = (id: string) => ['captain-decisions', id] as const;
export type RequestRow = {
  id: string;
  issue: string;
  simple_id: string;
  finding: {
    waiting?: boolean;
    reason?: string;
  };
};

export const needsAttention = (f: RequestRow['finding']) => f.waiting === true;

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
