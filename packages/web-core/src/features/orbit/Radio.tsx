import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  TruckIcon,
  CaretDownIcon,
  HexagonIcon,
  ChatCircleIcon,
  ListChecksIcon,
  MagnifyingGlassIcon,
  XIcon,
} from '@phosphor-icons/react';
import { labels, type Activity } from './activity';
import './radio.css';

export type Channel = {
  id: string;
  name: string;
  title: string;
  workspace: string;
  state: Activity;
  unseen: boolean;
  status?: string;
};
export type RadioPage = 'chat' | 'progress' | 'core';
export const RadioChannelPage = createContext<RadioPage>('chat');
const tabs = [
  ['chat', 'Chat', ChatCircleIcon],
  ['progress', 'Tiến độ', ListChecksIcon],
  ['core', 'Hive Core', HexagonIcon],
] as const;
export function RadioNav({
  page,
  onChange,
}: {
  page: string;
  onChange: (page: RadioPage) => void;
}) {
  return (
    <div className="lf-tabs">
      {tabs.map(([key, text, Icon]) => (
        <button
          key={key}
          aria-pressed={page === key}
          onClick={() => onChange(key)}
        >
          <Icon size={16} />
          {text}
        </button>
      ))}
    </div>
  );
}
function Bot({ captain = false }) {
  return (
    <svg aria-hidden width="30" height="30" viewBox="0 0 36 36" fill="none">
      <rect width="36" height="36" rx="10" fill="currentColor" opacity=".1" />
      <path
        d={captain ? 'M8 7l6 2 4-6 4 6 6-2-2 6H10z' : 'M17 11V7h2v4z'}
        fill="currentColor"
      />
      <circle cx="18" cy="6" r="2" fill="currentColor" />
      <rect x="4" y="16" width="28" height="9" rx="3" fill="currentColor" />
      <rect
        x="7"
        y="11"
        width="22"
        height="18"
        rx="6"
        fill="#272b35"
        stroke="currentColor"
      />
      <rect x="10" y="15" width="16" height="10" rx="4" fill="#10141a" />
      <path
        d="M15 19v2m6-2v2"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
const filters = ['Tất cả', 'Chưa xem', 'Trở ngại', 'Đang chạy', 'Chờ duyệt'];
export function filterChannels(
  items: Channel[],
  query: string,
  filter: string
) {
  const normalize = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replaceAll('đ', 'd');
  const term = normalize(query.trim());
  return items.filter((c) => {
    if (filter === 'Chưa xem' && !c.unseen) return false;
    if (filter === 'Trở ngại' && c.state !== 'failed') return false;
    if (
      filter === 'Đang chạy' &&
      c.state !== 'running' &&
      c.state !== 'planning'
    )
      return false;
    if (filter === 'Chờ duyệt' && c.state !== 'waiting') return false;
    return (
      !term ||
      normalize(
        [c.name, c.title, c.workspace, c.status ?? labels[c.state]].join(' ')
      ).includes(term)
    );
  });
}
type Props = {
  ride?: (id: string) => void;
  items: Channel[];
  project: string;
  captain: boolean;
  available: boolean;
  captainUnread: boolean;
  current?: string;
  select: (id: string, page?: RadioPage) => void;
};
export function RadioChannels({
  ride,
  items,
  project,
  captain,
  available,
  captainUnread,
  current,
  select,
}: Props) {
  const page = useContext(RadioChannelPage);
  const [open, toggle] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const active = items.find((i) => i.id === current) ?? items[0];
  const unread = items.filter((i) => i.unseen).length;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.key.toLowerCase() !== 'k' ||
        !(e.metaKey || e.ctrlKey) ||
        !trigger.current?.offsetWidth ||
        document.querySelector('dialog[open],[aria-modal=true]')
      )
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      toggle((v) => !v);
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
  function choose(id: string) {
    toggle(false);
    select(id, page);
  }
  return (
    <>
      <div className="vw-channels hd-channels">
        <button
          aria-pressed={captain}
          disabled={!available}
          onClick={() => choose('captain')}
        >
          <Bot captain />
          <span>
            Captain<small>{project}</small>
          </span>
          {captainUnread && <i aria-label="Chưa xem" />}
        </button>
        <button
          aria-pressed={!captain}
          disabled={!active}
          onClick={() => active && choose(active.id)}
        >
          <Bot />
          <span>
            {active?.name ?? 'Crew'}
            <small>{active?.title ?? 'Chưa có Crew'}</small>
          </span>
          {active?.unseen && <i aria-label="Chưa xem" />}
        </button>
        <button
          ref={trigger}
          title="Chọn Crew · ⌘K / Ctrl+K"
          aria-label="Chọn Crew"
          aria-expanded={open}
          onClick={() => toggle(!open)}
        >
          {items.length}
          {unread > 0 && <b title="Số Crew có hoạt động chưa xem">{unread}</b>}
          <CaretDownIcon />
        </button>
        {ride && (captain || current) && (
          <button
            className="hd-ride"
            title={'Bám xe ' + (captain ? 'Captain' : active?.name)}
            aria-label="Bám xe kênh hiện tại"
            onClick={() => {
              toggle(false);
              ride(captain ? 'captain' : current!);
            }}
          >
            <TruckIcon size={17} />
          </button>
        )}
      </div>
      {open && (
        <Directory
          items={items}
          current={captain ? undefined : current}
          select={choose}
          close={() => {
            toggle(false);
            trigger.current?.focus();
          }}
        />
      )}
    </>
  );
}
function Directory({
  items,
  current,
  select,
  close,
}: Pick<Props, 'items' | 'current' | 'select'> & { close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [query, type] = useState(''),
    [filter, setFilter] = useState(filters[0]);
  const rows = filterChannels(items, query, filter);
  useLayoutEffect(() => {
    const el = ref.current!,
      host = el.closest('.ob-radio,.vw-popup') ?? el.parentElement!;
    function fit() {
      const b = host.getBoundingClientRect();
      el.dataset.side = host.matches('.vw-popup')
        ? 'inset'
        : b.left >= 342
          ? 'left'
          : innerWidth - b.right >= 342
            ? 'right'
            : 'inset';
    }
    fit();
    el.querySelector('input')?.focus();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (!(e.target as Element).closest('.hd-directory,.hd-channels')) close();
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
      }
    }
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [close]);
  return (
    <div
      className="hd-directory"
      ref={ref}
      role="dialog"
      aria-label="Danh sách Crew"
      onKeyDown={(e) => {
        const input = ref.current?.querySelector('input');
        if (
          e.key === 'Enter' &&
          e.target === input &&
          rows.length &&
          !e.nativeEvent.isComposing
        )
          select(rows[0].id);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const opts = Array.from(
            ref.current!.querySelectorAll<HTMLButtonElement>(
              '.hd-results button'
            )
          );
          const next =
            opts.indexOf(e.target as HTMLButtonElement) +
            (e.key === 'ArrowDown' ? 1 : -1);
          if (next < 0) input?.focus();
          else opts[next]?.focus();
        }
      }}
    >
      <div>
        <strong>Đội ngũ · {items.length}</strong>
        <button aria-label="Đóng danh sách" onClick={close}>
          <XIcon size={16} />
        </button>
      </div>
      <label>
        <MagnifyingGlassIcon size={16} />
        <input
          value={query}
          onChange={(e) => type(e.target.value)}
          placeholder="Tìm card, workspace, trạng thái…"
          aria-label="Tìm Crew"
        />
      </label>
      <div className="hd-filters">
        {filters.map((f) => (
          <button
            key={f}
            aria-pressed={filter === f}
            onClick={() => setFilter(f)}
          >
            {f}
          </button>
        ))}
      </div>
      <section className="hd-results" key={filter + query}>
        {rows.map((c) => (
          <button
            key={c.id}
            aria-pressed={current === c.id}
            onClick={() => select(c.id)}
            title={c.workspace}
          >
            <Bot />
            <span>
              {c.name}
              <small>{c.title}</small>
            </span>
            {c.unseen && <i aria-label="Chưa xem" />}
            <em data-state={c.state}>{c.status ?? labels[c.state]}</em>
          </button>
        ))}
        {!rows.length && (
          <p>
            {items.length
              ? 'Không có Crew phù hợp'
              : 'Chưa có Crew trong dự án'}
          </p>
        )}
      </section>
      <small>
        {rows.length} / {items.length} Crew · ↑ ↓ chọn · Enter mở · Esc đóng
      </small>
    </div>
  );
}
