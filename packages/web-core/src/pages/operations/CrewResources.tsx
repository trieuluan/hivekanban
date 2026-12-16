import { size, displayCachePath } from './resourceDisplay';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { request } from '@/shared/hooks/useOperations';
import { ConfirmDialog } from '@vibe/ui/components/ConfirmDialog';
import {
  Panel,
  Detail,
  Stats,
  Empty,
  Loading,
  action,
  primary,
  line,
  muted,
  mono,
} from './Elements';

type Policy = {
  done: boolean;
  cancelled: boolean;
  days: number;
  warn_gib: number;
  log_days: number;
  browser_days: number;
};
type Row = {
  id: string;
  project: string | null;
  project_name: string | null;
  issue: string | null;
  status: string | null;
  running: boolean;
  pinned: boolean;
};
type Usage = {
  bytes: number;
  groups: Record<string, number>;
  incomplete: boolean;
};
export type Inventory = {
  rows: Row[];
  usage: {
    sizes: Record<string, Usage>;
    sessions: number;
    profiles: number;
    scratch: number;
    measured: number;
  };
  policies: Record<string, Policy>;
  history: {
    workspace: string;
    execution: string | null;
    resource: string;
    bytes: number;
    outcome: string;
    automatic: boolean;
    created: number;
  }[];
};
type Preview = {
  runs: { execution: string; status: string; log: number; temp: number }[];
  row: Row;
  reason: string | null;
  containers: string[];
  pids: number[];
  ports: number[];
  docker_unknown: boolean;
  items: {
    path: string;
    bytes: number;
    revision: string;
    execution: string | null;
  }[];
};
const reasons: Record<string, string> = {
  protected: 'Workspace hệ thống, dùng chung hoặc chưa liên kết với một thẻ.',
  missing: 'Không tìm thấy worktree riêng do HiveDeck quản lý.',
  pinned: 'Workspace đang ghim.',
  running: 'Còn execution hoặc dev server đang chạy.',
  open: 'Thẻ chưa kết thúc. Giữ lại môi trường làm việc.',
  busy: 'Có tiến trình đang sử dụng workspace.',
  unverified: 'Chưa thể kiểm tra đủ các tiến trình đang dùng workspace.',
  mounted: 'Container đang tham chiếu đến workspace.',
  children: 'Workspace con vẫn cần nhánh này.',
};
const labels: Record<string, string> = {
  build: 'Build',
  dependencies: 'Thư viện',
  cache: 'Cache',
  tests: 'Kiểm thử',
  other: 'Khác',
};
function post<T>(path: string, body: unknown) {
  return request<T>('resources/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function ResourceSummary({ data }: { data: Inventory }) {
  const survey = useMutation({
    mutationFn: () =>
      request<{
        sizes: Record<string, number>;
        skipped: number;
        docker_unknown: boolean;
      }>('resources/estimate'),
  });
  const [view, setView] = useState('');
  const { usage, history, policies, rows } = data;
  const total = Object.values(usage.sizes).reduce((sum, s) => sum + s.bytes, 0);
  const projects = new Map<string, string>();
  for (const row of rows)
    if (row.project && row.project_name)
      projects.set(row.project, row.project_name);
  const [scope, setScope] = useState('global');
  const policy = policies[scope] ?? policies.global;
  const excess = new Set(
    rows
      .filter((row) => row.project && policies[row.project])
      .map((r) => r.project!)
  );
  return (
    <Panel
      title="Dung lượng trên máy"
      tools={
        <div className={line}>
          <button
            className={action}
            disabled={survey.isPending}
            onClick={() => {
              setView('Đo cache');
              survey.mutate();
            }}
          >
            {survey.isPending ? 'Đang kiểm tra…' : 'Đo cache'}
          </button>
          {['Lịch sử', 'Cài đặt'].map((v) => (
            <button
              key={v}
              className={view === v ? primary : action}
              aria-expanded={view === v}
              onClick={() => setView(view === v ? '' : v)}
            >
              {v}
            </button>
          ))}
        </div>
      }
    >
      <div className="p-3 space-y-3">
        <Stats
          items={[
            ['Worktree', size(total)],
            ['Phiên và log', size(usage.sessions)],
            ['Hồ sơ trình duyệt', size(usage.profiles)],
            ['Tệp tạm Crew', size(usage.scratch)],
          ]}
        />
        <div className={muted}>
          Đo lúc {new Date(usage.measured * 1000).toLocaleTimeString()} · Dung
          lượng ước tính. Giữ lại phiên đăng nhập, log và sản phẩm bàn giao.
        </div>
        {total >= policies.global.warn_gib * 2 ** 30 && (
          <p className="text-brand">
            Worktree đã đạt ngưỡng cảnh báo {policies.global.warn_gib} GiB.
          </p>
        )}
        {Array.from(excess).map(
          (id) =>
            rows
              .filter((r) => r.project === id)
              .reduce((n, r) => n + (usage.sizes[r.id]?.bytes ?? 0), 0) >=
              policies[id].warn_gib * 2 ** 30 && (
              <p key={id} className="text-brand">
                {projects.get(id)} đã đạt ngưỡng cảnh báo{' '}
                {policies[id].warn_gib} GiB.
              </p>
            )
        )}
        {view === 'Cài đặt' && (
          <>
            <select
              aria-label="Phạm vi cài đặt"
              className="bg-secondary border rounded-md p-2"
              value={scope}
              onChange={(e) => setScope(e.target.value)}
            >
              <option value="global">Mặc định trên máy</option>
              {Array.from(projects).map(([id, name]) => (
                <option value={id} key={id}>
                  {name}
                </option>
              ))}
            </select>
            <Settings
              key={scope + JSON.stringify(policy)}
              scope={scope}
              value={policy}
              inherited={!policies[scope]}
            />
          </>
        )}
        {view === 'Đo cache' && survey.error && (
          <Loading error={survey.error} />
        )}
        {view === 'Đo cache' && survey.data && (
          <div className="space-y-2">
            <div className={line}>
              <strong>
                Cache có thể dọn ·{' '}
                {size(
                  Object.values(survey.data.sizes).reduce(
                    (sum, n) => sum + n,
                    0
                  )
                )}
              </strong>
              <span className={muted}>
                Ước tính lúc {new Date(survey.submittedAt).toLocaleTimeString()}{' '}
                · Bỏ qua {survey.data.skipped} workspace cần kiểm tra
              </span>
            </div>
            {survey.data.docker_unknown && (
              <p className="text-brand">
                Chưa xác minh Docker. Cần kiểm tra thủ công trước khi dọn.
              </p>
            )}
            <div className="max-h-52 overflow-auto">
              {Array.from(projects).map(([id, name]) => {
                const group = rows.filter((r) => r.project === id);
                return (
                  <Detail key={id} label={name}>
                    {size(
                      group.reduce(
                        (n, r) => n + (survey.data?.sizes[r.id] ?? 0),
                        0
                      )
                    )}{' '}
                    cache /{' '}
                    {size(
                      group.reduce(
                        (n, r) => n + (usage.sizes[r.id]?.bytes ?? 0),
                        0
                      )
                    )}
                  </Detail>
                );
              })}
            </div>
          </div>
        )}
        {view === 'Lịch sử' && (
          <div className="max-h-64 overflow-auto">
            {!history.length && <Empty>Chưa có lần dọn cache nào.</Empty>}
            {history.map((h, i) => (
              <div key={i} className="border-t py-2 break-all">
                <div className={line}>
                  <span>
                    {new Date(h.created * 1000).toLocaleString()} ·{' '}
                    {h.automatic ? 'Tự động' : 'Thủ công'} ·{' '}
                    {rows.find((r) => r.id === h.workspace)?.issue ||
                      h.workspace.slice(0, 8)}{' '}
                    {h.execution?.slice(0, 8)}
                  </span>
                  <span className={mono}>
                    {h.outcome === 'ok' ? size(h.bytes) : h.outcome}
                  </span>
                </div>
                <span className={muted}>{h.resource}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </Panel>
  );
}
function Settings({
  scope,
  value,
  inherited,
}: {
  scope: string;
  value: Policy;
  inherited: boolean;
}) {
  const [draft, setDraft] = useState(value);
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (policy: Policy | null) =>
      post('settings', { project: scope === 'global' ? null : scope, policy }),
    onSuccess: () =>
      client.invalidateQueries({ queryKey: ['operations', 'resources'] }),
  });
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(draft);
      }}
    >
      <p className={muted}>
        {inherited ? 'Đang dùng mặc định trên máy. ' : ''}Chỉ tự dọn cache trung
        gian ghi nhận phát sinh trong lượt Crew. Bỏ qua khi không xác minh được
        Docker hoặc tiến trình.
      </p>
      <div className={line}>
        {(['done', 'cancelled'] as const).map((k) => (
          <label key={k}>
            <input
              type="checkbox"
              checked={draft[k]}
              onChange={(e) => setDraft({ ...draft, [k]: e.target.checked })}
            />{' '}
            Dọn khi {k === 'done' ? 'Done' : 'Cancelled'}
          </label>
        ))}
        {(['days', 'warn_gib', 'log_days', 'browser_days'] as const).map(
          (k) => (
            <label key={k}>
              {
                {
                  days: 'Tuổi cache tối thiểu (ngày)',
                  warn_gib: 'Cảnh báo (GiB)',
                  log_days: 'Giữ log tạm (ngày)',
                  browser_days: 'Giữ hồ sơ trình duyệt test (ngày)',
                }[k]
              }{' '}
              <input
                required
                className="rounded border p-1 w-20 bg-secondary"
                type="number"
                min={k === 'warn_gib' ? 1 : 0}
                max={k === 'days' ? 3650 : k === 'warn_gib' ? 65535 : 365}
                value={draft[k]}
                onChange={(e) =>
                  setDraft({ ...draft, [k]: Number(e.target.value) })
                }
              />
            </label>
          )
        )}
      </div>
      <div className={line}>
        <p className={muted}>
          0 ngày dọn ngay khi kết thúc. Chỉ giữ thư mục logs và chrome tạm của
          lượt mới. Hồ sơ test có thể chứa dữ liệu đăng nhập.
        </p>
        <button className={primary} disabled={save.isPending}>
          Lưu cài đặt
        </button>
        {scope !== 'global' && !inherited && (
          <button
            type="button"
            className={action}
            onClick={() => save.mutate(null)}
            disabled={save.isPending}
          >
            Dùng mặc định trên máy
          </button>
        )}
        {save.isSuccess && <span role="status">Đã lưu</span>}
        {save.error && <Loading error={save.error} />}
      </div>
    </form>
  );
}
export function ResourceDetail({ id, data }: { id: string; data?: Inventory }) {
  const usage = data?.usage.sizes[id];
  const row = data?.rows.find((r) => r.id === id);
  const client = useQueryClient();
  const [selected, setSelected] = useState<string[]>([]);
  const [ack, setAck] = useState(false);
  const probe = useMutation({
    mutationFn: () => request<Preview>('resources/' + id + '/preview'),
  });
  const result = probe.data;
  const chosen = result?.items.filter((c) => selected.includes(c.path)) ?? [];
  const apply = useMutation({
    mutationFn: () =>
      post<{ bytes: number }>(id + '/prune', {
        revisions: Object.fromEntries(chosen.map((c) => [c.path, c.revision])),
        acknowledge_docker_offline: ack,
      }),
    onSettled: () => {
      probe.reset();
      void client.invalidateQueries({ queryKey: ['operations', 'resources'] });
    },
  });
  const clean = async () => {
    const answer = await ConfirmDialog.show({
      title: 'Dọn cache trung gian?',
      message: [
        row?.issue || id,
        ...chosen.map((c) => displayCachePath(c.path)),
        size(chosen.reduce((a, b) => a + b.bytes, 0)),
        ack
          ? 'Không xác minh được Docker. Tệp đang được container dùng có thể bị mất.'
          : 'Giữ lại workspace và nhánh Git.',
      ].join('\n'),
      confirmText: 'Dọn cache đã chọn',
      cancelText: 'Hủy',
      variant: 'destructive',
    });
    if (answer === 'confirmed') apply.mutate();
  };
  const inspect = () => {
    apply.reset();
    setSelected([]);
    setAck(false);
    probe.mutate();
  };
  return (
    <Panel
      title="Cache và tiến trình"
      tools={
        <button
          className={action}
          disabled={probe.isPending || apply.isPending}
          onClick={inspect}
        >
          {probe.isPending ? 'Đang kiểm tra…' : 'Xem trước'}
        </button>
      }
    >
      {row?.issue && (
        <Detail label="Thẻ">
          {row.issue} · {row.status}
        </Detail>
      )}
      {usage &&
        Object.entries(usage.groups).map(([k, v]) => (
          <Detail label={labels[k] ?? k} key={k}>
            {size(v)}
          </Detail>
        ))}
      <div className="p-3 space-y-3 break-words">
        {usage?.incomplete && <p>Không đọc được một phần thư mục.</p>}
        {!result && !apply.data && (
          <p className={muted}>
            Kiểm tra trước khi dọn. Không xóa workspace, nhánh Git hay thư viện
            đã cài.
          </p>
        )}
        {probe.error && <Loading error={probe.error} />}
        {apply.error && <Loading error={apply.error} />}
        {apply.data && (
          <p role="status">Đã dọn {size(apply.data.bytes)} cache.</p>
        )}
        {result && (
          <>
            {!!result.runs.length && (
              <details>
                <summary className="cursor-pointer text-brand">
                  Lượt gần đây ({result.runs.length})
                </summary>
                {result.runs.map((r) => (
                  <div className={line} key={r.execution}>
                    <span className={mono}>
                      {r.execution.slice(0, 8)} · {r.status}
                    </span>
                    <span>
                      Log {size(r.log)} · Tạm {size(r.temp)}
                    </span>
                  </div>
                ))}
              </details>
            )}
            {result.reason && (
              <p role="status">{reasons[result.reason] ?? result.reason}</p>
            )}
            {!!result.containers.length && (
              <p>Docker · {result.containers.join(', ')}</p>
            )}
            {!!result.pids.length && <p>PID · {result.pids.join(', ')}</p>}
            {!!result.ports.length && <p>TCP · {result.ports.join(', ')}</p>}
            {result.docker_unknown && (
              <p className="text-brand">
                Chưa xác minh được Docker. Dọn tự động đang bỏ qua workspace
                này.
              </p>
            )}
            {!result.reason && !result.items.length && (
              <p>Không tìm thấy cache trung gian đủ điều kiện dọn.</p>
            )}
            {!!result.items.length && (
              <>
                <p className={muted}>
                  Chọn cache cần dọn. Lần build tiếp theo có thể mất thêm thời
                  gian.
                </p>
                <div className="max-h-72 overflow-auto">
                  {result.items.map((c) => (
                    <label
                      key={c.path}
                      className="flex gap-2 py-2 border-t items-start"
                    >
                      <input
                        type="checkbox"
                        disabled={apply.isPending}
                        checked={selected.includes(c.path)}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked
                              ? [...selected, c.path]
                              : selected.filter((p) => p !== c.path)
                          )
                        }
                      />
                      <span className="flex-1 min-w-0 break-all">
                        {displayCachePath(c.path)}
                        <span className="block text-xs text-low">
                          {c.execution
                            ? 'Crew · ' + c.execution.slice(0, 8)
                            : 'Chưa rõ lượt tạo · chỉ dọn thủ công'}
                        </span>
                      </span>
                      <span className={mono}>{size(c.bytes)}</span>
                    </label>
                  ))}
                </div>
                {result.docker_unknown && (
                  <label className="block">
                    <input
                      type="checkbox"
                      checked={ack}
                      onChange={(e) => setAck(e.target.checked)}
                    />{' '}
                    Tôi đã kiểm tra Docker và chấp nhận dọn cache khi chưa xác
                    minh được mount.
                  </label>
                )}
                <button
                  className={primary}
                  onClick={() => void clean()}
                  disabled={
                    apply.isPending ||
                    !chosen.length ||
                    (result.docker_unknown && !ack) ||
                    row?.running ||
                    row?.pinned ||
                    row?.status !== result.row.status
                  }
                >
                  {apply.isPending
                    ? 'Đang dọn…'
                    : 'Dọn ' + size(chosen.reduce((a, c) => a + c.bytes, 0))}
                </button>
              </>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}
