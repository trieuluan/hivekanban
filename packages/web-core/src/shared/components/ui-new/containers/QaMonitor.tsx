import { useEffect, useState } from 'react';
import {
  ArrowsInSimpleIcon,
  ArrowsOutSimpleIcon,
  CaretRightIcon,
  CursorClickIcon,
  HandPalmIcon,
  MinusIcon,
  PlusIcon,
} from '@phosphor-icons/react';
import { getDesktopBridge, type QaFrame } from '@vibe/ui/lib/platform';

// The renderer only observes this session. All input stays on the QA target.
export function QaMonitor({ workspaceId }: { workspaceId: string | null }) {
  const [frame, setFrame] = useState<QaFrame | null>(null);
  const [index, setIndex] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const [large, setLarge] = useState(false);

  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge?.qaFrame) return;
    let stopped = false;
    let timer: number | undefined;
    let generation = 0;
    let retries = 0;
    const read = async () => {
      window.clearTimeout(timer);
      const current = ++generation;
      if (document.hidden) {
        setFrame(null);
        return;
      }
      const next = await bridge.qaFrame(workspaceId, index).catch(() => null);
      if (stopped || current !== generation) return;
      if (!next && retries++ < 2) {
        timer = window.setTimeout(read, 120);
        return;
      }
      retries = 0;
      setFrame(next);
      if (next && !collapsed) timer = window.setTimeout(read, 110);
    };
    const unsubscribe = bridge.onBrowserCommand((event) => {
      if (event.type === 'qa_changed') void read();
    });
    document.addEventListener('visibilitychange', read);
    void read();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      unsubscribe();
      document.removeEventListener('visibilitychange', read);
    };
  }, [workspaceId, index, collapsed]);

  if (!frame) return null;
  const { cursor, width, height } = frame;
  const ratio = width / height;
  const size = large ? 'min(80vw, 1120px)' : 'min(42vw, 540px)';
  return (
    <aside
      aria-label="Browser QA"
      className="fixed bottom-4 right-4 z-50 overflow-hidden rounded-xl border border-border bg-panel shadow-2xl"
      style={{ width: collapsed ? 'min(90vw, 300px)' : size }}
    >
      <header className="flex items-center gap-2 bg-secondary p-2 text-base text-high">
        <span className="size-2 shrink-0 rounded-full bg-brand animate-pulse" />
        <strong>QA</strong>
        <span className="min-w-0 flex-1 truncate" title={frame.name}>
          {frame.name}
        </span>
        {frame.count > 1 && (
          <button
            type="button"
            aria-label="Phiên QA tiếp theo"
            className="flex items-center gap-1"
            onClick={() => setIndex((index + 1) % frame.count)}
          >
            {(index % frame.count) + 1}/{frame.count}
            <CaretRightIcon />
          </button>
        )}
        {!collapsed && (
          <button
            type="button"
            aria-label={large ? 'Thu nhỏ' : 'Phóng to'}
            className="p-1 hover:text-brand"
            onClick={() => setLarge(!large)}
          >
            {large ? (
              <ArrowsInSimpleIcon size={16} />
            ) : (
              <ArrowsOutSimpleIcon size={16} />
            )}
          </button>
        )}
        <button
          type="button"
          aria-label={collapsed ? 'Mở QA' : 'Thu gọn QA'}
          className="p-1 hover:text-brand"
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? <PlusIcon size={16} /> : <MinusIcon size={16} />}
        </button>
      </header>
      {!collapsed && (
        <>
          <div
            className="relative mx-auto overflow-hidden"
            style={{
              aspectRatio: ratio,
              width: `min(100%, ${(large ? 76 : 52) * ratio}vh)`,
            }}
          >
            <img
              className="block size-full"
              draggable={false}
              alt="Phiên kiểm thử trực tiếp"
              src={`data:image/jpeg;base64,${frame.jpeg}`}
            />
            {cursor && (
              <div
                className="pointer-events-none absolute text-brand transition-[top,left] duration-100 ease-linear"
                style={{
                  left: `${(100 * cursor.x) / width}%`,
                  top: `${(100 * cursor.y) / height}%`,
                }}
              >
                <span className="absolute -left-2 -top-2 size-4 animate-ping rounded-full border-2 border-brand" />
                <CursorClickIcon
                  weight="fill"
                  size={20}
                  className="drop-shadow"
                />
              </div>
            )}
          </div>
          <footer className="flex items-center gap-2 border-t border-border bg-secondary p-2 text-base">
            <span className="font-mono text-low">
              {width} × {height}
            </span>
            <span className="flex-1 truncate text-brand">{cursor?.label}</span>
            <button
              type="button"
              title="Dừng QA và mở phiên này trong cửa sổ riêng"
              className="flex items-center gap-1 rounded-md bg-brand px-2 py-1 text-white"
              onClick={() => void getDesktopBridge()?.takeOverQa(frame.id)}
            >
              <HandPalmIcon size={14} />
              Tiếp quản
            </button>
          </footer>
        </>
      )}
    </aside>
  );
}
