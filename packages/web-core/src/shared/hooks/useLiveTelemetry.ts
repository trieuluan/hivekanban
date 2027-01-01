import { useQuery } from '@tanstack/react-query';
import { handleApiResponse } from '@/shared/lib/api';
import type { WorkspaceTurn } from '@/shared/components/liveTurn';

// Shared by the board and the workspace chat. The next poll is timed from the
// last result, so all observers fire together and share one request.
export function useLiveTelemetry(enabled: boolean) {
  return useQuery({
    queryKey: ['workspaces', 'live-telemetry'],
    queryFn: async () =>
      handleApiResponse<Record<string, WorkspaceTurn>>(
        await fetch('/api/workspaces/live-telemetry')
      ),
    enabled,
    refetchInterval: ({ state }) =>
      enabled &&
      Math.max(
        1000,
        Math.max(state.dataUpdatedAt, state.errorUpdatedAt) + 5000 - Date.now()
      ),
    retry: false,
  });
}
