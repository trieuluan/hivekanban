import type { Actor } from '../activity';

export function building(actor?: Actor) {
  if (actor?.captain) return 0;
  const room = actor?.roomId.replace(/^wing-/, '');
  if (room === 'design' || room === 'planning' || room === 'research') return 1;
  if (room === 'qa' || room === 'review' || room === 'incident') return 3;
  return 2;
}

export const facilities = [
  { key: 'library', title: 'Thư viện', color: '#89d7ff' },
  { key: 'archive', title: 'Kho Artifact', color: '#ffb251' },
  { key: 'qa', title: 'Trung tâm QA', color: '#53e6bb' },
] as const;
export type CityJob = {
  from: number;
  to: number;
  name: string;
  color?: string;
  facility?: string;
  direct?: boolean;
};

export function visits(
  next: Actor[],
  offset: number,
  seen: Set<string>
): CityJob[] {
  const jobs: CityJob[] = [];
  next.forEach((actor, index) => {
    if (actor.signalsReady === false) return;
    for (const event of actor.visits ?? []) {
      const k = facilities.findIndex((f) => f.key === event.facility);
      if (k < 0 || event.workspace !== actor.id || seen.has(event.id)) continue;
      if (seen.size >= 192) seen.delete(seen.values().next().value!);
      seen.add(event.id);
      const f = facilities[k];
      jobs.push({
        from: index,
        to: offset + k,
        name: actor.name + ' · ' + f.title,
        color: f.color,
        facility: f.key,
      });
    }
  });
  return jobs;
}

export function transfers(
  previous: Actor[],
  next: Actor[],
  offset = next.length
): CityJob[] {
  const before = new Map(previous.map((actor) => [actor.id, actor]));
  const jobs: CityJob[] = [];
  next.forEach(({ id, state, name, captain, completedAt }, i) => {
    const last = before.get(id);
    if (next[i].signalsReady === false || last?.signalsReady === false) return;
    if (
      (state === 'waiting' || state === 'review') &&
      next[i].decisionTarget === false
    )
      return;
    if (captain || state === 'unknown' || last?.state === 'unknown') return;
    if (
      state === 'idle' &&
      last &&
      (last.state === 'running' ||
        last.state === 'planning' ||
        !!last.completedAt) &&
      completedAt &&
      last.completedAt !== completedAt
    ) {
      jobs.push({
        from: i,
        to: 0,
        name: name + ' · Báo cáo',
        color: '#5adabe',
      });
      return;
    }
    if (last?.state === state) return;
    if (state === 'running' || state === 'planning') {
      if (!last || !['planning', 'running', 'waiting'].includes(last.state))
        jobs.push({ from: 0, to: i, name });
    } else if (last && state === 'waiting') {
      jobs.push({
        from: i,
        to: offset + 3,
        name: name + ' · Chờ duyệt',
        color: '#ffba54',
        facility: 'approval',
      });
    } else if (last && state === 'failed') {
      jobs.push({
        from: i,
        to: 0,
        name: name + ' · Trở ngại',
        color: '#ff7562',
      });
    } else if (last && state === 'review') jobs.push({ from: i, to: 0, name });
  });
  return jobs;
}

export function tripLabel(card: string, from: string, to: string) {
  const prefix = card + ' · ';
  const label = (name: string) =>
    name.startsWith(prefix) ? name.slice(prefix.length) : name;
  return prefix + label(from) + ' → ' + label(to);
}
