import { describe, it, expect } from 'vitest';
import { summarize, fleetFor, matchesProject } from './projects';
import type { Board } from '@/shared/hooks/useOperations';
function board(): Board {
  const projects = ['bot-trading', 'empty'].map((id) => ({
    id,
    name: id,
    total: 171,
  }));
  const cards = ['BOTT-26', 'BOTT-27', 'BOTT-67'].map((id) => ({
    id,
    title: id,
    simple_id: id,
    project: projects[0].id,
    status: 'In Progress',
  }));
  return {
    projects,
    cards,
    reviews: Object.fromEntries(
      cards.map((c) => [
        c.id,
        { attention: { ...c, workspaces: [c.id], group: null } },
      ])
    ),
  };
}
describe('Galaxy project telemetry', () => {
  it('counts open cards, ignores stale workspace links and preserves empty projects', () => {
    expect(summarize(board(), [{ id: 'old', isRunning: true }])).toMatchObject([
      { openCount: 3, running: 0, status: 'idle' },
      { openCount: 0, status: 'idle' },
    ]);
    expect(summarize(undefined, [])).toEqual([]);
  });
  it('prioritizes decisions over activity and counts each card once', () => {
    const data = board();
    data.reviews['BOTT-67'].attention!.workspaces.push('extra');
    expect(
      summarize(data, [
        { id: 'BOTT-27', isRunning: true },
        { id: 'BOTT-67', hasPendingApproval: true },
        { id: 'extra', hasPendingApproval: true },
      ])[0]
    ).toMatchObject({
      running: 1,
      status: 'waiting',
      waitingCount: 1,
      activeTask: 'BOTT-67',
    });
    expect(
      summarize(data, [{ id: 'BOTT-27', isRunning: true }])[0]
    ).toMatchObject({ status: 'running', activeTask: 'BOTT-27' });
    data.reviews['BOTT-26'].attention!.group = 'decision';
    expect(summarize(data, [])[0].waitingCount).toBe(1);
  });
});
it('tracks distinct running workspaces before waiting ships, scoped to the current page', () => {
  const data = board();
  data.reviews['BOTT-26'].attention!.workspaces.push(
    'other',
    'unlinked',
    'BOTT-27'
  );
  const live = [
    { id: 'BOTT-26', hasPendingApproval: true },
    { id: 'other', isRunning: true },
    { id: 'BOTT-27', isRunning: true },
    { id: 'BOTT-67' },
  ];
  expect(fleetFor(data, live, ['bot-trading']).map((s) => s.id)).toEqual([
    'other',
    'BOTT-27',
    'BOTT-26',
    'BOTT-67',
  ]);
  expect(fleetFor(data, live, ['empty'])).toEqual([]);
  expect(fleetFor(undefined, live, ['bot-trading'])).toEqual([]);
});
it('does not treat blocked processes as active flights, and matches both filters for a mixed project', () => {
  const b = board();
  const live = [
    { id: 'BOTT-26', isRunning: true, hasPendingApproval: true },
    { id: 'BOTT-27', isRunning: true },
  ];
  const [project] = summarize(b, live);
  expect(project.running).toBe(1);
  expect(matchesProject(project, 'waiting')).toBe(true);
  expect(matchesProject(project, 'running')).toBe(true);
  expect(fleetFor(b, live, ['bot-trading']).map((w) => w.running)).toEqual([
    true,
    false,
  ]);
});
it('assigns review to its owner, preserves active siblings and distinguishes failures from parking', () => {
  const b = board();
  const run = b.reviews['BOTT-26'];
  run.continuation = 'captain_review';
  run.attention!.workspaces.push('peer', 'pilot');
  const ships = fleetFor(
    b,
    [
      { id: 'BOTT-26', hasPendingApproval: true },
      { id: 'peer', isRunning: true },
      { id: 'pilot', kind: 'orchestrator' },
      { id: 'BOTT-27', latestProcessStatus: 'failed' },
      { id: 'BOTT-67', latestProcessStatus: 'completed' },
    ],
    ['bot-trading']
  );
  expect(ships.map((s) => s.mode)).toEqual([
    'running',
    'review',
    'failed',
    'completed',
  ]);
});
