import { extractTodoSnapshots } from '@/shared/lib/todoSnapshots';
import { useMemo } from 'react';
import type { TodoItem } from 'shared/types';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
import type { TodoChecklistSnapshot } from '@/shared/stores/useWorkbenchInspectorStore';

export type { TodoChecklistSnapshot };

interface UseTodosResult {
  todos: TodoItem[];
  inProgressTodo: TodoItem | null;
  lastUpdated: string | null;
  snapshots: TodoChecklistSnapshot[];
}

export { extractTodoSnapshots };

/**
 * Hook that extracts and maintains the latest TODO state from normalized conversation entries.
 * Filters for TodoManagement ActionType entries and returns the most recent todo list,
 * along with the currently in-progress todo item.
 */
export const useTodos = (entries: PatchTypeWithKey[]): UseTodosResult => {
  return useMemo(() => {
    const snapshots = extractTodoSnapshots(entries);
    const latest = snapshots[snapshots.length - 1];
    const latestTodos = latest?.todos ?? [];
    const lastUpdatedTime = latest?.timestamp ?? null;

    // Find the currently in-progress todo
    const inProgressTodo =
      latestTodos.find((todo) => {
        const status = todo.status?.toLowerCase();
        return (
          status === 'in_progress' ||
          status === 'in-progress' ||
          status === 'active' ||
          status === 'running'
        );
      }) ?? null;

    return {
      todos: latestTodos,
      inProgressTodo,
      lastUpdated: lastUpdatedTime,
      snapshots,
    };
  }, [entries]);
};
