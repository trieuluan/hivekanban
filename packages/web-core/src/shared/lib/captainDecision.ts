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
