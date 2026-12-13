import { browserContext } from './browserContext';
import { useEffect, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import {
  CrosshairIcon,
  XIcon,
  TerminalIcon,
  GlobeIcon,
} from '@phosphor-icons/react';
import {
  getDesktopBridge,
  type BrowserIssue,
  type PointTarget,
} from '@vibe/ui/lib/platform';
import { useBrowserTabsStore } from '@/shared/stores/useBrowserTabsStore';
import { useInspectModeStore } from '../model/store/useInspectModeStore';

const panel =
  'rounded-xl border border-border bg-panel text-base text-normal shadow-2xl';
const primary =
  'rounded-md bg-brand px-3 py-1.5 font-medium text-black disabled:opacity-40';
const secondary =
  'rounded-md border border-border bg-secondary px-2 py-1.5 hover:text-high disabled:opacity-40';
const icon = 'size-4 shrink-0';
function toFile(png: string, i: number) {
  return new File(
    [Uint8Array.from(atob(png), (c) => c.charCodeAt(0))],
    'element-' + Date.now() + '-' + (i + 1) + '.png',
    { type: 'image/png' }
  );
}
export function pointText(p: PointTarget) {
  return {
    url: p.url,
    viewport: p.viewport,
    tag: p.tag,
    dom: p.dom,
    selector: p.selector,
    component: p.component || undefined,
    source: p.source || undefined,
    width: p.width,
    height: p.height,
    styles: p.styles,
  };
}
function useSubmit(workspace: string, tab: string) {
  const sink = useInspectModeStore((s) => s.byWorkspace[workspace]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  async function submit(
    text: string,
    images: File[],
    direct: boolean,
    close: () => void
  ) {
    if (lock.current || !sink) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      if (
        useBrowserTabsStore.getState().activeTabIdByWorkspace[workspace] !==
          tab ||
        !(await sink.submit(text, images, direct))
      )
        throw new Error();
      close();
    } catch {
      setError('Chưa gửi được. Hãy kiểm tra tab và phiên chat rồi thử lại.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return {
    submit,
    canAdd: !!sink && !busy,
    canSend: sink?.canSend && !busy,
    error: error || (!sink ? 'Mở phiên chat để đính kèm.' : ''),
  };
}

export function InspectButton({
  active,
  toggle,
}: {
  active: boolean;
  toggle: () => void;
}) {
  return (
    <button
      type="button"
      title="Chọn phần tử (Esc để thoát)"
      aria-label="Chọn phần tử"
      aria-pressed={active}
      onClick={toggle}
      className={
        'inline-flex shrink-0 items-center gap-1 rounded-md p-1.5 ' +
        (active
          ? 'bg-brand/15 text-brand'
          : 'text-low hover:bg-primary hover:text-normal')
      }
    >
      <CrosshairIcon className={icon} />
    </button>
  );
}

type Scope = { workspace: string; tab: string };
export function Picker({
  workspace,
  tab,
  close,
}: { close: () => void } & Scope) {
  const bridge = getDesktopBridge();
  const [hover, setHover] = useState<PointTarget | null>(null);
  const [points, setPoints] = useState<PointTarget[]>([]);
  const [prompt, setPrompt] = useState('');
  const [hint, setHint] = useState('');
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState(false);
  const current = points.at(-1);
  const editing = !!current && !adding;
  const version = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const latestHover = useRef<() => void>(() => {});
  const { submit, canAdd, canSend, error } = useSubmit(workspace, tab);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('keydown', escape, true);
      window.clearTimeout(timer.current);
    };
  }, [close]);
  function query(e: React.MouseEvent, full: boolean) {
    if (editing || loading || points.length >= 5 || !bridge?.inspectPoint)
      return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width,
      y = (e.clientY - rect.top) / rect.height;
    const id = full ? ++version.current : version.current;
    async function run() {
      if (full) setLoading(true);

      try {
        const point = await bridge?.inspectPoint?.(workspace, tab, x, y, full);
        if (id !== version.current) return;
        setHover(point ?? null);
        if (full) {
          if (!point?.selector) {
            setHint('Không chọn được phần tử. Thử lại trên trang đã tải.');
            return;
          }
          setPoints((prev) => [
            ...prev.filter((p) => p.selector !== point.selector),
            point,
          ]);
          setHint('');
          setAdding(false);
        }
      } catch {
        if (full) setHint('Không thể kết nối đến tab này.');
      } finally {
        if (full) setLoading(false);
      }
    }
    if (full) {
      window.clearTimeout(timer.current);
      timer.current = undefined;
      void run();
    } else {
      latestHover.current = () => void run();
      if (timer.current === undefined)
        timer.current = window.setTimeout(() => {
          timer.current = undefined;
          latestHover.current();
        }, 60);
    }
  }
  function finish(direct: boolean) {
    const text =
      (prompt.trim() || 'Kiểm tra các phần tử đã chọn.') +
      '\n\n' +
      browserContext(points.length + ' phần tử', points.map(pointText));
    void submit(
      text,
      points.flatMap((p, i) => (p.png ? [toFile(p.png, i)] : [])),
      direct,
      close
    );
  }
  return (
    <div className="absolute inset-0 z-30 overflow-hidden">
      <div
        className="absolute inset-0 cursor-crosshair"
        onMouseMove={(e) => query(e, false)}
        onClick={(e) => {
          if (editing && points.length < 5) {
            setAdding(true);
            setHover(null);
          } else query(e, true);
        }}
      />
      {points.concat(!editing && hover ? [hover] : []).map((p, i) => (
        <div
          key={i}
          className="pointer-events-none absolute rounded-sm border-2 border-brand bg-brand/10"
          style={{
            left: p.x * 100 + '%',
            top: p.y * 100 + '%',
            width: p.w * 100 + '%',
            height: p.h * 100 + '%',
          }}
        >
          <span
            className={
              'absolute left-0 whitespace-nowrap rounded bg-brand px-1 font-ibm-plex-mono text-sm text-black ' +
              (p.y > 0.05 ? 'bottom-full' : 'top-full')
            }
          >
            {p.tag} · {p.width} × {p.height}
          </span>
        </div>
      ))}
      {!editing && (
        <div className="absolute left-2 top-2 flex items-center gap-2 rounded-md bg-panel px-2 py-1 text-base shadow-lg">
          {loading ? 'Đang chụp…' : hint || 'Chọn phần tử'}
          {current && (
            <button
              type="button"
              className="text-brand"
              onClick={() => setAdding(false)}
            >
              Xong ({points.length})
            </button>
          )}
          <button type="button" onClick={close} aria-label="Thoát">
            <XIcon className={icon} />
          </button>
        </div>
      )}
      {editing && (
        <div
          role="dialog"
          aria-label="Yêu cầu chỉnh sửa"
          className={
            panel +
            ' absolute flex max-h-[96%] w-[340px] max-w-[96%] flex-col overflow-auto'
          }
          style={{
            left:
              current.x > 0.5
                ? 'max(2%, calc(' + current.x * 100 + '% - 352px))'
                : 'max(2%, min(calc(98% - 340px), calc(' +
                  (current.x + current.w) * 100 +
                  '% + 10px)))',
            top:
              'clamp(2%, calc(' +
              current.y * 100 +
              '% - 48px), max(2%, calc(98% - 330px)))',
            maxHeight:
              'min(96%, max(330px, calc(98% - ' +
              current.y * 100 +
              '% + 48px)))',
          }}
        >
          <header className="flex items-center gap-2 border-b border-border p-2.5 text-high">
            <CrosshairIcon className="size-4 text-brand" />
            Chỉnh sửa phần tử{' '}
            {points.length > 1 ? '(' + points.length + ')' : ''}
            <button type="button" className="ml-auto text-low" onClick={close}>
              Esc ×
            </button>
          </header>
          <div className="space-y-2 p-3">
            {points.map((p, i) => (
              <div key={i} className="flex items-center gap-2">
                {p.png ? (
                  <img
                    src={'data:image/png;base64,' + p.png}
                    alt="Vùng chọn"
                    className="h-12 w-20 rounded border border-border bg-secondary object-contain"
                  />
                ) : (
                  <span className="text-sm text-low">Không kèm ảnh</span>
                )}
                <div className="min-w-0 flex-1 font-ibm-plex-mono text-sm">
                  <div className="truncate text-high" title={p.selector}>
                    {p.selector}
                  </div>
                  {p.source && (
                    <div className="truncate text-brand" title={p.source}>
                      {p.source}
                    </div>
                  )}
                  <div className="truncate text-low">
                    {p.component || p.tag} · {p.width}×{p.height}
                  </div>
                </div>
                {points.length > 1 && (
                  <button
                    type="button"
                    aria-label="Bỏ phần tử"
                    onClick={() =>
                      setPoints(points.filter((item) => item !== p))
                    }
                  >
                    <XIcon className={icon} />
                  </button>
                )}
              </div>
            ))}
            <details className="text-low">
              <summary className="cursor-pointer">
                CSS · {Object.keys(current.styles ?? {}).length} thuộc tính
              </summary>
              {Object.entries(current.styles ?? {}).map(([k, v]) => (
                <div key={k} className="break-words font-ibm-plex-mono text-sm">
                  {k} = {v}
                </div>
              ))}
            </details>
            <textarea
              aria-label="Yêu cầu chỉnh sửa"
              placeholder="Bạn muốn sửa gì ở đây?"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              className="h-20 w-full resize-none rounded-md border border-border bg-primary p-2 text-high focus:border-brand focus:outline-none"
            />
            {error && (
              <div role="alert" className="text-error">
                {error}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {points.length < 5 && (
                <button
                  type="button"
                  className="mr-auto text-low hover:text-brand"
                  onClick={() => {
                    setAdding(true);
                    setHover(null);
                  }}
                >
                  + Chọn thêm
                </button>
              )}
              <button
                type="button"
                className={secondary}
                disabled={!canAdd}
                onClick={() => finish(false)}
              >
                Thêm vào chat
              </button>
              <button
                type="button"
                title={
                  canSend ? undefined : 'Có thể gửi trực tiếp khi agent rảnh'
                }
                className={primary}
                disabled={!canSend || !prompt.trim()}
                onClick={() => finish(true)}
              >
                Gửi
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function BrowserIssues({ workspace }: { workspace: string }) {
  const tab = useBrowserTabsStore((s) => s.activeTabIdByWorkspace[workspace]);
  const url = useBrowserTabsStore(
    (s) => s.tabsByWorkspace[workspace]?.find((item) => item.id === tab)?.url
  );
  if (!tab || !url || !getDesktopBridge()?.browserIssues) return null;
  return (
    <IssueBadge
      key={JSON.stringify([workspace, tab, url])}
      workspace={workspace}
      tab={tab}
    />
  );
}

function IssueBadge({ workspace, tab }: Scope) {
  const [items, setItems] = useState<BrowserIssue[]>([]);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<'all' | 'network' | 'console'>('all');
  const [ids, setIds] = useState<string[]>([]);
  const { canAdd, canSend, error, submit } = useSubmit(workspace, tab);
  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge?.browserIssues) return;
    let disposed = false,
      version = 0;
    let timer: number | undefined;
    function refresh() {
      if (timer !== undefined) return;
      timer = window.setTimeout(async () => {
        timer = undefined;
        const seq = ++version;
        const data = await bridge
          ?.browserIssues?.(workspace, tab)
          .catch(() => []);
        if (!disposed && seq === version) {
          setItems(data ?? []);
          if (!data?.length) setOpen(false);
        }
      }, 120);
    }
    refresh();
    const off = bridge.onBrowserCommand((e) => {
      if (
        e.type === 'agent_state' &&
        e.workspaceId === workspace &&
        e.tabId === tab
      )
        refresh();
    });
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      off();
    };
  }, [workspace, tab]);
  if (!items.length) return null;
  const count = items.filter((i) => i.kind === 'console').length;
  const network = items.length - count;
  const shown = items.filter((i) => filter === 'all' || i.kind === filter);
  const chosen = items.filter((i) => ids.includes(i.id));
  const all = shown.length > 0 && shown.every((i) => ids.includes(i.id));
  function finish(direct: boolean) {
    const context = chosen.map(({ kind, title, detail, response, count }) => ({
      kind,
      title,
      count,
      detail,
      response,
    }));
    const text =
      (direct ? 'Phân tích, sửa và kiểm thử các lỗi sau.' : 'Lỗi từ Preview.') +
      '\n\n' +
      browserContext(chosen.length + ' lỗi trình duyệt', context);
    void submit(text, [], direct, () => setOpen(false));
  }
  return (
    <Popover.Root
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (value) {
          setIds(items.map((i) => i.id));
          setFilter('all');
        }
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          title={count + ' Console · ' + network + ' Network'}
          aria-label="Lỗi trình duyệt"
          className="inline-flex shrink-0 items-center gap-2 rounded-md border border-error/30 bg-error/5 px-2 py-1 font-ibm-plex-mono text-base hover:bg-error/10"
        >
          {count > 0 && (
            <span className="flex items-center gap-1 text-error">
              <TerminalIcon className={icon} />
              {count}
            </span>
          )}
          {network > 0 && (
            <span className="flex items-center gap-1 text-warning">
              <GlobeIcon className={icon} />
              {network}
            </span>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={12}
          collisionPadding={12}
          aria-label="Sự cố trình duyệt"
          className={
            panel +
            ' z-[120] flex w-[490px] max-w-[94vw] flex-col overflow-hidden'
          }
          style={{
            maxHeight:
              'min(460px, var(--radix-popover-content-available-height))',
          }}
        >
          <header className="flex items-center gap-2 p-3 font-medium text-high">
            Sự cố trình duyệt
            <span className="text-sm font-normal text-low">Đã lọc dữ liệu</span>
            <Popover.Close className="ml-auto" aria-label="Đóng">
              <XIcon className={icon} />
            </Popover.Close>
          </header>
          <div className="flex gap-1 border-b border-border px-2 pb-2">
            {(['all', 'console', 'network'] as const).map((k, i) => (
              <button
                key={k}
                type="button"
                className={
                  'rounded-md px-2 py-1 ' +
                  (filter === k ? 'bg-primary text-high' : 'text-low')
                }
                onClick={() => setFilter(k)}
              >
                {['Tất cả', 'Console', 'Mạng'][i]} (
                {[items.length, count, network][i]})
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 space-y-1.5 overflow-auto p-2">
            {shown.map((item) => (
              <div
                key={item.id}
                className={
                  'rounded-lg border p-2 ' +
                  (ids.includes(item.id)
                    ? 'border-brand/40 bg-brand/5'
                    : 'border-border')
                }
              >
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={ids.includes(item.id)}
                    onChange={(e) =>
                      setIds(
                        e.target.checked
                          ? [...ids, item.id]
                          : ids.filter((id) => id !== item.id)
                      )
                    }
                    className="accent-brand"
                  />
                  <span className="shrink-0 text-sm text-error">
                    {item.kind === 'console' ? 'Console' : 'API'}
                  </span>
                  <span className="min-w-0 flex-1 break-all font-ibm-plex-mono text-high">
                    {item.title}
                  </span>
                  <span className="rounded bg-secondary px-1 text-low">
                    ×{item.count}
                  </span>
                </label>
                {(item.detail || item.response) && (
                  <details className="ml-5 mt-1 text-low">
                    <summary className="cursor-pointer">Chi tiết</summary>
                    <pre className="whitespace-pre-wrap break-all text-sm">
                      {[item.detail, item.response].filter(Boolean).join('\n')}
                    </pre>
                  </details>
                )}
              </div>
            ))}
          </div>
          {error && (
            <div role="alert" className="px-3 text-error">
              {error}
            </div>
          )}
          <footer className="flex flex-wrap items-center gap-2 border-t border-border p-2">
            <label className="mr-auto flex items-center gap-1">
              <input
                type="checkbox"
                className="accent-brand"
                checked={all}
                onChange={() =>
                  setIds(
                    all
                      ? ids.filter((id) => !shown.some((i) => i.id === id))
                      : Array.from(new Set([...ids, ...shown.map((i) => i.id)]))
                  )
                }
              />
              Chọn tất cả ({chosen.length}/{items.length})
            </label>
            <button
              type="button"
              disabled={!chosen.length || !canAdd}
              className={secondary}
              onClick={() => finish(false)}
            >
              Thêm vào chat
            </button>
            <button
              type="button"
              disabled={!chosen.length || !canSend}
              className={primary}
              onClick={() => finish(true)}
            >
              Sửa mục đã chọn
            </button>
          </footer>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
