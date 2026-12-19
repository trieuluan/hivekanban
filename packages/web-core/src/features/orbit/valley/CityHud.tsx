import {
  useState,
  useRef,
  useEffect,
  useMemo,
  useLayoutEffect,
  type RefObject,
} from 'react';
import {
  Crown,
  Building2,
  Library,
  FlaskConical,
  Package,
  Hexagon,
  X,
  Truck,
  Film,
  Volume2,
  VolumeX,
  ChevronRight,
  Sun,
  Moon,
  CloudRain,
  CloudFog,
  RadioTower,
  Clock3,
} from 'lucide-react';
import { labels, type Actor } from '../activity';
import type { Controls } from './MissionHud';
import type { createCity, View } from './engine';
import { radioStatus } from './studio';
import { needsReview } from './collection';
import { createScore } from './score';
import './city.css';

const places = {
  hq: ['Captain', RadioTower],
  library: ['Thư viện', Library],
  qa: ['QA', FlaskConical],
  archive: ['Kho', Package],
  core: ['Hive Core', Hexagon],
} as const;
export type Hub = keyof typeof places;
export function isHub(id: string): id is Hub {
  return Object.hasOwn(places, id);
}
type Props = {
  controls: Controls;
  actors: Actor[];
  view?: View;
  engine: RefObject<ReturnType<typeof createCity> | null>;
  hub?: Hub;
  openHub: (hub?: Hub) => void;
  blocked: boolean;
};
export function CityHud({
  controls: c,
  actors,
  engine,
  view,
  hub,
  openHub,
  blocked,
}: Props) {
  const [clock, tick] = useState(() => new Date());
  const [light, setLight] = useState(0),
    [weather, setWeather] = useState(1),
    [sound, toggle] = useState(false),
    [film, watch] = useState(false);
  const music = useRef<ReturnType<typeof createScore> | null>(null);
  const [wide, setWide] = useState(innerWidth >= 1040);
  const button = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const ready = !!view;
  const crew = useMemo(() => actors.filter((a) => !a.captain), [actors]);
  const waiting = crew.filter(needsReview);
  const blockedCrew = crew.filter(
    (a) => a.state === 'failed' && !needsReview(a)
  );
  const qa = crew.filter(
    (a) =>
      ['wing-qa', 'qa'].includes(a.roomId) ||
      a.visits?.some((v) => v.facility === 'qa' && v.workspace === a.id)
  );
  const shown = blocked ? undefined : hub;
  const hour = clock.getHours() + clock.getMinutes() / 60;
  const dim = light
    ? light - 1
    : Math.min(1, Math.max(0, 6.5 - hour, hour - 17.5));
  const error = qa.some((a) => a.state === 'failed');
  const captain = actors.find((a) => a.captain);
  const activeCount = crew.filter(
    (a) => a.state === 'running' || a.state === 'planning'
  ).length;
  const previous = useRef(new Map<string, string>());
  useEffect(() => {
    const timer = setInterval(() => tick(new Date()), 30000);
    const resize = () => setWide(innerWidth >= 1040);
    window.addEventListener('resize', resize);
    return () => {
      clearInterval(timer);
      window.removeEventListener('resize', resize);
      music.current?.destroy();
      music.current = null;
    };
  }, []);
  useEffect(() => {
    for (const a of crew) {
      const prev = previous.current.get(a.id);
      if (prev && prev !== a.state) {
        if (a.state === 'failed') music.current?.cue('error');
        if (a.state === 'running') music.current?.cue('dispatch');
        if (a.completedAt && a.state === 'idle') music.current?.cue('complete');
      }
    }
    previous.current = new Map(crew.map((a) => [a.id, a.state]));
  }, [crew]);
  useLayoutEffect(() => {
    engine.current?.environment(
      dim,
      weather,
      waiting.length,
      error,
      shown && wide ? 420 : 0
    );
  }, [dim, weather, waiting.length, error, shown, wide, engine, ready]);
  useEffect(() => {
    if (blocked) openHub(undefined);
  }, [blocked, openHub]);
  useEffect(() => {
    if (!shown) return;
    drawer.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !document.querySelector('[role="dialog"]')
      ) {
        openHub(undefined);
        button.current?.focus();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [shown, openHub]);
  useEffect(() => {
    if (!film) return;
    const exit = () => {
      watch(false);
      engine.current?.action('stopTour');
    };
    if (!view?.touring || c.panelOpen || c.radio || c.notice) exit();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') exit();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [film, view?.touring, engine, c.panelOpen, c.radio, c.notice]);
  if (film)
    return (
      <button
        className="vc-exit"
        onClick={() => {
          watch(false);
          engine.current?.action('stopTour');
        }}
      >
        Thoát phim · Esc
      </button>
    );
  if (blocked) return null;
  const Sky = [Sun, Sun, CloudRain, CloudFog][weather];
  const Light = [Clock3, Sun, Moon][light];
  const list =
    shown === 'qa'
      ? [...qa, ...crew.filter((a) => !qa.includes(a))]
      : shown === 'core'
        ? [...waiting, ...blockedCrew]
        : crew;
  const vehicles = new Map(view?.vehicles.map((v) => [v.id, v]));
  const prioritized = crew
    .slice()
    .sort(
      (a, b) =>
        Number(['running', 'planning'].includes(b.state)) -
        Number(['running', 'planning'].includes(a.state))
    );
  return (
    <>
      <div className="vc-bar">
        <button
          ref={button}
          aria-expanded={!!shown}
          onClick={() => openHub(shown ? undefined : 'hq')}
        >
          <Building2 /> Công trình
        </button>
        <button
          title="Ánh sáng · Theo giờ máy / Ngày / Đêm"
          onClick={() => setLight((light + 1) % 3)}
        >
          <Light />
          {light
            ? light === 1
              ? 'Ngày'
              : 'Đêm'
            : clock.toLocaleTimeString('vi-VN', {
                hour: '2-digit',
                minute: '2-digit',
              })}
        </button>
        <button
          title="Đổi hiệu ứng thời tiết"
          onClick={() => {
            if (weather === 1) music.current?.cue('rain');
            setWeather((weather % 3) + 1);
          }}
        >
          <Sky />
          {['', 'Nắng', 'Mưa', 'Sương'][weather]}
        </button>
        <button
          aria-label="Nhạc nền và âm thanh"
          aria-pressed={sound}
          onClick={() => {
            music.current ??= createScore();
            toggle(music.current.score(!sound));
          }}
        >
          {sound ? <Volume2 /> : <VolumeX />}
        </button>
        <button
          title="Cinematic"
          aria-label="Cinematic"
          onClick={() => {
            openHub(undefined);
            if (!view?.touring) engine.current?.action('tour');
            watch(true);
          }}
        >
          <Film />
        </button>
      </div>
      {shown && (
        <aside
          className="vc-drawer"
          ref={drawer}
          tabIndex={-1}
          aria-label="Công trình dự án"
        >
          <header>
            <strong>Valley Works 2.0 · {c.projectName}</strong>
            <button
              aria-label="Đóng công trình"
              onClick={() => {
                openHub(undefined);
                button.current?.focus();
              }}
            >
              <X />
            </button>
          </header>
          <nav>
            {(Object.keys(places) as Hub[]).map((key) => {
              const [name, Icon] = places[key];
              return (
                <button
                  key={key}
                  aria-pressed={key === shown}
                  onClick={() => openHub(key)}
                >
                  <Icon />
                  {name}
                </button>
              );
            })}
          </nav>
          <section key={shown}>
            <h3>
              {
                {
                  hq: 'Captain HQ',
                  archive: 'Kho Artifact',
                  qa: 'Trung tâm QA',
                  library: 'Thư viện',
                  core: 'Hive Core',
                }[shown]
              }
            </h3>
            {shown === 'library' || shown === 'archive' ? (
              c.Vault && <c.Vault c={c} docs={shown === 'library'} />
            ) : (
              <>
                {shown === 'hq' && (
                  <button
                    className="vc-primary"
                    onClick={() => {
                      openHub(undefined);
                      c.chat('captain');
                    }}
                  >
                    Liên lạc Captain
                  </button>
                )}
                <small>
                  {shown === 'qa'
                    ? 'Kiểm tra từng workspace'
                    : shown === 'core'
                      ? 'Cần rà soát · ' +
                        waiting.length +
                        ' / Trở ngại · ' +
                        blockedCrew.length +
                        ' / Tổng'
                      : 'Crew trong dự án'}{' '}
                  · {list.length}
                </small>
                {!list.length && (
                  <p>
                    {shown === 'qa'
                      ? 'Chưa ghi nhận hoạt động QA.'
                      : c.notice || 'Không có mục cần xử lý.'}
                  </p>
                )}
                {list.map((a) => (
                  <button
                    key={a.id}
                    className="vc-row"
                    onClick={() => {
                      openHub(undefined);
                      c.view?.(
                        a.id,
                        shown === 'core' && needsReview(a)
                          ? 'core'
                          : shown === 'qa'
                            ? 'test'
                            : 'progress'
                      );
                    }}
                  >
                    <span>
                      {a.name} ·{' '}
                      {shown === 'qa'
                        ? qa.includes(a)
                          ? 'Có vai trò hoặc hoạt động QA'
                          : 'Xem nhật ký lệnh'
                        : radioStatus(a)}
                      <small>{a.task?.title}</small>
                    </span>
                    <ChevronRight />
                  </button>
                ))}
                {shown === 'core' && (
                  <button
                    onClick={() => {
                      openHub(undefined);
                      c.toggleBoard?.(true);
                    }}
                  >
                    Tất cả nhiệm vụ <ChevronRight />
                  </button>
                )}
              </>
            )}
          </section>
        </aside>
      )}
      {wide && captain && (
        <section className="vc-captain">
          <button
            onClick={() => {
              openHub(undefined);
              c.chat('captain');
            }}
            title="Liên lạc Captain"
          >
            <Crown />
            <span>
              Captain<small>{labels[captain.state]}</small>
            </span>
            <ChevronRight />
          </button>
          <small>
            {activeCount} / {crew.length} Crew đang làm
          </small>
          <button onClick={() => openHub(waiting.length ? 'core' : 'hq')}>
            {waiting.length ? waiting.length + ' cần rà soát' : 'Xem đội ngũ'}
          </button>
        </section>
      )}
      {wide && (
        <div className="vc-strip">
          {prioritized.map((a) => (
            <div key={a.id}>
              <button
                title={a.task?.title}
                onClick={() => c.view?.(a.id, 'progress')}
              >
                <span>
                  {a.name}
                  <small>{radioStatus(a)}</small>
                  {vehicles.get(a.id)?.active && (
                    <progress
                      title={'Hành trình · ' + vehicles.get(a.id)?.state}
                      aria-label={'Hành trình xe ' + a.name}
                      value={vehicles.get(a.id)?.progress}
                      max={100}
                    />
                  )}
                </span>
              </button>
              <button
                title={'Bám xe ' + a.name}
                aria-pressed={!!view?.tracking && view.truckId === a.id}
                disabled={!vehicles.has(a.id)}
                onClick={() => {
                  music.current?.cue('car');
                  engine.current?.followVehicle(a.id);
                }}
              >
                <Truck />
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
