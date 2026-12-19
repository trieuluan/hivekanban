import type { ActionType, ToolStatus } from 'shared/types';
import type { Actor } from '../activity';

export const studioLabels = {
  assign: 'Tiếp nhận',
  docs: 'Tra cứu bộ nhớ',
  plan: 'Lập kế hoạch',
  design: 'Thiết kế',
  review_changes: 'Chỉnh kế hoạch',
  qa: 'Kiểm thử',
  endorse: 'Captain rà soát',
  owner_wait: 'Chờ bạn duyệt',
  coding: 'Lập trình',
  test: 'Đã chạy kiểm tra',
  deliver: 'Bàn giao',
  done: 'Hoàn thành',
  idle: 'Nghỉ',
  blocked: 'Gặp trở ngại',
  unknown: 'Chưa có dữ liệu',
  offline: 'Đã dừng',
  sleep: 'Chờ lịch',
};
export type StudioPhase = keyof typeof studioLabels;

// The role indicates what the desk represents, never evidence of a tool result.
export function studioPhase(a: Actor): StudioPhase {
  if (a.state === 'closed') return a.finished ? 'done' : 'offline';
  // A pending tool (including the Plan presentation itself) does not transfer
  // ownership of the plan to the user.
  if (a.workflow?.enabled && a.workflow.status === 'captain_review')
    return 'endorse';
  if (a.workflow?.enabled && a.workflow.status === 'awaiting_approval')
    return reviewLocked(a.workflow) ? 'endorse' : 'owner_wait';
  if (a.state === 'waiting') return 'owner_wait';
  if (a.state === 'failed') return 'blocked';
  if (a.state === 'review') return 'qa';
  if (a.state === 'offline' || a.state === 'sleep' || a.state === 'unknown')
    return a.state;
  const visits = a.signalsReady
    ? a.visits?.filter((v) => v.workspace === a.id)
    : undefined;
  const latest = visits?.at(-1)?.facility;
  if (latest === 'archive') return 'deliver';
  if (latest === 'qa') return 'test';
  if (latest === 'library') return 'docs';
  if (a.state === 'idle') return a.queued ? 'assign' : 'idle';
  if (
    a.state === 'planning' &&
    a.workflow?.captain_note_kind === 'revision_requested'
  )
    return 'review_changes';
  const room = a.roomId.replace(/^wing-/, '');
  if (room === 'design' || (a.state === 'planning' && a.design))
    return 'design';
  if (a.state === 'planning' || room === 'planning') return 'plan';
  if (room === 'research') return 'docs';
  if (room === 'review' || room === 'qa') return 'qa';
  if (room === 'launch') return 'deliver';
  return 'coding';
}

export const places = {
  chat: 'Chat Crew',
  progress: 'Tiến độ',
  core: 'Hive Core',
  captain: 'Captain',
  docs: 'Tài liệu',
  design: 'Thiết kế',
  coding: 'Lập trình',
  test: 'Kiểm thử',
  deliver: 'Bàn giao',
};
export type Place = keyof typeof places;
export const furniture: Record<string, Place> = {
  core_cozy: 'core',
  cozy_docs: 'docs',
  cozy_plan: 'progress',
  cozy_design: 'design',
  cozy_code: 'coding',
  cozy_qa: 'test',
  cozy_test: 'test',
  cozy_pack: 'deliver',
  holo_pad: 'captain',
  cozy_sofa: 'chat',
  cozy_coffee: 'chat',
};
export function workspaceFiles<T extends { path: string }>(
  files: T[],
  id: string
) {
  return files.filter((f) => f.path.startsWith(id + '/'));
}
export function todoState(status: string) {
  const key = status.toLowerCase();
  if (['completed', 'done', 'complete'].includes(key)) return 'done';
  if (['in_progress', 'in-progress', 'active', 'running'].includes(key))
    return 'active';
  return 'other';
}
export function todoSummary(todos: { status: string }[]) {
  const done = todos.filter((t) => todoState(t.status) === 'done').length;
  return todos.length ? done + ' / ' + todos.length : null;
}

