import { useRef, useState } from 'react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { ShieldCheckIcon, GearIcon } from '@phosphor-icons/react';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
} from '@vibe/ui/components/KeyboardDialog';
import { Button } from '@vibe/ui/components/Button';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';

const commands = {
  rust: 'Rust · cargo check',
  web: 'Web · pnpm check',
  python: 'Python · python3 -m pytest -q',
};
type Check = keyof typeof commands;
const rules = {
  browser: 'CDP · Yêu cầu preview_qa đạt, không lỗi Console hoặc Network',
  force_push: 'Chặn Git force push',
  sensitive: 'Bảo vệ tệp nhạy cảm (.env, khóa, thông tin đăng nhập)',
  checkout: 'Chặn đường dẫn tuyệt đối vào checkout chính',
  lint: 'Claude Code · Chạy ESLint sau khi sửa JS, TS hoặc Vue',
  format: 'Claude Code · Format sau khi sửa bằng rustfmt hoặc Prettier',
};
const permissions = {
  pre_force_push: rules.force_push,
  pre_sensitive: rules.sensitive,
  pre_checkout: rules.checkout,
  post_format: rules.format,
  post_lint: rules.lint,
  stop_browser: rules.browser,
  stop_rust: commands.rust,
  stop_web: commands.web,
  stop_python: commands.python,
};
type Grant = {
  plugin: string;
  version: string;
  hash: string;
  hook: keyof typeof permissions;
};
const identity = (g: Grant) =>
  JSON.stringify([g.plugin, g.version, g.hash, g.hook]);
type Config = Record<keyof typeof rules, boolean> & {
  grants: Grant[];
  enabled: boolean;
  seconds: number;
  retries: number;
  checks: Check[];
};
const labels = {
  running: 'Đang kiểm tra',
  passed: 'Đạt',
  failed: 'Thất bại',
  blocked: 'Bị chặn',
  skipped: 'Không có tệp phù hợp',
};
type State = keyof typeof labels;
type Report = {
  state: State;
  attempt: number;
  revision: string[];
  note: string;
  checks: { command: string; state: State; log: string }[];
};

async function request<T>(
  url: string,
  config?: Config | { repositories: string[]; granted: boolean }
): Promise<T> {
  const response = await makeLocalApiRequest(
    url,
    config
      ? {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(config),
        }
      : {}
  );
  if (!response.ok) throw new Error('Không thể cập nhật xác minh');
  return response.json();
}

function useConfig(projectId: string) {
  return useQuery({
    queryKey: ['verification', projectId],
    queryFn: () => request<Config>(`/v1/projects/${projectId}/verification`),
    staleTime: 30000,
  });
}

