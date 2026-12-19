export type Snapshot = { id: string; ref: string; done: boolean | null };
export function completed(before: Snapshot[], after: Snapshot[]) {
  const open = new Set(before.filter((c) => c.done === false).map((c) => c.id));
  return after.filter((c) => c.done && open.has(c.id));
}
export type Delivery = { from: string; to: string; name: string };
export function deliveryRoute(actors: { id: string }[], delivery: Delivery) {
  const from = actors.findIndex((a) => a.id === delivery.from);
  const to = actors.findIndex((a) => a.id === delivery.to);
  return from > 0 && to > 0 && from !== to
    ? { from, to, name: delivery.name, direct: true }
    : null;
}

export type Trip = Delivery & { id: string };
// The same execution can arrive via both a socket invalidation and a refresh.
export function newRoutes(
  actors: { id: string }[],
  trips: Trip[],
  seen: Set<string>
) {
  const active = new Set(trips.map((t) => t.id));
  for (const id of seen) if (!active.has(id)) seen.delete(id);
  return trips.flatMap((t) => {
    if (seen.has(t.id)) return [];
    const route = deliveryRoute(actors, t);
    if (!route) return [];
    seen.add(t.id);
    return [route];
  });
}
