import type { NormalizedEntry } from 'shared/types';
import type { DisplayEntry } from '@/shared/hooks/useConversationHistory/types';
import { parseFocusToolUse } from '@/shared/lib/focusStatus';

type Item = { type: string; content?: unknown; entries?: unknown[] };

type EntryTypeShape = {
  type?: string;
  tool_name?: string;
  status?: { status?: string };
  action_type?: {
    action?: string;
    command?: string;
    description?: string;
    subagent_type?: string | null;
  };
};

function unwrapNewestEntry(entries: DisplayEntry[]): Item | undefined {
  let last = entries[entries.length - 1] as Item | undefined;
  // Grouped rows (work groups, read groups): look at their newest step.
  while (last && last.type !== 'NORMALIZED_ENTRY' && last.entries?.length) {
    last = last.entries[last.entries.length - 1] as Item;
  }
  return last;
}

function isRunningTool(item: Item | undefined): boolean {
  if (!item || item.type !== 'NORMALIZED_ENTRY') return false;
  const contentObj = item.content as
    | { entry_type?: unknown; content?: string }
    | undefined;
  const entryType = contentObj?.entry_type as EntryTypeShape | undefined;
  if (
    entryType?.type !== 'tool_use' ||
    entryType.status?.status !== 'created'
  ) {
    return false;
  }
  if (
    parseFocusToolUse(
      entryType as NormalizedEntry['entry_type'],
      contentObj?.content
    )
  ) {
    return false;
  }
  return true;
}

/**
 * Whether the newest step is a tool call that hasn't finished (a command,
 * a build, a wait loop). While one runs, the agent is busy on its machine,
 * not waiting for the model, however long it takes.
 */
export function hasRunningTool(entries: DisplayEntry[]): boolean {
  return isRunningTool(unwrapNewestEntry(entries));
}

/** The synthetic loading row trails every live turn and hides the tool. */
export function withoutLoading(entries: DisplayEntry[]): DisplayEntry[] {
  return entries.filter(
    (e) =>
      e.type !== 'NORMALIZED_ENTRY' || e.content.entry_type.type !== 'loading'
  );
}

/**
 * Short label of the currently running tool (command, subagent, or tool name)
 * for prominent status display across all CLI executors.
 */
export function getRunningToolLabel(entries: DisplayEntry[]): string | null {
  const last = unwrapNewestEntry(entries);
  if (!isRunningTool(last)) return null;
  const entryType = (last?.content as { entry_type?: unknown } | undefined)
    ?.entry_type as EntryTypeShape | undefined;
  const action = entryType?.action_type;
  if (action?.action === 'command_run' && action.command) {
    return action.command.replace(/\s+/g, ' ').trim();
  }
  if (action?.action === 'task_create') {
    const label = action.subagent_type
      ? `${action.subagent_type}: ${action.description ?? ''}`
      : (action.description ?? 'Subagent');
    return label.replace(/\s+/g, ' ').trim();
  }
  return entryType?.tool_name ?? null;
}
