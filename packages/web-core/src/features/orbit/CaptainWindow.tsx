import {
  createContext,
  useContext,
  type MutableRefObject,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  DotsSixVerticalIcon,
  MinusIcon,
  CrownIcon,
  RobotIcon,
  XIcon,
  ArrowsOutSimpleIcon,
} from '@phosphor-icons/react';

type Point = { x: number; y: number };
export const RadioPosition =
  createContext<MutableRefObject<Point | null> | null>(null);
type Props = {
  state?: import('./activity').Activity;
  channels?: ReactNode;
  roleName?: 'Crew' | 'Captain';
  closable?: boolean;
  onFold?: (mini: boolean) => void;
  name: string;
  status: string;
  pending: boolean;
  reveal: number;
  children: ReactNode;
  onClose: () => void;
};

function radioTransform(pos: Point | null) {
  const x = pos ? pos.x + 'px' : '100vw - 100% - 18px';
  const y = pos?.y ?? 84;
  return `translate3d(clamp(10px, ${x}, 100vw - 100% - 10px), clamp(64px, ${y}px, 100vh - 100% - 10px), 0)`;
}
export function CaptainWindow({
  channels,
  state,
  roleName = 'Captain',
  closable,
  onFold,
  name,
  status,
  pending,
  reveal,
  children,
  onClose,
}: Props) {
  const root = useRef<HTMLElement>(null);
  const drag = useRef<{ id: number; dx: number; dy: number } | null>(null);
  const local = useRef<Point | null>(null);
  const position = useContext(RadioPosition) ?? local;
  const [foldedAt, fold] = useState<number>();
  const mini = foldedAt === reveal;

  // Keep pointer motion local to this layer. Never rerender the city to move chat.
  function place(x: number, y: number) {
    const el = root.current!;
    const left = Math.max(10, Math.min(x, innerWidth - el.offsetWidth - 10));
    const top = Math.max(64, Math.min(y, innerHeight - el.offsetHeight - 10));
    el.style.transform = radioTransform({ x: left, y: top });
    return { x: left, y: top };
  }

  useLayoutEffect(() => {
    // Transform percentages resolve against the Radio itself. Let CSS clamp the
    // first paint and resizes without forcing layout of a fresh transcript.
    const pos = position.current;
    root.current!.style.transform = radioTransform(pos);
  }, [mini, position]);

  const toggle = () => {
    fold(mini ? undefined : reveal);
    onFold?.(!mini);
  };
  const displayStatus =
    pending && roleName === 'Captain' ? 'Có yêu cầu trong chat' : status;
  const label = (mini ? 'Mở rộng chat ' : 'Thu gọn chat ') + roleName;
  return (
    <section
      ref={root}
      role="dialog"
      aria-label={'Chat ' + roleName + ' · ' + name}
      className="ob-radio"
      data-role={roleName}
      data-mini={mini}
    >
      <div className="ob-radio-bar">
        <div
          className="ob-radio-grip"
          title="Kéo để di chuyển · Nhấp đúp để thu gọn hoặc mở rộng"
          onDoubleClick={toggle}
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return;
            const rect = root.current!.getBoundingClientRect();
            drag.current = {
              id: e.pointerId,
              dx: e.clientX - rect.left,
              dy: e.clientY - rect.top,
            };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (d?.id === e.pointerId)
              position.current = place(e.clientX - d.dx, e.clientY - d.dy);
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        >
          <DotsSixVerticalIcon size={18} />
          <span className="hd-brand">
            <RobotIcon size={17} />{' '}
            {mini ? roleName + ' · ' + name : 'HiveDeck'}{' '}
          </span>
          <span className="hd-sub">
            {mini ? displayStatus : 'Valley Works'}
          </span>
        </div>
        <button
          title={label}
          aria-label={label}
          aria-expanded={!mini}
          onClick={toggle}
        >
          {mini ? <ArrowsOutSimpleIcon size={18} /> : <MinusIcon size={18} />}
        </button>
        {(roleName === 'Captain' || closable) && (
          <button
            title={'Đóng chat ' + roleName}
            aria-label={'Đóng chat ' + roleName}
            onClick={onClose}
          >
            <XIcon size={17} />
          </button>
        )}
      </div>
      <div className="ob-radio-chat ob-side" hidden={mini}>
        {!mini && channels}
        <div className="hd-identity" data-state={state}>
          {' '}
          <div className="captain-avatar">
            {roleName === 'Captain' ? (
              <CrownIcon size={21} />
            ) : (
              <RobotIcon size={21} />
            )}
          </div>
          <div style={{ minWidth: 0 }}>
            <div className="captain-title">
              {roleName}
              {!mini && ' · ' + name}
            </div>
            <div className="captain-status">{displayStatus}</div>
          </div>
        </div>
        {children}
      </div>
    </section>
  );
}