const trustLabels = {
  no_git: 'Chưa có Git',
  unavailable: 'Không truy cập được',
  trusted: 'Đã tin cậy',
  changed: 'Kho đã thay đổi',
  pending: 'Chưa cấp quyền',
};
type Trust = {
  repos: {
    id: string;
    name: string;
    state: keyof typeof trustLabels;
    granted: boolean;
  }[];
  custom: boolean;
  enabled: boolean;
};
function RepositoryChecks({
  projectId,
  start,
  finish,
  busy,
}: {
  projectId: string;
  start: () => boolean;
  finish: () => void;
  busy: boolean;
}) {
  const url = `/v1/projects/${projectId}/verification/trust`;
  const client = useQueryClient();
  const key = ['verification-trust', projectId];
  const { data, isError } = useQuery({
    queryKey: key,
    queryFn: () => request<Trust>(url),
  });
  const change = useMutation({
    mutationFn: (granted: boolean) =>
      request<Trust>(url, {
        repositories: data?.repos.map((r) => r.id) ?? [],
        granted,
      }),
    onSuccess: (saved) => client.setQueryData(key, saved),
    onSettled: finish,
  });
  if (!data)
    return (
      <p>{isError ? 'Không tải được quyền kho mã' : 'Đang kiểm tra kho mã…'}</p>
    );
  if (!data.repos.length) return null;
  const ready = data.repos.every((r) => r.state === 'trusted') && data.enabled;
  const grantable = data.repos.every(
    (r) => r.state !== 'no_git' && r.state !== 'unavailable'
  );
  return (
    <section className="rounded-lg border border-border p-3 space-y-2 text-sm">
      <strong>
        Kiểm thử tự động ·{' '}
        {data.custom
          ? 'Theo cấu hình dự án'
          : ready
            ? 'Bật theo kho mã'
            : 'Chưa bật cho tất cả kho'}
      </strong>
      {data.repos.map((r) => (
        <div key={r.id} className="flex justify-between gap-2">
          <span>{r.name}</span>
          <span>{trustLabels[r.state]}</span>
        </div>
      ))}
      <p className="text-low">
        Quyền chạy kiểm thử áp dụng cho các dự án dùng chung kho trên máy này.
        Cấu hình kiểm thử riêng bên dưới được ưu tiên.
      </p>
      {!ready && grantable && !data.custom && (
        <button
          type="button"
          className="text-brand"
          disabled={busy}
          onClick={() => {
            if (start()) change.mutate(true);
          }}
        >
          Cho phép chạy kiểm thử trên các kho này
        </button>
      )}
      {data.repos.some((r) => r.granted) && (
        <button
          type="button"
          className="text-low"
          disabled={busy}
          onClick={() => {
            if (start()) change.mutate(false);
          }}
        >
          Thu hồi quyền kiểm thử tự động trên các kho này
        </button>
      )}
      {change.isError && (
        <p role="alert">
          Không thể cập nhật quyền. Kiểm tra lại danh sách kho.
        </p>
      )}
    </section>
  );
}
export function VerificationSettings({
  projectId,
  compact = false,
}: {
  projectId: string;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const start = () => {
    if (saving.current) return false;
    saving.current = true;
    setBusy(true);
    return true;
  };
  const finish = () => {
    saving.current = false;
    setBusy(false);
  };
  const { data, isError } = useConfig(projectId);
  const [edited, setDraft] = useState<Config>();
  const draft = edited ?? data;
  const catalog = useQuery({
    queryKey: ['verification-hooks'],
    enabled: open,
    queryFn: () => request<Grant[]>('/v1/verification/hooks'),
  });
  const grants = new Map((catalog.data ?? []).map((g) => [identity(g), g]));
  const selected = new Map((draft?.grants ?? []).map((g) => [identity(g), g]));
  const entries = new Map([...grants, ...selected]);
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (config: Config) =>
      request<Config>(`/v1/projects/${projectId}/verification`, config),
    onSuccess: (saved) => {
      client.setQueryData(['verification', projectId], saved);
      setOpen(false);
    },
    onSettled: finish,
  });
  return (
    <>
      <button
        type="button"
        title="Hooks & Xác minh"
        aria-label="Hooks & Xác minh"
        className="inline-flex items-center gap-1.5 text-low hover:text-high"
        onClick={() => {
          setDraft(undefined);
          save.reset();
          setOpen(true);
        }}
      >
        <GearIcon size={15} />
        {!compact && `Xác minh bắt buộc · ${data?.enabled ? 'Bật' : 'Tắt'}`}
      </button>
      <Dialog
        open={open}
        uncloseable={busy}
        onOpenChange={(next) => {
          if (!saving.current) setOpen(next);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Hooks & Xác minh</DialogTitle>
            <DialogDescription>
              Trước khi chuyển sang Review hoặc Done, Crew kiểm tra các tệp đã
              đổi so với nhánh đích. Chỉ bật cho dự án tin cậy vì script và mã
              kiểm thử chạy trên máy này.
            </DialogDescription>
          </DialogHeader>
          {open && (
            <RepositoryChecks
              projectId={projectId}
              start={start}
              finish={finish}
              busy={busy}
            />
          )}
          {!draft ? (
            <p>{isError ? 'Không tải được cấu hình' : 'Đang tải…'}</p>
          ) : (
            <>
              <label className="flex items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(e) =>
                    setDraft({ ...draft, enabled: e.target.checked })
                  }
                />
                Bật xác minh bắt buộc cho dự án
              </label>
              <div className="rounded-lg border border-border p-3 space-y-2">
                {(Object.keys(commands) as Check[]).map((k) => (
                  <label
                    key={k}
                    className="flex items-center gap-2 font-mono text-sm"
                  >
                    <input
                      type="checkbox"
                      checked={draft.checks.includes(k)}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          checks: e.target.checked
                            ? [...draft.checks, k]
                            : draft.checks.filter((x) => x !== k),
                        })
                      }
                    />
                    {commands[k]}
                  </label>
                ))}
              </div>
              <div className="rounded-lg border border-border p-3 space-y-2 text-sm">
                {(Object.keys(rules) as (keyof typeof rules)[]).map((k) => (
                  <label key={k} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={!!draft[k]}
                      onChange={(e) =>
                        setDraft({ ...draft, [k]: e.target.checked })
                      }
                    />
                    {rules[k]}
                  </label>
                ))}
                <p className="text-xs text-low">
                  Quy tắc lệnh chỉ áp dụng khi CLI gửi yêu cầu kiểm tra. Format
                  chạy trong worktree với quyền của bạn.
                </p>
              </div>
              <details
                className="rounded-lg border border-border p-3 text-sm"
                open={selected.size > 0}
              >
                <summary className="cursor-pointer font-medium">
                  Quyền hook của plugin · {selected.size}
                </summary>
                <p className="my-2 text-xs text-low">
                  Chỉ bật từng quyền ở phiên bản đã kiểm tra. Khi plugin đổi
                  phiên bản hoặc nội dung, hãy bỏ quyền cũ và duyệt lại.
                </p>
                {catalog.isError ? (
                  <p role="alert">Không đọc được danh sách plugin.</p>
                ) : catalog.isLoading ? (
                  <p>Đang tải…</p>
                ) : (
                  !entries.size && <p>Chưa có plugin hỗ trợ hivekanbanHooks.</p>
                )}
                {Array.from(entries, ([key, g]) => (
                  <label key={key} className="flex gap-2 my-2 items-start">
                    <input
                      type="checkbox"
                      checked={selected.has(key)}
                      onChange={(e) => {
                        const next = new Map(selected);
                        if (e.target.checked) next.set(key, g);
                        else next.delete(key);
                        setDraft({ ...draft, grants: [...next.values()] });
                      }}
                    />
                    <span className="break-all">
                      {g.plugin} · {g.version} ·{' '}
                      <code title={g.hash}>{g.hash.slice(0, 8)}</code> ·{' '}
                      {permissions[g.hook]}
                      {!grants.has(key) && catalog.isSuccess && (
                        <span className="text-error">
                          {' '}
                          · Quyền đã hết hiệu lực
                        </span>
                      )}
                    </span>
                  </label>
                ))}
              </details>
              <div className="flex items-center justify-between">
                <label>
                  Giây mỗi lệnh{' '}
                  <input
                    className="w-20 rounded border border-border bg-panel p-1"
                    type="number"
                    min="5"
                    max="600"
                    value={draft.seconds}
                    onChange={(e) =>
                      setDraft({ ...draft, seconds: Number(e.target.value) })
                    }
                  />
                </label>
                <label>
                  Tự sửa{' '}
                  <select
                    className="rounded border border-border bg-panel p-1"
                    value={draft.retries}
                    onChange={(e) =>
                      setDraft({ ...draft, retries: Number(e.target.value) })
                    }
                  >
                    {[0, 1, 2].map((i) => (
                      <option key={i} value={i}>
                        {i ? i + ' lần' : 'Tắt'}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="text-xs text-low">
                Khi tự sửa, agent nhận tối đa 8 KB log lỗi đã lọc. Dừng nếu lỗi
                lặp lại, code không đổi hoặc thiếu môi trường.
              </p>
              {save.isError && <p role="alert">Không lưu được cấu hình.</p>}
              <Button
                disabled={
                  busy ||
                  !Number.isInteger(draft.seconds) ||
                  draft.seconds < 5 ||
                  draft.seconds > 600 ||
                  (draft.enabled &&
                    !draft.checks.length &&
                    !selected.size &&
                    !(Object.keys(rules) as (keyof typeof rules)[]).some(
                      (k) => draft[k]
                    ))
                }
                onClick={() => {
                  if (start()) save.mutate(draft);
                }}
              >
                Lưu cấu hình
              </Button>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Badge({ state }: { state: State }) {
  return (
    <span
      className={
        state === 'passed'
          ? 'text-success'
          : state === 'failed' || state === 'blocked'
            ? 'text-error'
            : 'text-brand'
      }
    >
      {labels[state]}
    </span>
  );
}
export function VerificationActivity({
  workspaceId,
  projectId,
}: {
  workspaceId: string;
  projectId: string;
}) {
  const [open, setOpen] = useState(false);
  const config = useConfig(projectId);
  const reports = useQuery({
    queryKey: ['verification-history', workspaceId],
    queryFn: () =>
      request<Report[]>(`/v1/workspaces/${workspaceId}/verification`),
    enabled: !!config.data?.enabled,
    refetchInterval: (q) =>
      q.state.data?.[0]?.state === 'running' ? 1500 : 10000,
  });
  const latest = reports.data?.[0];
  if (!config.data?.enabled || !latest) return null;
  return (
    <section className="mb-2.5 space-y-1.5 border-b border-border pb-2.5 px-1">
      <div className="flex items-center gap-1.5">
        <ShieldCheckIcon size={15} className="text-brand" />
        <span className="font-medium mr-auto">Xác minh</span>
        <button
          type="button"
          className="text-low hover:text-high"
          onClick={() => setOpen(true)}
        >
          Báo cáo ↗
        </button>
        <VerificationSettings projectId={projectId} compact />
      </div>
      <div className="rounded-lg bg-panel p-2 space-y-1">
        <div className="flex justify-between">
          <Badge state={latest.state} />
          <span className="text-low">Lần {latest.attempt + 1}</span>
        </div>
        {latest.checks.map((s) => (
          <div key={s.command} className="flex items-center gap-2">
            <span className="truncate font-mono mr-auto" title={s.command}>
              {s.command}
            </span>
            <Badge state={s.state} />
          </div>
        ))}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Báo cáo xác minh</DialogTitle>
            <DialogDescription>
              5 lượt gần nhất của workspace, từ mới đến cũ
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 max-h-[60vh] overflow-auto">
            {reports.data?.map((r, i) => (
              <article
                key={i}
                className="rounded-lg border border-border p-3 space-y-2"
              >
                <div className="flex gap-2 items-center font-medium">
                  <Badge state={r.state} /> ·{' '}
                  {r.attempt ? 'Tự sửa lần ' + r.attempt : 'Lượt ban đầu'}{' '}
                  <span className="ml-auto text-low font-mono text-xs">
                    {r.revision
                      .map((x) => x.split(' ')[1]?.slice(0, 8))
                      .join(' · ')}
                  </span>
                </div>
                {r.note && <p className="text-sm text-low">{r.note}</p>}
                {r.checks.map((s) => (
                  <details
                    key={s.command}
                    open={i === 0 && s.state === 'failed'}
                  >
                    <summary className="cursor-pointer font-mono text-sm">
                      {s.command} · <Badge state={s.state} />
                    </summary>
                    <pre className="text-xs whitespace-pre-wrap break-all bg-panel rounded p-2 max-h-56 overflow-auto">
                      {s.log || 'Không có log'}
                    </pre>
                  </details>
                ))}
              </article>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
