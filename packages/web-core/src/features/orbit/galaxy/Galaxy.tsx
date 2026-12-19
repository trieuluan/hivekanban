import { GraphicsSelect } from '../GraphicsSelect';
import {
  useMemo,
  useState,
  useEffect,
  useRef,
  useLayoutEffect,
  type MutableRefObject,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { useInvalidationSocket } from '@/shared/hooks/useInvalidationSocket';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { type Board, useSnapshot } from '@/shared/hooks/useOperations';
import { createGalaxy, type Engine } from './renderer';
import { Rocket, Radio } from 'lucide-react';
import { Hub, modules } from './Hub';
import {
  type Ship,
  summarize,
  fleetFor,
  matchesProject,
  flightLabels,
} from './projects';
import './galaxy.css';

const filters = [
  ['all', 'Tất cả'],
  ['running', 'Đang chạy'],
  ['waiting', 'Chờ duyệt'],
  ['idle', 'Nhàn rỗi'],
] as const;
const capacity = 7;
export function Galaxy({
  active,
  destination,
  api,
  onEnter,
  renderRadio,
}: {
  active: boolean;
  destination?: string;
  api: MutableRefObject<Engine | null>;
  renderRadio: (
    project: string,
    close: () => void,
    id?: string
  ) => React.ReactNode;
  onEnter: (id: string, ship?: Ship) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const nav = useAppNavigation();
  const [id, setId] = useState('');
  const [filter, setFilter] = useState<string>('all');
  const [focused, setFocused] = useState(false);
  const [paused, setPaused] = useState(false);
  const [hub, dock] = useState(false);
  const [panel, show] = useState(-1);
  const [labels, toggle] = useState(true);
  const [tracking, track] = useState<string>();
  const [channel, tune] = useState<{ project: string; id: string }>();
  const radio = (project: string, id = 'captain') => {
    show(-1);
    tune({ project, id });
  };
  const client = useQueryClient();
  const { activeWorkspaces } = useWorkspaceContext();
  const { data, error, refetch } = useSnapshot<Board>('mission', active);
  useInvalidationSocket(
    '/api/operations/stream/ws',
    () =>
      void client.invalidateQueries(
        { queryKey: ['operations', 'mission'] },
        { cancelRefetch: false }
      ),
    active
  );
  const rows = useMemo(
    () => summarize(data, activeWorkspaces),
    [data, activeWorkspaces]
  );
  const list = useMemo(
    () => rows.filter((p) => matchesProject(p, filter)),
    [rows, filter]
  );
  const selected =
    rows.find((p) => p.id === destination) ??
    list.find((p) => p.id === id) ??
    list[0];
  const index = Math.max(
    0,
    Math.floor(rows.findIndex((p) => p.id === (selected?.id ?? id)) / capacity)
  );
  const pages = Math.ceil(rows.length / capacity);
  const slice = useMemo(
    () => rows.slice(index * capacity, (index + 1) * capacity),
    [rows, index]
  );
  const ships = useMemo(
    () =>
      fleetFor(
        data,
        activeWorkspaces,
        slice.map((p) => p.id)
      ),
    [data, activeWorkspaces, slice]
  );
  const ship = ships.find((s) => s.id === tracking);
  const openRadio = () => {
    if (ship) radio(ship.project, ship.id);
    else if (selected) radio(selected.id);
  };
  const radioContent = useMemo(
    () =>
      channel && active && !destination
        ? renderRadio(channel.project, () => tune(undefined), channel.id)
        : null,
    [channel, active, destination, renderRadio]
  );
  const step = (n: number) => {
    if (selected && list.length)
      setId(list[(list.indexOf(selected) + n + list.length) % list.length].id);
  };
  const page = (n: number) => {
    setFilter('all');
    setId(rows[((index + n + pages) % pages) * capacity].id);
  };
  const enter = () => {
    if (selected) onEnter(selected.id);
  };
  useLayoutEffect(() => {
    const engine = createGalaxy(
      root.current!,
      (key, focus, pause) => {
        if (key) setId(key);
        setFocused(focus);
        setPaused(pause);
      },
      {
        module: (i) => {
          tune(undefined);
          show((old) => (old === i ? -1 : i));
        },
        dock: (value) => {
          dock(value);
          show(-1);
        },
        track,
      }
    );
    api.current = engine;
    return () => {
      engine.dispose();
      api.current = null;
    };
  }, [api]);
  useLayoutEffect(() => {
    api.current?.sync(slice, selected?.id ?? '', filter, active, ships);
  }, [api, slice, selected, filter, active, ships]);
  useLayoutEffect(() => {
    api.current?.labels(labels);
  }, [api, labels]);
  useEffect(() => {
    if (destination || !active) {
      tune(undefined);
      show(-1);
    }
  }, [destination, active]);
  useEffect(() => {
    if (!active || destination) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        if (
          channel &&
          !document.querySelector(
            'dialog[open],[aria-modal=true],.hd-directory,.mh-confirm,.mh-shade'
          ) &&
          !(e.target as Element)?.closest?.(
            'textarea,input,select,[contenteditable=true]'
          )
        ) {
          tune(undefined);
          return;
        }
        if (panel >= 0) {
          show(-1);
          return;
        }
      }
      if (
        channel ||
        e.defaultPrevented ||
        e.target !== document.body ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      )
        return;
      if (e.code === 'Space') {
        e.preventDefault();
        api.current?.pause();
      }
      if (e.code === 'KeyR' || e.key === 'Escape') api.current?.reset();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [active, api, destination, channel, panel]);
  return (
    <>
      <div ref={root} className="orbit-universe">
        <canvas id="galaxyCanvas"></canvas>
        <div className="viewport-vignette"></div>

        <header className="hud-header" role="banner">
          <div className="hud-group">
            <div className="brand">
              <div className="brand-emblem" aria-hidden="true">
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                  <ellipse
                    cx="8"
                    cy="8"
                    rx="6.5"
                    ry="2.7"
                    transform="rotate(-24 8 8)"
                    stroke="#f97316"
                    strokeWidth="1.3"
                  />
                  <circle cx="8" cy="8" r="2.2" fill="#f97316" />
                  <circle cx="13.2" cy="5.7" r="1.15" fill="#fed7aa" />
                </svg>
              </div>
              <div className="brand-text">
                <span className="brand-title">
                  ORBIT <span>A+</span>
                </span>
                <span className="brand-sub">Galaxy 2.1 + 2.2</span>
              </div>
            </div>

            <nav className="seg-nav" aria-label="Chế độ xem">
              <button
                className="nav-btn active"
                id="navGalaxy"
                onClick={() => api.current?.reset()}
                type="button"
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                  <circle cx="8" cy="8" r="2" fill="currentColor" />
                  <ellipse
                    cx="8"
                    cy="8"
                    rx="6.2"
                    ry="3.2"
                    stroke="currentColor"
                    strokeWidth="1.25"
                  />
                  <circle cx="12.6" cy="6.2" r="1.1" fill="currentColor" />
                </svg>
                Thiên hà
              </button>
              <button
                className="nav-btn"
                id="navStation"
                onClick={() => api.current?.approach()}
                disabled={!selected}
                type="button"
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                  <rect
                    x="5"
                    y="4"
                    width="6"
                    height="8"
                    rx="1"
                    stroke="currentColor"
                    strokeWidth="1.25"
                  />
                  <path
                    d="M1.5 6.5H5M11 6.5H14.5M1.5 9.5H5M11 9.5H14.5"
                    stroke="currentColor"
                    strokeWidth="1.25"
                  />
                </svg>
                Hive Station
              </button>
            </nav>
          </div>

          <div
            className="filter-bar"
            id="filterBar"
            role="group"
            aria-label="Lọc trạng thái"
          >
            {filters.map(([key, label]) => (
              <button
                type="button"
                key={key}
                data-filter={key}
                aria-pressed={filter === key}
                className={'filter-chip' + (filter === key ? ' active' : '')}
                onClick={() => {
                  api.current?.reset();
                  setFilter(key);
                }}
              >
                {key !== 'all' && <span className={'led ' + key} />}
                {label}
                <span className="count">
                  {rows.filter((p) => matchesProject(p, key)).length}
                </span>
              </button>
            ))}
          </div>

          <div className="hud-group">
            <button
              className="hud-action-btn"
              id="g2-radio"
              disabled={!selected}
              onClick={openRadio}
              aria-label="Universal Radio"
            >
              <Radio size={15} /> Radio
            </button>
            <GraphicsSelect />
            <button
              className="hud-action-btn"
              id="btnPause"
              onClick={() => api.current?.pause()}
              type="button"
              title="Tạm dừng / tiếp tục quỹ đạo (Space)"
            >
              <svg
                id="iconPause"
                width="12"
                height="12"
                viewBox="0 0 16 16"
                fill="none"
              >
                <rect
                  x="3.5"
                  y="2.5"
                  width="3.2"
                  height="11"
                  rx="0.8"
                  fill="currentColor"
                />
                <rect
                  x="9.3"
                  y="2.5"
                  width="3.2"
                  height="11"
                  rx="0.8"
                  fill="currentColor"
                />
              </svg>
              <span id="lblPause">{paused ? 'Tiếp tục' : 'Tạm dừng'}</span>
            </button>
            <button
              className="hud-action-btn"
              id="btnReset"
              onClick={() => api.current?.reset()}
              type="button"
              title="Đặt lại góc nhìn toàn hệ (R)"
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                <path
                  d="M3 8a5 5 0 1 1 1.4 3.5"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />
                <path
                  d="M3 4.6V8h3.4"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              Đặt lại
            </button>
            <span className="divider-v"></span>
            <button
              className="hud-action-btn"
              id="btnClassic"
              onClick={() =>
                selected ? nav.goToProject(selected.id) : nav.goToRoot()
              }
              type="button"
              title="Chuyển bảng điều khiển cổ điển"
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                <rect
                  x="2"
                  y="2.5"
                  width="12"
                  height="2.6"
                  rx="0.6"
                  stroke="currentColor"
                  strokeWidth="1.2"
                />
                <rect
                  x="2"
                  y="6.7"
                  width="12"
                  height="2.6"
                  rx="0.6"
                  stroke="currentColor"
                  strokeWidth="1.2"
                />
                <rect
                  x="2"
                  y="10.9"
                  width="12"
                  height="2.6"
                  rx="0.6"
                  stroke="currentColor"
                  strokeWidth="1.2"
                />
              </svg>
              Cổ điển
            </button>
          </div>
        </header>

        <section
          className="bottom-rail"
          style={{ display: selected ? 'flex' : 'none' }}
          aria-label="Dự án đang chọn"
        >
          <div className="rail-left">
            <div className="rail-stepper">
              <button
                className="step-btn"
                id="btnPrev"
                onClick={() => step(-1)}
                type="button"
                title="Hành tinh trước"
              >
                <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
                  <path
                    d="M3 7.5L6 4.5L9 7.5"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <button
                className="step-btn"
                id="btnNext"
                onClick={() => step(1)}
                type="button"
                title="Hành tinh tiếp theo"
              >
                <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
                  <path
                    d="M3 4.5L6 7.5L9 4.5"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </div>

            <div className="rail-planet-badge">
              <canvas id="railMiniPlanet" width="68" height="68"></canvas>
            </div>

            <div className="rail-identity">
              <div className="rail-title-row">
                <span className={'led ' + selected?.status} id="railLed"></span>
                <span className="rail-project-name" id="railName">
                  {selected?.name}
                </span>
                <span className="rail-sector-tag" id="railSector">
                  {selected?.status === 'running'
                    ? 'Đang chạy'
                    : selected?.status === 'waiting'
                      ? 'Chờ duyệt'
                      : 'Nhàn rỗi'}
                </span>
              </div>
              <div className="rail-sub-row">
                <span className="rail-task-pill" id="railTaskPill">
                  {selected?.activeTask || 'Chưa có card mở'}
                </span>
                <span id="railDesc">{selected?.title}</span>
              </div>
            </div>
          </div>

          <div className="rail-metrics">
            <div className="metric-cell">
              <span className="metric-label">Đang mở</span>
              <span className="metric-val" id="railOpen">
                {selected?.openCount}
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Chờ duyệt</span>
              <span className="metric-val warn" id="railWaiting">
                {selected?.waitingCount}
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Đang chạy</span>
              <span className="metric-val accent" id="railStations">
                {selected?.running}
              </span>
            </div>
          </div>

          <div className="rail-actions">
            <button
              className="btn-secondary"
              id="btnFocusRail"
              onClick={() => api.current?.focus()}
              disabled={!selected}
              type="button"
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                <circle
                  cx="8"
                  cy="8"
                  r="3"
                  stroke="currentColor"
                  strokeWidth="1.3"
                />
                <path
                  d="M8 1.5V4M8 12V14.5M1.5 8H4M12 8H14.5"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinecap="round"
                />
              </svg>
              <span id="lblFocusRail">
                {focused ? 'Toàn cảnh' : 'Tập trung'}
              </span>
            </button>
            <button
              className="btn-primary"
              id="btnOpenStation"
              onClick={() => enter()}
              disabled={!selected}
              type="button"
            >
              Vào Valley Works
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                <path
                  d="M3.5 8H12.5M9 4.5L12.5 8L9 11.5"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </div>
        </section>

        {pages > 1 && (
          <div className="orbit-pages">
            <button className="hud-action-btn" onClick={() => page(-1)}>
              ‹
            </button>
            <span>
              {index + 1} / {pages}
            </span>
            <button className="hud-action-btn" onClick={() => page(1)}>
              ›
            </button>
          </div>
        )}
        {error && !data ? (
          <button className="orbit-message" onClick={() => void refetch()}>
            Không tải được Galaxy · Thử lại
          </button>
        ) : (
          !selected && (
            <div className="orbit-message" role="status">
              {!data ? (
                'Đang tải dự án…'
              ) : !rows.length ? (
                'Chưa có dự án'
              ) : (
                <>
                  <span>
                    {filter === 'running'
                      ? 'Không có trạm đang chạy'
                      : filter === 'waiting'
                        ? 'Không có trạm chờ duyệt'
                        : 'Không có trạm nhàn rỗi'}
                  </span>
                  <button type="button" onClick={() => setFilter('all')}>
                    Hiện tất cả
                  </button>
                </>
              )}
            </div>
          )
        )}
        {!destination && (
          <>
            {ships.length > 0 && (
              <div className="g2-hangar" aria-label="Đội tàu">
                {ships.map((s, i) => (
                  <button
                    data-live={s.running}
                    data-flight={s.mode}
                    data-variant={s.variant}
                    key={s.id}
                    title={s.title}
                    aria-pressed={tracking === s.id}
                    onClick={() =>
                      api.current?.follow(tracking === s.id ? -1 : i)
                    }
                  >
                    <Rocket size={17} />
                    <span>
                      {s.name}
                      <small>{flightLabels[s.mode]}</small>
                      <small className="g2-title">{s.title}</small>
                    </span>
                  </button>
                ))}
              </div>
            )}
            {hub && (
              <nav className="g2-dock">
                <button onClick={() => api.current?.depart()}>
                  ← Thiên hà
                </button>
                {modules.map(([name, Icon], i) => (
                  <button
                    key={name}
                    aria-pressed={panel === i}
                    onClick={() => {
                      tune(undefined);
                      show(panel === i ? -1 : i);
                    }}
                  >
                    <Icon size={15} />
                    {name}
                  </button>
                ))}
                <button onClick={openRadio}>
                  <Radio size={16} />
                  Radio
                </button>
              </nav>
            )}
            {ship && (
              <nav className="g2-dock">
                <strong title={ship.title}>
                  {ship.name}
                  <small>{flightLabels[ship.mode]}</small>
                </strong>
                <button
                  className="g2-office"
                  onClick={() => {
                    setFilter('all');
                    setId(ship.project);
                    onEnter(ship.project, ship);
                  }}
                >
                  <Rocket size={15} />
                  Đến Office
                </button>
                <button onClick={openRadio}>Radio</button>
                <button
                  onClick={() => {
                    setFilter('all');
                    setId(ship.project);
                    onEnter(ship.project);
                  }}
                >
                  Valley Works ↗
                </button>
                <button onClick={() => api.current?.follow(-1)}>
                  Dừng bám
                </button>
              </nav>
            )}
            {panel >= 0 && (
              <Hub
                key={panel}
                board={data}
                index={panel}
                close={() => show(-1)}
                labels={labels}
                toggle={() => toggle(!labels)}
                radio={radio}
              />
            )}
          </>
        )}
        <div className="controls-hint">
          KÉO CHUỘT XOAY 3D · CUỘN THU PHÓNG
          <br />
          NHẤP ĐÚP ĐỂ TẬP TRUNG · SPACE TẠM DỪNG · R ĐẶT LẠI
        </div>
      </div>
      {active && !destination && channel && (
        <div key={channel.project + channel.id} className="g2-comms">
          {radioContent}
        </div>
      )}
    </>
  );
}
