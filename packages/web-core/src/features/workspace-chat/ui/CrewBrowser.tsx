import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  GlobeIcon,
  ArrowUpRightIcon,
  ArrowLeftIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react';
import {
  getDesktopBridge,
  type BrowserIssue,
  type CrewLive,
  type CrewReport,
} from '@vibe/ui/lib/platform';
import { useExecutionProcessesContext } from '@/shared/hooks/useExecutionProcessesContext';

type Filter = 'all' | 'console' | 'network';
const filters = { all: 'Tất cả', console: 'Console', network: 'Mạng' };
function count(rows: BrowserIssue[], kind: Filter) {
  return rows.reduce(
    (n, r) => n + (kind === 'all' || kind === r.kind ? r.count : 0),
    0
  );
}

function Inspector({
  rows,
  initial = 'all',
}: {
  rows: BrowserIssue[];
  initial?: Filter;
}) {
  const [filter, setFilter] = useState(initial);
  const visible = rows.filter((r) => filter === 'all' || filter === r.kind);
  return (
    <div className="flex min-h-0 flex-col text-xs">
      <div className="flex gap-1 border-b p-2">
        {(['all', 'console', 'network'] as const).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={filter === k}
            onClick={() => setFilter(k)}
            className={
              filter === k
                ? 'rounded bg-brand/15 text-brand px-2 py-1'
                : 'rounded px-2 py-1 text-normal hover:bg-secondary'
            }
          >
            {filters[k]} {count(rows, k)}
          </button>
        ))}
      </div>
      <div className="min-h-0 overflow-y-auto">
        {!visible.length && <p className="p-4 text-low">Chưa ghi nhận lỗi.</p>}
        {visible.map((r) => (
          <div key={r.id} className="border-b p-3 break-words">
            <span
              className={r.kind === 'console' ? 'text-error' : 'text-warning'}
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
      </div>
    </div>
  );
}

function Viewer({
  workspace,
  execution,
  initial,
  tab,
  close,
}: {
  workspace: string;
  execution: string;
  initial: Filter;
  tab: CrewLive;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [frame, setFrame] = useState(tab);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    let done = false;
    let timer: number;
    async function read() {
      try {
        const next = await getDesktopBridge()?.crewBrowser?.(
          workspace,
          execution,
          tab.key
        );
        if (done) return;
        if (!next?.jpeg || next.closed) {
          setFrame((prev) => ({ ...prev, closed: true }));
          return;
        }
        setFrame(next);
        setFailed(false);
      } catch {
        if (!done) setFailed(true);
      }
      if (!done) timer = window.setTimeout(read, 250);
    }
    void read();
    return () => {
      done = true;
      clearTimeout(timer);
      el.close();
    };
  }, [workspace, execution, tab.key]);
  return createPortal(
    <dialog
      ref={dialog}
      aria-label="Xem trực tiếp Chromium"
      onCancel={close}
      className="m-auto h-[90vh] w-[95vw] max-w-none rounded-xl border bg-primary p-0 text-normal backdrop:bg-black/70"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center gap-4 border-b px-4 py-3 text-sm">
          <button
            type="button"
            onClick={close}
            className="flex shrink-0 items-center gap-1 hover:text-brand"
          >
            <ArrowLeftIcon /> Quay lại
          </button>
          <span className="truncate font-ibm-plex-mono">{frame.url}</span>
          <span className="ml-auto shrink-0 text-low">Chromium · Chỉ xem</span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-black/50">
            {frame.closed ? (
              'Tab đã đóng hoặc Crew đã chuyển trang.'
            ) : failed ? (
              'Đang kết nối lại…'
            ) : frame.jpeg ? (
              <img
                className="h-full w-full object-contain"
                alt="Trang Chromium của Crew"
                src={'data:image/jpeg;base64,' + frame.jpeg}
              />
            ) : (
              'Đang kết nối với Chromium…'
            )}
          </div>
          <aside className="flex max-h-[38vh] flex-col border-l md:max-h-full md:w-[32%] md:min-w-[300px]">
            <h3 className="border-b px-3 py-2 text-sm font-medium">
              Trình kiểm tra
            </h3>
            <Inspector rows={frame.issues} initial={initial} />
          </aside>
        </div>
      </div>
    </dialog>,
    document.body
  );
}

