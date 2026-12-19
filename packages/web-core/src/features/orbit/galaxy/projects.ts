import type { Board } from '@/shared/hooks/useOperations';
import type { SidebarWorkspace } from '@/shared/hooks/useWorkspaces';

export function summarize(
  board: Board | undefined,
  workspaces: Pick<
    SidebarWorkspace,
    'id' | 'isRunning' | 'hasPendingApproval'
  >[]
) {
  const live = new Map(workspaces.map((w) => [w.id, w]));
  const rows = (board?.projects ?? []).map((p) => ({
    ...p,
    openCount: 0,
    waitingCount: 0,
    running: 0,
    activeTask: '',
    title: '',
    priority: 0,
    status: 'idle',
  }));
  const byId = new Map(rows.map((p) => [p.id, p]));
  for (const card of board?.cards ?? []) {
    const row = byId.get(card.project);
    if (!row) continue;
    const a = board?.reviews[card.id]?.attention;
    const waiting =
      a?.group === 'decision' ||
      a?.workspaces.some((id) => live.get(id)?.hasPendingApproval);
    const running = a?.workspaces.some((id) => {
      const w = live.get(id);
      return w?.isRunning && !w.hasPendingApproval;
    });
    row.openCount++;
    if (waiting) row.waitingCount++;
    if (running) row.running++;
    const rank = waiting ? 3 : running ? 2 : 1;
    if (rank > row.priority) {
      row.priority = rank;
      row.status = waiting ? 'waiting' : running ? 'running' : 'idle';
      row.activeTask = card.simple_id;
      row.title = card.title;
    }
  }
  return rows;
}

export const flightLabels = {
  running: 'Đang chạy',
  review: 'Captain rà soát',
  waiting: 'Cần duyệt',
  failed: 'Gặp lỗi',
  idle: 'Đỗ tại trạm',
  completed: 'Đã hoàn tất',
};
export type FlightState = keyof typeof flightLabels;
type Signal = Pick<
  SidebarWorkspace,
  'id' | 'isRunning' | 'hasPendingApproval' | 'latestProcessStatus' | 'kind'
>;
export interface Ship {
  id: string;
  project: string;
  name: string;
  title: string;
  running: boolean;
  waiting: boolean;
  mode: FlightState;
  lane: number;
  variant: number;
}

// A card can have multiple workspaces. Only the plan owner inherits its review.
function flightState(
  w: Signal,
  run: Board['reviews'][string] | undefined
): FlightState {
  const a = run?.attention;
  const owner = (a?.plan_workspace || a?.workspaces[0]) === w.id;
  const stage = owner ? run?.continuation : undefined;
  if (w.isRunning && !w.hasPendingApproval) return 'running';
  if (
    stage === 'captain_review' ||
    stage === 'reviewing' ||
    stage === 'overdue'
  )
    return 'review';
  if (w.hasPendingApproval) return 'waiting';
  if (
    stage === 'blocked' ||
    stage === 'turn_failed' ||
    w.latestProcessStatus === 'failed'
  )
    return 'failed';
  if (stage === 'awaiting_owner' || (owner && a?.group === 'decision'))
    return 'waiting';
  if (owner && a?.group === 'review') return 'waiting';
  return w.latestProcessStatus === 'completed' ? 'completed' : 'idle';
}

export function fleetFor(
  board: Board | undefined,
  live: Signal[],
  visible: string[]
) {
  const workspaces = new Map(live.map((w) => [w.id, w]));
  const ships = new Map<string, Ship>();
  const slots = new Map<string, number>();
  for (const card of board?.cards ?? []) {
    if (!visible.includes(card.project)) continue;
    const run = board?.reviews[card.id];
    for (const id of run?.attention?.workspaces ?? []) {
      const w = workspaces.get(id);
      if (!w || w.kind === 'orchestrator' || ships.has(id)) continue;
      const mode = flightState(w, run);
      const group =
        mode === 'running' || mode === 'completed' ? mode + card.project : mode;
      const lane = slots.get(group) ?? 0;
      slots.set(group, lane + 1);
      ships.set(id, {
        id,
        project: card.project,
        name: card.simple_id,
        title: card.title,
        running: mode === 'running',
        waiting: mode === 'waiting' || !!w.hasPendingApproval,
        mode,
        lane,
        variant: shipVariant(card.simple_id, id),
      });
    }
  }
  const rank = {
    running: 0,
    waiting: 1,
    review: 2,
    failed: 3,
    idle: 4,
    completed: 5,
  };
  return [...ships.values()].sort(
    (a, b) => rank[a.mode] - rank[b.mode] || a.name.localeCompare(b.name)
  );
}
export function matchesProject(
  p: ReturnType<typeof summarize>[number],
  filter: string
) {
  return (
    filter === 'all' ||
    (filter === 'running' ? p.running > 0 : p.status === filter)
  );
}

// Keep hull and exhaust stable when the status sort reorders the fleet.
export function shipVariant(ref: string, id: string) {
  const suffix = ref.match(/\d+$/)?.[0];
  return suffix
    ? Number(suffix) % 3
    : Array.from(id).reduce((n, c) => (n + c.charCodeAt(0)) % 3, 0);
}
export function districts(ships: Ship[]) {
  const result = new Map<string, Ship[]>();
  for (const ship of ships) {
    const group = result.get(ship.project) ?? [];
    if (group.length < 3 && !group.some((s) => s.mode === ship.mode))
      group.push(ship);
    result.set(ship.project, group);
  }
  for (const ship of ships) {
    const group = result.get(ship.project)!;
    if (group.length < 3 && !group.includes(ship)) group.push(ship);
  }
  return result;
}
