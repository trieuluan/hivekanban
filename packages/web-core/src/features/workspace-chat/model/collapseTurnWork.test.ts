import { describe, expect, it } from 'vitest';
import type {
  AggregatedWorkGroup,
  DisplayEntry,
} from '@/shared/hooks/useConversationHistory/types';
import { collapseTurnWork } from './collapseTurnWork';

let n = 0;
function entry(entry_type: unknown, content = ''): DisplayEntry {
  n += 1;
  return {
    type: 'NORMALIZED_ENTRY',
    content: { timestamp: null, entry_type, content },
    patchKey: `k${n}`,
    executionProcessId: 'p1',
  } as unknown as DisplayEntry;
}
const user = (text = 'do it') => entry({ type: 'user_message' }, text);
const answer = (text = 'done') => entry({ type: 'assistant_message' }, text);
const thinking = () => entry({ type: 'thinking' }, 'hmm');
const tool = (status: unknown = { status: 'success' }) =>
  entry({
    type: 'tool_use',
    tool_name: 'Bash',
    action_type: { action: 'command_run', command: 'ls' },
    status,
  });
const edit = (path: string) =>
  entry({
    type: 'tool_use',
    tool_name: 'Edit',
    action_type: { action: 'file_edit', path, changes: [] },
    status: { status: 'success' },
  });
const types = (entries: DisplayEntry[]) =>
  entries.map((e) =>
    e.type === 'NORMALIZED_ENTRY' ? e.content.entry_type.type : e.type
  );

