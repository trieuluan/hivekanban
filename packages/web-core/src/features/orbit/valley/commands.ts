export type Mission = {
  id: string;
  ref: string;
  title: string;
  status: string;
  ready: boolean;
  members: { id: string; name: string; busy: boolean }[];
};
export type Order = {
  mission: string;
  target: string;
  source: string;
  note: string;
};
export function defaultTarget(m: Mission) {
  return m.members.find((w) => !w.busy)?.id ?? m.members[0]?.id ?? 'new';
}
export function canRoute(
  m: Mission | undefined,
  target: string,
  source: string,
  captain: boolean
) {
  if (!m?.ready || target === source) return false;
  if (source && !m.members.some((w) => w.id === source)) return false;
  if (target === 'captain') return captain && !source;
  if (target === 'new') return !source;
  return m.members.some((w) => w.id === target && !w.busy);
}
export function parseOrder(input: string, cards: Mission[]) {
  const [, ref, dest, ...words] = input.trim().split(/\s+/);
  const m = cards.find((c) => c.ref.toLowerCase() === ref?.toLowerCase());
  const target = dest?.toLowerCase();
  if (!m || !target) return;
  const id =
    target === 'new' || target === 'captain'
      ? target
      : /^\d+$/.test(target)
        ? m.members[Number(target) - 1]?.id
        : undefined;
  if (id)
    return { mission: m.id, target: id, note: words.join(' '), source: '' };
}

// An order can outlive the tool that opened it. Never insert it into another thread.
export function orderForSession(
  order: Order | undefined,
  session: string | undefined,
  captainId: string | undefined,
  missionId: string | undefined
) {
  if (
    !order ||
    !session ||
    order.target === 'new' ||
    order.mission !== missionId
  )
    return;
  return (order.target === 'captain' ? captainId : order.target) === session
    ? order
    : undefined;
}
