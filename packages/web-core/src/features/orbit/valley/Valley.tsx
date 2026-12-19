import { Hexagon } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useHostId } from '@/shared/providers/HostIdProvider';
import { workspaceRecordKeys } from '@/shared/hooks/useWorkspaceRecord';
import { workspaceSessionKeys } from '@/shared/hooks/workspaceSessionKeys';
import { sessionsApi, workspacesApi } from '@/shared/lib/api';
import { Arrival, officePage } from '../galaxy/Arrival';
import { CityHud, isHub, type Hub } from './CityHud';
import { botIds, botInfo } from './botActivity';
import { MissionHud, type Anchor } from './MissionHud';
import {
  useEffect,
  useContext,
  useMemo,
  useState,
  useRef,
  useLayoutEffect,
  type ComponentProps,
} from 'react';
import { createCity, type View } from './engine';

import { radioStatus, type Place } from './studio';
import { labels } from '../activity';
import type { Station } from '../Station';
import './valley.css';

export function Valley({
  actors: active,
  terminalActors,
  collapsed,
  selected,
  pick,
  dock,
  delivery,
  trips,
  demoPlaying,
  controls,
}: ComponentProps<typeof Station>) {
  const [hub, openHub] = useState<Hub>();
  const [tools, showTools] = useState(false);
  const [anchor, menu] = useState<Anchor>();
  const [request, interact] = useState<{
    id: string;
    place: Place;
    bot?: import('./botActivity').BotId;
  }>();
  const enabled = !!controls;
  const panel = useRef(controls);
  useLayoutEffect(() => {
    panel.current = controls;
  }, [controls]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<ReturnType<typeof createCity> | null>(null);
  const [view, setView] = useState<View>();
  // A completed room remains visible until the viewer leaves it.
  const finished = terminalActors?.find((a) => a.id === view?.actorId);
  const actors = useMemo(
    () => (finished ? [...active, finished] : active),
    [active, finished]
  );
  const loft = view?.loft;
  const LoftHud = controls?.LoftHud;
  const choose = useRef(pick);
  const lastSelected = useRef<string | undefined>(undefined);
  const order = useRef<string[]>([]);
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil((actors.length - 1) / 30));
  const activePage = Math.min(page, pages - 1);
  const start = 1 + activePage * 30;
  useLayoutEffect(() => {
    const scene = createCity(
      canvas.current!,
      setView,
      (id) => choose.current(id),
      enabled
        ? (id, x, y) => {
            if (isHub(id)) {
              panel.current?.closePanel?.();
              menu(undefined);
              openHub(id);
              return;
            }
            openHub(undefined);
            if (id === 'new' || id === 'captain') menu({ id, x, y });
            else {
              const c = panel.current;
              const mission = c?.cards.find((m) =>
                m.members.some((w) => w.id === id)
              );
              if (mission && c?.choose) c.choose(mission.id, id);
              else scene.visit(id);
            }
          }
        : undefined,
      (place, bot) => {
        const id = canvas.current?.dataset.workspace;
        if (id) {
          if (panel.current?.panelOpen) panel.current.closePanel?.();
          interact({ id, place, bot });
        }
      }
    );
    engine.current = scene;
    return () => {
      engine.current = null;
      scene.destroy();
    };
  }, [enabled]);
  useLayoutEffect(() => {
    choose.current = pick;
    const byId = new Map(actors.map((a) => [a.id, a]));
    const ids = new Set([...order.current, ...byId.keys()]);
    order.current = [...ids].filter((id) => byId.has(id));
    if (selected !== lastSelected.current) {
      lastSelected.current = selected;
      const index = selected ? order.current.indexOf(selected) : -1;
      if (index > 0 && Math.floor((index - 1) / 30) !== activePage) {
        setPage(Math.floor((index - 1) / 30));
        return;
      }
    }
    const sorted = order.current.map((id) => byId.get(id)!);
    engine.current?.update(
      [sorted[0], ...sorted.slice(start, start + 30)],
      collapsed,
      demoPlaying ?? true,
      selected,
      delivery,
      trips
    );
  }, [
    delivery,
    trips,
    actors,
    pick,
    collapsed,
    demoPlaying,
    selected,
    start,
    activePage,
  ]);
  const arrival = useContext(Arrival);
  const client = useQueryClient();
  const hostId = useHostId();
  const destination = arrival?.workspace;
  // Overlap the two read-only requests with the camera move. Radio still
  // subscribes to the normal workspace queries and handles errors/retries.
  useEffect(() => {
    if (!destination || !enabled) return;
    void client.prefetchQuery({
      queryKey: workspaceRecordKeys.byId(destination, hostId),
      queryFn: () => workspacesApi.get(destination),
      staleTime: 5000,
      retry: false,
    });
    void client.prefetchQuery({
      queryKey: workspaceSessionKeys.byWorkspace(destination, hostId),
      queryFn: () => sessionsApi.getByWorkspace(destination),
      staleTime: 5000,
      retry: false,
    });
  }, [client, destination, enabled, hostId]);
  useLayoutEffect(() => {
    if (!arrival) return;
    const target = officePage(order.current, arrival.workspace);
    if (target === undefined) return;
    if (target !== activePage) {
      setPage(target);
      return;
    }
    if (view?.actorId === arrival.workspace && view.loft) arrival.consumed();
    else {
      // Resolve the mission before the camera reaches the room, so the first
      // Loft frame does not also have to switch the selected workspace.
      const c = panel.current;
      if (c && c.selectedWorkspace !== arrival.workspace && !c.panelOpen) {
        const task = c.cards.find((m) =>
          m.members.some((w) => w.id === arrival.workspace)
        );
        if (task) c.choose?.(task.id, arrival.workspace);
      }
      engine.current?.visit(arrival.workspace);
    }
  }, [arrival, actors, activePage, view?.actorId, view?.loft]);
  const followTruck = controls?.followTruck;
  useLayoutEffect(() => {
    if (!followTruck) return;
    followTruck.current = (id) => engine.current?.followVehicle(id);
    return () => {
      followTruck.current = null;
    };
  }, [followTruck]);
  const act =
    (key: Parameters<ReturnType<typeof createCity>['action']>[0]) => () =>
      engine.current?.action(key);
  const current = actors.find((a) => a.id === view?.actorId);
  const chosen = actors.find((a) => a.id === selected);
  const radio = controls?.radio;
  const roomId = loft ? current?.id : undefined;
  useLayoutEffect(() => {
    if (!roomId) return;
    const c = panel.current;
    const task = c?.cards.find((m) => m.members.some((w) => w.id === roomId));
    if (task && c?.selectedWorkspace !== roomId && !c?.panelOpen)
      c?.choose?.(task.id, roomId);
    interact((req) => (req?.id === roomId ? req : undefined));
  }, [roomId]);
  const host = loft
    ? current
    : radio
      ? actors.find((a) => a.id === radio.id)
      : undefined;
  return (
    <>
      <div className="stage-viewport">
        <canvas
          className="station-world valley-map"
          ref={canvas}
          onContextMenu={(e) => {
            if (!controls || current) return;
            e.preventDefault();
            openHub(undefined);
            const id = engine.current?.target(e.clientX, e.clientY, false);
            menu(
              id ? { radial: true, id, x: e.clientX, y: e.clientY } : undefined
            );
          }}
          aria-label="Valley Works"
          data-workspace={loft ? view.actorId : undefined}
          data-phase={loft?.phase}
          data-vehicles={view?.vehicles.length}
          data-active-vehicles={view?.vehicles.filter((v) => v.active).length}
          data-following-truck={view?.tracking ? view.truckId : undefined}
          data-tracking={
            loft?.close ||
            loft?.following ||
            view?.tracking ||
            !!(view && view.following >= 0)
          }
        />
      </div>
      {controls && (
        <CityHud
          controls={controls}
          actors={active}
          view={view}
          engine={engine}
          hub={hub}
          openHub={openHub}
          blocked={!!anchor || !!radio || !!controls.panelOpen || !!current}
        />
      )}
      {controls && LoftHud && host?.task && (
        <LoftHud
          key={host.id}
          actor={{ ...host, task: host.task }}
          controls={controls}
          engine={engine}
          request={loft ? request : undefined}
          activity={loft}
        />
      )}
      {controls && (
        <MissionHud
          controls={controls}
          engine={engine}
          actor={chosen}
          anchor={anchor}
          menu={menu}
          inside={!!current}
          ride={!!view?.job}
        />
      )}
      <div className="stage-hud-bottom valley-controls">
        {loft && (
          <div className="loft-roster" role="group" aria-label="Foundry Loft">
            <strong>
              <Hexagon size={12} aria-hidden /> Foundry Loft
            </strong>
            {botIds.map((id) => (
              <button
                key={id}
                data-rest={loft.activity[id] === 'Nghỉ'}
                title={
                  botInfo[id].role +
                  ' · ' +
                  loft.activity[id] +
                  ' · Bám theo và xem chi tiết'
                }
                aria-pressed={loft.following && loft.selected === id}
                onClick={act(`bot-${id}`)}
              >
                {botInfo[id].name}
              </button>
            ))}
            <button
              aria-pressed={loft.close}
              title="Camera tự động (C)"
              onClick={act('close')}
            >
              Cận cảnh
            </button>
          </div>
        )}
        <div className="demo-dock valley-bar">
          {controls && !current && (
            <button
              className="demo-btn"
              aria-expanded={tools}
              onClick={() => showTools(!tools)}
            >
              Camera
            </button>
          )}
          {controls && !current && view?.job && (
            <button
              className="demo-btn vw-ride"
              title={view.job}
              aria-pressed={view.tracking}
              onClick={act('ride')}
            >
              {view.tracking ? 'Dừng bám' : 'Bám xe'} ·{' '}
              {view.vehicles.find((v) => v.id === view.truckId)?.name}
              {view.progress > 0 ? ' · ' + view.progress + '%' : ''}
            </button>
          )}
          {current ? (
            <>
              <button className="demo-btn" onClick={act('back')}>
                ← Valley
              </button>
              <button className="demo-btn" onClick={act('select')}>
                {current.name} ·{' '}
                {loft ? radioStatus(current) : labels[current.state]} ↗
              </button>
              {!loft && ['planning', 'running'].includes(current.state) && (
                <button className="demo-btn" onClick={act('meet')}>
                  Xem trao đổi
                </button>
              )}
            </>
          ) : (
            (!controls || tools) && (
              <div className={controls ? 'vw-cameras' : 'vw-inline'}>
                {controls && view && (
                  <select
                    className="demo-btn vw-fleet"
                    aria-label="Chọn xe để bám"
                    value={view.tracking ? view.truckId : ''}
                    onChange={(e) => {
                      if (e.target.value)
                        engine.current?.followVehicle(e.target.value);
                      else if (view.tracking) engine.current?.action('ride');
                      showTools(false);
                    }}
                  >
                    <option value="">Đội xe · {view.vehicles.length}</option>
                    {view.vehicles.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} · {v.state}
                      </option>
                    ))}
                  </select>
                )}
                <button className="demo-btn" onClick={act('visit')}>
                  {actors
                    .slice(start, start + 30)
                    .some((a) => a.id === selected)
                    ? 'Vào tòa nhà đã chọn'
                    : 'Vào Captain HQ'}
                </button>
                <button
                  className="demo-btn"
                  aria-pressed={view?.traffic}
                  onClick={act('cars')}
                >
                  Giao thông
                </button>
                {pages > 1 && (
                  <button
                    className="demo-btn"
                    onClick={() => setPage((activePage + 1) % pages)}
                  >
                    Khu {activePage + 1}/{pages}
                  </button>
                )}
                {!controls && view?.job && (
                  <button
                    className="demo-btn"
                    title="Chuyến xe minh họa trạng thái công việc"
                    aria-pressed={view.tracking}
                    onClick={act('ride')}
                  >
                    {view.tracking ? 'Dừng bám' : 'Bám xe'} · {view.job} ·{' '}
                    {view.progress}%
                  </button>
                )}
                {controls && (
                  <>
                    <button className="demo-btn" onClick={act('tour')}>
                      {view?.touring ? 'Dừng tour' : 'Tham quan'}
                    </button>
                    <button className="demo-btn" onClick={act('speed')}>
                      {view?.rate ?? 1}×
                    </button>
                    <button className="demo-btn" onClick={act('pause')}>
                      {view?.paused ? 'Chạy cảnh' : 'Dừng cảnh'}
                    </button>
                  </>
                )}
              </div>
            )
          )}
          {(!controls || current) && (
            <button
              className="demo-btn"
              aria-pressed={view?.touring}
              onClick={act('tour')}
            >
              {view?.touring ? 'Dừng tour' : 'Tham quan'}
            </button>
          )}
          <button
            className="demo-btn"
            onClick={act('out')}
            aria-label="Thu nhỏ"
          >
            −
          </button>
          <button className="demo-btn" onClick={act('home')}>
            Toàn cảnh
          </button>
          <button
            className="demo-btn"
            onClick={act('in')}
            aria-label="Phóng to"
          >
            +
          </button>
          {(!controls || current) && (
            <button className="demo-btn" onClick={act('speed')}>
              {view?.rate ?? 1}×
            </button>
          )}
          {(!controls || current) && demoPlaying === undefined && (
            <button className="demo-btn" onClick={act('pause')}>
              {view?.paused ? 'Chạy cảnh' : 'Dừng cảnh'}
            </button>
          )}
        </div>
        {!controls && dock}
      </div>
    </>
  );
}
