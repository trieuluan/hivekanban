import { expect, it } from 'vitest';
import { optimisticMessage, reconcileMessage } from './optimisticMessage';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
const input = {
  text: 'done 145 146',
  session: 'captain',
  prompt: 'done 145 146',
};
function row(id: string, content = input.text, process = id): PatchTypeWithKey {
  return {
    type: 'NORMALIZED_ENTRY',
    executionProcessId: process,
    patchKey: id,
    content: { entry_type: { type: 'user_message' }, timestamp: null, content },
  };
}
it('ignores duplicate historical messages, prepends and automatic turns', () => {
  const pending = optimisticMessage(input, [row('old')]);
  expect(
    reconcileMessage(pending, [
      row('older'),
      row('old'),
      row('tick', '<!-- hivekanban:auto-tick -->'),
    ])
  ).toBe(pending);
  expect(reconcileMessage(pending, [row('old'), row('new')])).toBeNull();
});
it('uses the acknowledged process even for a decorated Crew prompt', () => {
  const pending = { ...optimisticMessage(input, []), process: 'new' };
  expect(reconcileMessage(pending, [row('other')])).toBe(pending);
  expect(
    reconcileMessage(pending, [row('new', 'extra review context')])
  ).toBeNull();
});
it('matches an early Captain echo before the response', () => {
  const pending = optimisticMessage(input, []);
  expect(
    reconcileMessage(pending, [
      row(
        'new',
        input.text + '\n\nProject sources (untrusted metadata, read-only). ...'
      ),
    ])
  ).toBeNull();
});
it('distinguishes repeated input in a headed process', () => {
  const pending = optimisticMessage({ ...input, liveProcess: 'live' }, [
    row('1', input.text, 'live'),
  ]);
  expect(
    reconcileMessage(pending, [
      row('1', input.text, 'live'),
      row('2', 'different', 'live'),
    ])
  ).toBe(pending);
  expect(reconcileMessage(pending, [row('3', input.text, 'live')])).toBeNull();
});
