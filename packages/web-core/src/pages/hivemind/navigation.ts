import type { Snapshot, Proposal } from './model';

export const areas = {
  Overview: [],
  Inbox: [],
  Library: ['Skills', 'Memories', 'Prompts', 'Commands'],
  Tests: ['Compare A/B', 'Experiences', 'Quick Python test'],
  History: ['Changes', 'Agent Performance'],
  Automation: [],
} as const;
export type Area = keyof typeof areas;
export type Page = Area | (typeof areas)[Area][number];
export function areaFor(page: Page): Area {
  return (
    (Object.keys(areas) as Area[]).find(
      (a) => a === page || (areas[a] as readonly string[]).includes(page)
    ) ?? 'Overview'
  );
}
export function projectView(data: Snapshot, scope: string) {
  const match = (x: { project: string }) => !scope || x.project === scope;
  const changes = data.changes.filter(match);
  const byId = new Map(changes.map((c) => [c.id, c]));
  const evaluating = new Set(
    data.automation.results
      .filter((r) => !r.reason && r.last && byId.get(r.id)?.state === 'pending')
      .map((r) => r.id)
  );
  const activities = data.history.flatMap((h) => {
    const change = byId.get(h.id);
    return change ? [{ ...h, change }] : [];
  });
  return {
    changes,
    evaluating,
    activities,
    pending: changes.filter((c) => c.state === 'pending'),
    notes: data.notes.filter(match),
    runs: data.runs.filter(match),
    project: data.projects.find((p) => p.id === scope),
    auto: data.automation.settings.find((s) => s.project === scope),
    skills: data.skills.filter(
      (s) => !scope || !s.boards.length || s.boards.includes(scope)
    ),
  };
}
export function changesOn(page: Page, changes: Proposal[]) {
  return changes.filter((c) => {
    switch (page) {
      case 'Inbox':
        return c.state === 'pending';
      case 'Skills':
        return c.kind === 'overlay' || c.kind === 'skill';
      case 'Prompts':
        return c.kind === 'prompt';
      case 'Commands':
        return ['dev', 'cleanup', 'setup'].includes(c.kind);
      case 'Changes':
        return c.state !== 'pending';
      default:
        return false;
    }
  });
}
