import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';
import { useQuery } from '@tanstack/react-query';

export type ArtifactSummary = {
  path: string;
  name: string;
  mime: string;
  size: number;
};

export const artifactKey = ['artifacts'];
export function useArtifacts() {
  return useQuery({
    queryKey: artifactKey,
    queryFn: async ({ signal }): Promise<Record<string, ArtifactSummary[]>> => {
      const response = await makeLocalApiRequest('/api/artifacts', { signal });
      if (!response.ok) throw new Error('Could not load artifacts');
      const body = await response.json();
      if (!body.success)
        throw new Error(body.message || 'Could not load artifacts');
      return body.data;
    },
    refetchInterval: 5000,
  });
}
