import { expect, it } from 'vitest';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
import { deriveConversationTimeline } from './deriveConversationTimeline';

it('coalesces repeated generated outputs only in the same turn', () => {
  const entries: PatchTypeWithKey[] = [
    'user',
    'image',
    'image',
    'user',
    'image',
  ].map((kind, index) => ({
    patchKey: String(index),
    executionProcessId: 'p',
    type: 'NORMALIZED_ENTRY',
    content:
      kind === 'user'
        ? {
            timestamp: null,
            content: 'prompt',
            entry_type: { type: 'user_message' },
          }
        : {
            timestamp: null,
            content: 'Generated image',
            entry_type: {
              type: 'tool_use',
              tool_name: 'generate_image',
              status: { status: 'success' },
              action_type: {
                action: 'tool',
                tool_name: 'generate_image',
                arguments: null,
                result: {
                  type: { type: 'json' },
                  value: { path: '/tmp/artifacts/ws/generated-a.png' },
                },
              },
            },
          },
  }));
  const { displayEntries } = deriveConversationTimeline(entries, [], []);
  expect(displayEntries.map((e) => e.patchKey)).toEqual(['0', '1', '3', '4']);
});
