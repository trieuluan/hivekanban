import { describe, expect, it } from 'vitest';
import {
  formatCompactCost,
  formatCompactTokens,
  formatHistoryTimestamp,
  resolveFindingKindLabel,
} from './RemediationActivity';

describe('RemediationActivity formatters', () => {
  it('formats token counts compactly', () => {
    expect(formatCompactTokens(null)).toBe('—');
    expect(formatCompactTokens(0)).toBe('0');
    expect(formatCompactTokens(842)).toBe('842');
    expect(formatCompactTokens(1000)).toBe('1k');
    expect(formatCompactTokens(18420)).toBe('18.4k');
    expect(formatCompactTokens(1_250_000)).toBe('1.3M');
  });

  it('formats costs with appropriate precision', () => {
    expect(formatCompactCost(null)).toBe('—');
    expect(formatCompactCost(0)).toBe('$0');
    expect(formatCompactCost(0.0042)).toBe('$0.0042');
    expect(formatCompactCost(0.0143)).toBe('$0.014');
    expect(formatCompactCost(1.5)).toBe('$1.50');
  });

  it('formats UTC timestamps compactly and falls back safely', () => {
    expect(formatHistoryTimestamp('2026-12-13 15:04:12')).toBe('15:04 · 13/12');
    expect(formatHistoryTimestamp('2026-12-13T08:09:00Z')).toBe(
      '08:09 · 13/12'
    );
    expect(formatHistoryTimestamp('not-a-date')).toBe('not-a-date');
  });

  it('resolves known finding kinds and safely passes through unknown kinds', () => {
    expect(resolveFindingKindLabel('DESIGN_DECISION', true)).toBe(
      'Cần chốt thiết kế'
    );
    expect(resolveFindingKindLabel('DESIGN_DECISION', false)).toBe(
      'Design decision'
    );
    expect(resolveFindingKindLabel('UNKNOWN_KIND', true)).toBe('UNKNOWN_KIND');
  });
});
