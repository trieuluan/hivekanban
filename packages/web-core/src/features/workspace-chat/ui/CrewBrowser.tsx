import {
  createContext,
  useMemo,
  useContext,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  DotsSixVerticalIcon,
  CornersOutIcon,
  XIcon,
  CursorIcon,
  MinusIcon,
  PlusIcon,
  PictureInPictureIcon,
  SidebarSimpleIcon,
  CaretDownIcon,
  CaretUpIcon,
} from '@phosphor-icons/react';
import { useWorkspacePanelState } from '@/shared/stores/useUiPreferencesStore';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import {
  boundPosition,
  actionLabel,
  pipWaiting,
  frameDelay,
} from './crewLiveModel';
import './crewLive.css';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  GlobeIcon,
  ArrowUpRightIcon,
  ArrowLeftIcon,
  WarningCircleIcon,
  TerminalIcon,
  CaretRightIcon,
  CopyIcon,
  PaperclipIcon,
  ClockIcon,
} from '@phosphor-icons/react';
import {
  getDesktopBridge,
  isDesktopMac,
  type BrowserIssue,
  type CrewLive,
  type CrewBounds,
  type CrewReport,
} from '@vibe/ui/lib/platform';
import { useDesktopFullscreen } from '@/shared/hooks/useDesktopFullscreen';
import { useExecutionProcessesContext } from '@/shared/hooks/useExecutionProcessesContext';

import { useInspectModeStore } from '../model/store/useInspectModeStore';
import { count, reportBlock, reportHistory } from './crewReportModel';
import './crewReports.css';

type Filter = 'all' | 'console' | 'network';
const filters = { all: 'Tất cả', console: 'Console', network: 'Mạng' };
function Inspector({
  rows,
  initial = 'all',
  actions,
  activity,
  collapsed,
  toggle,
}: {
  rows: BrowserIssue[];
  initial?: Filter;
  actions?: (rows: BrowserIssue[]) => ReactNode;
  activity?: CrewLive['activity'];
  collapsed?: boolean;
  toggle?: () => void;
}) {
  const [filter, setFilter] = useState<Filter | 'activity'>(
    activity && initial === 'all' ? 'activity' : initial
  );
  const visible = rows.filter((r) => filter === 'all' || filter === r.kind);
  return (
    <div className="flex min-h-0 flex-col text-xs">
      <div className="flex flex-wrap gap-1 border-b p-2">
        {(['all', 'console', 'network'] as const).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={filter === k}
            onClick={() => {
              setFilter(k);
              if (collapsed) toggle?.();
            }}
            className={
              filter === k
                ? 'rounded bg-brand/15 text-brand px-2 py-1'
                : 'rounded px-2 py-1 text-normal hover:bg-secondary'
            }
          >
            {filters[k]} {count(rows, k)}
          </button>
        ))}
        {activity && (
          <>
            <button
              aria-pressed={filter === 'activity'}
              onClick={() => {
                setFilter('activity');
                if (collapsed) toggle?.();
              }}
            >
              Hoạt động
            </button>
            <button
              className="ml-auto"
              title={collapsed ? 'Mở nhật ký' : 'Thu gọn nhật ký'}
              onClick={toggle}
            >
              {collapsed ? <CaretUpIcon /> : <CaretDownIcon />}
            </button>
          </>
        )}
      </div>
      <div key={filter} className="min-h-0 overflow-y-auto" hidden={collapsed}>
        {filter === 'activity' ? (
          activity?.map((a, i) => (
            <div key={i} className="border-b px-3 py-2 flex gap-4">
              <time className="text-low">
                {new Date(a.at).toLocaleTimeString('vi-VN')}
              </time>
              {actionLabel(a.action)}
              {a.point && (
                <span className="ml-auto text-low">
                  {Math.round(a.point.x * 100)}%, {Math.round(a.point.y * 100)}%
                </span>
              )}
            </div>
          ))
        ) : (
          <>
            {!visible.length && (
              <p className="p-4 text-low">Chưa ghi nhận lỗi.</p>
            )}
            {visible.map((r) => (
              <div key={r.id} className="border-b p-3 break-words">
                <span
                  className={
                    r.kind === 'console' ? 'text-error' : 'text-warning'
                  }
                >
                  {filters[r.kind]} {r.count > 1 ? '×' + r.count : ''}
                </span>
                <div className="mt-1 font-ibm-plex-mono text-high [overflow-wrap:anywhere]">
                  {r.title}
                </div>
                {r.detail && (
                  <pre className="mt-1 whitespace-pre-wrap text-low [overflow-wrap:anywhere]">
                    {r.detail}
                  </pre>
                )}
              </div>
            ))}
          </>
        )}
      </div>
      {actions?.(visible)}
    </div>
  );
}

