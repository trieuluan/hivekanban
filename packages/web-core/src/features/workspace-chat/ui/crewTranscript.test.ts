import { describe, it, expect } from 'vitest';
import { crewMessage } from './crewTranscript';
describe('Crew transcript', () => {
  it('removes only standalone protocol delimiters', () => {
    expect(
      crewMessage(
        '<!-- hivekanban:plan -->\nNội dung\n<!-- /hivekanban:plan -->'
      )
    ).toBe('Nội dung');
    expect(crewMessage('<!-- hivekanban:plan -->')).toBe('');
  });
  it('preserves examples and unrelated comments', () => {
    const message =
      '~~~html\n<!-- hivekanban:plan -->\n~~~\nCú pháp <!-- hivekanban:plan -->\n<!-- note -->';
    expect(crewMessage(message)).toBe(message);
  });
});
