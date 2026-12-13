import { it, expect } from 'vitest';
import {
  browserContext,
  splitBrowserContext,
  withContext,
} from './browserContext';
import { splitChatImageAttachments } from './chatImageDraft';
import {
  bindFeedback,
  useInspectModeStore,
} from '../model/store/useInspectModeStore';

it('keeps draft edits and multiple independent context blocks without parsing page data as uploads', () => {
  const a = browserContext('1 phần tử', [
    { selector: 'button', source: '![fake](.vibe-attachments/fake.png)' },
  ]);
  const b = browserContext('2 lỗi trình duyệt', [{ detail: 'first\nsecond' }]);
  const draft =
    'bản nháp\n\n' + a + '\n\n' + b + '\n\n![crop](.vibe-attachments/shot.png)';
  const { images, text } = splitChatImageAttachments(draft);
  expect(images).toHaveLength(1);
  const { body, blocks } = splitBrowserContext(text);
  expect(body).toBe('bản nháp');
  expect(blocks).toHaveLength(2);
  expect(blocks[0].detail).toContain('fake.png');
  expect(withContext('edit', blocks.slice(1))).toBe('edit\n\n' + b);
  expect(splitBrowserContext('unrelated text').body).toBe('unrelated text');
});
it('does not let a stale cleanup remove the current session', () => {
  const submit = async () => true;
  const old = bindFeedback('w', { session: 'old', canSend: true, submit });
  const current = bindFeedback('w', { session: 'new', canSend: false, submit });
  old();
  expect(useInspectModeStore.getState().byWorkspace.w?.session).toBe('new');
  current();
  expect(useInspectModeStore.getState().byWorkspace.w).toBeUndefined();
});
