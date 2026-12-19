import type { Actor } from '../activity';
import { facilities, type CityJob } from './signals';

// Route indices are local to a city layout. Only IDs survive a redraw.
export type Freight = Omit<CityJob, 'from' | 'to'> & {
  from: string;
  to: string;
};
export function address(job: CityJob, actors: Actor[]): Freight | undefined {
  const from = actors[job.from]?.id,
    to = job.facility ?? actors[job.to]?.id;
  if (from && to && from !== to) return { ...job, from, to };
}
export function owner(job: Freight) {
  // On launch each new crew picks up its own brief at Captain HQ.
  return job.from === 'captain' && !job.facility ? job.to : job.from;
}
export function destinations(actors: Actor[], capacity: number) {
  const sites = new Map(actors.map((a, i) => [a.id, i]));
  facilities.forEach((f, i) => sites.set(f.key, capacity + 2 + i));
  sites.set('core', capacity + 2 + facilities.length);
  sites.set('approval', capacity + 2 + facilities.length);
  return sites;
}
export function enqueue(queue: Freight[], job: Freight) {
  if (job.direct) {
    // Preserve FIFO between explicit handoffs, ahead of incidental visits.
    const i = queue.findIndex((p) => !p.direct);
    queue.splice(i < 0 ? queue.length : i, 0, job);
    return;
  }
  if (job.facility && queue.some((p) => p.facility === job.facility)) return;
  if (!job.facility) {
    const index = queue.findIndex((p) => !p.direct && !p.facility);
    if (index >= 0) queue.splice(index, 1);
  }
  queue.push(job);
}
export function livery(id: string) {
  if (id === 'captain') return '#ffae49';
  let hash = 0;
  for (const ch of id) hash = (Math.imul(31, hash) + ch.charCodeAt(0)) | 0;
  // Canvas halos append an alpha byte to the vehicle colour.
  const hue = (hash >>> 0) % 360;
  return (
    '#' +
    [0, 240, 120]
      .map((phase) => {
        const x = Math.abs(((hue + phase) % 360) / 60 - 3);
        return Math.round(110 + 133 * Math.max(0, Math.min(1, x - 1))).toString(
          16
        );
      })
      .join('')
  );
}

type RoadNode = { junction?: boolean; dock?: boolean; holder?: Vehicle };
type Vehicle = {
  path: RoadNode[];
  index: number;
  offset: number;
  len: number;
  axis: number;
  waiting?: boolean;
  blocked?: boolean;
  held?: RoadNode;
};
// Reserve the crossing through the turn. Two cars cannot enter on the same green.
// Occupancy lives on the road, avoiding a full-fleet scan per vehicle/frame.
export class Traffic {
  private lanes = new Map<RoadNode, Map<RoadNode, Set<Vehicle>>>();
  private lane(a: RoadNode, b: RoadNode) {
    let exits = this.lanes.get(a);
    if (!exits) this.lanes.set(a, (exits = new Map()));
    let lane = exits.get(b);
    if (!lane) exits.set(b, (lane = new Set()));
    return lane;
  }
  enter(v: Vehicle) {
    this.lane(v.path[v.index], v.path[v.index + 1]).add(v);
  }
  leave(v: Vehicle) {
    this.lane(v.path[v.index], v.path[v.index + 1]).delete(v);
  }
  release(v: Vehicle) {
    if (v.held?.holder === v) v.held.holder = undefined;
    v.held = undefined;
  }
  remove(v: Vehicle) {
    this.leave(v);
    this.release(v);
  }
  step(v: Vehicle, time: number, distance: number) {
    const i = v.index,
      a = v.path[i],
      b = v.path[i + 1],
      next = v.path[i + 2];
    const left = v.len - v.offset;

    v.waiting = false;
    v.blocked = false;
    let step = Math.min(distance, left);
    for (const lead of this.lane(a, b)) {
      if (lead !== v && lead.offset > v.offset)
        step = Math.min(step, Math.max(0, lead.offset - v.offset - 33));
    }
    const stop = b.junction ? 34 : b.dock ? 31 : 25;
    if (v.held === a && v.offset >= Math.min(27, v.len - stop - 1))
      this.release(v);
    if (left - step <= stop && v.held !== b) {
      const red = b.junction && (time + v.axis * 5) % 10 >= 4.5;
      let busy =
        !!(b.holder && b.holder !== v) ||
        !!(next?.dock && next.holder && next.holder !== v);
      if (!busy && next) {
        // Leave space for the whole vehicle to clear the junction.
        for (const lead of this.lane(b, next))
          if (lead.offset < 60) busy = true;
      }
      if (red || busy) {
        v.waiting = !!red;
        step = Math.max(0, Math.min(step, left - stop));
      } else if (step > 0) {
        this.release(v);
        b.holder = v;
        v.held = b;
      }
    }
    v.blocked = !v.waiting && step === 0;
    return step;
  }
}
