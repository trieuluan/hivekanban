import { Arrival } from './Arrival';
import type { Ship } from './projects';

import { frameInterval, nextFrame } from '../graphics';
import { useRef, useState, useLayoutEffect, type ReactNode } from 'react';
import { useOperationsNavigation } from '@/shared/hooks/useOperations';
import { Galaxy } from './Galaxy';
import { createAtmosphere } from './atmosphere';
import type { Engine } from './renderer';
import {
  shuttle,
  flightDuration,
  crossover,
  galaxyCloudPhase,
  stationCloudPhase,
} from './flight';
import './flight.css';

type Trip = { id: string; down: boolean; ship?: Ship };

function stationCamera(root: HTMLElement, world: HTMLElement) {
  const hud = root.querySelectorAll<HTMLElement>(
    '.topbar,.valley-switch,.stage-hud-bottom,.inspector,.mobile-room-strip,.follow-banner'
  );
  const collapsed = !!root.querySelector('.inspector-collapsed');
  const transition = world.style.transition;
  world.style.transition = 'none';
  return {
    paint(v: number) {
      const w = innerWidth,
        h = innerHeight,
        mobile = w <= 860;
      const x = mobile
        ? w / 2
        : 14 +
          Math.max(
            360,
            w - 14 - (collapsed ? 14 : (w <= 1320 ? 326 : 360) + 24)
          ) /
            2;
      const y = mobile
        ? 88 + Math.max(220, h - 180) / 2
        : 66 + Math.max(300, h - 146) / 2;
      const k = (1 - v) ** 2.6,
        scale = 1 + 3.2 * k;
      world.style.scale = String(scale);
      world.style.translate =
        x * (1 - scale) +
        (w / 2 - x) * k +
        'px ' +
        (y * (1 - scale) + (h / 2 - y) * k) +
        'px';
      hud.forEach(
        (el) =>
          (el.style.opacity = String(Math.min(1, Math.max(0, (v - 0.5) * 2))))
      );
    },
    restore() {
      world.style.scale = world.style.translate = '';
      world.style.transition = transition;
      hud.forEach((el) => (el.style.opacity = ''));
    },
  };
}
export function OrbitScene({
  projectId,
  children,
}: {
  projectId?: string;
  children: (id: string, exit: () => void, radio?: string) => ReactNode;
}) {
  const [trip, setTrip] = useState<Trip | null>(null);
  const [landing, setLanding] = useState<Ship>();
  useLayoutEffect(() => {
    if (!landing || trip) return;
    const timer = setTimeout(() => setLanding(undefined), 5000);
    return () => clearTimeout(timer);
  }, [landing, trip]);
  const [seen, setSeen] = useState(!projectId);
  const api = useRef<Engine | null>(null);
  const sky = useRef<HTMLDivElement>(null),
    ground = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null),
    route = useRef<HTMLDivElement>(null),
    skip = useRef<HTMLButtonElement>(null);
  const clouds = useRef<ReturnType<typeof createAtmosphere> | null>(null);
  const go = useOperationsNavigation();
  const navigate = useRef(go);
  useLayoutEffect(() => {
    navigate.current = go;
  }, [go]);
  const station = projectId ?? trip?.id;
  useLayoutEffect(() => {
    if (!trip) return;
    if (!!projectId === trip.down || (projectId && projectId !== trip.id)) {
      setTrip(null);
      return;
    }
    const { down, id, ship } = trip;
    const overlay = ship ? canvas.current?.getContext('2d') : null;
    const a = sky.current!,
      b = ground.current!,
      cloud = canvas.current!,
      label = route.current!,
      button = skip.current!;
    const engine = api.current;
    let raf = 0,
      start = 0,
      finished = false;
    let deck: ReturnType<typeof stationCamera> | undefined;
    const readyAt = performance.now();
    const show = (inside: boolean) => {
      a.style.visibility = inside ? 'hidden' : 'visible';
      b.style.visibility = inside ? 'visible' : 'hidden';
    };
    const finish = () => {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(raf);
      show(trip.down);
      cloud.hidden = true;
      label.style.opacity = '0';
      setLanding(ship);
      navigate.current('orbit', trip.down ? trip.id : undefined);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish();
    };
    let due = 0;
    function tick(now: number) {
      if (document.hidden || now + 1 < due) {
        raf = requestAnimationFrame(tick);
        return;
      }
      due = nextFrame(now, due, frameInterval(false, true, now));
      const p = engine?.current();
      if (!start) {
        const world = b.querySelector<HTMLElement>('.station-world');
        if (now - readyAt > 4000) return finish();
        if (!world || p?.id !== id || !engine?.prepare()) {
          raf = requestAnimationFrame(tick);
          return;
        }
        deck = stationCamera(b, world);
        const scale = Math.min(1, 720 / innerWidth, 480 / innerHeight);
        cloud.width = Math.round(innerWidth * scale);
        cloud.height = Math.round(innerHeight * scale);
        clouds.current ??= createAtmosphere(cloud);
        label.textContent = ship
          ? ship.name + ' / Valley Works → Office'
          : p.name + '  /  ' + (down ? 'Hạ cánh' : 'Rời trạm');
        start = performance.now();
      }
      const f = Math.max(0, (now - start) / flightDuration);
      if (!p || !engine || f >= 1) return finish();
      const t = down ? f : 1 - f;
      show(t >= crossover);
      let phase = 0;
      if (t < crossover) {
        const u = t / crossover;
        phase = galaxyCloudPhase(u, engine.paint(u));
      } else {
        const v = (t - crossover) / (1 - crossover);
        deck?.paint(v);
        phase = stationCloudPhase(v);
      }
      const covered = phase > 0 && phase < 1;
      cloud.hidden = !covered && !ship;
      if (covered) clouds.current?.(phase, p.accent);
      else overlay?.clearRect(0, 0, cloud.width, cloud.height);
      if (ship && overlay)
        shuttle(
          overlay,
          cloud.width,
          cloud.height,
          t,
          ship.variant,
          engine.sprite(ship.variant)
        );
      label.style.setProperty('--pct', String(f));
      label.style.opacity = String(Math.min(1, f * 9, (1 - f) * 9));
      raf = requestAnimationFrame(tick);
    }
    a.inert = b.inert = true;
    button.focus({ preventScroll: true });
    button.onclick = finish;
    window.addEventListener('keydown', key);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) finish();
    else raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      a.inert = b.inert = false;
      button.onclick = null;
      window.removeEventListener('keydown', key);
      cloud.hidden = true;
      deck?.restore();
      engine?.end(finished ? !trip.down : !projectId);
      show(finished ? trip.down : !!projectId);
    };
  }, [trip, projectId]);
  return (
    <>
      <div
        ref={sky}
        className="orbit-layer"
        style={{ visibility: projectId ? 'hidden' : 'visible' }}
      >
        {(seen || !projectId) && (
          <Galaxy
            renderRadio={children}
            api={api}
            active={!projectId || !!trip}
            destination={trip?.id}
            onEnter={(id, ship) => {
              setSeen(true);
              setTrip({ down: true, id, ship });
            }}
          />
        )}
      </div>
      <div
        ref={ground}
        className="orbit-layer"
        style={{ visibility: projectId ? 'visible' : 'hidden' }}
      >
        <Arrival.Provider
          value={
            landing && landing.project === projectId && !trip
              ? { workspace: landing.id, consumed: () => setLanding(undefined) }
              : null
          }
        >
          {station &&
            children(station, () => {
              setSeen(true);
              setTrip({ down: false, id: station });
            })}
        </Arrival.Provider>
      </div>
      <canvas hidden className="orbit-cloud" ref={canvas} />
      {trip && (
        <>
          <div className="orbit-route" ref={route} />
          <button className="orbit-skip" ref={skip}>
            Bỏ qua · Esc
          </button>
        </>
      )}
    </>
  );
}
