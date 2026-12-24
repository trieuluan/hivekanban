import type { PlanReviewResponse } from '@/shared/lib/api';

const labels: Record<string, [string, string]> = {
  owner_ui: ['Chủ dự án', 'Owner'],
  captain: ['Captain', 'Captain'],
  mcp: ['Tác nhân MCP', 'MCP client'],
  system: ['Hệ thống', 'System'],
  unknown: ['Chưa rõ nguồn', 'Unknown source'],
  replan: ['Yêu cầu lập lại Plan', 'Requested revision'],
  stop_requested: ['Yêu cầu dừng', 'Stop requested'],
  killed: ['Lượt chạy đã dừng', 'Turn stopped'],
  failed: ['Lượt chạy bị lỗi', 'Turn failed'],
  chat_follow_up: ['Góp ý qua chat', 'Chat follow-up'],
  review_revision: ['Góp ý khi duyệt', 'Review feedback'],
  plan_denied: ['Plan bị từ chối', 'Plan denied'],
  workspace_stop: ['Lệnh dừng Workspace', 'Workspace stop command'],
  execution_stop: ['Lệnh dừng tiến trình', 'Process stop command'],
  release_plan_approval: ['Kết thúc lượt chờ duyệt', 'Close pending approval'],
  steer: ['Chuyển sang chỉ đạo mới', 'Switch to new instructions'],
};

export function PlanActivity({
  review,
  vi,
}: {
  review: PlanReviewResponse;
  vi: boolean;
}) {
  const events = review.recent_activity;
  const label = (key: string) =>
    Object.hasOwn(labels, key) ? labels[key][vi ? 0 : 1] : key;
  if (!events?.length)
    return review.planner_interrupted ? (
      <p className="px-3 py-1 text-xs text-low">
        {vi
          ? 'Lượt này chưa ghi nhận nguồn và lý do gián đoạn.'
          : 'No source or reason was recorded for this interruption.'}
      </p>
    ) : null;
  return (
    <details className="border-b border-border px-3 py-1.5 text-xs text-low">
      <summary className="cursor-pointer hover:text-high">
        {vi ? 'Lịch sử thao tác Plan' : 'Plan activity'}
      </summary>
      <ol className="max-h-40 overflow-auto divide-y divide-border">
        {events.map((event, index) => (
          <li key={event.occurred_at + index} className="py-1.5 break-words">
            <time dateTime={event.occurred_at} title={event.execution}>
              {new Date(event.occurred_at).toLocaleString(
                vi ? 'vi-VN' : 'en-US'
              )}
            </time>
            {' · '}
            <span className="text-normal">
              {label(event.actor)} · {label(event.action)}
            </span>
            {event.reason !== 'process_status' && (
              <p className="whitespace-pre-wrap">{label(event.reason)}</p>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}
