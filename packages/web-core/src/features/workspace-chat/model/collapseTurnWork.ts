import type {
  AggregatedWorkGroup,
  DisplayEntry,
} from '@/shared/hooks/useConversationHistory/types';
import { isAgentErrorText } from './describeAgentError';
import {
  imageActivity,
  imageDelivery,
  unavailableImage,
} from '@/shared/lib/imageActivity';
import { isImageRead } from '@/shared/lib/imagePath';
import { parseBackgroundTaskToolUse } from '@/shared/lib/backgroundTasks';
import { isFocusDisplayEntry } from '@/shared/lib/focusStatus';

/**
 * Group the agent's tool work the way Claude Code does: every message the
 * agent writes stays visible, and each run of two or more steps between
 * those messages (reads, searches, commands, edits, thinking) becomes one
 * "worked · 5 steps · 2 files" row. While a turn is running, the run it is
 * still adding to stays expanded so you can follow it live.
 */

type Kind = 'user' | 'answer' | 'visible' | 'work';

const SCRIPT_TOOL_NAMES = new Set([
  'Setup Script',
  'Cleanup Script',
  'Archive Script',
  'Tool Install Script',
]);

type WorkItem = AggregatedWorkGroup['entries'][number];

function isTodoManagementEntry(entry: DisplayEntry): boolean {
  return (
    entry.type === 'NORMALIZED_ENTRY' &&
    entry.content.entry_type.type === 'tool_use' &&
    entry.content.entry_type.action_type.action === 'todo_management'
  );
}

function isNonEmptyTodoEntry(entry: DisplayEntry): boolean {
  return (
    entry.type === 'NORMALIZED_ENTRY' &&
    entry.content.entry_type.type === 'tool_use' &&
    entry.content.entry_type.action_type.action === 'todo_management' &&
    entry.content.entry_type.action_type.todos.length > 0
  );
}

function getBgTaskInfo(entry: DisplayEntry) {
  if (
    entry.type !== 'NORMALIZED_ENTRY' ||
    entry.content.entry_type.type !== 'tool_use'
  ) {
    return null;
  }
  return parseBackgroundTaskToolUse(
    entry.content.entry_type,
    entry.content.content
  );
}

function kindOf(entry: DisplayEntry): Kind {
  if (entry.type !== 'NORMALIZED_ENTRY') return 'work';
  const entryType = entry.content.entry_type;
  switch (entryType.type) {
    case 'user_message':
      return 'user';
    case 'assistant_message':
      return isAgentErrorText(entry.content.content) ? 'visible' : 'answer';
    case 'error_message':
    case 'user_feedback':
    case 'user_answered_questions':
    case 'loading':
      return 'visible';
    case 'system_message':
      return unavailableImage(entry.content) || imageDelivery(entry.content)
        ? 'visible'
        : 'work';
    case 'tool_use': {
      if (imageActivity(entryType)) return 'visible';
      const { action_type, status, tool_name } = entryType;
      if (status.status === 'pending_approval') return 'visible';
      if (action_type.action === 'plan_presentation') return 'visible';
      if (action_type.action === 'task_create') return 'visible';
      if (SCRIPT_TOOL_NAMES.has(tool_name)) return 'visible';
      if (
        action_type.action === 'file_read' &&
        isImageRead(tool_name, action_type.action, action_type.path)
      )
        return 'visible';
      return 'work';
    }
    default:
      return 'work';
  }
}

function countWork(entries: WorkItem[]): {
  toolCount: number;
  editedFiles: number;
} {
  let toolCount = 0;
  const files = new Set<string>();
  for (const entry of entries) {
    if (isFocusDisplayEntry(entry)) continue;
    if (entry.type === 'AGGREGATED_GROUP') {
      toolCount += entry.entries.length;
    } else if (entry.type === 'AGGREGATED_DIFF_GROUP') {
      toolCount += entry.entries.length;
      files.add(entry.filePath);
    } else if (
      entry.type === 'NORMALIZED_ENTRY' &&
      entry.content.entry_type.type === 'tool_use'
    ) {
      toolCount += 1;
      const action = entry.content.entry_type.action_type;
      if (action.action === 'file_edit') files.add(action.path);
    }
  }
  return { toolCount, editedFiles: files.size };
}

