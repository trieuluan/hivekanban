import { describe, expect, it } from 'vitest';
import {
  formatCompactTokens,
  formatRelativeRelease,
  getBudgetAlertTier,
  getBudgetPercent,
} from './tokenBudgetFormat';

describe('tokenBudgetFormat', () => {
  it('formats token counts compactly for vi and en locales', () => {
    expect(formatCompactTokens(0, 'vi')).toBe('0');
    expect(formatCompactTokens(705, 'vi')).toBe('705');
    expect(formatCompactTokens(77_705, 'vi')).toBe('77,7K');
    expect(formatCompactTokens(77_705, 'en')).toBe('77.7K');
    expect(formatCompactTokens(1_739_965, 'vi')).toBe('1,74M');
    expect(formatCompactTokens(5_000_000, 'vi')).toBe('5M');
    expect(formatCompactTokens(999_960, 'vi')).toBe('1M');
    expect(formatCompactTokens(1_500_000_000, 'en')).toBe('1.5B');
  });

  it('classifies 80%, 95%, 100% and unlimited budget tiers', () => {
    expect(getBudgetAlertTier(1_740_000, 0)).toBe('unlimited');
    expect(getBudgetAlertTier(799, 1000)).toBe('normal');
    expect(getBudgetAlertTier(800, 1000)).toBe('warning80');
    expect(getBudgetAlertTier(949, 1000)).toBe('warning80');
    expect(getBudgetAlertTier(950, 1000)).toBe('critical95');
    expect(getBudgetAlertTier(999, 1000)).toBe('critical95');
    expect(getBudgetAlertTier(1000, 1000)).toBe('exhausted100');
    expect(getBudgetAlertTier(1200, 1000)).toBe('exhausted100');
  });

  it('computes bounded percentages and avoids premature 100%', () => {
    expect(getBudgetPercent(100, 0)).toBeNull();
    expect(getBudgetPercent(0, 1000)).toBe(0);
    expect(getBudgetPercent(999, 1000)).toBe(99);
    expect(getBudgetPercent(1000, 1000)).toBe(100);
    expect(getBudgetPercent(1_739_965, 5_000_000)).toBe(35);
  });

  it('formats relative release windows', () => {
    const now = Date.UTC(2026, 11, 16, 10, 0, 0);
    expect(formatRelativeRelease(null, 'vi', now)).toBeNull();
    expect(
      formatRelativeRelease(new Date(now + 30_000).toISOString(), 'vi', now)
    ).toBe('<1p');
    expect(
      formatRelativeRelease(
        new Date(now + 48 * 60_000).toISOString(),
        'vi',
        now
      )
    ).toBe('48p');
    expect(
      formatRelativeRelease(
        new Date(now + 78 * 60_000).toISOString(),
        'vi',
        now
      )
    ).toBe('1g 18p');
    expect(
      formatRelativeRelease(
        new Date(now + 78 * 60_000).toISOString(),
        'en',
        now
      )
    ).toBe('1h 18m');
  });
});
