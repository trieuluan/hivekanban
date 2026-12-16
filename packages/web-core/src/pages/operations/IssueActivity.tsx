import { useState } from 'react';
import { ArrowSquareOutIcon } from '@phosphor-icons/react';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import {
  useOperationsNavigation,
  useSnapshot,
  type History,
  type Run,
} from '@/shared/hooks/useOperations';
import { cn } from '@/shared/lib/utils';
import { defaultRun, formatDurationSeconds } from './metrics';
import {
  action,
  AlertBanner,
  Badge,
  type BadgeTone,
  Detail,
  Empty,
  line,
  Loading,
  mono,
  Panel,
  split,
  stack,
  statusBadgeTone,
  Tabs,
} from './Elements';

const labels: Record<string, string> = {
  pending: 'Chưa làm',
  working: 'Đang làm',
  verified: 'Đã xác minh',
  waiting: 'Đang đợi',
  blocked: 'Bị chặn',
  owner: 'Chờ Owner',
  uncertain: 'Chưa rõ',
};

const criterionTone: Record<string, BadgeTone> = {
  verified: 'success',
  blocked: 'error',
  owner: 'warning',
  waiting: 'warning',
  working: 'info',
  pending: 'neutral',
  uncertain: 'neutral',
};

const title = (r: Run) =>
  (r.captain ? 'Captain' : 'Crew') +
  ' · ' +
  (r.seq ? '#' + r.seq : r.id.slice(0, 8));

const time = (v: string) => new Date(v).toLocaleString();

function Evidence({ run }: { run: Run }) {
  const verified = run.items.filter((i) => i.state === 'verified').length;
  return (
    <Panel
      title={`Tiêu chí nghiệm thu · ${title(run)}`}
      tools={
        run.retired ? <Badge tone="warning">Đã thay thế</Badge> : undefined
      }
    >
      {!run.items.length ? (
        <Empty>Chưa có báo cáo tiêu chí cho lượt này.</Empty>
      ) : (
        <>
          <div className="space-y-2 border-b border-border/70 p-4">
            <div className={line}>
              <strong className="text-sm text-high">
                {verified} / {run.items.length} mục đã xác minh
              </strong>
              <span className={mono}>
                {Math.round((verified / run.items.length) * 100)}%
              </span>
            </div>
            <div className="flex gap-1">
              {run.items.map((i) => (
                <div
                  key={i.criterion}
                  className={cn(
                    'h-2 flex-1 rounded-sm',
                    i.state === 'verified'
                      ? 'bg-emerald-500'
                      : i.state === 'blocked'
                        ? 'bg-error'
                        : i.state === 'owner' || i.state === 'waiting'
                          ? 'bg-warning'
                          : 'bg-brand'
                  )}
                />
              ))}
            </div>
          </div>
          {run.items.map((i) => (
            <div
              key={i.criterion}
              className="space-y-1.5 border-b border-border/70 p-4 last:border-b-0"
            >
              <div className={line}>
                <strong className="text-xs text-high">{i.criterion}</strong>
                <Badge tone={criterionTone[i.state] ?? 'neutral'}>
                  {labels[i.state] ?? i.state}
                </Badge>
              </div>
              {i.detail && (
                <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-low">
                  {i.detail}
                </p>
              )}
            </div>
          ))}
        </>
      )}
    </Panel>
  );
}