export function collapseTurnWork(
  entries: DisplayEntry[],
  options: {
    /** Collapse the last turn too (nothing is running). */
    collapseLastTurn: boolean;
    /** Previous output, to reuse unchanged groups (stable references). */
    previous?: DisplayEntry[];
  }
): DisplayEntry[] {
  const previousGroups = new Map<string, AggregatedWorkGroup>();
  for (const entry of options.previous ?? []) {
    if (entry.type === 'AGGREGATED_WORK_GROUP') {
      previousGroups.set(entry.patchKey, entry);
    }
  }

  const makeGroup = (items: WorkItem[]): AggregatedWorkGroup => {
    const patchKey = `agg-work:${items[0]!.patchKey}`;
    const prev = previousGroups.get(patchKey);
    if (
      prev &&
      prev.entries.length === items.length &&
      prev.entries.every((item, index) => item === items[index])
    ) {
      return prev;
    }
    return {
      type: 'AGGREGATED_WORK_GROUP',
      entries: items,
      ...countWork(items),
      patchKey,
      executionProcessId: items[0]!.executionProcessId,
    };
  };

  // Split into turns: each starts at a user message (the first may not).
  const turns: DisplayEntry[][] = [];
  for (const entry of entries) {
    if (kindOf(entry) === 'user' || turns.length === 0) turns.push([]);
    turns[turns.length - 1]!.push(entry);
  }

  const result: DisplayEntry[] = [];
  turns.forEach((turn, turnIndex) => {
    const settled = turnIndex < turns.length - 1 || options.collapseLastTurn;

    const hasNonFocusWork = (items: WorkItem[]) =>
      items.some((item) => !isFocusDisplayEntry(item));

    let run: WorkItem[] = [];
    const flushBoundary = () => {
      if (hasNonFocusWork(run)) {
        if (run.length >= 2) result.push(makeGroup(run));
        else result.push(...run);
      }
      run = [];
    };
    const flushForIntermediateCard = () => {
      if (!hasNonFocusWork(run)) return;
      if (run.length >= 2) result.push(makeGroup(run));
      else result.push(...run);
      run = [];
    };
    let lastNonEmptyTodoIndex = -1;
    const lastBgPollIndexByTaskKey = new Map<string, number>();
    for (let i = turn.length - 1; i >= 0; i--) {
      if (lastNonEmptyTodoIndex < 0 && isNonEmptyTodoEntry(turn[i]!)) {
        lastNonEmptyTodoIndex = i;
      }
      const bg = getBgTaskInfo(turn[i]!);
      if (
        bg &&
        (bg.operation === 'status' || bg.operation === 'list') &&
        !lastBgPollIndexByTaskKey.has(bg.taskKey)
      ) {
        lastBgPollIndexByTaskKey.set(bg.taskKey, i);
      }
    }
    turn.forEach((entry, idx) => {
      if (lastNonEmptyTodoIndex >= 0 && isTodoManagementEntry(entry)) {
        if (idx === lastNonEmptyTodoIndex) {
          flushForIntermediateCard();
          result.push(entry);
        }
        return;
      }
      const bg = getBgTaskInfo(entry);
      if (bg) {
        if (bg.operation === 'status' || bg.operation === 'list') {
          if (lastBgPollIndexByTaskKey.get(bg.taskKey) === idx) {
            flushForIntermediateCard();
            result.push(entry);
          }
          return;
        }
        flushBoundary();
        result.push(entry);
        return;
      }
      if (kindOf(entry) === 'work') {
        if (isFocusDisplayEntry(entry)) {
          if (hasNonFocusWork(run)) {
            flushBoundary();
          } else {
            run = [];
          }
          run.push(entry as WorkItem);
        } else {
          run.push(entry as WorkItem);
        }
      } else {
        flushBoundary();
        result.push(entry);
      }
    });
    // The run a live turn is still adding to stays open.
    if (settled) flushBoundary();
    else result.push(...run);
  });
  return result;
}
