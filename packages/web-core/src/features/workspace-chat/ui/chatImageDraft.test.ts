import { describe, expect, it } from 'vitest';
import {
  applyChatTextChange,
  splitChatImageAttachments,
} from './chatImageDraft';

const shot = '![shot](.vibe-attachments/shot.png)';
const second = '![other](/api/attachments/4582/file)';
const draft = shot + '\n\nhello';
const { images } = splitChatImageAttachments(draft);

describe('chat draft image ownership', () => {
  it.each([draft, shot, shot + '\n' + second])(
    'ignores a delayed editor callback after sending %s',
    (sent) => {
      const old = splitChatImageAttachments(sent);
      expect(applyChatTextChange('', old.images, '')).toBeNull();
      expect(applyChatTextChange('new draft', old.images, old.text)).toBeNull();
      expect(applyChatTextChange('', [], 'next')).toBe('next');
    }
  );
  it('does not restore a removed image or overwrite a new upload', () => {
    expect(applyChatTextChange(second, images, '')).toBeNull();
    expect(applyChatTextChange(second, [], 'old')).toBeNull();
  });
  it('keeps an unsent image when the user erases the caption or retries', () => {
    expect(applyChatTextChange(draft, images, '')).toBe(shot);
    expect(applyChatTextChange(shot, images, 'hello')).toBe(draft);
  });
});
