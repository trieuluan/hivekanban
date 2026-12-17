import { describe, it, expect } from 'vitest';
import { cleanSuffix, eligible, firstWord } from './chatSuggestions';

describe('inline chat suggestions', () => {
  it.each([
    'ab',
    '/help',
    '  @file',
    'test #123',
    'test\nagain',
    'https://example.com',
    'check api_key:abc',
    'Bearer abc',
    'a'.repeat(385),
  ])('ignores unsupported input %s', (value) =>
    expect(eligible(value)).toBe(false)
  );
  it('accepts one word at a time', () => {
    expect(firstWord(' tra log')).toBe(' tra');
    expect(firstWord('ểm tra')).toBe('ểm');
  });
  it('accepts only a short single line and removes repeated prefixes', () => {
    expect(cleanSuffix('review ', 'review code ')).toBe('code');
    expect(cleanSuffix('check', ' logs')).toBe(' logs');
    for (const bad of [
      '',
      'check',
      '\nnext',
      ' foo\u202e',
      ' password',
      'x'.repeat(161),
    ])
      expect(cleanSuffix('check', bad)).toBe('');
  });
});
it.each(['ghi trace/vị thế', 'so sánh A/B', 'đọc log/API'])(
  'keeps ordinary slash pairs %s',
  (value) => expect(eligible(value)).toBe(true)
);
it.each([
  'mở ./config',
  'đọc ~/.env',
  'file:../private',
  'file:src/main.rs',
  'nested src/lib/private',
  'C:\\home\\file',
  'file:///Users/private',
])('omits paths %s', (value) => expect(eligible(value)).toBe(false));