function reviewLocked(plan: NonNullable<Actor['workflow']>) {
  return (
    plan.captain_note_kind === 'watchdog_fallback' ||
    plan.captain_note_kind === 'max_rounds_reached'
  );
}
export function planSteps(plan: Actor['workflow']) {
  if (!plan) return [];
  const notes = {
    endorsed: 'Captain đã rà soát',
    revision_requested: 'Captain yêu cầu sửa',
    review_delayed: 'Captain rà soát trễ',
    max_rounds_reached: 'Đã hết lượt rà soát',
    watchdog_fallback: 'Đang chờ rà soát lại',
  };
  const status = {
    planning: 'Đang lập kế hoạch',
    captain_review: 'Chờ Captain rà soát',
    awaiting_approval: 'Chờ bạn duyệt',
    approved: 'Plan đã được duyệt',
  };
  return [
    plan.revision ? 'Bản Plan · ' + plan.revision.slice(0, 10) : null,
    plan.captain_note_kind ? notes[plan.captain_note_kind] : null,
    plan.status === 'awaiting_approval' && reviewLocked(plan)
      ? 'Chỉ đọc'
      : status[plan.status],
  ].filter(Boolean);
}
export function canReview(actor: Actor) {
  const plan = actor.workflow;
  return !!(
    actor.signalsReady &&
    actor.state !== 'closed' &&
    plan?.enabled &&
    plan.workspace === actor.id &&
    (plan.status === 'awaiting_approval' || plan.status === 'captain_review')
  );
}

export function radioStatus(actor: Actor) {
  const plan = actor.workflow?.enabled ? actor.workflow : undefined;
  if (actor.state === 'closed') return studioLabels[studioPhase(actor)];
  if (plan?.enabled && actor.signalsReady === false) return 'Đang đồng bộ Plan';
  if (plan?.status === 'captain_review')
    return plan.captain_note_kind === 'review_delayed'
      ? 'Captain rà soát trễ'
      : 'Captain đang rà soát';
  if (plan?.status === 'awaiting_approval') {
    if (plan.captain_note_kind === 'max_rounds_reached')
      return 'Đã hết lượt rà soát';
    if (plan.captain_note_kind === 'watchdog_fallback')
      return 'Chờ Captain rà soát lại';
    return 'Chờ bạn duyệt Plan';
  }
  if (actor.task?.pending) return 'Có yêu cầu trong chat';
  if (plan?.status === 'planning')
    return plan.captain_note_kind === 'revision_requested'
      ? 'Captain yêu cầu sửa'
      : 'Đang lập kế hoạch';
  return studioLabels[studioPhase(actor)];
}
export function ownerReview(actor: Actor) {
  const p = actor.workflow;
  return (
    canReview(actor) &&
    !!p?.revision &&
    p.status === 'awaiting_approval' &&
    !reviewLocked(p)
  );
}

export function activityTitle(action: ActionType, name: string) {
  switch (action.action) {
    case 'command_run':
      return (
        {
          read: 'Đọc dữ liệu',
          search: 'Tìm kiếm',
          edit: 'Chạy lệnh chỉnh sửa',
          fetch: 'Lấy dữ liệu',
          other: 'Chạy lệnh',
        }[action.category] ?? 'Chạy lệnh'
      );
    case 'file_read':
      return 'Đọc tệp';
    case 'file_edit':
      return 'Chỉnh sửa tệp';
    case 'plan_presentation':
      return 'Trình kế hoạch';
    case 'todo_management':
      return 'Cập nhật danh sách việc';
    case 'search':
      return 'Tìm kiếm';
    case 'web_fetch':
      return 'Đọc trang web';
    case 'task_create':
      return 'Tạo nhiệm vụ';
    case 'ask_user_question':
      return 'Hỏi người dùng';
    default:
      return name;
  }
}

export function activityResult(
  status: ToolStatus['status'],
  action?: ActionType['action']
) {
  if (action === 'plan_presentation' && status === 'pending_approval')
    return 'Chờ phản hồi';
  return (
    {
      created: 'Đã tạo',
      success: 'Thành công',
      failed: 'Thất bại',
      denied: 'Bị từ chối',
      timed_out: 'Hết hạn',
      pending_approval: 'Chờ duyệt',
    }[status] ?? status
  );
}