function LiveBar({
  workspace,
  execution,
}: {
  workspace: string;
  execution: string;
}) {
  const [tab, setTab] = useState<CrewLive | null>(null);
  const [watch, setWatch] = useState<{ tab: CrewLive; filter: Filter } | null>(
    null
  );
  useEffect(() => {
    let done = false;
    let timer: number;
    let pending = false;
    async function poll() {
      if (pending || done) return;
      pending = true;
      clearTimeout(timer);
      const next = await getDesktopBridge()
        ?.crewBrowser?.(workspace, execution)
        .catch(() => null);
      if (done) return;
      pending = false;
      setTab(next ?? null);
      timer = window.setTimeout(poll, next ? 650 : 3500);
    }
    const unsubscribe = getDesktopBridge()?.onBrowserCommand((event) => {
      if (
        event.type !== 'crew_preview' ||
        event.workspaceId !== workspace ||
        done ||
        pending
      )
        return;
      clearTimeout(timer);
      timer = window.setTimeout(poll, 80);
    });
    void poll();
    return () => {
      unsubscribe?.();
      done = true;
      clearTimeout(timer);
    };
  }, [workspace, execution]);
  return (
    <>
      {tab && (
        <div className="mx-3 my-2 shrink-0 rounded-lg border bg-secondary px-3 py-2 text-xs">
          {tab.closed ? (
            <span className="text-low">
              Tab Chromium đã đóng hoặc không còn khả dụng.
            </span>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <span className="size-2 shrink-0 rounded-full bg-success" />
                <GlobeIcon className="size-4 shrink-0" />
                <span
                  className="truncate font-ibm-plex-mono text-high"
                  title={tab.url}
                >
                  {tab.url.replace(/^https?:\/\//, '')}
                </span>
                <button
                  type="button"
                  className="ml-auto flex shrink-0 items-center gap-1 rounded bg-brand px-2 py-1 font-medium text-on-brand"
                  onClick={() => setWatch({ tab, filter: 'all' })}
                >
                  Xem trực tiếp <ArrowUpRightIcon />
                </button>
              </div>
              <div className="mt-2 flex items-center gap-2">
                {(['console', 'network'] as const).map((k) => (
                  <button
                    type="button"
                    key={k}
                    onClick={() => setWatch({ tab, filter: k })}
                    className={
                      'rounded border px-2 py-0.5 ' +
                      (!count(tab.issues, k)
                        ? 'text-low'
                        : k === 'console'
                          ? 'text-error border-error/40 bg-error/10'
                          : 'text-warning border-warning/40 bg-warning/10')
                    }
                  >
                    {filters[k]} {count(tab.issues, k)}
                  </button>
                ))}
                <span className="ml-auto text-low">Chromium</span>
              </div>
            </>
          )}
        </div>
      )}
      {watch && (
        <Viewer
          workspace={workspace}
          execution={execution}
          initial={watch.filter}
          tab={watch.tab}
          close={() => setWatch(null)}
        />
      )}
    </>
  );
}

export function CrewLiveBar({ workspace }: { workspace: string }) {
  const { executionProcessesVisible, isConnected } =
    useExecutionProcessesContext();
  const run = executionProcessesVisible.find(
    (p) => p.run_reason === 'codingagent' && p.status === 'running'
  );
  return isConnected && run && getDesktopBridge()?.crewBrowser ? (
    <LiveBar key={run.id} workspace={workspace} execution={run.id} />
  ) : null;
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
  return (
    <>
      {history
        .filter(
          (r) =>
            r.workspace === workspace &&
            runs[r.execution] &&
            runs[r.execution].status !== 'running'
        )
        .map((r) => (
          <details
            key={r.execution}
            className="mx-3 my-2 rounded-lg border bg-secondary text-xs text-normal"
          >
            <summary className="cursor-pointer p-3">
              <WarningCircleIcon className="mr-1 inline text-warning" /> Báo cáo
              lỗi Chromium · {new Date(r.at).toLocaleString('vi-VN')}
              <div className="mt-1 flex gap-2">
                <span className="min-w-0 flex-1 truncate text-low">
                  {r.url}
                </span>
                <span className="text-error">
                  Console {count(r.issues, 'console')}
                </span>
                <span className="text-warning">
                  Mạng {count(r.issues, 'network')}
                </span>
              </div>
            </summary>
            <div className="flex max-h-72 flex-col border-t">
              <Inspector rows={r.issues} />
            </div>
          </details>
        ))}
    </>
  );
}
