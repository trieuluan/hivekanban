import { useState } from 'react';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import {
  useOperationsNavigation,
  useSnapshot,
  type History,
  type Run,
} from '@/shared/hooks/useOperations';
import { defaultRun, timelineEvents } from './metrics';
import {
  line,
  mono,
  choice,
  action,
  stack,
  split,
  Panel,
  Empty,
  Loading,
  Badge,
  Tabs,
  Detail,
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
const title = (r: Run) =>
  (r.captain ? 'Captain' : 'Crew') +
  ' · ' +
  (r.seq ? '#' + r.seq : r.id.slice(0, 8));
const time = (v: string) => new Date(v).toLocaleString();
function Evidence({ run }: { run: Run }) {
  const verified = run.items.filter((i) => i.state === 'verified').length;
  return (
    <Panel
      title={title(run)}
      tools={run.retired ? <Badge>Đã thay thế</Badge> : undefined}
    >
      {!run.items.length ? (
        <Empty>Chưa có báo cáo tiêu chí cho lượt này.</Empty>
      ) : (
        <>
          <div className="p-4 border-b">
            <b className="text-lg text-high">
              {verified} / {run.items.length} mục đã xác minh
            </b>
            <div className="flex gap-1 mt-2">
              {run.items.map((i) => (
                <div
                  key={i.criterion}
                  className={
                    'h-2 rounded-sm flex-1 ' +
                    (i.state === 'verified'
                      ? 'bg-success'
                      : i.state === 'blocked'
                        ? 'bg-error'
                        : 'bg-brand')
                  }
                />
              ))}
            </div>
          </div>
          {run.items.map((i) => (
            <div
              key={i.criterion}
              className="p-4 border-b last:border-0 break-words"
            >
              <div className={line}>
                <b className="text-high">{i.criterion}</b>
                <span
                  className={
                    i.state === 'verified' ? 'text-success' : 'text-brand'
                  }
                >
                  {labels[i.state] ?? i.state}
                </span>
              </div>
              {i.detail && (
                <p className="mt-2 whitespace-pre-wrap text-low">{i.detail}</p>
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
  const tab = timeline ? 0 : 1;
  const [selection, select] = useState(initialRun);
  const [atEnd, setAtEnd] = useState<boolean>();
  if (error || !data) return <Loading error={error} />;
  const { runs, review } = data;
  const events = timelineEvents(runs);
  const run =
    runs.find((r) => r.id === selection) ??
    (timeline ? events[0]?.run : defaultRun(runs));
  return (
    <>
      <div className={line}>
        <button
          type="button"
          className="text-left text-base font-semibold text-high hover:text-brand"
          onClick={() => nav.goToProjectIssue(data.project, issue)}
        >
          {data.simple_id} · {data.title} ↗
        </button>
        <Badge>{data.status}</Badge>
      </div>
      <div className={line}>
        <Tabs
          value={tab}
          items={['Lịch sử', 'Tiến độ']}
          onChange={(i) => {
            if (i !== tab)
              go(i === 0 ? 'timeline' : 'progress', issue, run?.id);
          }}
        />
        {run && (
          <select
            className="rounded-md bg-secondary border p-2"
            aria-label="Lượt"
            value={run.id}
            onChange={(e) => {
              select(e.target.value);
              setAtEnd(undefined);
            }}
          >
            {runs.map((r) => (
              <option value={r.id} key={r.id}>
                {title(r)} · {time(r.start)}
              </option>
            ))}
          </select>
        )}
      </div>
      {run?.retired && (
        <p className="p-3 border rounded-md border-brand/30 bg-brand/10 text-brand">
          Lượt đã được thay thế. Kết quả này chỉ thuộc phạm vi trước đây.
        </p>
      )}
      {!run ? (
        <Empty>Chưa có lượt thực thi.</Empty>
      ) : (
        <div className={split}>
          {tab === 0 ? (
            <Panel
              title="Sự kiện thực thi"
              tools={<span className={mono}>{runs.length} lượt</span>}
            >
              {events.map((e) => (
                <button
                  key={e.run.id + e.end}
                  className={choice(
                    run.id === e.run.id && e.end === (atEnd ?? !!run.end)
                  )}
                  onClick={() => {
                    select(e.run.id);
                    setAtEnd(e.end);
                  }}
                >
                  <span className={mono}>{time(e.time)}</span>
                  <span>{title(e.run)}</span>
                  <span>
                    {e.end ? 'Kết thúc · ' + e.run.status : 'Bắt đầu'}
                  </span>
                </button>
              ))}
            </Panel>
          ) : (
            <Evidence run={run} />
          )}
          <div className={stack}>
            <Panel
              title={title(run)}
              tools={
                <button
                  className={action}
                  onClick={() => nav.goToWorkspace(run.workspace)}
                >
                  Mở workspace
                </button>
              }
            >
              <Detail label="Execution">{run.status}</Detail>
              <Detail label="Bắt đầu">{time(run.start)}</Detail>
              <Detail label="Kết thúc">{run.end ? time(run.end) : '—'}</Detail>
              {run.end && (
                <Detail label="Thời lượng">
                  {Math.round(
                    (Date.parse(run.end) - Date.parse(run.start)) / 1000
                  )}{' '}
                  giây
                </Detail>
              )}
            </Panel>
            {tab === 0 && <Evidence run={run} />}
            {review?.review_summary && (
              <Panel title="Captain · Nhận xét hiện tại">
                <p className="p-4 whitespace-pre-wrap break-words">
                  {review.review_summary}
                </p>
              </Panel>
            )}
          </div>
        </div>
      )}
    </>
  );
}
