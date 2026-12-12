import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import {
  CheckIcon,
  XIcon,
  HandPalmIcon,
  PauseIcon,
  PlayIcon,
  MinusIcon,
  SidebarSimpleIcon,
  ShieldCheckIcon,
  DeviceMobileIcon,
  ArrowSquareOutIcon,
  TestTubeIcon,
} from '@phosphor-icons/react';
import { getDesktopBridge, type QaLive } from '@vibe/ui/lib/platform';
import {
  useUiPreferencesStore,
  type RightMainPanelMode,
} from '@/shared/stores/useUiPreferencesStore';
import { cn } from '@/shared/lib/utils';

type Props = { workspaceId: string };
type Diagnostics = 'Console' | 'Network' | 'DOM';
export const useQaStore = create<{
  live: QaLive[];
  domId?: string;
  previous: RightMainPanelMode | null;
}>(() => ({ live: [], previous: null }));

// Subscribe even when the right pane is closed. Opening an already-seen
// session is an explicit user action so polling never steals focus back.
export function QaCoordinator({ workspaceId }: Props) {
  const active = useUiPreferencesStore(
    (s) => s.workspacePanelStates[workspaceId]?.rightMainPanelMode
  );
  const session = useQaStore((s) =>
    s.live.find((q) => q.workspaceId === workspaceId)
  );
  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge?.qaLive) return;
    let stopped = false,
      timer: number | undefined,
      version = 0;
    const seen = new Set<string>();
    async function update() {
      const ticket = ++version;
      window.clearTimeout(timer);
      if (document.hidden) return;
      const prefs = useUiPreferencesStore.getState();
      const panel = prefs.getWorkspacePanelState(workspaceId);
      const live = await bridge
        ?.qaLive?.(
          workspaceId,
          panel.rightMainPanelMode === 'qa'
            ? useQaStore.getState().domId
            : undefined
        )
        .catch(() => null);
      if (stopped || ticket !== version) return;
      if (!live) {
        timer = window.setTimeout(update, 1200);
        return;
      }
      const fresh = live.some((q) => !q.result && !seen.has(q.id));
      live.forEach((q) => seen.add(q.id));
      useQaStore.setState({ live });
      if (
        fresh &&
        panel.rightMainPanelMode !== 'qa' &&
        prefs.getWorkspacePanelState(workspaceId).rightMainPanelMode ===
          panel.rightMainPanelMode
      ) {
        useQaStore.setState({ previous: panel.rightMainPanelMode });
        prefs.openAuxiliaryTab('qa', workspaceId);
      }
      if (live.some((q) => !q.result))
        timer = window.setTimeout(
          update,
          panel.rightMainPanelMode === 'qa' ? 350 : 1200
        );
    }
    const off = bridge.onBrowserCommand((e) => {
      if (e.type === 'qa_changed' && e.workspaceId === workspaceId)
        void update();
    });
    document.addEventListener('visibilitychange', update);
    void update();
    return () => {
      stopped = true;
      off();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
      useQaStore.setState({ live: [], previous: null, domId: undefined });
    };
  }, [workspaceId]);
  if (!session || active === 'qa' || session.result) return null;
  return (
    <button
      type="button"
      title={session.name}
      onClick={() =>
        useUiPreferencesStore.getState().openAuxiliaryTab('qa', workspaceId)
      }
      className="fixed bottom-4 right-4 z-40 flex items-center gap-2 rounded-lg border border-border bg-panel px-3 py-2 text-base text-high shadow-lg hover:border-brand"
    >
      <span
        className={cn(
          'size-2 rounded-full',
          session.phase === 'running' ? 'bg-success' : 'bg-warning'
        )}
      />{' '}
      QA · {session.step}/{session.plan.length || '…'}{' '}
      <span className="text-low">Mở lại</span>
      <ArrowSquareOutIcon className="size-icon-sm" />
    </button>
  );
}

const labels: Record<string, string> = {
  click: 'Nhấn',
  hover: 'Di chuột',
  press_key: 'Nhấn phím',
  type: 'Nhập văn bản',
  select: 'Chọn giá trị',
  set_checked: 'Đổi trạng thái chọn',
  dialog: 'Phản hồi hộp thoại',
  scroll: 'Cuộn trang',
  gesture: 'Cử chỉ',
  wait_for: 'Kiểm tra',
  visible: 'hiển thị',
  hidden: 'đã ẩn',
  focused: 'focus',
  enabled: 'khả dụng',
  checked: 'đã chọn',
  detached: 'đã gỡ',
  request: 'yêu cầu mạng',
};
function describe(action: string) {
  return action
    .split(' ')
    .map((w) => labels[w] ?? w)
    .join(' ');
}
const phases = {
  running: 'Đang chạy',
  pending: 'Đang dừng…',
  paused: 'Tạm dừng',
  owner: 'Bạn điều khiển',
  finishing: 'Đang lưu',
};
const presets = [
  '320×568',
  '390×844',
  '412×915',
  '768×1024',
  '1280×800',
  '1440×900',
];

