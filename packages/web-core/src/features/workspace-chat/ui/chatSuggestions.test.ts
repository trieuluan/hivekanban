import { describe, it, expect } from 'vitest';
import {
  cleanSuffix,
  eligible,
  firstWord,
  continuation,
  inlinePrefix,
} from './chatSuggestions';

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
  it('accepts only a safe single line and removes repeated prefixes', () => {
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
it('continues typed prefixes without replacing casing or Vietnamese characters', () => {
  const full = 'Ok, chuyển BOTT-142 sang Done.';
  expect(continuation('o', full)).toBe(full.slice(1));
  expect(continuation('ok, chuyển'.normalize('NFD'), full)).toBe(
    ' BOTT-142 sang Done.'
  );
  expect(continuation(full, full)).toBe('');
  expect(continuation('ok, chuyển BOTT-143', full)).toBeUndefined();
});
it('windows a safe UTF-8 draft after screening the full text', () => {
  const long = 'Rà kỹ lại nhé 🐝 '.repeat(200) + 'kiểm tra';
  const tail = inlinePrefix(long);
  expect(tail).toMatch(/kiểm tra$/);
  expect(long.endsWith(tail)).toBe(true);
  expect(new TextEncoder().encode(tail).length).toBeLessThanOrEqual(1600);
  expect(inlinePrefix('password: private ' + long)).toBe('');
  expect(inlinePrefix('đọc /home/file ' + long)).toBe('');
  const suffix = ' và thêm kiểm thử'.repeat(12);
  expect(cleanSuffix(long, suffix)).toBe(suffix);
});
