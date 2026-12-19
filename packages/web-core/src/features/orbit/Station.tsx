import { Valley } from './valley/Valley';
import { useStationMotion } from './useStationMotion';
import courier from './courier.svg';
import { type ReactNode, type CSSProperties } from 'react';
import { robots } from './Robots';
import {
  CornersOutIcon,
  CrosshairIcon,
  PaperPlaneTiltIcon,
} from '@phosphor-icons/react';
import backdrop from './backdrop.svg';
import compactArt from './deck4.svg';
import standardArt from './deck12.svg';
import megaArt from './deck30.svg';

import { memo, useCallback, useState, useRef, useEffect } from 'react';
import { type Actor, labels } from './activity';
import { layout, type Assignments } from './departments';
// Keep expensive SVG filters out of the zoom loop. Only the static layers
// share a bitmap. Crew, nameplates and live controls remain independent.
const StationArt = memo(function StationArt({ deck }: { deck: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let cancelled = false;
    const images = [backdrop, deck].map((src) => {
      const image = new Image();
      image.src = src;
      return image;
    });
    void Promise.all(images.map((image) => image.decode()))
      .then(() => {
        if (cancelled) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          setFallback(true);
          return;
        }
        const density = Math.min(1.5, devicePixelRatio || 1);
        canvas.width = Math.round(1840 * density);
        canvas.height = Math.round(1060 * density);
        for (const image of images)
          ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      })
      .catch(() => {
        if (!cancelled) setFallback(true);
      });
    return () => {
      cancelled = true;
    };
  }, [deck]);
  return (
    <div className="station-art-wrap" aria-hidden="true">
      {fallback ? (
        <>
          <img className="station-backdrop" alt="" src={backdrop} />
          <img className="colony-svg" alt="" src={deck} />
        </>
      ) : (
        <canvas ref={ref} className="colony-svg" />
      )}
    </div>
  );
});
const Pilot = memo(function Pilot({
  actor,
  x,
  y,
  solo,
  selected,
  onPick,
}: {
  actor: Actor;
  x: number;
  y: number;
  solo: boolean;
  selected: boolean;
  onPick: (id: string) => void;
}) {
  const sprite = actor.captain
    ? 0
    : 1 +
      (Array.from(actor.id).reduce((hash, c) => hash + c.charCodeAt(0), 0) %
        (robots.length - 1));
  const action =
    actor.state === 'failed'
      ? 'alert'
      : actor.state === 'running'
        ? 'typing'
        : actor.state === 'planning' || actor.state === 'review'
          ? 'working'
          : 'idle';
  return (
    <button
      data-pilot={actor.id}
      data-x={x}
      data-y={y}
      data-room={actor.roomId}
      data-solo={solo}
      className={
        'robot-actor act-' +
        action +
        (actor.captain ? ' is-captain' : '') +
        (selected ? ' selected' : '')
      }
      style={
        {
          '--phase': -(actor.id.charCodeAt(0) % 17) * 0.21 + 's',
        } as CSSProperties
      }
      data-state={actor.state}
      aria-pressed={selected}
      onClick={() => onPick(actor.id)}
      draggable={!actor.captain}
      onDragStart={(e) =>
        e.dataTransfer.setData('application/x-orbit-crew', actor.id)
      }
      aria-label={actor.name + ' · ' + labels[actor.state]}
    >
      <span className="actor-select-ring" />
      {robots[sprite]}
      <span className="robot-tag">
        {actor.name} · {labels[actor.state]}
      </span>
    </button>
  );
});
function ClassicStation({
  actors,
  selected,
  pick,
  names = {},
  assign,
  cardCounts,
  inspect,
  demoPlaying,
  expand = false,
  compact = false,
  collapsed,
  dock,
}: {
  actors: Actor[];
  terminalActors?: Actor[];
  selected?: string;
  pick: (id: string) => void;
  names?: Assignments;
  assign?: (id: string, room: string) => void;
  cardCounts?: Record<string, number>;
  inspect?: (id: string) => void;
  controls?: import('./valley/MissionHud').Controls;
  delivery?: import('./events').Delivery;
  trips?: import('./events').Trip[];
  demoPlaying?: boolean;
  expand?: boolean;
  compact?: boolean;
  collapsed: boolean;
  dock: ReactNode;
}) {
  const mega =
    expand ||
    actors.length > 13 ||
    actors.some((a) => a.roomId.startsWith('wing-'));
  const decks = layout(mega, compact);
  const [viewport, setViewport] = useState(() => ({
    w: innerWidth,
    h: innerHeight,
  }));
  useEffect(() => {
    const resize = () => setViewport({ w: innerWidth, h: innerHeight });
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const { w, h } = viewport;
  const mobile = w <= 860;
  const width = mobile
    ? w
    : Math.max(360, w - 14 - (collapsed ? 14 : (w <= 1320 ? 326 : 360) + 24));
  const height = mobile ? Math.max(220, h - 180) : Math.max(300, h - 146);
  // Bounds of the three AGY decks, excluding the decorative backdrop.
  const [bw, bh, cy] = mega
    ? [1526.64, 780.12, 504.06]
    : compact
      ? [1002.24, 612.24, 479]
      : [1115.04, 667.04, 477];
  const fit = Math.max(
    0.28,
    Math.min(
      1.18,
      width / (bw + (mobile ? 30 : 60)),
      height / (bh + (mobile ? 40 : 54))
    )
  );
  const reset = () => setCamera({ zoom: 0, x: 920, y: cy, follow: false });

  const [camera, setCamera] = useState({
    zoom: 0,
    x: 920,
    y: 530,
    follow: false,
  });
  const [pages, setPages] = useState<Record<string, number>>({});

  const [rest, setRest] = useState(
    () =>
      document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  const drag = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setRest(document.hidden || media.matches);
    media.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      media.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);
  const groups = new Map<string, Actor[]>();
  for (const a of actors) {
    const list = groups.get(a.roomId) ?? [];
    list.push(a);
    groups.set(a.roomId, list);
  }
  const lead = actors.find((a) => a.id === selected);
  const followed =
    camera.follow && lead ? decks.find((r) => r.id === lead.roomId) : undefined;
  const zoom = camera.zoom || fit;
  const { x, y } = followed || (camera.zoom ? camera : { x: 920, y: cy });
  const paused = rest || demoPlaying === false;
  const { world, drone, patrol, getCenter } = useStationMotion(
    mega,
    compact,
    paused,
    demoPlaying !== undefined,
    {
      cx: (mobile ? 0 : 14) + width / 2,
      cy: (mobile ? 88 : 66) + height / 2,
      zoom,
      x,
      y,
      follow: followed ? selected : undefined,
    }
  );
  function seats(r: (typeof decks)[number]) {
    const list = groups.get(r.id) ?? [];
    const capacity = r.id === r.parentRoom ? 6 : 3;
    const count = Math.max(1, Math.ceil(list.length / capacity));
    const page =
      followed?.id === r.id
        ? Math.floor(list.findIndex((a) => a.id === selected) / capacity)
        : (pages[r.id] ?? 0) % count;
    return { list, capacity, count, page };
  }
  const selectPilot = useCallback(
    (id: string) => {
      pick(id);
      setCamera((c) => ({ ...c, follow: true, zoom: mobile ? 0.92 : 1.26 }));
    },
    [pick, mobile]
  );
  const changeZoom = (amount: number) =>
    setCamera({
      ...camera,
      x,
      y,
      zoom: Math.max(0.22, Math.min(2.6, zoom + amount)),
    });
  const focusRoom = (r: (typeof decks)[number]) => {
    inspect?.(r.id);
    setCamera({ x: r.x, y: r.y, zoom: mobile ? 0.98 : 1.55, follow: false });
  };
  return (
    <>
      <div className="mobile-room-strip">
        {decks.map((r) => (
          <button
            key={r.id}
            className="mobile-room-chip"
            onClick={() => focusRoom(r)}
          >
            {names[r.id] || r.name}
          </button>
        ))}
      </div>
      <div
        className="stage-viewport"
        data-rest={paused}
        data-zoomed={zoom > 1.25}
        onWheel={(e) => changeZoom(e.deltaY > 0 ? -0.15 : 0.15)}
        onPointerDown={(e) => {
          if ((e.target as Element).closest('button,select')) return;
          e.currentTarget.dataset.dragging = 'true';
          drag.current = { x: e.clientX, y: e.clientY };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onLostPointerCapture={(e) => {
          delete e.currentTarget.dataset.dragging;
          drag.current = null;
        }}
        onPointerMove={(e) => {
          const start = drag.current;
          if (!start) return;
          const ratio = zoom;
          const center = getCenter();
          setCamera({
            zoom,
            follow: false,
            x: Math.max(
              0,
              Math.min(1840, center.x - (e.clientX - start.x) / ratio)
            ),
            y: Math.max(
              0,
              Math.min(1060, center.y - (e.clientY - start.y) / ratio)
            ),
          });
          drag.current = { x: e.clientX, y: e.clientY };
        }}
      >
        <div className="stage-aura" />
        <div
          ref={world}
          data-tracking={!!followed}
          className="station-world"
          style={
            {
              '--label-scale': Math.max(0.76, Math.min(1.42, zoom ** -0.45)),
              '--tag-scale': Math.max(0.78, Math.min(1.25, zoom ** -0.35)),
            } as CSSProperties
          }
        >
          <StationArt
            deck={mega ? megaArt : compact ? compactArt : standardArt}
          />
          <div className="room-plates-layer">
            {decks.map((r) => {
              const { list, count, page } = seats(r);
              const title = names[r.id] || r.name;
              return (
                <button
                  key={r.id}
                  className={
                    'room-plate' + (r.id === lead?.roomId ? ' selected' : '')
                  }
                  data-room={r.id}
                  style={
                    {
                      left: r.x,
                      top:
                        r.y + (r.id !== r.parentRoom ? 32 : compact ? 46 : 51),
                      '--room-accent': r.accent,
                    } as CSSProperties
                  }
                  title={title + ' · ' + list.length}
                  onDragOver={(e) => {
                    if (assign && r.id !== 'command') e.preventDefault();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const id = e.dataTransfer.getData(
                      'application/x-orbit-crew'
                    );
                    if (
                      id &&
                      r.id !== 'command' &&
                      actors.some((a) => !a.captain && a.id === id)
                    )
                      assign?.(id, r.id);
                  }}
                  onClick={() => {
                    if (camera.zoom > 0 && x === r.x && y === r.y)
                      setPages({ ...pages, [r.id]: (page + 1) % count });
                    focusRoom(r);
                  }}
                >
                  <span className="room-plate-dot" />
                  <span className="room-plate-name">{title}</span>
                  <span
                    className={
                      'room-plate-count tnum' + (list.length ? ' occupied' : '')
                    }
                  >
                    {r.id === 'archive' && cardCounts
                      ? (cardCounts[r.id] ?? 0) + ' thẻ'
                      : list.length}
                  </span>
                  {r.id !== 'archive' && cardCounts?.[r.id] ? (
                    <small> · {cardCounts[r.id]} thẻ</small>
                  ) : null}
                  {count > 1 && ' · ' + (page + 1) + '/' + count + ' ↻'}
                </button>
              );
            })}
          </div>
          <img
            className="courier-actor"
            alt=""
            ref={drone}
            src={courier}
            style={{ transform: 'translate3d(965px,690px,0)' }}
            draggable={false}
          />
          <div className="actor-layer">
            {decks.flatMap((r) => {
              const { list, capacity, page } = seats(r);
              return list
                .slice(page * capacity, (page + 1) * capacity)
                .map((a, i) => (
                  <Pilot
                    key={a.id}
                    actor={a}
                    solo={list.length === 1}
                    x={
                      r.x +
                      ((i % 3) -
                        (Math.min(3, list.length - page * capacity) - 1) / 2) *
                        50
                    }
                    y={r.y + 9 + Math.floor(i / 3) * 34}
                    selected={a.id === selected}
                    onPick={selectPilot}
                  />
                ));
            })}
          </div>
        </div>
      </div>
      <div className="stage-hud-bottom">
        {dock}
        <div className="camera-dock">
          <button
            className="cam-btn icon-only"
            aria-label="Thu nhỏ"
            onClick={() => changeZoom(-0.12)}
          >
            −
          </button>
          <button className="cam-btn zoom-readout tnum" onClick={reset}>
            {Math.round(zoom * 100)}%
          </button>
          <button
            className="cam-btn icon-only"
            aria-label="Phóng to"
            onClick={() => changeZoom(0.12)}
          >
            +
          </button>
          <span className="cam-sep" />
          <button className="cam-btn" aria-label="Toàn cảnh" onClick={reset}>
            <CornersOutIcon size={13} />
            <span className="cam-text-hide-sm">Toàn cảnh</span>
          </button>
          <button
            className="cam-btn"
            disabled={!lead}
            onClick={() => (followed ? reset() : lead && selectPilot(lead.id))}
          >
            <CrosshairIcon size={13} />
            {followed ? 'Dừng bám' : 'Theo dõi'}
          </button>
          <span className="cam-sep" />
          <button
            className="cam-btn"
            aria-label="Courier"
            title="Cho Courier tuần tra"
            disabled={paused}
            onClick={patrol}
          >
            <PaperPlaneTiltIcon size={13} />
            <span className="cam-text-hide-sm">Courier</span>
          </button>
        </div>
      </div>
    </>
  );
}

export function Station(props: Parameters<typeof ClassicStation>[0]) {
  const [classic, setClassic] = useState(false);
  return (
    <>
      {classic ? <ClassicStation {...props} /> : <Valley {...props} />}
      <button
        className="valley-switch demo-btn"
        onClick={() => {
          props.controls?.switchStation?.(!classic);
          setClassic(!classic);
        }}
      >
        {classic ? 'Valley Works' : 'Trạm A+'}
      </button>
    </>
  );
}