function NativeCanvas({ qa }: { qa: QaLive }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [unavailable, setUnavailable] = useState(false);
  const { id, workspaceId, width, height, result } = qa;
  useLayoutEffect(() => {
    const bridge = getDesktopBridge();
    const el = ref.current;
    if (!bridge?.dockQa || !el || result) return;
    let last = '',
      tick = 0,
      stopped = false;
    const sync = () => {
      if (stopped) return;
      const r = el.getBoundingClientRect();
      const visible =
        !document.hidden &&
        r.width >= 32 &&
        r.height >= 32 &&
        !Array.from(
          document.querySelectorAll(
            '[role="dialog"],[role="alertdialog"],[role="menu"],[data-radix-popper-content-wrapper] [data-state="open"]'
          )
        ).some(
          (node) =>
            node.getClientRects().length > 0 &&
            getComputedStyle(node).visibility !== 'hidden'
        );
      const bounds = visible
        ? { id, workspaceId, x: r.x, y: r.y, width: r.width, height: r.height }
        : { id };
      const key = JSON.stringify(bounds);
      if (last !== key) {
        last = key;
        setScale(Math.min(1, r.width / width, r.height / height));
        void bridge
          .dockQa?.(bounds)
          .then((ok) => {
            if (!stopped && last === key) {
              setUnavailable(visible && !ok);
              if (!ok && visible) last = '';
            }
          })
          .catch(() => {
            if (!stopped && last === key) {
              setUnavailable(true);
              last = '';
            }
          });
      }
    };
    const schedule = () => {
      cancelAnimationFrame(tick);
      tick = requestAnimationFrame(sync);
    };
    const size = new ResizeObserver(schedule);
    size.observe(el);
    const overlays = new MutationObserver(schedule);
    overlays.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state', 'aria-hidden'],
    });
    const timer = window.setInterval(sync, 350);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      cancelAnimationFrame(tick);
      size.disconnect();
      overlays.disconnect();
      document.removeEventListener('visibilitychange', sync);
      void bridge.dockQa?.({ id }).catch(() => {});
    };
  }, [id, workspaceId, width, height, result]);
  return (
    <div
      className="relative flex min-w-0 flex-1 flex-col items-center gap-2 overflow-hidden bg-secondary p-3"
      style={{
        backgroundImage:
          'radial-gradient(hsl(var(--border)) 0.8px,transparent 1px)',
        backgroundSize: '14px 14px',
      }}
    >
      <div className="flex flex-wrap items-center justify-center gap-2 rounded-full border border-border bg-primary px-2.5 py-1 text-[11px] text-low">
        <ShieldCheckIcon className="size-3.5 text-success" />
        Cách ly{' '}
        <span className="font-mono text-normal">
          {width} × {height}
        </span>
        {qa.zoomPercent && <span>Zoom {qa.zoomPercent}%</span>}
        {!result && <span>Khung {Math.round(scale * 100)}%</span>}
      </div>
      <div
        ref={ref}
        className="relative flex min-h-0 w-full flex-1 items-center justify-center"
      >
        {result ? (
          qa.finalFrame ? (
            <img
              className="absolute size-full object-contain"
              alt="Ảnh cuối phiên QA"
              src={'data:image/jpeg;base64,' + qa.finalFrame}
            />
          ) : (
            <span>Phiên QA đã kết thúc</span>
          )
        ) : unavailable ? (
          <span>Chưa gắn được trình duyệt QA</span>
        ) : (
          <div
            className="absolute rounded-lg border border-border bg-primary shadow-xl"
            style={{ width: width * scale + 6, height: height * scale + 6 }}
          />
        )}
      </div>
      <div className="flex max-w-full items-center gap-2 text-[11px] text-low">
        <span className="truncate">{qa.name}</span> ·{' '}
        {result ? 'Ảnh cuối phiên' : 'Chromium CDP'}
      </div>
    </div>
  );
}

