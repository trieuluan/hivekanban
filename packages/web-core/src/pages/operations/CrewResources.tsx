import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CheckIcon,
  ClockIcon,
  MagnifyingGlassIcon,
  SlidersHorizontalIcon,
  TrashIcon,
} from '@phosphor-icons/react';
import { ConfirmDialog } from '@vibe/ui/components/ConfirmDialog';
import { request } from '@/shared/hooks/useOperations';
import { cn } from '@/shared/lib/utils';
import { displayCachePath, size } from './resourceDisplay';
import {
  action,
  AlertBanner,
  Badge,
  Detail,
  Empty,
  line,
  Loading,
  mono,
  muted,
  Panel,
  primary,
  Stats,
  SwitchToggle,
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
  busy: 'Còn tiến trình giữ workspace. Kiểm tra các PID bên dưới trước khi dọn.',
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

export function ResourceSummary({
  data,
  onSelectProject,
}: {
  data: Inventory;
  onSelectProject?: (projectId: string) => void;
}) {
  const survey = useMutation({
    mutationFn: () =>
      request<{
        sizes: Record<string, number>;
        skipped: number;
        docker_unknown: boolean;
      }>('resources/estimate'),
  });
  const [view, setView] = useState<'survey' | 'history' | 'settings' | ''>('');
  const { usage, history, policies, rows } = data;
  const total = Object.values(usage.sizes).reduce((sum, s) => sum + s.bytes, 0);
  const machineTotal = total + usage.sessions + usage.profiles + usage.scratch;
  const projects = new Map<string, string>();
  for (const row of rows) {
    if (row.project && row.project_name) {
      projects.set(row.project, row.project_name);
    }
  }
  const [scope, setScope] = useState('global');
  const policy = policies[scope] ?? policies.global;
  const excessProjects = rows
    .filter((row) => row.project && policies[row.project])
    .map((r) => r.project!);
  const uniqueExcess = Array.from(new Set(excessProjects)).filter((id) => {
    const pPolicy = policies[id];
    if (!pPolicy) return false;
    const projTotal = rows
      .filter((r) => r.project === id)
      .reduce((n, r) => n + (usage.sizes[r.id]?.bytes ?? 0), 0);
    return projTotal >= pPolicy.warn_gib * 2 ** 30;
  });

  const segments = [
    { label: 'Worktree', bytes: total, cls: 'bg-brand' },
    { label: 'Phiên & Log', bytes: usage.sessions, cls: 'bg-sky-500' },
    { label: 'Hồ sơ trình duyệt', bytes: usage.profiles, cls: 'bg-amber-500' },
    { label: 'Tệp tạm Crew', bytes: usage.scratch, cls: 'bg-emerald-500' },
  ];

  const totalReclaimable = survey.data
    ? Object.values(survey.data.sizes).reduce((sum, n) => sum + n, 0)
    : 0;

  return (
    <Panel
      title="Dung lượng trên máy"
      subtitle={`Đo gần nhất lúc ${new Date(usage.measured * 1000).toLocaleTimeString()} · Ngưỡng cảnh báo worktree: ${policies.global.warn_gib} GiB`}
      tools={
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            className={view === 'survey' ? primary : action}
            disabled={survey.isPending}
            onClick={() => {
              setView('survey');
              survey.mutate();
            }}
          >
            <MagnifyingGlassIcon className="size-3.5" />
            <span>
              {survey.isPending ? 'Đang quét…' : 'Quét cache toàn máy'}
            </span>
          </button>
          <button
            type="button"
            className={view === 'history' ? primary : action}
            aria-expanded={view === 'history'}
            onClick={() =>
              setView((prev) => (prev === 'history' ? '' : 'history'))
            }
          >
            <ClockIcon className="size-3.5" />
            <span>Lịch sử ({history.length})</span>
          </button>
          <button
            type="button"
            className={view === 'settings' ? primary : action}
            aria-expanded={view === 'settings'}
            onClick={() =>
              setView((prev) => (prev === 'settings' ? '' : 'settings'))
            }
          >
            <SlidersHorizontalIcon className="size-3.5" />
            <span>Chính sách tự dọn</span>
          </button>
        </div>
      }
    >
      <div className="space-y-4 p-4">
        <div className="space-y-2">
          <div className={line}>
            <div className="flex flex-wrap items-center gap-3 text-xs text-low">
              {segments.map((seg) => (
                <span
                  key={seg.label}
                  className="inline-flex items-center gap-1.5"
                >
                  <span className={cn('size-2.5 rounded-sm', seg.cls)} />
                  <span>{seg.label}</span>
                </span>
              ))}
            </div>
            <span className="font-ibm-plex-mono text-xs font-semibold text-high">
              Tổng cộng: {size(machineTotal)}
            </span>
          </div>
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-secondary">
            {machineTotal > 0 &&
              segments.map((seg) => {
                const pct = (seg.bytes / machineTotal) * 100;
                if (pct <= 0) return null;
                return (
                  <div
                    key={seg.label}
                    className={cn('h-full', seg.cls)}
                    style={{ width: `${pct}%` }}
                    title={`${seg.label}: ${size(seg.bytes)}`}
                  />
                );
              })}
          </div>
        </div>

        <Stats
          items={[
            ['Worktree', size(total)],
            ['Phiên và log', size(usage.sessions)],
            ['Hồ sơ trình duyệt', size(usage.profiles)],
            ['Tệp tạm Crew', size(usage.scratch)],
          ]}
        />

        {total >= policies.global.warn_gib * 2 ** 30 && (
          <AlertBanner tone="warning">
            Tổng dung lượng worktree trên máy đã đạt ngưỡng cảnh báo{' '}
            {policies.global.warn_gib} GiB.
          </AlertBanner>
        )}

        {uniqueExcess.map((id) => (
          <AlertBanner key={id} tone="warning">
            Dự án <strong>{projects.get(id)}</strong> đã đạt ngưỡng cảnh báo{' '}
            {policies[id].warn_gib} GiB.
          </AlertBanner>
        ))}

        {view === 'settings' && (
          <div className="space-y-3 border-t border-border pt-4">
            <div className={line}>
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-high">
                  Phạm vi chính sách:
                </span>
                <select
                  aria-label="Phạm vi cài đặt"
                  className="rounded-lg border border-border bg-primary px-3 py-1.5 text-xs text-high outline-none focus:border-brand"
                  value={scope}
                  onChange={(e) => setScope(e.target.value)}
                >
                  <option value="global">Mặc định trên máy</option>
                  {Array.from(projects).map(([id, name]) => (
                    <option value={id} key={id}>
                      Dự án: {name}
                    </option>
                  ))}
                </select>
              </div>
              <Badge tone={!policies[scope] ? 'neutral' : 'info'}>
                {!policies[scope] && scope !== 'global'
                  ? 'Đang kế thừa mặc định máy'
                  : scope === 'global'
                    ? 'Cấu hình chung toàn máy'
                    : 'Ghi đè riêng cho dự án'}
              </Badge>
            </div>
            <Settings
              key={scope + JSON.stringify(policy)}
              scope={scope}
              value={policy}
              inherited={!policies[scope]}
            />
          </div>
        )}

        {view === 'survey' && survey.error && (
          <div className="border-t border-border pt-4">
            <Loading error={survey.error} />
          </div>
        )}

        {view === 'survey' && survey.data && (
          <div className="space-y-3 border-t border-border pt-4">
            <div className={line}>
              <div className="flex flex-wrap items-center gap-2">
                <strong className="text-sm text-high">
                  Cache có thể dọn toàn máy:{' '}
                  <span className="font-ibm-plex-mono text-brand">
                    {size(totalReclaimable)}
                  </span>
                </strong>
                <Badge tone="neutral">
                  Bỏ qua {survey.data.skipped} workspace cần kiểm tra thủ công
                </Badge>
              </div>
              <span className={muted}>
                Quét lúc {new Date(survey.submittedAt).toLocaleTimeString()}
              </span>
            </div>

            {survey.data.docker_unknown && (
              <AlertBanner tone="warning">
                Chưa xác minh được Docker trên máy. Cần kiểm tra thủ công trước
                khi dọn cache các workspace nghi có container gắn kèm.
              </AlertBanner>
            )}

            <div className="grid max-h-56 grid-cols-1 gap-2 overflow-y-auto @md:grid-cols-2">
              {Array.from(projects).map(([id, name]) => {
                const group = rows.filter((r) => r.project === id);
                const cacheBytes = group.reduce(
                  (n, r) => n + (survey.data?.sizes[r.id] ?? 0),
                  0
                );
                const totalBytes = group.reduce(
                  (n, r) => n + (usage.sizes[r.id]?.bytes ?? 0),
                  0
                );
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onSelectProject?.(id)}
                    className="rounded-xl border border-border bg-secondary/45 p-3 text-left transition-colors hover:border-brand/50"
                  >
                    <div className={line}>
                      <span className="text-xs font-semibold text-high">
                        {name}
                      </span>
                      <Badge tone={cacheBytes > 0 ? 'brand' : 'neutral'}>
                        {size(cacheBytes)} cache
                      </Badge>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-xs text-low">
                      <span>Tổng worktree: {size(totalBytes)}</span>
                      {onSelectProject && (
                        <span className="text-brand">Lọc danh sách →</span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {view === 'history' && (
          <div className="space-y-2 border-t border-border pt-4">
            {!history.length ? (
              <Empty>Chưa có lần dọn cache nào được ghi nhận.</Empty>
            ) : (
              <div className="max-h-64 overflow-auto rounded-xl border border-border">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border bg-secondary/60 text-low">
                      <th className="px-3 py-2 font-semibold">Thời gian</th>
                      <th className="px-3 py-2 font-semibold">Chế độ</th>
                      <th className="px-3 py-2 font-semibold">
                        Thẻ / Workspace
                      </th>
                      <th className="px-3 py-2 font-semibold">Thư mục</th>
                      <th className="px-3 py-2 font-semibold">Kết quả</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70 font-ibm-plex-mono">
                    {history.map((h, i) => (
                      <tr key={i} className="hover:bg-secondary/30">
                        <td className="whitespace-nowrap px-3 py-2 text-low">
                          {new Date(h.created * 1000).toLocaleString()}
                        </td>
                        <td className="px-3 py-2">
                          <Badge tone={h.automatic ? 'info' : 'neutral'}>
                            {h.automatic ? 'Tự động' : 'Thủ công'}
                          </Badge>
                        </td>
                        <td className="px-3 py-2 text-high">
                          {rows.find((r) => r.id === h.workspace)?.issue ||
                            h.workspace.slice(0, 8)}
                        </td>
                        <td className="max-w-xs break-words px-3 py-2 text-low [overflow-wrap:anywhere]">
                          {h.resource}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 font-semibold text-emerald-300">
                          {h.outcome === 'ok' ? size(h.bytes) : h.outcome}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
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

  const numberFields: {
    key: 'days' | 'warn_gib' | 'log_days' | 'browser_days';
    label: string;
    min: number;
    max: number;
  }[] = [
    {
      key: 'days',
      label: 'Tuổi cache tối thiểu (ngày)',
      min: 0,
      max: 3650,
    },
    { key: 'warn_gib', label: 'Ngưỡng cảnh báo (GiB)', min: 1, max: 65535 },
    { key: 'log_days', label: 'Giữ log tạm (ngày)', min: 0, max: 365 },
    {
      key: 'browser_days',
      label: 'Giữ hồ sơ browser test (ngày)',
      min: 0,
      max: 365,
    },
  ];

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(draft);
      }}
    >
      <div className="grid gap-3 @2xl:grid-cols-2">
        <div className="space-y-3 rounded-xl border border-border bg-secondary/40 p-3.5 text-xs">
          <div className="font-semibold text-high">
            Điều kiện tự động dọn cache
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-normal">Tự dọn cache khi thẻ sang Done</span>
            <SwitchToggle
              ariaLabel="Dọn khi Done"
              checked={draft.done}
              onChange={(next) => setDraft({ ...draft, done: next })}
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-normal">Tự dọn cache khi thẻ Cancelled</span>
            <SwitchToggle
              ariaLabel="Dọn khi Cancelled"
              checked={draft.cancelled}
              onChange={(next) => setDraft({ ...draft, cancelled: next })}
            />
          </div>
          <p className={muted}>
            Chỉ tự dọn cache trung gian phát sinh trong lượt Crew và luôn bỏ qua
            nếu chưa xác minh được Docker hoặc tiến trình.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-border bg-secondary/40 p-3.5 text-xs">
          {numberFields.map((field) => (
            <label key={field.key} className="space-y-1">
              <span className="block text-low">{field.label}</span>
              <input
                required
                className="w-full rounded-lg border border-border bg-primary px-2.5 py-1.5 font-ibm-plex-mono text-xs text-high outline-none focus:border-brand"
                type="number"
                min={field.min}
                max={field.max}
                value={draft[field.key]}
                onChange={(e) =>
                  setDraft({ ...draft, [field.key]: Number(e.target.value) })
                }
              />
            </label>
          ))}
        </div>
      </div>

      <div className={line}>
        <p className={muted}>
          Giá trị 0 ngày sẽ dọn ngay sau khi kết thúc. Hồ sơ test có thể chứa dữ
          liệu đăng nhập nên cân nhắc giữ theo nhu cầu debug.
        </p>
        <div className="flex flex-wrap items-center gap-2">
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
          <button className={primary} disabled={save.isPending}>
            {save.isPending ? 'Đang lưu…' : 'Lưu cài đặt'}
          </button>
          {save.isSuccess && (
            <Badge tone="success">
              <span role="status">Đã lưu</span>
            </Badge>
          )}
        </div>
      </div>
      {save.error && <Loading error={save.error} />}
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

  const allItemsSelected =
    Boolean(result?.items.length) &&
    result!.items.every((c) => selected.includes(c.path));
  const chosenBytes = chosen.reduce((a, c) => a + c.bytes, 0);

  return (
    <Panel
      title="Cache và tiến trình"
      subtitle="Quét trước các thư mục build/cache có thể giải phóng an toàn"
      tools={
        <button
          type="button"
          className={result ? action : primary}
          disabled={probe.isPending || apply.isPending}
          onClick={inspect}
        >
          <MagnifyingGlassIcon className="size-3.5" />
          <span>
            {probe.isPending
              ? 'Đang kiểm tra…'
              : result
                ? 'Quét lại'
                : 'Quét cache có thể dọn'}
          </span>
        </button>
      }
    >
      {row?.issue && (
        <Detail label="Thẻ liên kết">
          <span className="font-ibm-plex-mono">{row.issue}</span> · {row.status}
        </Detail>
      )}

      {usage && Object.keys(usage.groups).length > 0 && (
        <div className="flex flex-wrap gap-2 border-b border-border/70 px-4 py-3">
          {Object.entries(usage.groups).map(([k, v]) => (
            <span
              key={k}
              className="rounded-lg border border-border bg-secondary/50 px-2.5 py-1 text-xs"
            >
              <span className="text-low">{labels[k] ?? k}: </span>
              <strong className="font-ibm-plex-mono text-high">
                {size(v)}
              </strong>
            </span>
          ))}
        </div>
      )}

      <div className="space-y-3 p-4">
        {usage?.incomplete && (
          <AlertBanner tone="warning">
            Không đọc được một phần thư mục nên số liệu dung lượng chỉ mang tính
            ước tính.
          </AlertBanner>
        )}

        {!result && !apply.data && (
          <p className={muted}>
            Nhấn <strong>Quét cache có thể dọn</strong> để kiểm tra các thư mục
            tạm đủ điều kiện. Không bao giờ xoá workspace, nhánh Git hay thư
            viện đã cài.
          </p>
        )}

        {probe.error && <Loading error={probe.error} />}
        {apply.error && <Loading error={apply.error} />}
        {apply.data && (
          <AlertBanner tone="success">
            <span role="status">
              Đã dọn sạch <strong>{size(apply.data.bytes)}</strong> cache trung
              gian.
            </span>
          </AlertBanner>
        )}

        {result && (
          <div className="space-y-3">
            {!!result.runs.length && (
              <details className="rounded-xl border border-border bg-secondary/35 px-3.5 py-2 text-xs">
                <summary className="cursor-pointer font-medium text-brand">
                  Lượt chạy gần đây ({result.runs.length})
                </summary>
                <div className="mt-2 space-y-1.5 border-t border-border/70 pt-2">
                  {result.runs.map((r) => (
                    <div className={line} key={r.execution}>
                      <span className={mono}>
                        {r.execution.slice(0, 8)} · {r.status}
                      </span>
                      <span className="font-ibm-plex-mono text-low">
                        Log {size(r.log)} · Tạm {size(r.temp)}
                      </span>
                    </div>
                  ))}
                </div>
              </details>
            )}

            {result.reason && (
              <AlertBanner tone="warning">
                <span role="status">
                  {reasons[result.reason] ?? result.reason}
                </span>
              </AlertBanner>
            )}

            {(result.containers.length > 0 ||
              result.pids.length > 0 ||
              result.ports.length > 0) && (
              <AlertBanner tone="error" title="Phát hiện tài nguyên đang chạy">
                <div className="flex flex-wrap gap-3 font-ibm-plex-mono">
                  {!!result.containers.length && (
                    <span>Docker: {result.containers.join(', ')}</span>
                  )}
                  {!!result.pids.length && (
                    <span>PID: {result.pids.join(', ')}</span>
                  )}
                  {!!result.ports.length && (
                    <span>TCP: {result.ports.join(', ')}</span>
                  )}
                </div>
              </AlertBanner>
            )}

            {result.docker_unknown && (
              <AlertBanner tone="warning" title="Chưa xác minh được Docker">
                <div className="space-y-2">
                  <p>
                    Dọn tự động đang bỏ qua workspace này để đảm bảo an toàn cho
                    container đang chạy (nếu có).
                  </p>
                  {!!result.items.length && (
                    <label className="flex cursor-pointer items-center gap-2 text-high">
                      <input
                        type="checkbox"
                        checked={ack}
                        onChange={(e) => setAck(e.target.checked)}
                        className="accent-brand"
                      />
                      <span>
                        Tôi đã kiểm tra Docker và chấp nhận dọn cache khi chưa
                        xác minh được mount.
                      </span>
                    </label>
                  )}
                </div>
              </AlertBanner>
            )}

            {!result.reason && !result.items.length && (
              <AlertBanner tone="success">
                Không phát hiện thêm thư mục cache trung gian nào cần dọn trong
                workspace này.
              </AlertBanner>
            )}

            {!!result.items.length && (
              <div className="overflow-hidden rounded-xl border border-border bg-primary/40">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-secondary/50 px-3.5 py-2.5 text-xs">
                  <button
                    type="button"
                    disabled={apply.isPending}
                    onClick={() =>
                      setSelected(
                        allItemsSelected
                          ? []
                          : result.items.map((item) => item.path)
                      )
                    }
                    className="inline-flex items-center gap-2 font-medium text-high"
                  >
                    <span
                      className={cn(
                        'flex size-4 items-center justify-center rounded border transition-colors',
                        allItemsSelected
                          ? 'border-brand bg-brand text-on-brand'
                          : 'border-border bg-primary'
                      )}
                    >
                      {allItemsSelected && (
                        <CheckIcon className="size-3" weight="bold" />
                      )}
                    </span>
                    <span>
                      Chọn tất cả ({chosen.length}/{result.items.length})
                    </span>
                  </button>

                  <button
                    type="button"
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
                    <TrashIcon className="size-3.5" />
                    <span>
                      {apply.isPending
                        ? 'Đang dọn…'
                        : `Dọn ${size(chosenBytes)}`}
                    </span>
                  </button>
                </div>

                <div className="max-h-72 divide-y divide-border/70 overflow-auto">
                  {result.items.map((c) => {
                    const checked = selected.includes(c.path);
                    return (
                      <label
                        key={c.path}
                        className={cn(
                          'flex cursor-pointer items-start gap-2.5 px-3.5 py-2.5 text-xs transition-colors',
                          checked ? 'bg-brand/[0.07]' : 'hover:bg-secondary/40'
                        )}
                      >
                        <input
                          type="checkbox"
                          className="mt-0.5 accent-brand"
                          disabled={apply.isPending}
                          checked={checked}
                          onChange={(e) =>
                            setSelected(
                              e.target.checked
                                ? [...selected, c.path]
                                : selected.filter((p) => p !== c.path)
                            )
                          }
                        />
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span className="block break-words font-ibm-plex-mono text-high [overflow-wrap:anywhere]">
                            {displayCachePath(c.path)}
                          </span>
                          <span className="block text-low">
                            {c.execution
                              ? 'Crew · ' + c.execution.slice(0, 8)
                              : 'Chưa rõ lượt tạo · chỉ dọn thủ công'}
                          </span>
                        </span>
                        <span className="shrink-0 font-ibm-plex-mono font-semibold text-high">
                          {size(c.bytes)}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}
