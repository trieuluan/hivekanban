import { describe, expect, it } from 'vitest';
import { BaseCodingAgent, type ExecutionProcess } from 'shared/types';
import { processTurn, turnLabel, withTelemetry } from './liveTurn';

const turn = {
  executor: BaseCodingAgent.CLAUDE_CODE,
  process_id: 'one',
  started_at: '2026-01-01T01:00:00Z',
};

describe('live turn identity', () => {
  it('uses review intent even on a review request with another configured phase', () => {
    const process = {
      id: turn.process_id,
      started_at: turn.started_at,
      executor_action: {
        typ: {
          type: 'ReviewRequest',
          executor_config: {
            executor: turn.executor,
            variant: 'FAST',
            crew_phase: 'design',
          },
        },
      },
    } as ExecutionProcess;
    expect(processTurn(process)).toEqual({
      ...turn,
      profile: 'FAST',
      phase: 'review',
    });
  });
  it('keeps Captain role separate from review and profile names', () => {
    expect(turnLabel({ ...turn, profile: 'FAST' }).phase).toBeNull();
    expect(turnLabel(turn, true).label).toBe('Claude Code · Planner');
    expect(turnLabel({ ...turn, phase: 'review' }, true).label).toBe(
      'Claude Code · Review'
    );
    expect(turnLabel({ ...turn, phase: 'unknown' }).phase).toBeNull();
    expect(processTurn(undefined)).toBeUndefined();
  });
  it.each([
    ['design', 'Design'],
    ['implementation', 'Implementation'],
    ['qa', 'QA'],
  ])('labels %s consistently', (phase, label) => {
    expect(turnLabel({ ...turn, phase }).label).toBe('Claude Code · ' + label);
  });
});

it('merges telemetry only for the same process', () => {
  const turn = { process_id: 'a', executor: null, started_at: 's' };
  const activity = { kind: 'check' as const, tool: 'JS', since: 's' };
  const inference = { since: 's', receiving: true };
  expect(withTelemetry(turn, { ...turn, activity })).toMatchObject({
    activity,
  });
  expect(withTelemetry(turn, { ...turn, inference })).toMatchObject({
    inference,
  });
  expect(withTelemetry(turn, { ...turn, process_id: 'b', activity })).toBe(
    turn
  );
  expect(withTelemetry(turn, undefined)).toBe(turn);
});