function FullScreen({
  children,
  onExit,
}: {
  children: ReactNode;
  onExit: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const nativeFullscreen = useDesktopFullscreen();
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      className="crew-full new-design"
      data-mac-windowed={isDesktopMac() && !nativeFullscreen}
      onCancel={onExit}
      ref={ref}
      aria-label="Chromium toàn màn hình"
    >
      {children}
    </dialog>
  );
}

function Floating({
  waiting,
  children,
  dismiss,
  expand,
}: {
  children: ReactNode;
  waiting: boolean;
  dismiss: () => void;
  expand: () => void;
}) {
  const [pos, setPos] = useState(() => initialPosition());
  useEffect(() => {
    const fit = () =>
      setPos((p) => boundPosition(p, window.innerWidth, window.innerHeight));
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
  function start(e: ReactPointerEvent<HTMLElement>, resize = false) {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    const el = e.currentTarget;
    const { clientX: x, clientY: y } = e;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (ev) => {
      const dx = ev.clientX - x,
        dy = ev.clientY - y;
      setPos(
        boundPosition(
          resize
            ? { ...pos, width: pos.width + dx }
            : { ...pos, left: pos.left + dx, top: pos.top + dy },
          innerWidth,
          innerHeight
        )
      );
    };
    el.onlostpointercapture = () => {
      el.onpointermove = null;
    };
  }
  useEffect(() => {
    try {
      localStorage.setItem('crew-pip-position', JSON.stringify(pos));
    } catch {
      /* storage disabled */
    }
  }, [pos]);
  return (
    <section
      className="crew-pip new-design"
      style={pos}
      aria-label="Chromium PiP"
    >
      <header
        onPointerDown={(e) => start(e)}
        onDoubleClick={() => setPos(initialPosition(true))}
      >
        <DotsSixVerticalIcon />
        <span className="crew-badge" data-waiting={waiting}>
          ● {waiting ? 'Đang chờ' : 'Đang thao tác'}
        </span>{' '}
        Chromium
        <button title="Toàn màn hình" className="ml-auto" onClick={expand}>
          <CornersOutIcon />
        </button>
        <button title="Ẩn PiP" onClick={dismiss}>
          <XIcon />
        </button>
      </header>
      {children}
      <div className="crew-grip" onPointerDown={(e) => start(e, true)} />
    </section>
  );
}

function initialPosition(reset = false) {
  const width = 375;
  const fallback = {
    left: innerWidth - width - 20,
    top: innerHeight - 555,
    width,
  };
  try {
    const saved =
      !reset && JSON.parse(localStorage.getItem('crew-pip-position') ?? 'null');
    if (saved && [saved.width, saved.top, saved.left].every(Number.isFinite))
      return boundPosition(
        { width: saved.width, left: saved.left, top: saved.top },
        innerWidth,
        innerHeight
      );
  } catch {
    /* use defaults */
  }
  return boundPosition(fallback, innerWidth, innerHeight);
}

function LiveBadge() {
  return <span className="crew-badge">● LIVE</span>;
}

function useFrame(
  { workspace, execution, tab, open }: LiveContext,
  delay: number,
  pip: boolean,
  cursor: boolean,
  zoom: number
) {
  const stage = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState(tab!);
  const [error, setError] = useState(false);
  const key = tab!.key;
  // Changing the polling cadence or pointer preference must not reparent
  // Chromium while an agent is interacting with the page.
  useEffect(() => {
    const read = getDesktopBridge()?.crewBrowser;
    return () => {
      void read?.(workspace, execution, key, null).catch(() => {});
    };
  }, [workspace, execution, key]);
  useEffect(() => {
    if (!pip) return;
    return getDesktopBridge()?.onBrowserCommand((event) => {
      if (
        event.type === 'crew_expand' &&
        event.workspaceId === workspace &&
        event.key === key
      )
        open('all');
    });
  }, [workspace, key, open, pip]);
  useEffect(() => {
    const el = stage.current;
    const read = getDesktopBridge()?.crewBrowser;
    if (!el || !read) return;
    let done = false,
      timer = 0,
      tick = 0,
      revision = 0;
    let last = '';
    function bounds(): CrewBounds | undefined {
      if (!el || zoom !== 1 || document.hidden) return;
      const { x, y, width, height } = el.getBoundingClientRect();
      if (
        width < 32 ||
        height < 32 ||
        x < 0 ||
        y < 0 ||
        x + width > innerWidth + 1 ||
        y + height > innerHeight + 1
      )
        return;
      const overlay = document.querySelectorAll(
        'dialog[open],[role="dialog"],[role="alertdialog"],[role="menu"],[data-radix-popper-content-wrapper] [data-state="open"]'
      );
      for (const node of overlay)
        if (
          !node.contains(el) &&
          node.getClientRects().length &&
          getComputedStyle(node).visibility !== 'hidden'
        )
          return;
      return { x, y, width, height, pip, cursor };
    }
    async function capture(force = true) {
      if (done || !read) return;
      const rect = bounds();
      const signature = JSON.stringify([rect, document.hidden]);
      if (!force && last === signature) return;
      last = signature;
      clearTimeout(timer);
      const version = ++revision;
      if (document.hidden) {
        void read(workspace, execution, key, null).catch(() => {});
        return;
      }
      try {
        const next = await read(workspace, execution, key, rect, true);
        if (done || version !== revision) return;
        if (!next || next.closed || (!next.native && !next.jpeg)) {
          setFrame((prev) => ({
            ...prev,
            closed: true,
            native: false,
            jpeg: undefined,
          }));
          return;
        }
        setFrame(next);
        setError(false);
        // The main process waits for a new frame. Keep just one read in flight.
        if (next.streaming) {
          void capture();
          return;
        }
      } catch {
        if (!done && version === revision) setError(true);
      }
      if (!done && version === revision)
        timer = window.setTimeout(capture, delay);
    }
    const schedule = () => {
      if (!tick)
        tick = requestAnimationFrame(() => {
          tick = 0;
          void capture(false);
        });
    };
    const size = new ResizeObserver(schedule);
    size.observe(el);
    const overlays = new MutationObserver(schedule);
    overlays.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open', 'data-state', 'aria-hidden'],
    });
    const floating = el.closest('.crew-pip');
    if (floating)
      overlays.observe(floating, {
        attributes: true,
        attributeFilter: ['style'],
      });
    const sync = () => void capture(false);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('resize', schedule);
    void capture();
    return () => {
      done = true;
      clearTimeout(timer);
      cancelAnimationFrame(tick);
      size.disconnect();
      overlays.disconnect();
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('resize', schedule);
    };
  }, [key, execution, workspace, delay, pip, cursor, zoom]);
  return { frame, error, stage };
}