function Inspector({ qa }: { qa: QaLive }) {
  const [tab, setTab] = useState<Diagnostics>('Console');
  const current = useRef<HTMLLIElement>(null);
  const logs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    useQaStore.setState({ domId: tab === 'DOM' ? qa.id : undefined });
    return () => useQaStore.setState({ domId: undefined });
  }, [tab, qa.id]);
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' });
  }, [qa.step]);
  const lines =
    tab === 'Console' ? qa.logs : tab === 'Network' ? qa.network : qa.dom;
  useEffect(() => {
    if (logs.current && tab !== 'DOM')
      logs.current.scrollTop = logs.current.scrollHeight;
  }, [lines.length, tab]);
  return (
    <aside className="flex min-h-0 w-full flex-col border-l border-border bg-primary text-base">
      <div className="flex items-center justify-between border-b border-border px-3 py-2 font-medium text-high">
        Tiến trình kiểm thử
        <span className="text-[11px] font-normal text-low">
          {qa.timeline.filter((t) => t.ok).length} đạt
        </span>
      </div>
      <ol className="min-h-0 flex-1 overflow-auto p-2">
        {qa.plan.map((item, i) => {
          const event = qa.timeline[i],
            active = !event && qa.step === i + 1 && !qa.result;
          return (
            <li
              key={i}
              ref={active ? current : undefined}
              className={cn(
                'flex items-center gap-2 rounded-md border px-2 py-2.5',
                active
                  ? 'border-brand/50 bg-brand/10 text-high'
                  : 'border-transparent',
                !event && !active && 'text-low'
              )}
            >
              <span
                className={cn(
                  'flex size-4 shrink-0 items-center justify-center rounded-full border text-[10px]',
                  event
                    ? event.ok
                      ? 'border-success/30 bg-success/10 text-success'
                      : 'border-error text-error'
                    : active
                      ? 'border-brand text-brand'
                      : 'border-border'
                )}
              >
                {event ? (
                  event.ok ? (
                    <CheckIcon weight="bold" />
                  ) : (
                    <XIcon />
                  )
                ) : (
                  i + 1
                )}
              </span>
              <span className="min-w-0 flex-1 break-words">
                {describe(item)}
              </span>
              {event ? (
                <span className="font-mono text-[10px] text-low">
                  {event.elapsed_ms} ms
                </span>
              ) : active ? (
                <span className="size-1.5 rounded-full bg-brand" />
              ) : null}
            </li>
          );
        })}
        {!qa.plan.length && (
          <li className="p-2 text-low">
            Bước {qa.step} · Chưa có chi tiết từ runner
          </li>
        )}
      </ol>
      <div className="flex gap-1 border-y border-border px-2 py-1">
        {(['Console', 'Network', 'DOM'] as const).map((k) => (
          <button
            type="button"
            key={k}
            aria-pressed={tab === k}
            onClick={() => setTab(k)}
            className={cn(
              'rounded px-2 py-1 text-[11px] hover:text-high',
              k === tab ? 'bg-panel text-high' : 'text-low'
            )}
          >
            {k}{' '}
            {k === 'Console'
              ? qa.logs.length
              : k === 'Network'
                ? qa.network.length
                : ''}
          </button>
        ))}
      </div>
      <div
        ref={logs}
        className="h-[34%] overflow-auto p-2 font-mono text-[11px] leading-relaxed"
      >
        {lines.map((line, i) => (
          <div
            key={i}
            className={cn(
              'break-all border-b border-border/50 py-1',
              /^(error|ERR|[45]\d\d)/i.test(line)
                ? 'text-error'
                : tab === 'DOM'
                  ? 'text-info'
                  : 'text-normal'
            )}
          >
            {line}
          </div>
        ))}
        {!lines.length && (
          <span className="text-low">
            {tab === 'DOM' ? 'Chưa có dữ liệu DOM' : 'Chưa có sự kiện'}
          </span>
        )}
      </div>
    </aside>
  );
}

const btn =
  'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-border px-2 py-1.5 text-[11px] text-normal hover:bg-panel hover:text-high disabled:opacity-50';
