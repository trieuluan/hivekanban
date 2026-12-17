import type { TodoItem, NormalizedEntry } from 'shared/types';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
import type { TodoChecklistSnapshot } from '@/shared/stores/useWorkbenchInspectorStore';

export function extractTodoSnapshots(
  entries: PatchTypeWithKey[]
): TodoChecklistSnapshot[] {
  const snapshots: TodoChecklistSnapshot[] = [];
  for (const entry of entries) {
    if (entry.type === 'NORMALIZED_ENTRY' && entry.content) {
      const normalizedEntry = entry.content as NormalizedEntry;
      if (
        normalizedEntry.entry_type?.type === 'tool_use' &&
        normalizedEntry.entry_type?.action_type?.action === 'todo_management'
      ) {
        const todos = normalizedEntry.entry_type.action_type.todos || [];
        const hasMeaningfulTodos =
          todos.length > 0 &&
          todos.every(
            (todo: TodoItem) =>
              todo.content && todo.content.trim().length > 0 && todo.status
          );
        if (hasMeaningfulTodos) {
          snapshots.push({
            key: entry.patchKey,
            timestamp: normalizedEntry.timestamp ?? null,
            toolName: normalizedEntry.entry_type.tool_name,
            todos,
          });
        }
      }
    }
  }
  return snapshots;
}
