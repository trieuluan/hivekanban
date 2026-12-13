import { describe, it, expect } from 'vitest';
import { compactFocus } from './contextActions';
describe('universal compact command', () => {
  it('keeps focus across lines and handles no focus', () => {
    expect(compactFocus(' /compact  focus\nQA ')).toBe('focus\nQA');
    expect(compactFocus('/compact')).toBe('');
  });
  it('leaves normal messages alone', () => {
    expect(compactFocus('/compactor')).toBeNull();
    expect(compactFocus('run /compact')).toBeNull();
  });
});
