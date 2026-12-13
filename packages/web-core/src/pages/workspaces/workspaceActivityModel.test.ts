import { describe, expect, it } from 'vitest';
import type { ExecutionProcess } from 'shared/types';
import type { QaLive } from '@vibe/ui/lib/platform';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
import {
  previewActivity,
  processActivities,
  qaActivity,
  reconcileActivity,
} from './workspaceActivityModel';
import {
  collapsedActivitySummary,
  remediationWaitingKey,
  shouldAutoExpandActivity,
} from './WorkspaceActivity';
import type { RemediationStatus } from '@/features/workspace-chat/ui/contextActions';

const qa = {
  id: 'a',
  workspaceId: 'w',
  name: 'Checkout',
  phase: 'running',
  step: 2,
  plan: ['click', 'wait_for'],
  timeline: [{ ok: true, elapsed_ms: 20 }],
  started: 100,
} as QaLive;
const running = qaActivity(qa);
const proc = {
  id: 'p',
  session_id: 's',
  run_reason: 'codingagent',
  status: 'running',
  started_at: '2026-01-01T00:00:00Z',
} as ExecutionProcess;
function tool(action_type: object): PatchTypeWithKey {
  return {
    type: 'NORMALIZED_ENTRY',
    patchKey: 'k',
    executionProcessId: 'p',
    content: {
      entry_type: {
        type: 'tool_use',
        status: { status: 'created' },
        action_type,
      },
    },
  } as PatchTypeWithKey;
}
describe('workspace activity', () => {
  it('routes login attention back to the same tab without showing URL secrets', () => {
    const row = previewActivity({
      id: 'tab',
      url: 'https://app.test/path?secret=sensitive',
      awaitingSignIn: true,
    } as Parameters<typeof previewActivity>[0]);
    expect(row).toMatchObject({
      detail: 'Cần đăng nhập · app.test',
      state: 'attention',
      target: { type: 'preview', id: 'tab' },
    });
    expect(reconcileActivity([row], [], 0)).toEqual([]);
  });
  it('counts finished QA steps and preserves the exact session', () => {
    expect(running.progress).toEqual({ done: 1, total: 2 });
    expect(running.target).toEqual({ type: 'qa', id: 'a' });
    expect(qaActivity({ ...qa, phase: 'owner' }).state).toBe('attention');
    expect(qaActivity({ ...qa, plan: [] }).progress).toBeUndefined();
  });
  it('never replays history or extends expiry during polling', () => {
    const done = qaActivity({ ...qa, result: 'PASS' });
    expect(reconcileActivity([], [done], 100)).toEqual([]);
    const rows = reconcileActivity([running], [done], 100);
    expect(reconcileActivity(rows, [done], 4000)[0].expires).toBe(4100);
    expect(reconcileActivity(rows, [done], 4100)).toEqual([]);
  });
  it('keeps failures until dismissed and discards missing QA targets', () => {
    const fail = qaActivity({ ...qa, result: 'FAIL' });
    expect(reconcileActivity([running], [fail], 0)).toEqual([fail]);
    expect(reconcileActivity([fail], [fail], 6000)).toEqual([fail]);
    expect(reconcileActivity([], [fail], 6000)).toEqual([]);
    expect(reconcileActivity([fail], [], 6000)).toEqual([]);
  });
  it('links only visible dev servers in the active session', () => {
    const server = { ...proc, run_reason: 'devserver' as const };
    const rows = processActivities(
      [
        server,
        { ...server, dropped: true },
        { ...server, session_id: 'other' },
      ],
      [],
      's'
    );
    expect(rows.map((r) => r.target)).toEqual([{ type: 'server', id: 'p' }]);
  });
  it('routes test commands to process logs without exposing arguments', () => {
    const entry = tool({
      action: 'command_run',
      command: 'pnpm test --token=secret',
    });
    const rows = processActivities([proc], [entry], 's');
    expect(rows[0]).toMatchObject({
      title: 'Test',
      target: { type: 'logs', id: 'p' },
    });
    expect(rows[0].detail).not.toContain('secret');
    expect(
      processActivities([{ ...proc, status: 'completed' }], [entry], 's')
    ).toEqual([]);
  });
  it('routes a running subagent to the matching inspector', () => {
    const entry = tool({
      action: 'task_create',
      description: 'Audit',
      subagent_type: 'Explore',
      steps: [],
    });
    expect(processActivities([proc], [entry], 's')[0].target).toMatchObject({
      type: 'subagent',
      payload: { sessionId: 's', expansionKey: 'k' },
    });
  });

  it('auto-expands Activity only for new waiting decisions and keeps collapsed state otherwise', () => {
    const baseFinding = {
      code: 'exness-trailing-late-patch',
      kind: 'DESIGN_DECISION',
      baseline: '',
      evidence: 'missing contract',
      decision: '',
      version: 1,
      attempts: 1,
      limit: 0,
      waiting: true,
      grant_once: false,
      paused: false,
    };
    const waitingState: RemediationStatus = {
      items: [baseFinding],
      runs: 1,
      input: null,
      output: null,
      cost: null,
      measured: 0,
      history: [],
    };
    const key1 = remediationWaitingKey(waitingState);
    expect(key1).toBe('exness-trailing-late-patch:1');
    const first = shouldAutoExpandActivity('', key1);
    expect(first).toEqual({ expand: true, nextSeen: key1 });

    // Polling with the same waiting key after manual collapse must NOT re-expand
    expect(shouldAutoExpandActivity(first.nextSeen, key1)).toEqual({
      expand: false,
      nextSeen: key1,
    });

    // Granting a turn clears waiting -> must NOT force-expand
    const grantedState: RemediationStatus = {
      ...waitingState,
      items: [
        {
          ...baseFinding,
          waiting: false,
          grant_once: true,
          version: 2,
          decision: 'resume: Fix path',
        },
      ],
    };
    const keyGranted = remediationWaitingKey(grantedState);
    expect(keyGranted).toBe('');
    expect(shouldAutoExpandActivity(first.nextSeen, keyGranted)).toEqual({
      expand: false,
      nextSeen: '',
    });

    // A new waiting version later triggers auto-expand once
    const nextWaitingKey = remediationWaitingKey({
      ...waitingState,
      items: [{ ...baseFinding, version: 3 }],
    });
    expect(shouldAutoExpandActivity('', nextWaitingKey)).toEqual({
      expand: true,
      nextSeen: 'exness-trailing-late-patch:3',
    });
  });

  it('summarizes collapsed Activity status cleanly', () => {
    const item = {
      code: 'c1',
      kind: 'DESIGN_DECISION',
      baseline: '',
      evidence: 'e',
      decision: '',
      version: 1,
      attempts: 1,
      limit: 0,
      waiting: false,
      grant_once: false,
      paused: false,
    };
    const wrap = (items: RemediationStatus['items']): RemediationStatus => ({
      items,
      runs: 1,
      input: null,
      output: null,
      cost: null,
      measured: 0,
      history: [],
    });

    expect(
      collapsedActivitySummary(wrap([{ ...item, waiting: true }]), [])?.label
    ).toBe('Chờ duyệt');
    expect(
      collapsedActivitySummary(wrap([{ ...item, grant_once: true }]), [])?.label
    ).toBe('Đang xử lý');
    expect(
      collapsedActivitySummary(
        wrap([{ ...item, paused: true, decision: 'pause: Wait' }]),
        []
      )?.label
    ).toBe('Tạm dừng');
    const captain = wrap([{ ...item, captain_pending: true, tier: 'captain' }]);
    expect(remediationWaitingKey(captain)).toBe('');
    expect(collapsedActivitySummary(captain, [])?.label).toBe('Đang xử lý');
    expect(collapsedActivitySummary(wrap([]), [])).toBeNull();
  });
});
