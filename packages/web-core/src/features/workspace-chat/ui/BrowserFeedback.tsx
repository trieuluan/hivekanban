import { useEffect, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import {
  CaretDownIcon,
  CaretUpIcon,
  CheckIcon,
  CopyIcon,
  CrosshairIcon,
  GlobeIcon,
  LightningIcon,
  ShieldCheckIcon,
  TerminalIcon,
  TrashIcon,
  XIcon,
} from '@phosphor-icons/react';
import { Tooltip } from '@vibe/ui/components/Tooltip';
import {
  getDesktopBridge,
  type BrowserIssue,
  type PointTarget,
} from '@vibe/ui/lib/platform';
import { useBrowserTabsStore } from '@/shared/stores/useBrowserTabsStore';
import { useInspectModeStore } from '../model/store/useInspectModeStore';
import { browserContext, parseBrowserIssueDisplay } from './browserContext';

const panel =
  'rounded-xl border border-border bg-panel text-xs text-normal shadow-2xl';
const primary =
  'inline-flex items-center justify-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-on-brand transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-45';
const secondary =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-border bg-secondary px-2.5 py-1.5 text-xs font-medium text-normal transition-colors hover:bg-secondary/80 hover:text-high disabled:cursor-not-allowed disabled:opacity-45';
const icon = 'size-3.5 shrink-0';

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
    canSend: Boolean(sink?.canSend && !busy),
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
      title="Chọn phần tử giao diện trên trang (Esc để thoát)"
      aria-label="Chọn phần tử"
      aria-pressed={active}
      onClick={toggle}
      className={
        'inline-flex h-7 shrink-0 items-center gap-1 rounded-sm px-2 text-xs transition-colors ' +
        (active
          ? 'border border-brand/50 bg-brand/15 font-medium text-brand'
          : 'text-low hover:bg-primary/70 hover:text-normal')
      }
    >
      <CrosshairIcon className={icon} />
      {active && <span className="hidden sm:inline">Đang chọn</span>}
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
  const [cssOpen, setCssOpen] = useState(false);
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
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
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

  const styleEntries = Object.entries(current?.styles ?? {});

  return (
    <div className="absolute inset-0 z-30 overflow-hidden">
      <div
        className="absolute inset-0 cursor-crosshair"
        onMouseMove={(e) => query(e, false)}
        onClick={(e) => {
          if (editing && points.length < 5) {
            setAdding(true);
            setHover(null);
          } else {
            query(e, true);
          }
        }}
      />
      {points.concat(!editing && hover ? [hover] : []).map((p, i) => (
        <div
          key={p.selector ?? i}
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
              'absolute left-0 whitespace-nowrap rounded-sm bg-brand px-1.5 py-0.5 font-ibm-plex-mono text-2xs font-medium text-on-brand shadow-sm ' +
              (p.y > 0.05 ? 'bottom-full mb-0.5' : 'top-full mt-0.5')
            }
          >
            {p.component ? `<${p.component} />` : p.tag} · {p.width}×{p.height}
          </span>
        </div>
      ))}
      {!editing && (
        <div className="absolute left-2.5 top-2.5 flex items-center gap-2 rounded-lg border border-border bg-panel/95 px-2.5 py-1.5 text-xs text-normal shadow-lg backdrop-blur-sm">
          <CrosshairIcon className="size-3.5 text-brand shrink-0" />
          <span>
            {loading ? 'Đang chụp phần tử…' : hint || 'Nhấp để chọn phần tử'}
          </span>
          {current && (
            <button
              type="button"
              className="rounded border border-brand/40 bg-brand/15 px-1.5 py-0.5 text-2xs font-medium text-brand hover:bg-brand/25"
              onClick={() => setAdding(false)}
            >
              Xong ({points.length})
            </button>
          )}
          <button
            type="button"
            onClick={close}
            aria-label="Thoát"
            className="rounded p-0.5 text-low hover:bg-secondary hover:text-high"
          >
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
            ' absolute flex max-h-[96%] w-[360px] max-w-[96%] flex-col overflow-hidden'
          }
          style={{
            left:
              current.x > 0.5
                ? 'max(2%, calc(' + current.x * 100 + '% - 372px))'
                : 'max(2%, min(calc(98% - 360px), calc(' +
                  (current.x + current.w) * 100 +
                  '% + 10px)))',
            top:
              'clamp(2%, calc(' +
              current.y * 100 +
              '% - 48px), max(2%, calc(98% - 340px)))',
            maxHeight:
              'min(96%, max(340px, calc(98% - ' +
              current.y * 100 +
              '% + 48px)))',
          }}
        >
          <header className="flex items-center gap-2 border-b border-border bg-primary/50 px-3 py-2">
            <CrosshairIcon className="size-3.5 text-brand shrink-0" />
            <span className="text-xs font-semibold text-high">
              Chỉnh sửa phần tử
            </span>
            <span className="rounded-full border border-brand/35 bg-brand/15 px-1.5 py-0.5 font-ibm-plex-mono text-2xs font-medium text-brand">
              {points.length}/5
            </span>
            <button
              type="button"
              className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs text-low hover:bg-secondary hover:text-high"
              onClick={close}
            >
              <span>Esc</span>
              <XIcon className="size-3" />
            </button>
          </header>
          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
            <div className="space-y-1.5">
              {points.map((p, i) => {
                const titleText = p.component
                  ? `<${p.component} />`
                  : p.selector || p.tag;
                const subText = [
                  p.source || (p.component ? p.selector : undefined),
                  `${p.width}×${p.height}`,
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <div
                    key={p.selector ?? i}
                    className="flex items-center gap-2 rounded-lg border border-border bg-secondary/45 p-2"
                  >
                    {p.png ? (
                      <img
                        src={'data:image/png;base64,' + p.png}
                        alt="Vùng chọn"
                        className="h-10 w-14 shrink-0 rounded border border-border bg-primary object-contain"
                      />
                    ) : (
                      <div className="flex h-10 w-14 shrink-0 items-center justify-center rounded border border-border bg-primary font-ibm-plex-mono text-2xs text-low">
                        UI
                      </div>
                    )}
                    <div className="min-w-0 flex-1 font-ibm-plex-mono">
                      <div
                        className="truncate text-xs font-semibold text-high"
                        title={p.selector || titleText}
                      >
                        {titleText}
                      </div>
                      <div
                        className="truncate text-2xs text-low"
                        title={subText}
                      >
                        {subText}
                      </div>
                    </div>
                    {points.length > 1 && (
                      <button
                        type="button"
                        aria-label="Bỏ phần tử"
                        className="rounded p-1 text-low hover:bg-primary hover:text-high"
                        onClick={() =>
                          setPoints(points.filter((item) => item !== p))
                        }
                      >
                        <XIcon className="size-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {styleEntries.length > 0 && (
              <div>
                <button
                  type="button"
                  onClick={() => setCssOpen((v) => !v)}
                  className="flex w-full items-center justify-between rounded-lg border border-border bg-secondary/45 px-2.5 py-1.5 text-2xs font-medium text-low transition-colors hover:text-normal"
                >
                  <span>
                    Thuộc tính CSS &amp; Layout ({styleEntries.length})
                  </span>
                  {cssOpen ? (
                    <CaretUpIcon className="size-3" />
                  ) : (
                    <CaretDownIcon className="size-3" />
                  )}
                </button>
                {cssOpen && (
                  <div className="mt-1.5 flex flex-wrap gap-1 rounded-lg border border-border bg-primary/40 p-2">
                    {styleEntries.map(([k, v]) => (
                      <span
                        key={k}
                        className="max-w-full truncate rounded border border-border bg-secondary px-1.5 py-0.5 font-ibm-plex-mono text-2xs text-normal"
                        title={`${k}: ${v}`}
                      >
                        {k}: {v}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            <textarea
              aria-label="Yêu cầu chỉnh sửa"
              placeholder="Mô tả thay đổi giao diện bạn muốn..."
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              className="h-[68px] w-full resize-none rounded-lg border border-border bg-primary px-2.5 py-2 text-xs leading-relaxed text-high placeholder:text-low focus:border-brand focus:outline-none"
            />
            {error && (
              <div role="alert" className="text-2xs text-error">
                {error}
              </div>
            )}
          </div>
          <footer className="flex flex-wrap items-center gap-1.5 border-t border-border bg-primary/50 px-3 py-2">
            {points.length < 5 && (
              <button
                type="button"
                className="mr-auto text-xs font-medium text-low hover:text-brand"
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
              Đính vào chat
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
              <LightningIcon className="size-3.5" weight="fill" />
              <span>Gửi ngay</span>
            </button>
          </footer>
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
  const [filter, setFilter] = useState<'all' | 'console' | 'network'>('all');
  const [ids, setIds] = useState<string[]>([]);
  const [expandedIds, setExpandedIds] = useState<string[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [clearError, setClearError] = useState('');
  const [clearing, setClearing] = useState(false);
  const clearingRef = useRef(false);
  const copyTimer = useRef<number | undefined>(undefined);
  const { canAdd, canSend, error, submit } = useSubmit(workspace, tab);

  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge?.browserIssues) return;
    let disposed = false;
    let version = 0;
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
      window.clearTimeout(copyTimer.current);
      off();
    };
  }, [workspace, tab]);

  if (!items.length) return null;

  const consoleCount = items.filter((i) => i.kind === 'console').length;
  const networkCount = items.length - consoleCount;
  const shown = items.filter((i) => filter === 'all' || i.kind === filter);
  const chosen = items.filter((i) => ids.includes(i.id));
  const chosenShownCount = shown.filter((i) => ids.includes(i.id)).length;
  const allShownChecked =
    shown.length > 0 && shown.every((i) => ids.includes(i.id));

  function toggleSelected(id: string) {
    setIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  function toggleExpanded(id: string) {
    setExpandedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  async function handleClearVisible() {
    if (clearingRef.current) return;
    clearingRef.current = true;
    setClearing(true);
    const targetKind = filter === 'all' ? undefined : filter;
    setClearError('');
    try {
      await getDesktopBridge()?.clearBrowserIssues?.(
        workspace,
        tab,
        targetKind
      );
      const remaining = targetKind
        ? items.filter((item) => item.kind !== targetKind)
        : [];
      setItems(remaining);
      setIds((prev) => prev.filter((id) => remaining.some((i) => i.id === id)));
      setExpandedIds((prev) =>
        prev.filter((id) => remaining.some((i) => i.id === id))
      );
      if (!remaining.length) setOpen(false);
    } catch {
      setClearError('Không xoá được sự cố. Hãy thử lại.');
    } finally {
      clearingRef.current = false;
      setClearing(false);
    }
  }

  function handleCopyIssue(item: BrowserIssue) {
    const text = [item.title, item.detail, item.response]
      .filter(Boolean)
      .join('\n');
    void navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedId(item.id);
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopiedId(null), 1500);
  }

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
          setExpandedIds([]);
        }
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          title={consoleCount + ' Console · ' + networkCount + ' Mạng'}
          aria-label="Lỗi trình duyệt"
          className={
            'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 font-ibm-plex-mono text-xs font-medium transition-colors ' +
            (consoleCount > 0
              ? 'border-error/35 bg-error/10 hover:bg-error/15'
              : 'border-warning/35 bg-warning/10 hover:bg-warning/15')
          }
        >
          {consoleCount > 0 && (
            <span className="flex items-center gap-1 text-error">
              <TerminalIcon className={icon} />
              <span>{consoleCount}</span>
            </span>
          )}
          {consoleCount > 0 && networkCount > 0 && (
            <span className="text-border">|</span>
          )}
          {networkCount > 0 && (
            <span className="flex items-center gap-1 text-warning">
              <GlobeIcon className={icon} />
              <span>{networkCount}</span>
            </span>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={10}
          collisionPadding={12}
          aria-label="Sự cố trình duyệt"
          className={
            panel +
            ' z-[120] flex w-[460px] max-w-[94vw] flex-col overflow-hidden'
          }
          style={{
            maxHeight:
              'min(480px, var(--radix-popover-content-available-height))',
          }}
        >
          <header className="flex items-center gap-2 border-b border-border bg-primary/50 px-3.5 py-2.5">
            <span className="text-sm font-semibold text-high">
              Sự cố trình duyệt
            </span>
            <Tooltip
              side="top"
              content="Hệ thống tự động ẩn cookie, Authorization header, query string, email và token dài trước khi hiển thị hoặc gửi cho AI."
            >
              <span
                tabIndex={0}
                className="inline-flex cursor-help items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-2xs font-medium text-sky-300 focus:outline-none focus:ring-1 focus:ring-brand"
              >
                <ShieldCheckIcon className="size-3 shrink-0" />
                <span>Đã ẩn bí mật</span>
              </span>
            </Tooltip>
            <div className="ml-auto flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleClearVisible()}
                disabled={!shown.length || clearing}
                title="Xoá danh sách sự cố đang hiển thị"
                className="inline-flex items-center gap-1 rounded-md border border-border bg-secondary px-2 py-1 text-2xs font-medium text-low transition-colors hover:text-high disabled:opacity-40"
              >
                <TrashIcon className="size-3" />
                <span>{filter === 'all' ? 'Xoá tất cả' : 'Xoá mục lọc'}</span>
              </button>
              <Popover.Close
                aria-label="Đóng"
                className="rounded-md p-1 text-low transition-colors hover:bg-secondary hover:text-high"
              >
                <XIcon className={icon} />
              </Popover.Close>
            </div>
          </header>

          <div className="flex items-center justify-between gap-2 border-b border-border bg-secondary/35 px-3.5 py-2">
            <div className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-primary/60 p-0.5">
              {(['all', 'console', 'network'] as const).map((k, i) => (
                <button
                  key={k}
                  type="button"
                  className={
                    'rounded-md px-2.5 py-1 text-xs font-medium transition-colors ' +
                    (filter === k
                      ? 'bg-secondary text-high shadow-sm'
                      : 'text-low hover:text-normal')
                  }
                  onClick={() => setFilter(k)}
                >
                  {['Tất cả', 'Console', 'Mạng'][i]} (
                  {[items.length, consoleCount, networkCount][i]})
                </button>
              ))}
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2.5">
            {shown.map((item) => {
              const selected = ids.includes(item.id);
              const expanded = expandedIds.includes(item.id);
              const copied = copiedId === item.id;
              const parsed = parseBrowserIssueDisplay(item);
              const hasDetail = Boolean(
                parsed.requestSchema ||
                  parsed.responseSchema ||
                  parsed.stackLines.length
              );
              const badgeClass =
                parsed.tone === 'warning'
                  ? 'border-warning/35 bg-warning/15 text-warning'
                  : 'border-error/35 bg-error/15 text-error';

              return (
                <div
                  key={item.id}
                  className={
                    'rounded-xl border p-2.5 transition-colors ' +
                    (selected
                      ? 'border-brand/50 bg-brand/[0.07]'
                      : 'border-border bg-primary/40 hover:border-border-strong')
                  }
                >
                  <div className="flex items-start gap-2.5">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={selected}
                      aria-label={`Chọn ${parsed.badge} ${parsed.primary}`}
                      onClick={() => toggleSelected(item.id)}
                      className={
                        'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border transition-colors ' +
                        (selected
                          ? 'border-brand bg-brand text-on-brand'
                          : 'border-border bg-primary hover:border-brand/60')
                      }
                    >
                      {selected && (
                        <CheckIcon className="size-3" weight="bold" />
                      )}
                    </button>

                    <div className="min-w-0 flex-1 space-y-1">
                      <button
                        type="button"
                        onClick={() => toggleSelected(item.id)}
                        className="flex w-full flex-wrap items-center gap-1.5 text-left"
                      >
                        <span
                          className={
                            'shrink-0 rounded border px-1.5 py-0.5 font-ibm-plex-mono text-2xs font-semibold ' +
                            badgeClass
                          }
                        >
                          {parsed.badge}
                        </span>
                        {parsed.method && (
                          <span className="shrink-0 rounded border border-border bg-secondary px-1.5 py-0.5 font-ibm-plex-mono text-2xs font-medium text-normal">
                            {parsed.method}
                          </span>
                        )}
                        <span className="min-w-0 font-ibm-plex-mono text-xs font-medium text-high break-words [overflow-wrap:anywhere]">
                          {parsed.primary}
                        </span>
                      </button>

                      <div className="flex items-center justify-between gap-2 text-2xs text-low">
                        <span
                          className="min-w-0 truncate font-ibm-plex-mono"
                          title={parsed.secondary}
                        >
                          {parsed.secondary ??
                            (item.kind === 'console'
                              ? 'Console error'
                              : 'Network')}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          {item.count > 1 && (
                            <span className="rounded border border-border bg-secondary px-1.5 py-0.5 font-ibm-plex-mono text-2xs text-normal">
                              ×{item.count}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => handleCopyIssue(item)}
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs text-low transition-colors hover:bg-secondary hover:text-high"
                          >
                            {copied ? (
                              <>
                                <CheckIcon className="size-3 text-success" />
                                <span className="text-success">Đã chép</span>
                              </>
                            ) : (
                              <>
                                <CopyIcon className="size-3" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                          {hasDetail && (
                            <button
                              type="button"
                              onClick={() => toggleExpanded(item.id)}
                              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-2xs text-low transition-colors hover:bg-secondary hover:text-high"
                            >
                              <span>{expanded ? 'Thu gọn' : 'Chi tiết'}</span>
                              {expanded ? (
                                <CaretUpIcon className="size-3" />
                              ) : (
                                <CaretDownIcon className="size-3" />
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {expanded && hasDetail && (
                    <div className="ml-6 mt-2 space-y-2 rounded-lg border border-border bg-secondary/60 p-2.5 font-ibm-plex-mono text-2xs">
                      {item.kind === 'network' ? (
                        <>
                          {parsed.requestSchema && (
                            <div className="space-y-0.5">
                              <div className="text-low">Request schema</div>
                              <div className="break-words text-high [overflow-wrap:anywhere]">
                                {parsed.requestSchema}
                              </div>
                            </div>
                          )}
                          {parsed.responseSchema && (
                            <div
                              className={
                                'space-y-0.5 ' +
                                (parsed.requestSchema
                                  ? 'border-t border-border pt-1.5'
                                  : '')
                              }
                            >
                              <div className="text-low">Response schema</div>
                              <div className="break-words text-high [overflow-wrap:anywhere]">
                                {parsed.responseSchema}
                              </div>
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="space-y-1">
                          <div className="text-low">Stack trace</div>
                          <div className="space-y-0.5 text-normal">
                            {parsed.stackLines.map((line, idx) => (
                              <div
                                key={idx}
                                className="break-words [overflow-wrap:anywhere]"
                              >
                                {line}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {(clearError || error) && (
            <div role="alert" className="px-3.5 pb-1.5 text-2xs text-error">
              {clearError || error}
            </div>
          )}

          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-primary/50 px-3.5 py-2.5">
            <button
              type="button"
              onClick={() =>
                setIds(
                  allShownChecked
                    ? ids.filter((id) => !shown.some((i) => i.id === id))
                    : Array.from(new Set([...ids, ...shown.map((i) => i.id)]))
                )
              }
              className="inline-flex items-center gap-2 text-xs font-medium text-normal hover:text-high"
            >
              <span
                className={
                  'flex size-4 items-center justify-center rounded border transition-colors ' +
                  (allShownChecked
                    ? 'border-brand bg-brand text-on-brand'
                    : 'border-border bg-primary')
                }
              >
                {allShownChecked && (
                  <CheckIcon className="size-3" weight="bold" />
                )}
              </span>
              <span>
                Chọn tất cả ({chosenShownCount}/{shown.length})
              </span>
            </button>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!chosen.length || !canAdd}
                className={secondary}
                onClick={() => finish(false)}
              >
                Đính vào chat ({chosen.length})
              </button>
              <button
                type="button"
                disabled={!chosen.length || !canSend}
                title={
                  !canSend && chosen.length > 0
                    ? 'Agent đang chạy — hãy chọn Đính vào chat'
                    : undefined
                }
                className={primary}
                onClick={() => finish(true)}
              >
                {!canSend && chosen.length > 0 ? (
                  <span>Agent đang bận</span>
                ) : (
                  <>
                    <LightningIcon className="size-3.5" weight="fill" />
                    <span>Gửi &amp; sửa ngay</span>
                  </>
                )}
              </button>
            </div>
          </footer>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
