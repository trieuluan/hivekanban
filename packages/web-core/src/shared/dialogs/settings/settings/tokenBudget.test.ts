import { describe, expect, it } from 'vitest';
import { displayBudget, parseBudget } from './tokenBudget';

describe('token budget editor', () => {
  it('shows zero as unlimited and chooses readable units', () => {
    expect(displayBudget(0)).toEqual({ unit: 'unlimited', amount: '' });
    expect(parseBudget(displayBudget(0))).toBe(0);
    expect(displayBudget(500000)).toEqual({ unit: 'K', amount: '500' });
    expect(displayBudget(10000000)).toEqual({ unit: 'M', amount: '10' });
    expect(displayBudget(1e9)).toEqual({ unit: 'B', amount: '1' });
  });
  it('preserves exact integer totals even below one thousand', () => {
    for (const tokens of [
      1, 7, 999, 1000, 1001, 500000, 1000001, 2500000, 999999999, 1e9,
    ]) {
      for (const unit of ['K', 'M', 'B'] as const) {
        expect(parseBudget(displayBudget(tokens, unit))).toBe(tokens);
      }
    }
  });
  it('accepts both decimal separators', () => {
    for (const amount of ['2.5', '2,5', '2.5000000'])
      expect(parseBudget({ unit: 'M', amount })).toBe(2500000);
  });
  it('rejects missing, fractional-token and out-of-range budgets', () => {
    for (const amount of [
      '',
      '0',
      '-1',
      '1e3',
      '1.2.3',
      '0.0000001',
      '1000.000001',
    ])
      expect(parseBudget({ unit: 'M', amount })).toBeNull();
  });
});
