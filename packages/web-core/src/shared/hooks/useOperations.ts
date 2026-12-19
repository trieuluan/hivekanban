import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { handleApiResponse } from '@/shared/lib/api';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';
import type { PlanRun } from '@/shared/hooks/usePlanRuns';

export type Screen =
  | 'orbit'
  | 'mission'
  | 'resources'
  | 'models'
  | 'memory'
  | 'playbooks'
  | 'timeline'
  | 'progress';
export function useOperationsNavigation() {
  const navigate = useNavigate();
  return (screen: Screen, id?: string, run?: string) =>
    void navigate({
      to: '/operations/$screen',
      params: { screen },
      search: { id, run },
    });
}
export interface Preset {
  pipeline: string;
  stages: string[];
  revision: string | null;
}
export interface Card {
  id: string;
  simple_id: string;
  title: string;
  project: string;
  status: string;
}
export interface Board {
  projects: { id: string; name: string; total: number }[];
  cards: Card[];
  reviews: Record<string, PlanRun>;
}
export interface Measurement {
  execution?: string;
  executor?: string | null;
  role?: string;
  project?: string | null;
  issue?: string | null;
  provider?: string | null;
  route?: string;
  basis?: string;
  billing?: string;
  cache_read?: number | null;
  savings?: number | null;
  billed?: number | null;
  requests?: number;
  priced_requests?: number;
  hour: number;
  model: string | null;
  source: string | null;
  runs: number;
  measured: number;
  priced: number;
  cost: number | null;
  input: number | null;
  output: number | null;
  cache_write: number | null;
}
export interface Run {
  id: string;
  workspace: string;
  seq: number | null;
  retired: boolean;
  captain: boolean;
  start: string;
  end: string | null;
  status: string;
  items: { criterion: string; state: string; detail: string }[];
}
export interface History extends Omit<Card, 'id'> {
  runs: Run[];
  review: PlanRun | null;
}

export async function request<T>(path: string, options?: RequestInit) {
  return handleApiResponse<T>(
    await makeLocalApiRequest('/api/operations/' + path, {
      cache: 'no-store',
      ...options,
    })
  );
}
export function useSnapshot<T>(path: string, enabled = true) {
  return useQuery({
    queryKey: ['operations', path],
    queryFn: ({ signal }) => request<T>(path, { signal }),
    enabled,
    refetchInterval: 15000,
    retry: 1,
  });
}
export function usePreset(id?: string) {
  return useSnapshot<Preset | null>(
    'playbooks/' + encodeURIComponent(id ?? ''),
    !!id
  );
}
