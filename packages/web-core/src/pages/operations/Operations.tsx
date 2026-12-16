import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { useInvalidationSocket } from '@/shared/hooks/useInvalidationSocket';
import { attentionGroups } from '@/shared/hooks/usePlanRuns';
import {
  useOperationsNavigation,
  useSnapshot,
  type Board,
  type Card,
} from '@/shared/hooks/useOperations';
import {
  action,
  primary,
  choice,
  mono,
  line,
  split,
  stack,
  Stats,
  Panel,
  Empty,
  Loading,
  Detail,
  Tabs,
  Badge,
} from './Elements';
import { Models } from './Models';
import { IssueActivity } from './IssueActivity';
import { MemoryHealth, Playbooks } from './Knowledge';

const names: Record<string, string> = {
  mission: 'Mission Control',
  resources: 'Resource Manager',
  models: 'Model Intelligence',
  timeline: 'Execution Timeline',
  progress: 'Task Progress',
  memory: 'Memory Health',
  playbooks: 'Project Playbooks',
};
export function Operations({
  screen,
  id,
  run,
}: {
  screen: string;
  id?: string;
  run?: string;
}) {
  const client = useQueryClient(),
    go = useOperationsNavigation();
  const refresh = () => {
    void client.invalidateQueries(
      { queryKey: ['operations'] },
      { cancelRefetch: false }
    );
    if (screen === 'memory')
      void client.invalidateQueries(
        { queryKey: ['memories'] },
        { cancelRefetch: false }
      );
  };
  useInvalidationSocket(
    '/api/operations/stream/ws',
    refresh,
    screen !== 'resources'
  );
  return (
    <div className="@container h-full overflow-auto bg-primary text-normal text-sm">
      <div className="mx-auto flex max-w-[1560px] flex-col gap-4 p-4 @2xl:p-6">
        <header className={line}>
          <h1 className="text-xl font-semibold text-high">
            {names[screen] ?? 'HiveDeck'}
          </h1>
          <div className="flex flex-wrap gap-2">
            {screen === 'mission' ? (
              <>
                <button className={action} onClick={() => go('models')}>
                  Model Intelligence
                </button>
                <button className={action} onClick={() => go('memory')}>
                  Memory Health
                </button>
              </>
            ) : (
              <button className={action} onClick={() => go('mission')}>
                Mission Control
              </button>
            )}
          </div>
        </header>
        {screen === 'mission' ? (
          <Mission />
        ) : screen === 'resources' ? (
          <Resources />
        ) : screen === 'models' ? (
          <Models />
        ) : screen === 'memory' ? (
          <MemoryHealth project={id} />
        ) : screen === 'playbooks' && id ? (
          <Playbooks project={id} />
        ) : (screen === 'timeline' || screen === 'progress') && id ? (
          <IssueActivity
            initialRun={run}
            issue={id}
            timeline={screen === 'timeline'}
          />
        ) : (
          <Empty>Thiếu thông tin màn hình hoặc thẻ.</Empty>
        )}
      </div>
    </div>
  );
}
function Mission() {
  const nav = useAppNavigation(),
    go = useOperationsNavigation();
  const { activeWorkspaces } = useWorkspaceContext();
  const { data, error } = useSnapshot<Board>('mission');
  const [filter, setFilter] = useState(0);
  const [focus, setFocus] = useState('');
  if (error || !data) return <Loading error={error} />;
  const { projects, cards, reviews } = data;
  const groups = attentionGroups(
    reviews,
    new Set(
      activeWorkspaces.filter((w) => w.hasPendingApproval).map((w) => w.id)
    )
  );
  const decisions = new Set(groups.decision.map((c) => c.id)),
    review = new Set(groups.review.map((c) => c.id));
  const selected = projects.find((p) => p.id === focus);
  const issue = (c: Card) => (
    <div key={c.id} className="border-b p-4 last:border-b-0">
      <div className={line}>
        <span className={mono}>
          {c.simple_id} · {projects.find((p) => p.id === c.project)?.name}
        </span>
        <Badge>{c.status}</Badge>
      </div>
      <button
        className="my-2 block text-left text-base font-semibold text-high hover:text-brand"
        onClick={() => nav.goToProjectIssue(c.project, c.id)}
      >
        {c.title}
      </button>
      {reviews[c.id]?.review_summary && (
        <p className="mb-3 break-words line-clamp-4">
          {reviews[c.id].review_summary}
        </p>
      )}
      <div className="flex gap-2">
        <button
          className={decisions.has(c.id) ? primary : action}
          onClick={() => go('progress', c.id)}
        >
          Xem tiến độ
        </button>
        <button className={action} onClick={() => go('timeline', c.id)}>
          Lịch sử
        </button>
      </div>
    </div>
  );
  const group = (title: string, arr: Card[]) => (
    <Panel title={title} tools={<Badge>{arr.length}</Badge>}>
      {arr.length ? arr.map(issue) : <Empty>Không có thẻ.</Empty>}
    </Panel>
  );
  const remaining = cards.filter(
    (c) =>
      !decisions.has(c.id) &&
      !review.has(c.id) &&
      (!selected || c.project === focus)
  );
  return (
    <>
      <Stats
        items={[
          ['Dự án', projects.length],
          [
            'Thẻ mở',
            cards.length + ' / ' + projects.reduce((n, p) => n + p.total, 0),
          ],
          ['Cần bạn', decisions.size],
          ['Chờ duyệt', review.size],
        ]}
      />
      <div className={split}>
        <div className={stack}>
          <Panel
            title="Công việc theo dự án"
            tools={
              <Tabs
                items={['Tất cả', 'Có thẻ mở']}
                value={filter}
                onChange={(i) => {
                  setFilter(i);
                  setFocus('');
                }}
              />
            }
          >
            {projects.map((p) => {
              const open = cards.filter((c) => c.project === p.id);
              if (filter && !open.length) return null;
              const statuses = [...new Set(open.map((c) => c.status))];
              return (
                <div key={p.id} className={choice(focus === p.id)}>
                  <button
                    className="flex-1 text-left font-semibold break-all hover:text-brand"
                    aria-pressed={focus === p.id}
                    onClick={() => setFocus(focus === p.id ? '' : p.id)}
                  >
                    {p.name}
                  </button>
                  {statuses.map((s) => (
                    <Badge key={s}>
                      {s} · {open.filter((c) => c.status === s).length}
                    </Badge>
                  ))}
                  <span className={mono}>
                    {open.length}/{p.total}
                  </span>
                  <button
                    className={action}
                    onClick={() => nav.goToProject(p.id)}
                  >
                    Board
                  </button>
                  <button
                    className={action}
                    onClick={() => go('playbooks', p.id)}
                  >
                    Playbook
                  </button>
                </div>
              );
            })}
            {!projects.some(
              (p) => !filter || cards.some((c) => c.project === p.id)
            ) && <Empty>Không có dự án.</Empty>}
          </Panel>
          {group(
            'Thẻ mở khác' + (selected ? ' · ' + selected.name : ''),
            remaining
          )}
        </div>
        <div className={stack}>
          {group(
            'Cần bạn',
            cards.filter((c) => decisions.has(c.id))
          )}
          {group(
            'Chờ duyệt',
            cards.filter((c) => review.has(c.id))
          )}
        </div>
      </div>
    </>
  );
}

