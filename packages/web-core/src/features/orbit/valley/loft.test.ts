import { describe, expect, it } from 'vitest';
import {
  canReview,
  planSteps,
  todoSummary,
  workspaceFiles,
  furniture,
} from './studio';
import type { Actor } from '../activity';
const actor: Actor = {
  id: 'a',
  name: 'Crew',
  state: 'waiting',
  roomId: 'design',
  signalsReady: true,
  workflow: {
    enabled: true,
    status: 'awaiting_approval',
    workspace: 'a',
    captain_note_kind: 'endorsed',
  },
};
describe('Foundry Loft HUD', () => {
  it('keeps review scoped to the current active workspace', () => {
    expect(canReview(actor)).toBe(true);
    for (const patch of [
      { id: 'b' },
      { state: 'closed' as const },
      { signalsReady: false },
      { workflow: undefined },
    ])
      expect(canReview({ ...actor, ...patch })).toBe(false);
  });
  it('does not treat Captain endorsement as owner approval', () =>
    expect(planSteps(actor.workflow)).toEqual([
      'Captain đã rà soát',
      'Chờ bạn duyệt',
    ]));
  it('reports only actual todo counts', () => {
    expect(todoSummary([])).toBeNull();
    expect(
      todoSummary([
        { status: 'completed' },
        { status: 'in_progress' },
        { status: 'unknown' },
      ])
    ).toBe('1 / 3');
  });
  it('isolates files even with overlapping workspace names', () =>
    expect(
      workspaceFiles([{ path: 'a/plan.md' }, { path: 'ab/plan.md' }], 'a')
    ).toEqual([{ path: 'a/plan.md' }]));
  it('routes interactive stations', () => {
    expect(furniture.core_cozy).toBe('core');
    expect(furniture.cozy_qa).toBe('test');
    expect(furniture.cozy_plant).toBeUndefined();
  });
});