function Viewer({
  waiting = false,
  mode,
  live,
  exit,
}: {
  waiting?: boolean;
  mode: 'pip' | 'dock' | 'full';
  live: LiveContext;
  exit?: () => void;
}) {
  const pip = mode === 'pip';
  const [zoom, setZoom] = useState(1);
  const [cursor, setCursor] = useState(true);
  const {
    frame,
    error,
    stage: stageRef,
  } = useFrame(live, frameDelay(mode, waiting), pip, cursor, zoom);
  const [ratio, setRatio] = useState(1.6);
  const [collapsed, setCollapsed] = useState(false);
  const [height, setHeight] = useState(240);
  const latest = frame.activity[0];
  const point = waiting ? undefined : latest?.point;
  const status = frame.closed
    ? 'Tab không còn khả dụng'
    : error
      ? 'Đang kết nối lại…'
      : latest
        ? actionLabel(latest.action)
        : 'Đang quan sát';
  const stage = (
    <div className="crew-viewport" ref={stageRef}>
      {frame.closed || error ? (
        status
      ) : frame.native ? null : !frame.jpeg ? (
        'Đang tải…'
      ) : (
        <div
          className="crew-frame"
          style={{
            aspectRatio: ratio,
            width: 'min(100cqw, ' + ratio * 100 + 'cqh)',
            zoom,
          }}
        >
          <img
            draggable={false}
            onLoad={(e) =>
              setRatio(
                e.currentTarget.naturalWidth / e.currentTarget.naturalHeight
              )
            }
            src={'data:image/jpeg;base64,' + frame.jpeg}
            alt="Chromium trực tiếp"
          />
          {cursor && point && (
            <div
              className="crew-pointer"
              style={{ left: point.x * 100 + '%', top: point.y * 100 + '%' }}
            >
              <CursorIcon weight="fill" />
              {!pip && (
                <b
                  style={{
                    right: point.x > 0.8 ? 12 : undefined,
                    bottom: point.y > 0.8 ? 12 : undefined,
                  }}
                >
                  Crew
                </b>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
  if (pip)
    return (
      <>
        <button
          className="crew-thumbnail"
          title="Mở Browser Live trong Right Workbench"
          onClick={() => live.open('all')}
        >
          {stage}
        </button>
        <footer>
          {(!waiting || error || frame.closed) && <span>{status}</span>}
          <span className="truncate ml-auto">
            {frame.url.replace(/^https?:\/\//, '')}
          </span>
        </footer>
      </>
    );
  return (
    <div className="crew-view" data-live={mode}>
      <header>
        {exit && (
          <button
            title="Quay lại (Esc)"
            aria-label="Thoát toàn màn hình (Esc)"
            onClick={exit}
          >
            <ArrowLeftIcon /> Esc
          </button>
        )}
        <LiveBadge />
        <span className="truncate font-ibm-plex-mono" title={frame.url}>
          {frame.url}
        </span>
        <span className="ml-auto whitespace-nowrap text-low">Chỉ xem</span>
        <button
          title="Thu nhỏ"
          disabled={zoom <= 0.5}
          onClick={() => setZoom((z) => z - 0.25)}
        >
          <MinusIcon />
        </button>
        <button title="Vừa khung" onClick={() => setZoom(1)}>
          {zoom === 1 ? 'Vừa' : zoom * 100 + '%'}
        </button>
        <button
          title="Phóng to"
          disabled={zoom >= 3}
          onClick={() => setZoom((z) => z + 0.25)}
        >
          <PlusIcon />
        </button>
        <button
          title="Hiện con trỏ Crew"
          aria-pressed={cursor}
          onClick={() => setCursor(!cursor)}
        >
          <CursorIcon />
        </button>
        <button title="Thu về PiP" onClick={live.floating}>
          <PictureInPictureIcon />
        </button>
        {exit ? (
          <button title="Mở Right Workbench" onClick={() => live.open('all')}>
            <SidebarSimpleIcon />
          </button>
        ) : (
          <button title="Toàn màn hình" onClick={live.expand}>
            <CornersOutIcon />
          </button>
        )}
      </header>
      <footer>
        <span className="text-brand">● Crew</span>
        {status}
      </footer>
      {stage}
      {!exit && (
        <aside
          className="crew-tools"
          style={{ height: collapsed ? 'auto' : height }}
        >
          <div
            className="crew-split"
            onPointerDown={(e) => {
              const el = e.currentTarget;
              const bottom = el.parentElement!.getBoundingClientRect().bottom;
              el.setPointerCapture(e.pointerId);
              el.onpointermove = (ev) => {
                setCollapsed(false);
                setHeight(Math.max(110, bottom - ev.clientY));
              };
              el.onlostpointercapture = () => {
                el.onpointermove = null;
              };
            }}
          />
          <Inspector
            rows={frame.issues}
            key={live.filter}
            initial={live.filter}
            activity={frame.activity}
            collapsed={collapsed}
            toggle={() => setCollapsed(!collapsed)}
          />
        </aside>
      )}
    </div>
  );
}
type LiveContext = {
  workspace: string;
  execution: string;
  tab: CrewLive | null;
  filter: Filter;
  full: boolean;
  open: (filter: Filter) => void;
  floating: () => void;
  expand: () => void;
};
const Live = createContext<LiveContext | null>(null);

function useLiveTab(workspace: string, execution: string, pinned: boolean) {
  const [current, setCurrent] = useState<{
    execution: string;
    workspace: string;
    tab: CrewLive;
  } | null>(null);
  useEffect(() => {
    if (!execution || !workspace) return;
    let done = false,
      pending = false;
    let timer: number;
    async function poll() {
      if (done || pending) return;
      pending = true;
      clearTimeout(timer);
      const tab = await getDesktopBridge()
        ?.crewBrowser?.(workspace, execution)
        .catch(() => null);
      if (done) return;
      pending = false;
      setCurrent((old) =>
        tab ? { execution, workspace, tab } : pinned ? old : null
      );
      timer = window.setTimeout(poll, tab || pinned ? 700 : 2500);
    }
    const off = getDesktopBridge()?.onBrowserCommand((event) => {
      if (
        event.type !== 'crew_preview' ||
        event.workspaceId !== workspace ||
        pending ||
        done
      )
        return;
      clearTimeout(timer);
      timer = window.setTimeout(poll, 70);
    });
    void poll();
    return () => {
      done = true;
      off?.();
      clearTimeout(timer);
    };
  }, [workspace, execution, pinned]);
  return execution &&
    current?.execution === execution &&
    current.workspace === workspace
    ? current.tab
    : null;
}

export function CrewBrowserProvider({
  workspace: id,
  children,
  workbench = false,
}: {
  workspace?: string | null;
  children: ReactNode;
  workbench?: boolean;
}) {
  const workspace = id ?? '';
  const nav = useAppNavigation();
  const { executionProcessesVisible, isConnected, isLoading } =
    useExecutionProcessesContext();
  const execution =
    (isConnected && getDesktopBridge()?.crewBrowser
      ? executionProcessesVisible.find(
          (p) => p.run_reason === 'codingagent' && p.status === 'running'
        )?.id
      : undefined) ?? '';
  const {
    rightMainPanelMode,
    openAuxiliaryTab,
    closeAuxiliaryTab,
    setLeftMainPanelVisible,
    setRightMainPanelMode,
    openTabs,
  } = useWorkspacePanelState(workspace);
  const docked = workbench && rightMainPanelMode === 'crew-live';
  const [expanded, setExpanded] = useState('');
  const [dismissed, setDismissed] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const full = !!execution && expanded === execution;
  const tab = useLiveTab(workspace, execution, docked || full);
  const waiting = !!tab && pipWaiting(tab.last, Date.now());
  useEffect(() => {
    if (
      workbench &&
      isConnected &&
      !isLoading &&
      !execution &&
      openTabs.includes('crew-live')
    )
      closeAuxiliaryTab('crew-live');
  }, [
    workbench,
    isConnected,
    isLoading,
    execution,
    openTabs,
    closeAuxiliaryTab,
  ]);
  const floating = () => {
    setDismissed('');
    setExpanded('');
    setLeftMainPanelVisible(true);
    setRightMainPanelMode(null);
  };
  const value: LiveContext = {
    workspace,
    execution,
    tab,
    filter,
    full,
    floating,
    expand: () => setExpanded(execution),
    open: (f) => {
      setFilter(f);
      setExpanded('');
      setDismissed('');
      setLeftMainPanelVisible(true);
      openAuxiliaryTab('crew-live');
      if (!workbench) nav.goToWorkspace(workspace);
    },
  };
  return (
    <Live.Provider value={value}>
      {children}
      {tab &&
        (full || (!docked && !tab.closed && dismissed !== execution)) &&
        createPortal(
          full ? (
            <FullScreen onExit={() => setExpanded('')}>
              <Viewer
                key={tab.key}
                mode="full"
                live={value}
                exit={() => setExpanded('')}
              />
            </FullScreen>
          ) : (
            <Floating
              waiting={waiting}
              key={execution}
              dismiss={() => setDismissed(execution)}
              expand={value.expand}
            >
              <Viewer key={tab.key} mode="pip" waiting={waiting} live={value} />
            </Floating>
          ),
          document.body
        )}
    </Live.Provider>
  );
}

export function CrewDock() {
  const live = useContext(Live);
  if (!live?.tab || live.full)
    return (
      <div className="p-4 text-sm text-low">
        {live?.full ? 'Đang xem toàn màn hình' : 'Đang chờ Chromium…'}
      </div>
    );
  return <Viewer key={live.tab.key} mode="dock" live={live} />;
}

export function CrewLiveBar({ workspace }: { workspace: string }) {
  const live = useContext(Live);
  if (!live || live.workspace !== workspace || !live.tab) return null;
  const { tab, open } = live;
  if (tab.closed) return null;
  return (
    <div className="mx-3 my-2 flex flex-wrap items-center gap-2 shrink-0 rounded-lg border bg-secondary px-3 py-2 text-xs">
      <span className="size-2 shrink-0 rounded-full bg-success" />
      <GlobeIcon className="size-4 shrink-0" />
      <span
        className="min-w-10 flex-1 truncate font-ibm-plex-mono text-high"
        title={tab.url}
      >
        {tab.url.replace(/^https?:\/\//, '')}
      </span>
      {(['console', 'network'] as const).map((k) => (
        <button
          key={k}
          type="button"
          onClick={() => open(k)}
          className={
            'rounded px-1.5 py-1 hover:bg-primary ' +
            (!count(tab.issues, k)
              ? 'text-low'
              : k === 'console'
                ? 'text-error bg-error/10'
                : 'text-warning bg-warning/10')
          }
        >
          {filters[k]} {count(tab.issues, k)}
        </button>
      ))}
      <button
        type="button"
        className="ml-auto flex shrink-0 items-center gap-1 rounded bg-brand px-2 py-1 font-medium text-on-brand"
        onClick={() => open('all')}
      >
        Xem trực tiếp <ArrowUpRightIcon />
      </button>
    </div>
  );
}

export function CrewReports({ workspace }: { workspace: string }) {
  const { executionProcessesByIdVisible: runs } =
    useExecutionProcessesContext();
  const [history, setHistory] = useState<CrewReport[]>([]);
  useEffect(() => {
    let done = false;
    const bridge = getDesktopBridge();
    if (!bridge?.crewReports) return;
    void bridge
      .crewReports(workspace)
      .then((rows) => {
        if (!done) setHistory(rows);
      })
      .catch(() => {});
    return () => {
      done = true;
    };
  }, [workspace, runs]);
  const summary = useMemo(
    () => reportHistory(history, workspace, runs),
    [history, workspace, runs]
  );
  const sink = useInspectModeStore((s) => s.byWorkspace[workspace]);
  const [open, setOpen] = useState(false);
  const [id, setId] = useState<string>();
  const bar = useRef<HTMLButtonElement>(null);
  const selected = summary.rows.find((r) => r.execution === id);
  const backButton = useRef<HTMLButtonElement>(null);
  const [returnTo, setReturnTo] = useState<string>();
  const previousButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open && id) backButton.current?.focus();
    if (open && !id) previousButton.current?.focus();
  }, [id, open]);
  const canAttach =
    !!selected &&
    !!sink &&
    sink.session === runs[selected.execution]?.session_id;
  const first = summary.rows[0];
  if (!first) return null;
  const sameSource = summary.rows.every((r) => r.source === first.source);
  function collapse() {
    setReturnTo(undefined);
    setOpen(false);
    setId(undefined);
    bar.current?.focus({ preventScroll: true });
  }
  function back() {
    setReturnTo(id);
    setId(undefined);
  }
  return (
    <div
      className="crew-reports mx-3 my-1 flex min-h-0 shrink-0 flex-col rounded-lg border bg-secondary text-xs text-normal"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          if (selected) back();
          else collapse();
        }
      }}
    >
      <button
        ref={bar}
        type="button"
        aria-expanded={open}
        onClick={() => (open ? collapse() : setOpen(true))}
        className="flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 hover:bg-panel"
      >
        <WarningCircleIcon className="size-4 text-warning" />
        <span className="font-medium text-high">
          <span className="crew-report-label">Báo cáo </span>Chromium
        </span>
        <span className="rounded bg-panel px-1.5 py-0.5">
          {summary.rows.length}
        </span>
        <Counts data={summary} labels />
        {open ? <CaretDownIcon /> : <CaretUpIcon />}
      </button>
      {open && (
        <div className="min-h-0 overflow-y-auto overscroll-contain border-t">
          {selected ? (
            <>
              <div className="flex items-center gap-2 px-2 py-1">
                <button
                  type="button"
                  ref={backButton}
                  aria-label="Quay lại danh sách"
                  className="flex items-center gap-2 rounded p-1 text-high hover:bg-panel"
                  onClick={back}
                >
                  <ArrowLeftIcon /> {selected.time}
                </button>
                <span
                  className="ml-auto truncate text-low"
                  title={selected.source}
                >
                  {selected.source}
                </span>
                <span className="shrink-0 text-low">{selected.date}</span>
              </div>
              <div className="flex max-h-64 flex-col">
                <Inspector
                  key={selected.execution}
                  rows={selected.issues}
                  actions={(visible) => (
                    <ReportActions
                      key={visible[0]?.kind + String(visible.length)}
                      visible={visible}
                      total={selected.total}
                      attach={
                        canAttach
                          ? async () => {
                              const added = await sink.submit(
                                reportBlock(selected),
                                [],
                                false
                              );
                              if (added) collapse();
                              return added;
                            }
                          : undefined
                      }
                    />
                  )}
                />
              </div>
            </>
          ) : (
            summary.rows.map((r, i) => (
              <div key={r.execution}>
                {r.date !== summary.rows[i - 1]?.date && (
                  <div className="flex items-center justify-between gap-2 px-3 py-2 text-low">
                    <span
                      className="truncate"
                      title={sameSource ? first.source : undefined}
                    >
                      {sameSource ? first.source : 'Nguồn'}
                    </span>
                    <span>{r.date}</span>
                  </div>
                )}
                <button
                  type="button"
                  ref={returnTo === r.execution ? previousButton : undefined}
                  onClick={() => setId(r.execution)}
                  className={
                    'flex w-full items-center gap-2 border-t px-3 py-2.5 hover:bg-panel ' +
                    (r.total === summary.peak ? 'bg-brand/10' : '')
                  }
                >
                  <ClockIcon className="crew-report-label size-4 shrink-0 text-low" />
                  <time className="font-ibm-plex-mono text-high">{r.time}</time>
                  {!sameSource && (
                    <span
                      className="crew-source max-w-[30%] truncate text-low"
                      title={r.source}
                    >
                      {r.source}
                    </span>
                  )}
                  {i === 0 && (
                    <span className="crew-new whitespace-nowrap rounded bg-success/10 px-1 text-success">
                      Mới nhất
                    </span>
                  )}
                  {r.total === summary.peak && (
                    <span className="crew-peak whitespace-nowrap rounded bg-brand/10 px-1 text-brand">
                      {r.total} lỗi
                    </span>
                  )}
                  <Counts data={r} />
                  <CaretRightIcon className="shrink-0 text-low" />
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function Counts({
  data,
  labels = false,
}: {
  data: { consoleCount: number; network: number };
  labels?: boolean;
}) {
  return (
    <span className="ml-auto flex shrink-0 items-center gap-3 tabular-nums">
      {(
        [
          ['Console', data.consoleCount, TerminalIcon, 'text-error'],
          ['Mạng', data.network, GlobeIcon, 'text-warning'],
        ] as const
      ).map(([label, n, Icon, color]) => (
        <span
          key={label}
          title={label}
          className={'flex items-center gap-1 ' + (n ? color : 'text-low')}
        >
          <Icon className="size-4" />
          <span className={labels ? 'crew-report-label' : 'sr-only'}>
            {label}
          </span>
          <span aria-label={label + ' ' + n}>{n}</span>
        </span>
      ))}
    </span>
  );
}

function ReportActions({
  visible,
  total,
  attach,
}: {
  visible: BrowserIssue[];
  total: number;
  attach?: () => Promise<boolean>;
}) {
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(copy: boolean) {
    setBusy(true);
    try {
      if (copy) {
        await navigator.clipboard.writeText(
          visible
            .map((r) =>
              [filters[r.kind] + ' ×' + r.count + ' · ' + r.title, r.detail]
                .filter(Boolean)
                .join('\n')
            )
            .join('\n\n')
        );
        setStatus('Đã sao chép');
      } else if (!(await attach?.())) setStatus('Chưa thể đính kèm');
    } catch {
      setStatus(copy ? 'Không thể sao chép' : 'Chưa thể đính kèm');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="shrink-0 border-t">
      <div className="flex flex-wrap items-center justify-between gap-1 p-1.5">
        <button
          type="button"
          disabled={!visible.length || busy}
          onClick={() => void run(true)}
          className="flex items-center gap-1 rounded p-1.5 hover:bg-panel disabled:opacity-50"
        >
          <CopyIcon /> Sao chép
        </button>
        <button
          type="button"
          disabled={!attach || busy}
          title={
            attach
              ? 'Thêm toàn bộ báo cáo vào bản nháp'
              : 'Mở phiên chat tương ứng để đính kèm'
          }
          onClick={() => void run(false)}
          className="flex items-center gap-1 rounded p-1.5 text-brand hover:bg-brand/10 disabled:opacity-50"
        >
          <PaperclipIcon /> Đính kèm {total} lỗi
        </button>
      </div>
      {status && (
        <div role="status" className="pb-1 text-center">
          {status}
        </div>
      )}
    </div>
  );
}