const reasons = {
  protected:
    'Được giữ lại vì đang ghim, không liên kết thẻ hoặc là workspace hệ thống.',
  open: 'Thẻ liên kết chưa kết thúc.',
  busy: 'Có tiến trình hoặc tài nguyên chưa thể xác minh là rảnh.',
  eligible:
    'Đủ điều kiện theo kiểm tra dọn workspace hiện tại. Chưa xóa dữ liệu.',
};
function Resources() {
  const nav = useAppNavigation();
  const { activeWorkspaces, archivedWorkspaces, isWorkspacesListLoading } =
    useWorkspaceContext();
  const [tab, setTab] = useState(0),
    [id, setId] = useState('');
  const all = [...activeWorkspaces, ...archivedWorkspaces];
  const list = all.filter((w) =>
    tab === 2 ? !!w.kind : !w.kind && !!w.isArchived === (tab === 0)
  );
  const w = list.find((x) => x.id === id) ?? list[0];
  const probe = useSnapshot<{ reason: keyof typeof reasons }>(
    'workspaces/' + w?.id,
    false
  );
  if (isWorkspacesListLoading) return <Loading error={null} />;
  return (
    <>
      <Stats
        items={[
          ['Workspace', all.length],
          ['Chưa lưu trữ', activeWorkspaces.length],
          ['Đã lưu trữ', archivedWorkspaces.length],
          ['Đang chạy', all.filter((x) => x.isRunning).length],
        ]}
      />
      <div className={split}>
        <Panel
          title={'Workspace · ' + list.length}
          tools={
            <Tabs
              items={['Crew lưu trữ', 'Crew hiện tại', 'Captain & định kỳ']}
              value={tab}
              onChange={setTab}
            />
          }
        >
          {list.map((x) => (
            <button
              key={x.id}
              className={choice(w?.id === x.id)}
              onClick={() => setId(x.id)}
            >
              <span className="break-all">{x.name || x.branch}</span>
              <span className={mono}>
                {new Date(x.updatedAt).toLocaleDateString()}
              </span>
            </button>
          ))}
          {!list.length && <Empty>Không có workspace trong nhóm này.</Empty>}
        </Panel>
        {w && (
          <div className={stack}>
            <Panel
              title="Kiểm tra workspace"
              tools={
                <button
                  className={action}
                  onClick={() => nav.goToWorkspace(w.id)}
                >
                  Mở workspace
                </button>
              }
            >
              <Detail label="Tên">{w.name}</Detail>
              <Detail label="Nhánh">{w.branch}</Detail>
              <Detail label="Loại">{w.kind ?? 'Crew'}</Detail>
              <Detail label="Đang ghim">{w.isPinned ? 'Có' : 'Không'}</Detail>
              <Detail label="Tiến trình">
                {w.isRunning ? 'Đang chạy' : 'Rảnh'}
              </Detail>
              <Detail label="File thay đổi">
                {w.filesChanged ?? 'Chưa có dữ liệu'}
              </Detail>
            </Panel>
            <Panel title="Xem trước dọn dẹp">
              <div className="p-4 space-y-3">
                <p>
                  Chỉ kiểm tra điều kiện. Không thay đổi workspace hay worktree.
                </p>
                <button
                  className={primary}
                  disabled={probe.isFetching}
                  onClick={() => void probe.refetch()}
                >
                  {probe.isFetching ? 'Đang kiểm tra…' : 'Kiểm tra điều kiện'}
                </button>
                {probe.error ? (
                  <Loading error={probe.error} />
                ) : (
                  probe.data &&
                  !probe.isFetching && (
                    <p role="status">
                      {new Date(probe.dataUpdatedAt).toLocaleTimeString()} ·{' '}
                      {reasons[probe.data.reason]}
                    </p>
                  )
                )}
                <button className={action} onClick={() => nav.goToWorkspaces()}>
                  Quản lý trong Spaces
                </button>
              </div>
            </Panel>
          </div>
        )}
      </div>
    </>
  );
}
