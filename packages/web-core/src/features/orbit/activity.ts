import type { SidebarWorkspace } from '@/shared/hooks/useWorkspaces';
import type { PlanRun } from '@/shared/hooks/usePlanRuns';
import type { PlanWorkflowStatus } from '@/shared/lib/planWorkflow';

export const labels = {
  idle: 'Rảnh',
  offline: 'Đã dừng',
  waiting: 'Chờ duyệt',
  running: 'Đang làm',
  planning: 'Lập plan',
  review: 'Nghiệm thu',
  failed: 'Trở ngại',
  sleep: 'Chờ lịch',
  closed: 'Đã đóng',
  unknown: 'Chưa có dữ liệu',
};
export type Activity = keyof typeof labels;
type Signal = Pick<
  SidebarWorkspace,
  'isRunning' | 'hasPendingApproval' | 'latestProcessStatus' | 'pendingWakeupAt'
>;
export function activity(
  ws?: Signal,
  run?: PlanRun,
  plan?: PlanWorkflowStatus,
  terminal = false
): Activity {
  if (ws?.hasPendingApproval) return 'waiting';
  if (ws?.isRunning)
    return !terminal && plan === 'planning' ? 'planning' : 'running';
  if (terminal) return 'closed';
  if (
    ws?.latestProcessStatus === 'failed' ||
    run?.continuation === 'blocked' ||
    run?.continuation === 'turn_failed'
  )
    return 'failed';
  if (
    plan === 'awaiting_approval' ||
    run?.attention?.group === 'decision' ||
    run?.continuation === 'awaiting_owner'
  )
    return 'waiting';
  if (plan === 'captain_review' || run?.attention?.group === 'review')
    return 'review';
  if (ws?.pendingWakeupAt) return 'sleep';
  return 'idle';
}
export interface Actor {
  id: string;
  name: string;
  state: Activity;
  captain?: boolean;
  completedAt?: string;
  signalsReady?: boolean;
  decisionTarget?: boolean;
  visits?: PlanRun['visits'];
  workflow?: import('@/shared/lib/planWorkflow').PlanWorkflowMeta;
  design?: boolean;
  queued?: boolean;
  finished?: boolean;
  task?: {
    id: string;
    title: string;
    workspace: string;
    branch: string;
    files?: number;
    added?: number;
    removed?: number;
    pending?: boolean;
    process?: string;
    review?: string | null;
  };
  roomId: string;
}
