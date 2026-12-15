import type { Finding } from '@/shared/lib/captainDecision';
export type ContextMode = 'compact' | 'handoff' | 'history';
export type Checkpoint = {
  id: string;
  source: string;
  target: string | null;
  kind: string;
  engine: string;
  state: string;
  summary: string;
  created_at: string;
  executor: string;
};
type UsageMeter = {
  input: number | null;
  output: number | null;
  cache_read: number | null;
  cache_write: number | null;
  cost: number | null;
  measured: number;
  executions?: number;
};
export type RemediationStatus = {
  dependencies?: {
    children: Array<{
      card: string;
      status: string;
      terminal: boolean;
      plan_status?: string | null;
    }>;
  };
  crew_usage?: UsageMeter;
  captain_usage?: UsageMeter;
  budget?: Partial<
    Record<'crew' | 'captain' | 'card', [number | null, number]>
  >;
  simple_id?: string | null;
  captain_loop?: boolean;
  items: Finding[];
  runs: number;
  input: number | null;
  output: number | null;
  cost: number | null;
  measured: number;
  history: [
    string,
    string,
    string,
    boolean,
    (string | null)?,
    string?,
    (string | null)?,
  ][];
};
export type ContextState = {
  remediation?: RemediationStatus | null;
  automatic: boolean;
  threshold?: number;
  targets: string[];
  executor: string;
  checkpoints: Checkpoint[];
  deferred: boolean;
  restore_request: string | null;
  running: boolean;
  native: boolean;
};
export function compactFocus(message: string) {
  const match = /^\/compact(?:\s+([\s\S]*))?$/.exec(message.trim());
  return match ? (match[1] ?? '').trim() : null;
}
export async function contextAction<T>(
  id: string,
  action: string,
  options: object = {}
): Promise<T> {
  const response = await fetch(
    `/api/sessions/${encodeURIComponent(id)}/context?op=${action}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options),
    }
  );
  const result = await response.json();
  if (!response.ok || !result.success)
    throw new Error(result.message ?? 'Không thể cập nhật ngữ cảnh');
  return result.data;
}
export const contextStatus = (id: string) => ({
  queryKey: ['session-context', id],
  queryFn: () => contextAction<ContextState>(id, 'status'),
  enabled: !!id,
  refetchInterval: 8000,
});
export const historyEvent = 'hive-context-history';
