import type { BaseCodingAgent, ExecutionProcess } from 'shared/types';
import { getAgentName } from './AgentIcon';

export type ToolActivity = {
  kind:
    | 'server'
    | 'readiness'
    | 'watch'
    | 'build'
    | 'test'
    | 'check'
    | 'install'
    | 'format'
    | 'approval'
    | 'input'
    | 'read'
    | 'edit'
    | 'web'
    | 'command'
    | 'tool';
  tool: string | null;
  since: string;
};

export type LiveTurn = {
  activity?: ToolActivity | null;
  inference?: { since: string; receiving: boolean } | null;
  build_hints?: {
    rust_wrapper: 'disabled' | 'sccache' | 'custom' | 'delegated';
    cargo_target_override: boolean;
    go_cache_override: boolean;
    node_cache_override: boolean;
    python_cache_override: boolean;
  } | null;
  process_id: string;
  executor: BaseCodingAgent | null;
  started_at: string;
  phase?: string | null;
  profile?: string | null;
};

export type WorkspaceTurn = LiveTurn & { context_percent: number | null };

// Telemetry is keyed by workspace: trust it only for the same process.
export function withTelemetry(turn: LiveTurn, live?: LiveTurn): LiveTurn {
  if (live?.process_id !== turn.process_id) return turn;
  const { activity, inference, build_hints } = live;
  return { ...turn, activity, inference, build_hints };
}

export function runningSummary(
  turn: WorkspaceTurn | undefined,
  running: string
) {
  return [
    turn ? turnLabel(turn).label : 'Agent',
    running,
    turn?.context_percent != null ? 'Ctx ' + turn.context_percent + '%' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function processTurn(process?: ExecutionProcess): LiveTurn | undefined {
  const action = process?.executor_action.typ;
  if (!process || !action || !('executor_config' in action)) return;
  const config = action.executor_config;
  return {
    process_id: process.id,
    started_at: process.started_at,
    executor: config.executor,
    phase: action.type === 'ReviewRequest' ? 'review' : config.crew_phase,
    profile: config.variant,
  };
}

const phases = new Map([
  ['review', 'Review'],
  ['implementation', 'Implementation'],
  ['qa', 'QA'],
  ['design', 'Design'],
]);

export function turnLabel(turn: LiveTurn, captain = false) {
  const agent = getAgentName(turn.executor);
  const phase = phases.get(turn.phase ?? '') ?? (captain ? 'Planner' : null);
  return { agent, phase, label: phase ? agent + ' · ' + phase : agent };
}
