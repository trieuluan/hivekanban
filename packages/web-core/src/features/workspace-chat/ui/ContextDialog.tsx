import { useRef, useState, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  contextAction,
  type ContextMode,
  type ContextState,
} from './contextActions';
import { AgentIcon, getAgentName } from '@/shared/components/AgentIcon';
import type { BaseCodingAgent } from 'shared/types';

type Props = {
  id: string;
  mode: ContextMode;
  initialFocus: string;
  branch?: string | null;
  close: () => void;
  complete: (target: string | undefined, message: string) => void;
};
const secondary =
  'rounded-md border border-border bg-secondary px-3 py-1.5 text-normal hover:text-high';
const primary =
  'rounded-md bg-brand px-3 py-1.5 font-medium text-black disabled:opacity-50';
const label = (s: string) =>
  s === 'ANTIGRAVITY' ? 'AGY' : getAgentName(s as BaseCodingAgent);
const groups = [
  ['decisions', 'Quyết định kỹ thuật'],
  ['files', 'Tệp thay đổi và tham chiếu'],
  ['qa', 'Bằng chứng QA và kiểm thử'],
];
type Preview = { summary: string; engine: string; revision?: string };

export function ContextDialog({
  id,
  mode,
  initialFocus,
  branch,
  close,
  complete,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const client = useQueryClient();
  const history = mode === 'history';
  const switching = mode === 'handoff';
  const { data, error } = useQuery({
    queryKey: ['session-context', id, 'dialog', mode],
    queryFn: () =>
      contextAction<ContextState>(id, history ? 'checkpoints' : 'status'),
    gcTime: 0,
  });
  const [focus, setFocus] = useState(initialFocus);
  const [target, setTarget] = useState('');
  const [omit, setOmit] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [failure, setFailure] = useState('');
  const checkpoint =
    data?.checkpoints.find(
      (c) => c.id === (selected || data.restore_request)
    ) ?? data?.checkpoints[0];
  const dest =
    target ||
    data?.targets.find((a) => a === 'CODEX' && data.executor !== a) ||
    data?.targets.find((a) => a !== data.executor) ||
    data?.targets[0] ||
    '';
  useEffect(() => {
    const node = dialog.current;
    const opener = document.activeElement;
    node?.showModal();
    return () => {
      node?.close();
      if (
        opener instanceof HTMLElement &&
        (document.activeElement === document.body ||
          node?.contains(document.activeElement))
      )
        opener.focus();
    };
  }, []);
  async function run(action: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setFailure('');
    setBusy(true);
    try {
      if (action === 'settings' || action === 'dismiss') {
        await contextAction(
          id,
          action,
          action === 'settings' ? { automatic: !data?.automatic } : {}
        );
        await client.invalidateQueries({ queryKey: ['session-context', id] });
        return;
      }
      if (action === 'preview') {
        if (!preview)
          setPreview(await contextAction<Preview>(id, action, { focus, omit }));
        setEditing(true);
        return;
      }
      const result = await contextAction<{
        session_id?: string;
        engine: string;
        deferred?: boolean;
      }>(
        id,
        action,
        history
          ? { checkpoint: checkpoint?.id }
          : {
              focus,
              omit,
              target: switching ? dest : undefined,
              summary: preview?.summary,
              revision: preview?.revision,
            }
      );
      void client.invalidateQueries({ queryKey: ['session-context', id] });
      complete(
        result.session_id,
        result.deferred
          ? 'Sẽ nén khi tiến trình kết thúc'
          : result.engine === 'native'
            ? 'Đã bắt đầu nén ngữ cảnh'
            : 'Đã lưu điểm khôi phục. Bản tóm tắt sẽ được dùng ở tin nhắn tiếp theo.'
      );
    } catch (e) {
      setFailure(String(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  const title = history
    ? 'Lịch sử điểm lưu'
    : editing
      ? 'Bản tóm tắt bàn giao'
      : switching
        ? 'Thu gọn và chuyển agent'
        : 'Nén ngữ cảnh';
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      className="m-auto w-[680px] max-w-[94vw] overflow-hidden rounded-2xl border border-border bg-panel p-0 text-sm text-normal shadow-xl backdrop:bg-black/60 backdrop:backdrop-blur-sm"
    >
      <header className="flex items-center gap-3 border-b border-border px-4 py-3">
        <strong className="text-high">{title}</strong>
        {data && (
          <span className="truncate rounded border border-brand/40 bg-brand/10 px-2 py-0.5 text-xs text-brand">
            {label(data.executor || '')} {switching && ' → ' + label(dest)}
          </span>
        )}
        <button
          type="button"
          className="ml-auto text-low hover:text-high"
          disabled={busy}
          onClick={close}
          aria-label="Đóng"
        >
          Esc ×
        </button>
      </header>
      <fieldset
        disabled={busy}
        className="max-h-[68vh] min-w-0 space-y-3 overflow-y-auto p-4"
      >
        {!data && !error && <p>Đang tải…</p>}
        {data &&
          (history ? (
            <>
              {data.restore_request && (
                <div className="flex justify-between text-brand">
                  Captain yêu cầu khôi phục{' '}
                  <button onClick={() => void run('dismiss')}>Từ chối</button>
                </div>
              )}
              {!checkpoint ? (
                <p>Chưa có điểm lưu.</p>
              ) : (
                <>
                  <div className="grid gap-2 sm:grid-cols-[190px_1fr]">
                    <div className="max-h-80 space-y-1 overflow-auto">
                      {data.checkpoints.map((c) => (
                        <button
                          key={c.id}
                          className={
                            'block w-full rounded-md border p-2 text-left ' +
                            (checkpoint.id === c.id
                              ? 'border-brand bg-brand/10'
                              : 'border-border')
                          }
                          onClick={() => {
                            setSelected(c.id);
                            setConfirm(false);
                          }}
                        >
                          {label(c.executor)} · {c.kind}
                          <span className="block text-xs text-low">
                            {new Date(
                              c.created_at.replace(' ', 'T') + 'Z'
                            ).toLocaleString()}{' '}
                            · {c.engine}
                          </span>
                        </button>
                      ))}
                    </div>
                    <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-secondary p-3 text-xs">
                      {checkpoint.summary}
                    </pre>
                  </div>
                  <p className={confirm ? 'text-brand' : 'text-low'}>
                    {confirm
                      ? 'Mở phiên mới từ điểm lưu này? Phiên hiện tại và mã nguồn được giữ nguyên.'
                      : 'Chỉ khôi phục ngữ cảnh. Các tệp trong workspace vẫn ở phiên bản hiện tại.'}
                  </p>
                </>
              )}
            </>
          ) : editing && preview ? (
            <label className="block text-low">
              Nội dung gửi cho {label(dest)} · {preview.engine} · ước tính{' '}
              {Math.ceil(new TextEncoder().encode(preview.summary).length / 3)}{' '}
              token
              <textarea
                className="mt-2 h-[40vh] w-full rounded-md border border-border bg-secondary p-3 font-mono text-xs text-normal"
                value={preview.summary}
                onChange={(e) =>
                  setPreview({ ...preview, summary: e.target.value })
                }
              />
            </label>
          ) : (
            <>
              {switching && (
                <>
                  <div className="grid grid-cols-3 gap-2">
                    {['CODEX', 'ANTIGRAVITY', 'CLAUDE_CODE']
                      .filter((a) => data.targets.includes(a))
                      .map((a) => (
                        <button
                          key={a}
                          aria-pressed={dest === a}
                          className={
                            'flex items-center gap-2 rounded-lg border p-3 text-xs ' +
                            (dest === a
                              ? 'border-brand bg-brand/10 text-high'
                              : 'border-border')
                          }
                          onClick={() => setTarget(a)}
                        >
                          <AgentIcon
                            agent={a as BaseCodingAgent}
                            className="size-4"
                          />
                          {label(a)}
                        </button>
                      ))}
                  </div>
                  <label className="flex items-center justify-between gap-3">
                    Tất cả CLI
                    <select
                      className={secondary}
                      value={dest}
                      onChange={(e) => setTarget(e.target.value)}
                    >
                      {data.targets.map((a) => (
                        <option key={a} value={a}>
                          {label(a)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="rounded-md bg-secondary p-3 text-xs text-low">
                    <p className="truncate text-normal">
                      Giữ workspace · {branch}
                    </p>
                    Giữ phiên gốc, bản nháp và hàng đợi. Phiên mới chờ tin nhắn
                    đầu tiên.
                  </div>
                  <p className="text-xs text-low">
                    Nhóm thông tin ưu tiên trong bản bàn giao
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {groups.map(([key, name]) => (
                      <label
                        key={key}
                        className="flex justify-between rounded-md border border-border p-2 text-xs"
                      >
                        {name}
                        <input
                          className="accent-brand"
                          type="checkbox"
                          checked={!omit.includes(key)}
                          onChange={() => {
                            setOmit(
                              omit.includes(key)
                                ? omit.filter((k) => k !== key)
                                : [...omit, key]
                            );
                            setPreview(undefined);
                          }}
                        />
                      </label>
                    ))}
                  </div>
                </>
              )}
              <label className="block text-xs text-low">
                Trọng tâm cần giữ
                <textarea
                  rows={3}
                  maxLength={500}
                  value={focus}
                  placeholder="Ví dụ: giữ quyết định kỹ thuật và các bước QA còn thiếu"
                  onChange={(e) => {
                    setFocus(e.target.value);
                    setPreview(undefined);
                  }}
                  className="mt-1 w-full rounded-md border border-border bg-secondary p-2 text-sm text-normal"
                />
              </label>
              {!switching && (
                <>
                  <label className="flex justify-between">
                    Tự nén khi đo được mức sử dụng từ {data.threshold ?? 85}%
                    <input
                      className="accent-brand"
                      type="checkbox"
                      checked={data.automatic}
                      onChange={() => void run('settings')}
                    />
                  </label>
                  <p className="text-xs text-low">
                    {data.running
                      ? 'Yêu cầu chờ tiến trình hiện tại kết thúc, kể cả khi terminal đang mở.'
                      : data.native &&
                          !(focus.trim() && data.executor === 'CODEX')
                        ? 'Ưu tiên nén trực tiếp bằng CLI.'
                        : 'Phiên CLI mới sẽ nhận bản tóm tắt ở lượt tiếp theo.'}
                  </p>
                </>
              )}
            </>
          ))}
      </fieldset>
      {(failure || error) && (
        <p role="alert" className="px-4 pb-2 text-error">
          {failure || String(error)}
        </p>
      )}
      <footer className="flex items-center justify-end gap-2 border-t border-border p-3">
        {busy && (
          <span role="status" className="mr-auto text-low">
            Đang xử lý…
          </span>
        )}
        <button
          className={secondary}
          disabled={busy}
          onClick={() =>
            editing ? setEditing(false) : confirm ? setConfirm(false) : close()
          }
        >
          {editing || confirm ? 'Quay lại' : 'Hủy'}
        </button>
        <button
          className={primary}
          disabled={
            !data ||
            busy ||
            (switching && !dest) ||
            (history && !checkpoint) ||
            (editing && !preview?.summary.trim())
          }
          onClick={() => {
            if (history && !confirm) setConfirm(true);
            else
              void run(
                history ? 'restore' : switching && !editing ? 'preview' : mode
              );
          }}
        >
          {history
            ? confirm
              ? 'Xác nhận mở phiên mới'
              : 'Khôi phục…'
            : switching
              ? editing
                ? 'Chuyển sang ' + label(dest)
                : 'Xem và sửa tóm tắt →'
              : data?.running
                ? 'Nén sau lượt này'
                : 'Nén ngữ cảnh'}
        </button>
      </footer>
    </dialog>
  );
}
