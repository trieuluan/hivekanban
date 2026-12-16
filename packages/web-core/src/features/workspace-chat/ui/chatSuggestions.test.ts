import { describe, it, expect } from 'vitest';
import {
  cleanSuffix,
  eligible,
  firstWord,
  localSuffix,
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
  it('prefers recent Vietnamese messages, preserving the typed prefix', () => {
    expect(eligible('kiểm')).toBe(true);
    const tail = localSuffix('kiểm', ['Kiểm tra log', 'Kiểm tra lại']);
    expect(tail).toBe(' tra log');
    expect(firstWord(tail)).toBe(' tra');
    expect(firstWord('ểm tra')).toBe('ểm');
    expect(localSuffix('log', ['kiểm tra log'])).toBe('');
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