export function IssueActivity({
  issue,
  timeline,
  initialRun,
}: {
  issue: string;
  timeline: boolean;
  initialRun?: string;
}) {
  const { data, error } = useSnapshot<History>(
    'issues/' + encodeURIComponent(issue)
  );
  const nav = useAppNavigation();
  const go = useOperationsNavigation();
  const tab = timeline ? 1 : 0;
  const [selection, select] = useState(initialRun);

  if (error || !data) return <Loading error={error} />;

  const { runs, review } = data;
  const orderedRuns = [...runs].sort(
    (a, b) => Date.parse(b.start) - Date.parse(a.start)
  );
  const run =
    runs.find((r) => r.id === selection) ??
    (timeline ? orderedRuns[0] : defaultRun(runs));

  const verifiedInSelected = run
    ? run.items.filter((i) => i.state === 'verified').length
    : 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-secondary/40 p-4">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-ibm-plex-mono text-xs font-semibold text-brand">
              {data.simple_id}
            </span>
            <Badge tone={statusBadgeTone(data.status)}>{data.status}</Badge>
          </div>
          <h2 className="text-base font-semibold text-high break-words">
            {data.title}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={action}
            onClick={() => nav.goToProjectIssue(data.project, issue)}
          >
            <span>Mở thẻ trên Board</span>
            <ArrowSquareOutIcon className="size-3.5" />
          </button>
          {run && (
            <button
              type="button"
              className={action}
              onClick={() => nav.goToWorkspace(run.workspace)}
            >
              <span>Mở workspace</span>
              <ArrowSquareOutIcon className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className={line}>
        <Tabs
          value={tab}
          items={['Tiến độ tiêu chí', `Dòng thời gian (${runs.length} lượt)`]}
          onChange={(i) => {
            if (i !== tab)
              go(i === 1 ? 'timeline' : 'progress', issue, run?.id);
          }}
        />
        {run && !timeline && (
          <select
            className="rounded-lg border border-border bg-secondary px-3 py-1.5 text-xs text-high outline-none focus:border-brand"
            aria-label="Lượt"
            value={run.id}
            onChange={(e) => select(e.target.value)}
          >
            {orderedRuns.map((r) => (
              <option value={r.id} key={r.id}>
                {title(r)} · {time(r.start)}
                {r.retired ? ' (Đã thay thế)' : ''}
              </option>
            ))}
          </select>
        )}
      </div>

      {run?.retired && (
        <AlertBanner tone="warning">
          Lượt chạy này đã được thay thế bởi lượt mới hơn. Kết quả dưới đây chỉ
          thuộc phạm vi trước đây.
        </AlertBanner>
      )}

      {!run ? (
        <Empty>Chưa có lượt thực thi nào gắn với thẻ này.</Empty>
      ) : (
        <div className={split}>
          {!timeline ? (
            <Evidence run={run} />
          ) : (
            <Panel
              title="Lịch sử lượt chạy"
              subtitle="Chọn một lượt để xem thông số và tóm tắt tiêu chí bên cạnh"
              tools={<Badge tone="neutral">{runs.length} lượt</Badge>}
            >
              {orderedRuns.map((r) => {
                const verified = r.items.filter(
                  (i) => i.state === 'verified'
                ).length;
                const isSelected = r.id === run.id;
                return (
                  <button
                    key={r.id}
                    type="button"
                    className={cn(
                      'w-full space-y-2 border-b border-border/70 p-4 text-left transition-colors last:border-b-0 hover:bg-secondary/60',
                      isSelected && 'bg-brand/[0.08]'
                    )}
                    onClick={() => select(r.id)}
                  >
                    <div className={line}>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-ibm-plex-mono text-xs font-semibold text-high">
                          {title(r)}
                        </span>
                        {r.retired && <Badge tone="warning">Đã thay thế</Badge>}
                      </div>
                      <Badge tone={statusBadgeTone(r.status)}>{r.status}</Badge>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-low">
                      <span className={mono}>
                        {time(r.start)} → {r.end ? time(r.end) : 'Đang chạy'}
                      </span>
                      <span className={mono}>
                        {formatDurationSeconds(r.start, r.end)} · {verified}/
                        {r.items.length} tiêu chí
                      </span>
                    </div>
                  </button>
                );
              })}
            </Panel>
          )}

          <div className={stack}>
            <Panel
              title={`Thông tin lượt · ${title(run)}`}
              tools={
                <Badge tone={statusBadgeTone(run.status)}>{run.status}</Badge>
              }
            >
              <Detail label="Bắt đầu">{time(run.start)}</Detail>
              <Detail label="Kết thúc">{run.end ? time(run.end) : '—'}</Detail>
              <Detail label="Thời lượng">
                {formatDurationSeconds(run.start, run.end)}
              </Detail>
              {timeline && (
                <div className="flex items-center justify-between gap-2 border-t border-border/70 px-4 py-3 text-xs">
                  <span className="text-low">
                    Tiêu chí:{' '}
                    <strong className="text-high">
                      {verifiedInSelected}/{run.items.length}
                    </strong>{' '}
                    đạt
                  </span>
                  <button
                    type="button"
                    className={action}
                    onClick={() => go('progress', issue, run.id)}
                  >
                    Xem chi tiết tiêu chí →
                  </button>
                </div>
              )}
            </Panel>

            {review?.review_summary && (
              <Panel title="Captain · Nhận xét hiện tại">
                <p className="whitespace-pre-wrap break-words p-4 text-xs leading-relaxed text-high">
                  {review.review_summary}
                </p>
              </Panel>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
