import { describe, expect, it } from 'vitest';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
import {
  computeWorkspacePlanExecutionSummary,
  resolvePlanLifecycleStage,
} from './planLifecycle';

function makeToolEntry(
  key: string,
  toolName: string,
  actionType: unknown,
  status: 'created' | 'success' | 'failed' | 'pending_approval' = 'success'
): PatchTypeWithKey {
  return {
    type: 'NORMALIZED_ENTRY',
    patchKey: key,
    executionProcessId: 'proc-1',
    content: {
      timestamp: null,
      content: toolName,
      entry_type: {
        type: 'tool_use',
        tool_name: toolName,
        action_type: actionType,
        status:
          status === 'pending_approval'
            ? { status: 'pending_approval', approval_id: 'appr-1' }
            : { status },
      },
    },
  } as unknown as PatchTypeWithKey;
}

describe('planLifecycle', () => {
  it('prioritizes Captain review and a running implementation over stale permission events', () => {
    const opts = {
      isAttemptRunning: true,
      isInternalHandoff: false,
      isPendingToolApproval: true,
      isPlanApproved: false,
      diffFilesChanged: 0,
      executionSummary: null,
    };
    expect(
      resolvePlanLifecycleStage({
        ...opts,
        planWorkflowStatus: 'captain_review',
      })
    ).toBe('captain_review');
    expect(
      resolvePlanLifecycleStage({
        ...opts,
        planWorkflowStatus: 'approved',
        isPlanApproved: true,
      })
    ).toBe('running');
    expect(resolvePlanLifecycleStage(opts)).toBe('awaiting_approval');
  });
  it('treats YTCL-82 internal handoff with 8/8 completed steps as completed even after a trailing killed run', () => {
    const todos = Array.from({ length: 8 }, (_, idx) => ({
      content: `Step ${idx + 1}`,
      status: 'completed',
      priority: null,
    }));
    const entries: PatchTypeWithKey[] = [
      makeToolEntry('exit-1', 'exit_plan_mode', {
        action: 'plan_presentation',
        plan: 'Initial plan',
      }),
      makeToolEntry('edit-1', 'Edit', {
        action: 'file_edit',
        path: 'desktop/ui/styles.css',
        changes: [],
      }),
      makeToolEntry('todo-8', 'update_steps', {
        action: 'todo_management',
        todos,
        operation: 'update',
      }),
      makeToolEntry('exit-2', 'exit_plan_mode', {
        action: 'plan_presentation',
        plan: 'Execution is on track!',
      }),
    ];

    const summary = computeWorkspacePlanExecutionSummary({
      entries,
      processes: [
        { run_reason: 'codingagent', status: 'completed' },
        { run_reason: 'codingagent', status: 'killed' },
      ],
      sessionId: 'sess-82',
    });

    expect(summary.totalSteps).toBe(8);
    expect(summary.completedSteps).toBe(8);
    expect(summary.hasExecutionWorkAfterPlan).toBe(false);

    expect(
      resolvePlanLifecycleStage({
        isAttemptRunning: false,
        isInternalHandoff: true,
        isPendingToolApproval: false,
        isPlanApproved: false,
        planWorkflowStatus: null,
        diffFilesChanged: 9,
        executionSummary: summary,
      })
    ).toBe('completed');
  });

  it('keeps fresh Plan-First cards in awaiting_approval before implementation starts', () => {
    const entries: PatchTypeWithKey[] = [
      makeToolEntry('edit-plan', 'write_to_file', {
        action: 'file_edit',
        path: 'plan.md',
        changes: [],
      }),
    ];
    const summary = computeWorkspacePlanExecutionSummary({
      entries,
      processes: [{ run_reason: 'codingagent', status: 'completed' }],
    });

    expect(summary.hasExecutionWorkAfterPlan).toBe(false);
    expect(
      resolvePlanLifecycleStage({
        isAttemptRunning: false,
        isInternalHandoff: false,
        isPendingToolApproval: false,
        isPlanApproved: false,
        planWorkflowStatus: 'captain_review',
        diffFilesChanged: 0,
        executionSummary: summary,
      })
    ).toBe('captain_review');

    expect(
      resolvePlanLifecycleStage({
        isAttemptRunning: false,
        isInternalHandoff: false,
        isPendingToolApproval: false,
        isPlanApproved: false,
        planWorkflowStatus: 'awaiting_approval',
        diffFilesChanged: 0,
        executionSummary: summary,
      })
    ).toBe('awaiting_approval');
  });

  it('returns awaiting_approval when an interactive tool approval is pending', () => {
    expect(
      resolvePlanLifecycleStage({
        isAttemptRunning: true,
        isInternalHandoff: false,
        isPendingToolApproval: true,
        isPlanApproved: false,
        planWorkflowStatus: null,
        diffFilesChanged: 0,
        executionSummary: null,
      })
    ).toBe('awaiting_approval');
  });

  it('returns running while agent execution is active after approval or work starts', () => {
    const summary = computeWorkspacePlanExecutionSummary({
      entries: [
        makeToolEntry('exit-1', 'ExitPlanMode', {
          action: 'plan_presentation',
          plan: 'Plan body',
        }),
        makeToolEntry('todo-1', 'TodoWrite', {
          action: 'todo_management',
          todos: [
            { content: 'Read files', status: 'completed', priority: null },
            { content: 'Update UI', status: 'in_progress', priority: null },
          ],
          operation: 'write',
        }),
      ],
      processes: [{ run_reason: 'codingagent', status: 'running' }],
    });

    expect(summary.activeStepTitle).toBe('Update UI');
    expect(
      resolvePlanLifecycleStage({
        isAttemptRunning: true,
        isInternalHandoff: false,
        isPendingToolApproval: false,
        isPlanApproved: true,
        planWorkflowStatus: 'approved',
        diffFilesChanged: 2,
        executionSummary: summary,
      })
    ).toBe('running');
  });

  it('returns completed for approved Plan-First cards once execution finishes', () => {
    const summary = computeWorkspacePlanExecutionSummary({
      entries: [
        makeToolEntry('plan-1', 'ExitPlanMode', {
          action: 'plan_presentation',
          plan: 'Approved plan',
        }),
        makeToolEntry('cmd-1', 'Bash', {
          action: 'command_run',
          command: 'pnpm test',
          result: null,
        }),
      ],
      processes: [{ run_reason: 'codingagent', status: 'completed' }],
    });

    expect(summary.hasExecutionWorkAfterPlan).toBe(true);
    expect(
      resolvePlanLifecycleStage({
        isAttemptRunning: false,
        isInternalHandoff: false,
        isPendingToolApproval: false,
        isPlanApproved: true,
        planWorkflowStatus: 'approved',
        diffFilesChanged: 4,
        executionSummary: summary,
      })
    ).toBe('completed');
  });

  it('returns stopped when execution was killed or failed with unfinished steps', () => {
    const summary = computeWorkspacePlanExecutionSummary({
      entries: [
        makeToolEntry('plan-1', 'ExitPlanMode', {
          action: 'plan_presentation',
          plan: 'Approved plan',
        }),
        makeToolEntry('todo-1', 'TodoWrite', {
          action: 'todo_management',
          todos: [
            { content: 'Step 1', status: 'completed', priority: null },
            { content: 'Step 2', status: 'completed', priority: null },
            { content: 'Step 3', status: 'completed', priority: null },
            { content: 'Step 4', status: 'in_progress', priority: null },
            { content: 'Step 5', status: 'pending', priority: null },
            { content: 'Step 6', status: 'pending', priority: null },
            { content: 'Step 7', status: 'pending', priority: null },
            { content: 'Step 8', status: 'pending', priority: null },
          ],
          operation: 'write',
        }),
      ],
      processes: [{ run_reason: 'codingagent', status: 'killed' }],
    });

    expect(
      resolvePlanLifecycleStage({
        isAttemptRunning: false,
        isInternalHandoff: false,
        isPendingToolApproval: false,
        isPlanApproved: true,
        planWorkflowStatus: 'approved',
        diffFilesChanged: 3,
        executionSummary: summary,
      })
    ).toBe('stopped');
  });

  it('BOTT-164 requires implementation evidence even after approval and five design todos', () => {
    const entries: PatchTypeWithKey[] = [
      makeToolEntry('edit-plan', 'write_to_file', {
        action: 'file_edit',
        path: '/Users/louis/.hivekanban/artifacts/p1/i1/plan.md',
        changes: [],
      }),
      makeToolEntry('edit-mockup', 'write_to_file', {
        action: 'file_edit',
        path: '/Users/louis/.hivekanban/artifacts/p1/i1/mockup.html',
        changes: [],
      }),
      makeToolEntry('cmd-shot', 'run_command', {
        action: 'command_run',
        command: 'node scripts/screenshot.mjs',
        result: null,
      }),
      makeToolEntry('todo-plan', 'update_steps', {
        action: 'todo_management',
        todos: Array.from({ length: 5 }, (_, idx) => ({
          content: `Plan step ${idx + 1}`,
          status: 'completed',
          priority: null,
        })),
        operation: 'update',
      }),
      makeToolEntry('exit-1', 'exit_plan_mode', {
        action: 'plan_presentation',
        plan: 'Ready for review',
      }),
    ];

    const summary = computeWorkspacePlanExecutionSummary({
      entries,
      processes: [{ run_reason: 'codingagent', status: 'completed' }],
    });

    expect(
      resolvePlanLifecycleStage({
        isAttemptRunning: false,
        isInternalHandoff: true,
        isPendingToolApproval: false,
        isPlanApproved: false,
        planWorkflowStatus: 'awaiting_approval',
        diffFilesChanged: 0,
        executionSummary: summary,
      })
    ).toBe('awaiting_approval');

    expect(
      resolvePlanLifecycleStage({
        isAttemptRunning: false,
        isInternalHandoff: true,
        isPendingToolApproval: false,
        isPlanApproved: true,
        planWorkflowStatus: 'approved',
        diffFilesChanged: 0,
        executionSummary: summary,
      })
    ).toBe('unverified');
  });

  it('keeps unapproved ExitPlanMode + Bash writing $HIVEKANBAN_ARTIFACTS_DIR/plan.md in awaiting_approval', () => {
    const entries: PatchTypeWithKey[] = [
      makeToolEntry(
        'exit-1',
        'ExitPlanMode',
        {
          action: 'plan_presentation',
          plan: '# FX5 plan',
        },
        'pending_approval'
      ),
      makeToolEntry('bash-write-plan', 'Bash', {
        action: 'command_run',
        command:
          'cat <<\'EOF\' > "$HIVEKANBAN_ARTIFACTS_DIR/plan.md"\n# FX5 plan\nEOF',
        result: null,
      }),
    ];

    const summary = computeWorkspacePlanExecutionSummary({
      entries,
      processes: [{ run_reason: 'codingagent', status: 'completed' }],
    });

    expect(summary.hasExecutionWorkAfterPlan).toBe(false);
    expect(summary.hasSourceFileEditAfterPlan).toBe(false);

    expect(
      resolvePlanLifecycleStage({
        isAttemptRunning: false,
        isInternalHandoff: false,
        isPendingToolApproval: false,
        isPlanApproved: false,
        planWorkflowStatus: null,
        isWorkspacePlanModeActive: true,
        tabPlanStatus: 'pending_approval',
        diffFilesChanged: 0,
        executionSummary: summary,
      })
    ).toBe('awaiting_approval');

    expect(
      resolvePlanLifecycleStage({
        isAttemptRunning: false,
        isInternalHandoff: false,
        isPendingToolApproval: false,
        isPlanApproved: false,
        planWorkflowStatus: null,
        isWorkspacePlanModeActive: false,
        tabPlanStatus: 'pending_approval',
        diffFilesChanged: 0,
        executionSummary: summary,
      })
    ).toBe('awaiting_approval');

    expect(
      resolvePlanLifecycleStage({
        isAttemptRunning: false,
        isInternalHandoff: false,
        isPendingToolApproval: false,
        isPlanApproved: false,
        planWorkflowStatus: null,
        isWorkspacePlanModeActive: false,
        tabPlanStatus: null,
        diffFilesChanged: 0,
        executionSummary: summary,
      })
    ).toBe('awaiting_approval');

    expect(
      resolvePlanLifecycleStage({
        isAttemptRunning: false,
        isInternalHandoff: false,
        isPendingToolApproval: false,
        isPlanApproved: true,
        planWorkflowStatus: 'approved',
        isWorkspacePlanModeActive: false,
        tabPlanStatus: 'approved',
        diffFilesChanged: 2,
        executionSummary: summary,
      })
    ).toBe('completed');
  });
});
