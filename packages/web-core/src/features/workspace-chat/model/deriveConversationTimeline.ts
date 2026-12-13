import { imageActivity } from '@/shared/lib/imageActivity';
import { aggregateConsecutiveEntries } from '@/shared/lib/aggregateEntries';
import { collapseTurnWork } from './collapseTurnWork';
import type {
  DisplayEntry,
  PatchTypeWithKey,
} from '@/shared/hooks/useConversationHistory/types';

import {
  buildConversationRowsIncremental,
  type ConversationRow,
} from './conversation-row-model';

export interface DerivedConversationTimeline {
  readonly displayEntries: DisplayEntry[];
  readonly rows: ConversationRow[];
  readonly backgroundWaitMessage: string | null;
}

function isRenderableConversationEntry(entry: DisplayEntry): boolean {
  if (
    entry.type === 'NORMALIZED_ENTRY' &&
    typeof entry.content !== 'string' &&
    'entry_type' in entry.content
  ) {
    const entryType = entry.content.entry_type.type;
    if (
      entryType === 'system_message' &&
      isNoiseSystemMessage(entry.content.content)
    ) {
      return false;
    }
    return (
      entryType !== 'next_action' &&
      entryType !== 'token_usage_info' &&
      entryType !== 'turn_complete' &&
      entryType !== 'heartbeat'
    );
  }

  return (
    entry.type === 'NORMALIZED_ENTRY' ||
    entry.type === 'STDOUT' ||
    entry.type === 'STDERR' ||
    entry.type === 'AGGREGATED_GROUP' ||
    entry.type === 'AGGREGATED_DIFF_GROUP' ||
    entry.type === 'AGGREGATED_THINKING_GROUP' ||
    entry.type === 'AGGREGATED_WORK_GROUP'
  );
}

/** Ephemeral background-wait status lines emitted by agents while live. */
export function isBackgroundWaitSystemMessage(content: string): boolean {
  const trimmed = content.trim();
  return (
    /^waiting for \d+ background task/i.test(trimmed) ||
    /^đang chờ \d+ tác vụ nền/i.test(trimmed)
  );
}

/** Session bookkeeping some agents print as system messages. */
export function isNoiseSystemMessage(content: string): boolean {
  return (
    /^system initialized with model\b/i.test(content.trim()) ||
    isBackgroundWaitSystemMessage(content)
  );
}

export function extractLiveBackgroundWaitMessage(
  entries: PatchTypeWithKey[]
): string | null {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (
      entry?.type !== 'NORMALIZED_ENTRY' ||
      typeof entry.content === 'string' ||
      !('entry_type' in entry.content)
    ) {
      continue;
    }
    const { entry_type, content } = entry.content;
    if (
      entry_type.type === 'user_message' ||
      entry_type.type === 'assistant_message'
    ) {
      break;
    }
    if (
      entry_type.type === 'system_message' &&
      isBackgroundWaitSystemMessage(content)
    ) {
      return content.trim();
    }
  }
  return null;
}

// Final UI-facing timeline step: aggregate display entries and build stable rows
// for virtualization, navigation, and scroll orchestration.

export function deriveConversationTimeline(
  entries: PatchTypeWithKey[],
  previousDisplayEntries: DisplayEntry[],
  previousRows: ConversationRow[],
  options: { collapseLastTurn: boolean } = { collapseLastTurn: false }
): DerivedConversationTimeline {
  // Some streaming backends repeat completed blocks. Only coalesce our
  // content-addressed output, never separate reads or subsequent turns.
  const generated = new Set<string>();
  const displayEntries = collapseTurnWork(
    aggregateConsecutiveEntries(entries).filter((entry) => {
      if (!isRenderableConversationEntry(entry)) return false;
      if (entry.type === 'NORMALIZED_ENTRY') {
        const type = entry.content.entry_type;
        if (type.type === 'user_message') generated.clear();
        if (
          type.type === 'tool_use' &&
          type.tool_name === 'generate_image' &&
          entry.content.content === 'Generated image'
        ) {
          const path = imageActivity(type)?.paths[0];
          if (path) {
            const key = entry.executionProcessId + ':' + path;
            if (generated.has(key)) return false;
            generated.add(key);
          }
        }
      }
      return true;
    }),
    {
      collapseLastTurn: options.collapseLastTurn,
      previous: previousDisplayEntries,
    }
  );

  const rows = buildConversationRowsIncremental(
    displayEntries,
    previousDisplayEntries,
    previousRows
  );

  const backgroundWaitMessage = options.collapseLastTurn
    ? null
    : extractLiveBackgroundWaitMessage(entries);

  return {
    displayEntries,
    rows,
    backgroundWaitMessage,
  };
}
