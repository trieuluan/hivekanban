import { frameInterval } from './graphics';
import { useEffect, useLayoutEffect, useRef } from 'react';
import {
  advance,
  redirect,
  startMotion,
  type Motion,
  type Seat,
} from './motion';
import { cameraCenter, cameraTransform, type View } from './camera';
import { layout } from './departments';

export function useStationMotion(
  mega: boolean,
  compact: boolean,
  rest: boolean,
  demo: boolean,
  view: View
) {
  const world = useRef<HTMLDivElement>(null);
  const pilots = useRef(new Map<HTMLElement, Motion>());
  const drone = useRef<HTMLImageElement>(null);
  const tour = useRef(0);
  const camera = useRef(view);

  const target = useRef<Motion | undefined>(undefined);
  const geometry = useRef('');
  useLayoutEffect(() => {
    const root = world.current!;

    camera.current = view;
    target.current = undefined;
    const key = String(mega) + String(compact);
    const map = pilots.current;
    if (key !== geometry.current) {
      map.clear();
      geometry.current = key;
    }
    const nodes = new Set(root.querySelectorAll<HTMLElement>('.robot-actor'));
    for (const el of map.keys()) if (!nodes.has(el)) map.delete(el);
    for (const el of nodes) {
      const d = el.dataset;
      const seat: Seat = {
        x: Number(d.x),
        y: Number(d.y),
        state: d.state as Seat['state'],
        captain: el.classList.contains('is-captain'),
        room: d.room!,
        solo: d.solo === 'true',
      };
      const m = map.get(el);
      if (
        !m ||
        (rest &&
          (m.seat.room !== seat.room ||
            m.seat.x !== seat.x ||
            m.seat.y !== seat.y))
      ) {
        map.set(el, startMotion(seat, d.pilot!));
        el.style.transform = translate(seat.x, seat.y);
        el.style.removeProperty('--face');
        el.classList.remove('act-walking');
      } else {
        redirect(m, seat, mega, compact);
        el.classList.toggle('act-walking', m.walking);
      }
      if (view.follow === d.pilot) target.current = map.get(el);
    }
    root.style.transform = cameraTransform(view, target.current);
  });
  useEffect(() => {
    const root = world.current!,
      courier = drone.current!;
    if (rest) return;
    const decks = layout(mega, compact);
    let last = performance.now(),
      lastTarget = last,
      raf = 0,
      time = 0,
      next = 1.2,
      index = 0;
    let from = { x: 965, y: 690 },
      to = from,
      elapsed = 2;

    // A camera transform is local to the compositor layer. Inherited CSS
    // properties would invalidate every SVG and nameplate on each step.
    function tick(now: number) {
      raf = requestAnimationFrame(tick);
      const lead = target.current;
      const updateCrew = now - last >= frameInterval(false, false, now) - 1;
      const updateLead =
        lead && now - lastTarget >= frameInterval(false, true, now) - 1;
      if (!updateCrew && !updateLead) return;
      if (document.hidden || root.closest('[inert]')) {
        last = lastTarget = now;
        return;
      }
      const dt = Math.min(0.09, (now - last) / 1000);
      const leadDt = Math.min(0.06, (now - lastTarget) / 1000);
      if (updateLead || !lead) lastTarget = now;
      for (const [el, m] of pilots.current) {
        const focused = lead === m;
        if (focused ? !updateLead : !updateCrew) continue;
        const { x, y, walking, facing } = m;
        advance(m, focused ? leadDt : dt, mega, compact, demo);
        if (x !== m.x || y !== m.y) {
          el.style.transform = translate(m.x, m.y);
          if (Math.round(y) !== Math.round(m.y))
            el.style.zIndex = String(100 + Math.round(m.y));
          if (facing !== m.facing)
            el.style.setProperty('--face', String(m.facing));
          if (focused)
            root.style.transform = cameraTransform(camera.current, m);
        }
        if (walking !== m.walking)
          el.classList.toggle('act-walking', m.walking);
      }
      if (!updateCrew) return;
      last = now;
      time += dt;
      // A local patrol is decorative. It never assigns a card or sends a message.
      elapsed += dt;
      if (elapsed >= 1.8 && (time >= next || tour.current > 0)) {
        from = to;
        const room = decks[index++ % decks.length];
        to = { x: room.x + 36, y: room.y - 36 };
        elapsed = 0;
        next = time + 8.3;
        if (tour.current > 0) tour.current--;
      }
      const t = Math.min(1, elapsed / 1.8),
        u = t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2;
      const dir = to.x < from.x ? -1 : 1;
      const arc = Math.sin(Math.PI * u);
      courier.style.transform =
        translate(
          from.x + (to.x - from.x) * u,
          from.y + (to.y - from.y) * u - arc * 84 + Math.sin(time * 3.6) * 4
        ) +
        ' scaleX(' +
        dir +
        ') rotate(' +
        arc * 9 +
        'deg)';
    }
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [mega, compact, rest, demo]);
  return {
    world,
    drone,
    getCenter: () => cameraCenter(camera.current, target.current),
    patrol: () => {
      tour.current = 3;
    },
  };
}
function translate(x: number, y: number) {
  return 'translate3d(' + x.toFixed(2) + 'px,' + y.toFixed(2) + 'px,0)';
}