describe('collapseTurnWork', () => {
  it.each(['view_image', 'Read'])(
    'keeps %s images outside folded work',
    (toolName) => {
      const image = entry({
        type: 'tool_use',
        tool_name: toolName,
        action_type: { action: 'file_read', path: '/tmp/screenshot.png' },
        status: { status: 'success' },
      });
      const result = collapseTurnWork(
        [user(), tool(), thinking(), image, tool(), thinking(), answer()],
        {
          collapseLastTurn: true,
        }
      );
      expect(result).toContain(image);
      expect(types(result)).toEqual([
        'user_message',
        'AGGREGATED_WORK_GROUP',
        'tool_use',
        'AGGREGATED_WORK_GROUP',
        'assistant_message',
      ]);
    }
  );
  it('collapses a finished turn to message, work, answer', () => {
    const turn = [user(), thinking(), tool(), edit('a.ts'), edit('b.ts')];
    const out = collapseTurnWork([...turn, answer()], {
      collapseLastTurn: true,
    });
    expect(types(out)).toEqual([
      'user_message',
      'AGGREGATED_WORK_GROUP',
      'assistant_message',
    ]);
    const group = out[1] as AggregatedWorkGroup;
    expect(group.toolCount).toBe(3);
    expect(group.editedFiles).toBe(2);
  });

  it('groups closed runs in a live turn, keeps the open run expanded', () => {
    const entries = [user(), tool(), tool(), answer('first'), tool(), tool()];
    const out = collapseTurnWork(entries, { collapseLastTurn: false });
    expect(types(out)).toEqual([
      'user_message',
      'AGGREGATED_WORK_GROUP',
      'assistant_message',
      'tool_use',
      'tool_use',
    ]);
  });

  it('keeps every agent message visible between groups of steps', () => {
    const out = collapseTurnWork(
      [
        user(),
        answer('looking'),
        tool(),
        tool(),
        answer('found it'),
        edit('a.ts'),
        edit('b.ts'),
        answer('final'),
      ],
      { collapseLastTurn: true }
    );
    expect(types(out)).toEqual([
      'user_message',
      'assistant_message',
      'AGGREGATED_WORK_GROUP',
      'assistant_message',
      'AGGREGATED_WORK_GROUP',
      'assistant_message',
    ]);
  });

  it('leaves approvals, errors and provider errors visible', () => {
    const out = collapseTurnWork(
      [
        user(),
        tool(),
        tool({ status: 'pending_approval', approval_id: 'x' }),
        tool(),
        answer('API Error: 503 usage limit'),
      ],
      { collapseLastTurn: true }
    );
    expect(types(out)).toEqual([
      'user_message',
      'tool_use',
      'tool_use',
      'tool_use',
      'assistant_message',
    ]);
  });

  it('does not wrap a single step', () => {
    const out = collapseTurnWork([user(), tool(), answer()], {
      collapseLastTurn: true,
    });
    expect(types(out)).toEqual([
      'user_message',
      'tool_use',
      'assistant_message',
    ]);
  });

  it('reuses an unchanged group object', () => {
    const entries = [user(), tool(), tool(), answer()];
    const first = collapseTurnWork(entries, { collapseLastTurn: true });
    const second = collapseTurnWork(entries, {
      collapseLastTurn: true,
      previous: first,
    });
    expect(second[1]).toBe(first[1]);
  });

  it('keeps every captain report visible, older ticks included', () => {
    const tick = () =>
      entry(
        { type: 'user_message' },
        '<!-- hivekanban:auto-tick -->\nRun one tick.'
      );
    const out = collapseTurnWork(
      [
        tick(),
        tool(),
        answer('old report'),
        tick(),
        tool(),
        tool(),
        answer('new report'),
      ],
      { collapseLastTurn: true }
    );
    expect(types(out)).toEqual([
      'user_message',
      'tool_use',
      'assistant_message',
      'user_message',
      'AGGREGATED_WORK_GROUP',
      'assistant_message',
    ]);
  });

  it('keeps task_create subagent cards outside aggregated work groups', () => {
    const entries: DisplayEntry[] = [
      user('Implement backup'),
      tool(),
      edit('src/mod.rs'),
      entry(
        {
          type: 'tool_use',
          tool_name: 'Task',
          action_type: {
            action: 'task_create',
            description: 'Implement backup backend',
            subagent_type: 'general-purpose',
            result: null,
            steps: null,
          },
          status: { status: 'success' },
        },
        'Implement backup backend'
      ),
      answer('Working on it'),
    ];
    const out = collapseTurnWork(entries, { collapseLastTurn: true });
    expect(types(out)).toEqual([
      'user_message',
      'AGGREGATED_WORK_GROUP',
      'tool_use',
      'assistant_message',
    ]);
  });

  it('coalesces multiple todo_management updates per turn into the latest visible checklist', () => {
    const todoUpdate = (status1: string, status2: string) =>
      entry({
        type: 'tool_use',
        tool_name: 'update_steps',
        action_type: {
          action: 'todo_management',
          todos: [
            { content: 'Step 1', status: status1 },
            { content: 'Step 2', status: status2 },
          ],
          operation: 'update',
        },
        status: { status: 'success' },
      });

    const first = todoUpdate('in_progress', 'pending');
    const second = todoUpdate('completed', 'in_progress');
    const latest = todoUpdate('completed', 'completed');

    const out = collapseTurnWork(
      [
        user('Implement steps'),
        tool(),
        first,
        edit('src/a.ts'),
        second,
        tool(),
        latest,
        answer('All done'),
      ],
      { collapseLastTurn: true }
    );

    expect(out).toContain(latest);
    expect(out).not.toContain(first);
    expect(out).not.toContain(second);
    expect(types(out)).toEqual([
      'user_message',
      'AGGREGATED_WORK_GROUP',
      'tool_use',
      'assistant_message',
    ]);
    const workGroup = out[1] as AggregatedWorkGroup;
    expect(workGroup.toolCount).toBe(3);
  });

  it('coalesces repeated background task polls per turn and keeps kill visible', () => {
    const bgPoll = (state: string) =>
      entry({
        type: 'tool_use',
        tool_name: 'manage_task',
        action_type: {
          action: 'tool',
          tool_name: 'manage_task',
          arguments: { Action: 'status', TaskId: 'conv/task-714' },
          result: { type: 'markdown', value: `Status: ${state}` },
        },
        status: { status: 'success' },
      });
    const bgKill = entry({
      type: 'tool_use',
      tool_name: 'manage_task',
      action_type: {
        action: 'tool',
        tool_name: 'manage_task',
        arguments: { Action: 'kill', TaskId: 'conv/task-714' },
        result: null,
      },
      status: { status: 'success' },
    });

    const p1 = bgPoll('RUNNING');
    const p2 = bgPoll('RUNNING');
    const p3 = bgPoll('DONE');

    const out = collapseTurnWork(
      [
        user('Check bg'),
        p1,
        tool(),
        p2,
        edit('a.ts'),
        p3,
        bgKill,
        answer('Done'),
      ],
      { collapseLastTurn: true }
    );

    expect(out).not.toContain(p1);
    expect(out).not.toContain(p2);
    expect(out).toContain(p3);
    expect(out).toContain(bgKill);
    expect(types(out)).toEqual([
      'user_message',
      'AGGREGATED_WORK_GROUP',
      'tool_use',
      'tool_use',
      'assistant_message',
    ]);
    const workGroup = out[1] as AggregatedWorkGroup;
    expect(workGroup.toolCount).toBe(2);
  });

  it('splits multi-phase turns by focus updates without inflating toolCount and drops orphan focus', () => {
    const focus = (text: string) =>
      entry({
        type: 'tool_use',
        tool_name: 'update_focus',
        action_type: { action: 'other', description: `Focus: ${text}` },
        status: { status: 'success' },
      });

    const out = collapseTurnWork(
      [
        user('Fix refresh token'),
        focus('Inspecting auth flow'),
        tool(),
        focus('Patching retry handler'),
        edit('src/auth.ts'),
        focus('Wrapping up response'),
        answer('Fixed!'),
      ],
      { collapseLastTurn: true }
    );

    expect(types(out)).toEqual([
      'user_message',
      'AGGREGATED_WORK_GROUP',
      'AGGREGATED_WORK_GROUP',
      'assistant_message',
    ]);
    const g1 = out[1] as AggregatedWorkGroup;
    const g2 = out[2] as AggregatedWorkGroup;
    expect(g1.toolCount).toBe(1);
    expect(g2.toolCount).toBe(1);
    expect(g2.editedFiles).toBe(1);
  });
});

it('keeps delivery receipts and successful screenshots visible in folded turns', () => {
  const receipt = entry({ type: 'system_message' });
  if (receipt.type !== 'NORMALIZED_ENTRY') throw new Error();
  Object.assign(receipt.content, {
    metadata: {
      ok: true,
      image_delivery: { transport: 'claude_stdin', native: 1, links: 0 },
    },
  });
  const shot = entry({
    type: 'tool_use',
    tool_name: 'preview_screenshot',
    status: { status: 'success' },
    action_type: {
      action: 'tool',
      tool_name: 'preview_screenshot',
      result: { value: { path: '/test.png' } },
    },
  });
  const result = collapseTurnWork(
    [user(), receipt, tool(), tool(), shot, tool(), tool(), answer()],
    { collapseLastTurn: true }
  );
  expect(result).toContain(receipt);
  expect(result).toContain(shot);
});
