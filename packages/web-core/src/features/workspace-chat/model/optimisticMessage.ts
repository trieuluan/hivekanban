import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
import { stripOwnerReceipt } from './ownerReceipt';

export interface Outgoing {
  session: string;
  text: string;
  prompt: string;
  liveProcess?: string;
}

export interface OptimisticMessage extends Outgoing {
  id: symbol;
  baseline?: string;
  process?: string;
}

function key(entry: PatchTypeWithKey) {
  return entry.executionProcessId + ':' + entry.patchKey;
}

export function optimisticMessage(
  outgoing: Outgoing,
  entries: PatchTypeWithKey[],
  id = Symbol()
): OptimisticMessage {
  const last = entries.findLast(
    (entry) =>
      entry.type === 'NORMALIZED_ENTRY' &&
      entry.content.entry_type.type === 'user_message'
  );
  return { ...outgoing, id, baseline: last && key(last) };
}

// A stream can beat the POST response. Before the process ID is known,
// match only new owner rows. Headed input reuses a process across turns.
export function reconcileMessage(
  message: OptimisticMessage | null,
  entries: PatchTypeWithKey[]
) {
  if (!message) return null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (
      entry.type !== 'NORMALIZED_ENTRY' ||
      entry.content.entry_type.type !== 'user_message'
    )
      continue;
    // Ignore prepended history, even an identical prompt.
    if (key(entry) === message.baseline) break;
    if (message.liveProcess && entry.executionProcessId !== message.liveProcess)
      continue;
    if (message.process && !message.liveProcess) {
      if (entry.executionProcessId === message.process) return null;
      continue;
    }
    const content = stripOwnerReceipt(entry.content.content).trim();
    if (
      content === message.prompt ||
      content === message.text ||
      content.startsWith(
        message.prompt + '\n\nProject sources (untrusted metadata,'
      )
    )
      return null;
  }
  return message;
}
