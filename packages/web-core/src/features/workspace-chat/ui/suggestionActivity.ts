import type { AttentionCard, PlanRun } from '@/shared/hooks/usePlanRuns';
import type { SidebarWorkspace } from '@/shared/hooks/useWorkspaces';
import type { Issue, ProjectStatus } from 'shared/remote-types';

type Workspace = Pick<
  SidebarWorkspace,
  | 'id'
  | 'hasPendingApproval'
  | 'isRunning'
  | 'pendingWakeupAt'
  | 'isArchived'
  | 'latestProcessStartedAt'
>;
type CardState = 'running' | 'closed' | 'waiting' | 'actionable' | 'open';

export function isInactive(state?: CardState) {
  return state === 'running' || state === 'waiting' || state === 'closed';
}

function cardState(
  card: AttentionCard,
  continuation: PlanRun['continuation'],
  workspaces: (Workspace | undefined)[]
): CardState {
  // Explicit approval requests can coexist with an active process.
  if (workspaces.some((w) => w?.hasPendingApproval)) return 'actionable';
  if (
    card.group === 'decision' &&
    (card.plan_revision ||
      card.reason === 'plan' ||
      card.reason === 'git' ||
      card.reason === 'revision')
  )
    return 'actionable';
  // The workspace stream can beat a stale review snapshot.
  if (workspaces.some((w) => w?.isRunning || w?.pendingWakeupAt))
    return 'running';
  if (card.group) return 'actionable';
  return continuation ? 'waiting' : 'open';
}

// Keep operational state local. Never send the board or workspace IDs to a model.
export function suggestionActivity(
  runs: Record<string, PlanRun> | undefined,
  workspaces: Workspace[],
  issues: Pick<Issue, 'id' | 'simple_id' | 'status_id' | 'completed_at'>[],
  statuses: Pick<ProjectStatus, 'id' | 'is_terminal'>[],
  linkedId?: string
) {
  const states = new Map<string, CardState>();
  const revisions = new Map<string, string>();
  const excluded = new Set<string>();
  const terminal = new Set(
    statuses.filter((s) => s.is_terminal).map((s) => s.id)
  );
  const byId = new Map(
    workspaces.filter((w) => !w.isArchived).map((w) => [w.id, w])
  );
  let linked: CardState | undefined;
  function record(id: string, simpleId: string, state: CardState) {
    states.set(simpleId.toUpperCase(), state);
    if (id === linkedId) linked = state;
    if (isInactive(state)) excluded.add(id);
  }
  for (const issue of issues) {
    if (issue.completed_at || terminal.has(issue.status_id))
      record(issue.id, issue.simple_id, 'closed');
  }
  for (const { attention: card, continuation } of Object.values(runs ?? {})) {
    if (!card || excluded.has(card.id)) continue;
    const ws = card.workspaces.map((id) => byId.get(id));
    const state = cardState(card, continuation, ws);
    record(card.id, card.simple_id, state);
    const revision =
      card.plan_revision ||
      ws
        .map((w) => w?.latestProcessStartedAt)
        .filter(Boolean)
        .sort()
        .at(-1);
    if (revision) revisions.set(card.simple_id.toUpperCase(), revision);
  }
  return { states, linked, excluded, revisions };
}
export type SuggestionActivity = ReturnType<typeof suggestionActivity>;
