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
export type RemediationStatus = {
  held?: boolean;
  planning?: boolean;
  evidence?: Array<{
    run: string;
    revision: string;
    result: string;
    recorded_at: number;
  }>;
  issue: string;
  items: Finding[];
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