export function QaWorkbench({ workspaceId }: Props) {
  const live = useQaStore((s) => s.live);
  const sessions = live.filter((s) => s.workspaceId === workspaceId);
  const [selected, setSelected] = useState('');
  const qa = sessions.find((s) => s.id === selected) ?? sessions[0];
  const [show, setShow] = useState<boolean>();
  const [wide, setWide] = useState(true);
  const [error, setError] = useState('');
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!root.current) return;
    const resize = new ResizeObserver(([box]) =>
      setWide(box.contentRect.width >= 640)
    );
    resize.observe(root.current);
    return () => resize.disconnect();
  }, []);
  const inspector = show ?? wide;
  const collapse = () => {
    const store = useUiPreferencesStore.getState(),
      previous = useQaStore.getState().previous;
    store.setLeftMainPanelVisible(true, workspaceId);
    store.setRightMainPanelMode(
      previous &&
        store.getWorkspacePanelState(workspaceId).openTabs.includes(previous)
        ? previous
        : null,
      workspaceId
    );
  };
  if (!qa)
    return (
      <div
        ref={root}
        className="flex flex-1 flex-col items-center justify-center gap-3 text-low"
      >
        <TestTubeIcon className="size-6" />
        Không có phiên QA đang chạy
        <button type="button" className={btn} onClick={collapse}>
          Quay lại
        </button>
      </div>
    );
  const busy = qa.phase === 'pending' || qa.phase === 'finishing',
    owner = qa.phase === 'owner',
    paused = qa.phase === 'paused';
  const control = async (action: 'pause' | 'take' | 'resume') => {
    setError('');
    if (
      !(await getDesktopBridge()
        ?.takeOverQa(qa.id, action)
        .catch(() => false))
    )
      setError('Không thể thay đổi trạng thái phiên QA');
  };
  const size = qa.width + '×' + qa.height;
  return (
    <div
      ref={root}
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-primary text-normal"
    >
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-2 py-2">
        <span
          className={cn(
            'inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[11px]',
            qa.result
              ? qa.result === 'PASS'
                ? 'border-success/30 text-success'
                : 'border-warning/40 text-warning'
              : owner
                ? 'border-info/50 text-info'
                : paused
                  ? 'border-warning/40 text-warning'
                  : 'border-success/40 bg-success/10 text-success'
          )}
        >
          <span className="size-1.5 rounded-full bg-current" />
          {qa.result ?? phases[qa.phase]}
        </span>
        <span className="whitespace-nowrap px-1 text-[11px]">
          Bước {qa.step}/{qa.plan.length || '…'}
        </span>
        {sessions.length > 1 && (
          <select
            aria-label="Phiên QA"
            className="max-w-32 bg-panel text-base"
            value={qa.id}
            onChange={(e) => setSelected(e.target.value)}
          >
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
        <label
          className={btn}
          title="Tiếp quản để thay đổi kích thước. Trả quyền sẽ khôi phục viewport kiểm thử."
        >
          <DeviceMobileIcon className="size-3.5" />
          <select
            aria-label="Viewport QA"
            className="bg-primary"
            disabled={!owner || !!qa.result}
            value={size}
            onChange={async (e) => {
              const [w, h] = e.target.value.split('×').map(Number);
              if (
                !(await getDesktopBridge()
                  ?.qaViewport?.(qa.id, w, h, w <= 768)
                  .catch(() => false))
              )
                setError('Không đổi được viewport');
            }}
          >
            {Array.from(new Set([size, ...presets])).map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        <div className="flex-1" />
        {!qa.result && (
          <>
            {!owner && (
              <button
                type="button"
                className={btn}
                disabled={busy}
                onClick={() => void control(paused ? 'resume' : 'pause')}
              >
                {paused ? <PlayIcon /> : <PauseIcon />}
                {paused ? 'Tiếp tục' : 'Tạm dừng'}
              </button>
            )}
            <button
              type="button"
              className={cn(btn, 'border-brand/50 bg-brand/10 text-brand')}
              disabled={busy}
              onClick={() => void control(owner ? 'resume' : 'take')}
            >
              <HandPalmIcon />
              {owner ? 'Trả quyền cho Crew' : 'Tiếp quản'}
            </button>
          </>
        )}
        <button
          type="button"
          aria-label="Tiến trình và chẩn đoán"
          aria-pressed={inspector}
          className={btn}
          onClick={() => setShow(!inspector)}
        >
          <SidebarSimpleIcon className="size-3.5" />
        </button>
        <button
          type="button"
          className={btn}
          disabled={owner && !qa.result}
          title={owner ? 'Trả quyền trước khi thu gọn' : undefined}
          onClick={collapse}
        >
          <MinusIcon />
          {qa.result ? 'Thu gọn' : 'Chạy nền'}
        </button>
      </div>
      {error && (
        <div role="alert" className="px-3 py-1 text-error">
          {error}
        </div>
      )}
      {(paused || owner) && !qa.result && (
        <div className="px-3 py-1 text-[11px] text-warning">
          Tổng thời gian dừng tối đa 60 giây.
          {owner ? ' Phiên có can thiệp sẽ không được dùng làm ảnh chuẩn.' : ''}
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {(wide || !inspector) && <NativeCanvas key={qa.id} qa={qa} />}
        {inspector && (
          <div
            className={
              wide ? 'flex w-[39%] min-w-[260px] max-w-[420px]' : 'flex w-full'
            }
          >
            <Inspector key={qa.id} qa={qa} />
          </div>
        )}
      </div>
    </div>
  );
}
