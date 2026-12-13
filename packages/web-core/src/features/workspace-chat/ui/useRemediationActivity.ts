import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { RemediationStatus } from './contextActions';

export const activityKey = (id: string) =>
  ['remediation-activity', id] as const;

// The first report can arrive while Activity has no rows. Subscribe even then.
// Poll independently of context telemetry and repair missed events on reconnect.
export function useRemediationActivity(id: string) {
  useDecisionEvents(id);
  const url = '/api/sessions/' + encodeURIComponent(id) + '/remediation';
  const query = useQuery({
    queryKey: activityKey(id),
    enabled: !!id,
    networkMode: 'always',
    refetchInterval: 8000,
    refetchOnWindowFocus: 'always',
    retry: false,
    queryFn: async ({ signal }): Promise<RemediationStatus | null> => {
      const response = await fetch(url, { signal, cache: 'no-store' });
      const result = await response.json();
      if (!response.ok || !result.success)
        throw new Error(result.message ?? 'Activity unavailable');
      return result.data;
    },
  });
  return query.data;
}

export const inboxKey = (id: string) => ['captain-decisions', id] as const;
export function useDecisionEvents(id: string, inbox = false) {
  const client = useQueryClient();
  const url = '/api/sessions/' + encodeURIComponent(id) + '/remediation';
  useEffect(() => {
    if (!id || typeof EventSource === 'undefined') return;
    const events = new EventSource(url + '/events');
    const refresh = () => {
      // Cancel even the very first in-flight read: it may predate the report.
      const filter = { queryKey: inbox ? inboxKey(id) : activityKey(id) };
      void client
        .cancelQueries(filter)
        .then(() => client.invalidateQueries(filter));
    };
    events.onmessage = refresh;
    events.onopen = refresh;
    return () => events.close();
  }, [client, id, url, inbox]);
}
