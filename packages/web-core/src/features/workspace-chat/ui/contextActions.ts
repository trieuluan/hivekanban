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
export type DecisionAction = 'pause' | 'design' | 'resume';
export type DecisionSeverity = 'high' | 'medium' | 'low' | 'unknown';
export type DecisionOption = {
  schema_tables?: string[];
  id: string;
  label: string;
  action: DecisionAction;
  effect?:
    | 'worktree'
    | 'local_read'
    | 'database_write'
    | 'deployment'
    | 'external'
    | 'demo';
  recommended: boolean;
  summary: string;
  pros: string;
  cons: string;
  risk: string;
  scope: string;
};
export type DecisionBrief = {
  locale?: 'en' | 'vi' | null;
  title: string;
  severity: DecisionSeverity;
  summary: string;
  options: DecisionOption[];
};
export type Finding = {
  tier?: 'crew' | 'captain' | 'owner';
  captain_pending?: boolean;
  captain_question?: string | null;
  grant_session?: string | null;
  code: string;
  kind: string;
  baseline: string;
  evidence: string;
  decision: string;
  version: number;
  attempts: number;
  limit: number;
  phase?: 'running' | 'reviewing' | null;
  waiting: boolean;
  grant_once: boolean;
  notice_count?: number;
  notified_at?: string | null;
  paused: boolean;
  owner_paused?: boolean;
  local_remaining?: number | null;
  local_stopped?: boolean;
  authority?: 'automatic' | 'owner' | 'forbidden';
  can_update_brief?: boolean;
  offline_hold?: 'AWAITING_NEW_EVIDENCE';
  can_inspect?: boolean;
  can_propose_inspection?: boolean;
  inspection_reason?: string | null;
  inspection_history?: {
    id: string;
    recipe: Finding['inspection_plan'];
    expires: number;
    reason: string;
    data: { facts?: Record<string, unknown> };
  }[];
  runtime_profile?: {
    state: string;
    service?: string;
    observed_at: number;
    checkout_revision?: string;
    runtime_revision?: string;
    database?: { service?: string; state: string };
    related?: { card: string; terminal: boolean; observed_image?: string }[];
  };
  inspection_plan?:
    | ({ type: 'image' | 'container' | 'postgres' | 'catalog' } & Record<
        string,
        unknown
      >)
    | null;
  auto_inspect?: boolean;
  action_missing?: boolean;
  inspection?: {
    id: string;
    started: number;
    state: 'running' | 'observed' | 'failed' | 'interrupted';
    data?: {
      facts?: Record<string, unknown>;
      error?: string;
    };
  } | null;
  coordination?:
    | 'owner_paused'
    | 'awaiting_owner'
    | 'dispatching'
    | 'dispatched'
    | 'scheduled'
    | 'external_blocked'
    | 'local_stopped'
    | 'missing_tool'
    | 'awaiting_evidence'
    | 'preflight'
    | 'review'
    | 'dispatch'
    | 'inspecting'
    | 'automatic'
    | 'ungranted';
  can_propose_scope?: boolean;
  previous_offline_setup?: {
    historical_only: true;
    revision?: string;
    image?: string;
  };
  recovery?: boolean;
  recovery_limit?: number;
  recovery_budget?: number;
  goal?: string;
  stalls?: number;
  strategy?: string;
  resolution?: {
    cause: string;
    next_step: string;
    offline_review?: { path: string; question: string; blob: string } | null;
    wake_when: string;
    service?: {
      impact: string;
      restore: string;
      verify: string;
      revision: string;
    } | null;
  };
  can_check_offline?: boolean;
  offline_setup?: {
    state: 'claimed' | 'failed' | 'verified';
    image: string;
    reason?: string;
    revision?: string;
    expires?: number;
  };
  setup_checks?: Record<string, string>;
  tried_approaches?: string[];
  checks_remaining?: number;
  retry_at?: string | null;
  fallback?: string[];
  clean_workspace?: boolean;
  decision_at?: string | null;
  brief?: DecisionBrief | null;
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
