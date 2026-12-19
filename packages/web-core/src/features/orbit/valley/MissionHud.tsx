import { canReview, radioStatus } from './studio';
import { defaultTarget } from './commands';
import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { canRoute, parseOrder, type Mission, type Order } from './commands';
import type { createCity } from './engine';
import './mission.css';
import type { Actor } from '../activity';
import type { Place } from './studio';
export type LoftProps = {
  activity?: import('./engine').View['loft'];
  actor: Actor & { task: NonNullable<Actor['task']> };
  controls: Controls;
  engine: RefObject<ReturnType<typeof createCity> | null>;
  request?: { id: string; place: Place; bot?: import('./botActivity').BotId };
};
export type Controls = {
  Vault?: import('react').ComponentType<{ c: Controls; docs: boolean }>;
  projectName?: string;
  records?: {
    issue: { id: string; simple_id: string; title: string };
    done: boolean | null;
    members: Actor[];
  }[];
  LoftHud?: import('react').ComponentType<LoftProps>;
  followTruck?: import('react').MutableRefObject<((id: string) => void) | null>;
  board?: boolean;
  toggleBoard?: (show: boolean) => void;
  radio?: {
    id: string;
    place: Place;
    reveal: number;
    handoff?: { marker: string; text: string; sent: () => void };
  };
  channels?: import('react').ReactNode;
  picked?: string;
  selectionVersion?: number;
  selectedWorkspace?: string;
  choose?: (id: string, member?: string) => void;
  history?: () => Mission[];
  inspectTask?: (id: string) => void;
  switchStation?: (classic: boolean) => void;
  view?: (id: string, place?: Place) => void;
  notice?: string;
  panelOpen?: boolean;
  closePanel?: () => void;
  cards: Mission[];
  captain: boolean;
  hasCaptainChannel?: boolean;
  submit: (order: Order) => void;
  chat: (id: string) => void;
  detail: (id: string) => void;
  review?: () => void;
  settings: () => void;
  status: () => void;
};
export type Anchor = { radial?: boolean; id: string; x: number; y: number };
export const MissionHud = memo(function MissionHud({
  controls: c,
  engine,
  anchor,
  menu,
  inside,
  ride,
  actor,
}: {
  controls: Controls;
  engine: RefObject<ReturnType<typeof createCity> | null>;
  anchor?: Anchor;
  menu: (a?: Anchor) => void;
  inside: boolean;
  ride: boolean;
  actor?: Actor;
}) {
  const [localBoard, setBoard] = useState(false);
  const board = c.board ?? localBoard,
    show = c.toggleBoard ?? setBoard;
  const [history, all] = useState(false);
  const [limit, more] = useState(50);
  const [hidden, hide] = useState<string>();
  useEffect(
    () => hide(undefined),
    [c.picked, c.selectedWorkspace, c.selectionVersion]
  );
  const [query, search] = useState(''),
    [command, type] = useState(''),
    [hint, tell] = useState('');
  const [preferred, prefer] = useState('auto');
  const [order, set] = useState<Order>();
  const input = useRef<HTMLInputElement>(null),
    ghost = useRef<HTMLDivElement>(null);
  const dragged = useRef(false);
  const drag = useRef<{
    id: string;
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);
  const card = c.cards.find((m) => m.id === order?.mission);
  const building = c.cards.find((m) =>
    m.members.some((w) => w.id === anchor?.id)
  );
  const label = (id: string) =>
    id === 'captain'
      ? 'Captain Tower'
      : id === 'new'
        ? 'Crew mới'
        : (c.cards
            .find((m) => m.members.some((w) => w.id === id))
            ?.members.find((w) => w.id === id)?.name ?? 'Workspace đã đóng');
  const ready = (id: string) =>
    canRoute(card, id, order?.source ?? '', c.captain);
  const selected = c.cards.find((m) => m.id === c.picked);
  const active = actor?.task?.id === selected?.id ? actor : undefined;
  const list = !board
    ? []
    : (history && c.history ? c.history() : c.cards).filter((m) =>
        (m.ref + ' ' + m.title)
          .toLowerCase()
          .includes(query.trim().toLowerCase())
      );
  function draft(
    m: Mission,
    target = preferred === 'auto' ? defaultTarget(m) : preferred
  ) {
    if (board) show(false);
    menu();
    tell('');
    prefer('auto');
    set({ mission: m.id, target, source: '', note: '' });
  }
  const stop = useCallback(() => {
    drag.current = null;
    engine.current?.target(-1, -1, false);
    if (ghost.current) ghost.current.hidden = true;
  }, [engine]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        (e.target instanceof Element &&
          e.target.closest(
            'textarea,input,select,[contenteditable=true],[role=dialog]'
          ))
      )
        return;
      if (e.key === '/' && !inside && !anchor && !order) {
        e.preventDefault();
        input.current?.focus();
        type((v) => v || '/');
      }
      if (e.key === 'Escape' && (anchor || order || drag.current || hint)) {
        e.preventDefault();
        menu();
        set(undefined);
        tell('');
        stop();
      }
    }
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [menu, stop, anchor, order, hint, inside]);
  function run() {
    const line = command.trim(),
      cmd = line.split(/\s+/)[0].toLowerCase();
    tell('');
    if (cmd === '/giao') {
      const next = parseOrder(line, c.cards);
      if (!next) {
        tell('/giao <card> <captain | new | số Crew> [ghi chú]');
        return;
      }
      set(next);
      menu();
    } else if (cmd === '/captain') c.chat('captain');
    else if (cmd === '/duyet' && c.review) c.review();
    else if (cmd === '/xe' && ride) engine.current?.action('ride');
    else if (cmd === '/reset') engine.current?.action('home');
    else {
      tell(
        '/giao · /captain · /reset' +
          (ride ? ' · /xe' : '') +
          (c.review ? ' · /duyet' : '')
      );
      return;
    }
    type('');
    input.current?.blur();
  }
  const id = anchor?.id;
  const chooseCard = () => {
    prefer('new');
    show(true);
    search('');
    tell('Chọn card để giao cho Crew mới.');
  };
  const actions: [string, () => void][] =
    id === 'new'
      ? [
          ['Giao việc', chooseCard],
          ['Phòng ban', c.settings],
          ['Toàn cảnh', () => engine.current?.action('home')],
        ]
      : [
          ['Chat', () => c.chat(id!)],
          [
            'Giao việc',
            () => {
              if (building) draft(building, id);
              else {
                show(true);
                search('');
                prefer('captain');
                tell('Chọn card để giao cho Captain.');
              }
            },
          ],
          ...(id === 'captain'
            ? [['Trạng thái', c.status] as [string, () => void]]
            : []),
          ['Vào phòng', () => engine.current?.visit(id!)],
          ...(building
            ? [['Mở card', () => c.detail(building.id)] as [string, () => void]]
            : []),
          ['Toàn cảnh', () => engine.current?.action('home')],
        ];
  return (
    <div className="mission-hud">
      {selected && !inside && !anchor && !order && hidden !== selected.id && (
        <section className="vw-focus">
          <div>
            <button
              className="vw-name"
              onClick={() => c.inspectTask?.(selected.id)}
            >
              <strong>{selected.ref}</strong> {selected.title}
            </button>
            <button aria-label="Ẩn thao tác" onClick={() => hide(selected.id)}>
              ×
            </button>
          </div>
          <div className="vw-phase" data-state={active?.state}>
            <span>{selected.status}</span>
            {active && <span>{radioStatus(active)}</span>}
            {active?.workflow?.enabled &&
              active.workflow.status === 'approved' && (
                <span>Plan đã duyệt</span>
              )}
            {active?.task?.files != null && (
              <span>{active.task.files} tệp thay đổi</span>
            )}
          </div>
          <div>
            {active && canReview(active) ? (
              <button
                className="vw-primary"
                onClick={() => c.view?.(active.id, 'core')}
              >
                Xem kế hoạch
              </button>
            ) : selected.ready ? (
              <button
                className="vw-primary"
                onClick={() =>
                  draft(selected, active?.id ?? defaultTarget(selected))
                }
              >
                {selected.members.length > 1 ? 'Giao / bàn giao' : 'Giao việc'}
              </button>
            ) : (
              <button
                className="vw-primary"
                onClick={() =>
                  active?.task?.pending
                    ? c.view?.(active.id, 'chat')
                    : c.detail(selected.id)
                }
              >
                {active?.task?.pending ? 'Xem yêu cầu' : 'Mở card'}
              </button>
            )}
            {active && (
              <>
                <button onClick={() => engine.current?.visit(active.id)}>
                  Vào phòng
                </button>
                <button onClick={() => c.chat(active.id)}>Chat Crew</button>
                <button onClick={() => c.view?.(active.id, 'progress')}>
                  Tiến độ
                </button>
              </>
            )}
            <button
              onClick={() => c.inspectTask?.(selected.id)}
              aria-label="Chi tiết nhiệm vụ"
            >
              •••
            </button>
          </div>
          {c.notice && <small>{c.notice}</small>}
        </section>
      )}
      {board && (
        <section className="mh-board">
          <div className="vw-title">
            <strong>Nhiệm vụ</strong>
            <button aria-label="Đóng nhiệm vụ" onClick={() => show(false)}>
              ×
            </button>
          </div>
          {c.history && (
            <div className="vw-channels">
              <button aria-pressed={!history} onClick={() => all(false)}>
                Đang mở ({c.cards.length})
              </button>
              <button aria-pressed={history} onClick={() => all(true)}>
                Tất cả
              </button>
            </div>
          )}
          {preferred === 'captain' && (
            <button onClick={() => prefer('auto')}>Đích · Captain ×</button>
          )}
          <input
            placeholder="Tìm card…"
            aria-label="Lọc nhiệm vụ"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <div className="mh-list">
            {list.slice(0, limit).map((m) => (
              <button
                key={m.id}
                className="mh-task"
                onPointerDown={(e) => {
                  dragged.current = false;
                  if (e.button || !m.ready || inside) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  drag.current = {
                    id: m.id,
                    x: e.clientX,
                    y: e.clientY,
                    moved: false,
                  };
                }}
                onPointerMove={(e) => {
                  const d = drag.current,
                    g = ghost.current;
                  if (
                    !d ||
                    !g ||
                    d.id !== m.id ||
                    (!d.moved &&
                      Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6)
                  )
                    return;
                  dragged.current = true;
                  d.moved = true;
                  const to = engine.current?.target(e.clientX, e.clientY, true);
                  g.hidden = false;
                  g.style.transform =
                    'translate(' + e.clientX + 'px,' + e.clientY + 'px)';
                  g.textContent =
                    m.ref + ' → ' + (to ? label(to) : 'Thả vào tòa nhà');
                }}
                onLostPointerCapture={() => {
                  if (drag.current) stop();
                }}
                onPointerCancel={stop}
                onPointerUp={(e) => {
                  const d = drag.current;
                  if (!d) return;
                  const to = engine.current?.target(
                    e.clientX,
                    e.clientY,
                    false
                  );
                  stop();
                  if (d.moved) {
                    if (to) draft(m, to);
                    else
                      tell('Thả lên Captain, Crew của card hoặc ô đất trống.');
                  }
                }}
                onClick={(e) => {
                  if (e.detail && dragged.current) return;
                  const mission = c.cards.find((row) => row.id === m.id);
                  if (!mission) return c.inspectTask?.(m.id);
                  if (preferred !== 'auto' && mission.ready)
                    return draft(mission);
                  if (inside) engine.current?.action('back');
                  hide(undefined);
                  c.choose?.(m.id, mission.members[0]?.id);
                }}
              >
                <span>
                  {m.ref} · {m.status}
                </span>
                <b>{m.title}</b>
                <small>
                  {m.ready
                    ? m.members.length + ' Crew · Chọn hoặc kéo để giao'
                    : 'Xem trạng thái'}
                </small>
              </button>
            ))}
            {!list.length && 'Không có card phù hợp.'}
            {list.length > limit && (
              <button onClick={() => more((n) => n + 50)}>
                Xem thêm · {list.length - limit}
              </button>
            )}
          </div>
          <small>Kéo thẻ lên bản đồ · Chuột phải để mở menu</small>
        </section>
      )}
      <div ref={ghost} hidden className="mh-ghost" />
      {anchor && id && (
        <>
          <button
            className="mh-shade"
            aria-label="Đóng menu"
            onClick={() => menu()}
          />
          <div
            className={
              id === 'captain' && !anchor.radial ? 'mh-captain' : 'mh-wheel'
            }
            style={{
              left: Math.max(150, Math.min(innerWidth - 150, anchor.x)),
              top: Math.max(234, Math.min(innerHeight - 165, anchor.y)),
            }}
          >
            <strong>{label(id)}</strong>
            {id === 'captain' && !anchor.radial ? (
              <>
                <button
                  onClick={() => {
                    menu();
                    c.chat(id);
                  }}
                >
                  Chat Captain
                </button>
                <button
                  onClick={() => {
                    menu();
                    if (inside) engine.current?.action('back');
                    show(true);
                    search('');
                    prefer('captain');
                    tell('Chọn card để giao cho Captain.');
                  }}
                >
                  Giao nhiệm vụ
                </button>
                <button
                  disabled={!c.review}
                  onClick={() => {
                    menu();
                    c.review?.();
                  }}
                >
                  Cần duyệt
                </button>
                <button
                  onClick={() => {
                    menu();
                    c.status();
                  }}
                >
                  Trạng thái
                </button>
                <button
                  onClick={() => {
                    menu();
                    engine.current?.visit(id);
                  }}
                >
                  Vào tháp
                </button>
              </>
            ) : (
              actions.map(([title, fn], i) => (
                <button
                  key={title}
                  style={{
                    left: 100 * Math.sin((i * 2 * Math.PI) / actions.length),
                    top: -92 * Math.cos((i * 2 * Math.PI) / actions.length),
                  }}
                  onClick={() => {
                    menu();
                    fn();
                  }}
                >
                  {title}
                </button>
              ))
            )}
          </div>
        </>
      )}
      {order && (
        <>
          <button
            className="mh-shade"
            aria-label="Hủy giao việc"
            onClick={() => set(undefined)}
          />
          <section
            className="mh-confirm"
            role="dialog"
            aria-label="Giao nhiệm vụ"
          >
            <strong>{card?.ref} · Giao nhiệm vụ</strong>
            <b>{card?.title}</b>
            <label>
              Gửi tới
              <select
                value={order.target}
                onChange={(e) =>
                  set({ ...order, target: e.target.value, source: '' })
                }
              >
                <option value="new">
                  {card?.members.length
                    ? 'Tạo workspace riêng'
                    : 'Tạo Crew mới'}
                </option>
                <option value="captain">Captain Tower</option>
                {card?.members.map((w, i) => (
                  <option key={w.id} value={w.id}>
                    {i + 1} · {w.name}
                  </option>
                ))}
                {!['captain', 'new'].includes(order.target) &&
                  !card?.members.some((w) => w.id === order.target) && (
                    <option value={order.target}>
                      Workspace khác card hoặc đã đóng
                    </option>
                  )}
              </select>
            </label>
            {card &&
              card.members.length > 1 &&
              card.members.some((w) => w.id === order.target) && (
                <label>
                  Bàn giao từ
                  <select
                    value={order.source}
                    onChange={(e) => set({ ...order, source: e.target.value })}
                  >
                    <option value="">Không kèm bàn giao</option>
                    {card.members
                      .filter((w) => w.id !== order.target)
                      .map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                  </select>
                </label>
              )}
            <textarea
              aria-label="Ghi chú"
              placeholder="Ghi chú cho agent…"
              value={order.note}
              onChange={(e) => set({ ...order, note: e.target.value })}
            />
            <small>
              {ready(order.target)
                ? 'Kiểm tra bản nháp và xác nhận trong bộ soạn. Chưa gửi lệnh.'
                : order.target === 'captain' && !c.captain
                  ? 'Captain đang dừng, bận hoặc chờ duyệt.'
                  : 'Đích không khả dụng, đang chạy, chờ duyệt hoặc khác card.'}
            </small>
            <button
              disabled={!ready(order.target)}
              onClick={() => {
                c.submit(order);
                set(undefined);
              }}
            >
              Mở bản nháp →
            </button>
            <button onClick={() => set(undefined)}>Hủy</button>
          </section>
        </>
      )}
      <form
        className="mh-command"
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
      >
        {(hint || command === '/') && (
          <button
            type="button"
            onClick={() => {
              tell('');
              type('');
            }}
          >
            {hint ||
              '/giao ' +
                (c.cards[0]?.ref ?? 'CARD') +
                ' new · /captain · /help'}{' '}
            ×
          </button>
        )}
        <input
          aria-label="Lệnh điều phối"
          ref={input}
          placeholder="/  Nhập lệnh · /help"
          value={command}
          onChange={(e) => {
            type(e.target.value);
            tell('');
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              type('');
              tell('');
              input.current?.blur();
            }
          }}
        />
        <button>Chạy</button>
      </form>
    </div>
  );
});
