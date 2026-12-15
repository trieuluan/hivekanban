import { describe, expect, it } from 'vitest';
import { stripRedundantIssuePrefix } from './stripRedundantIssuePrefix';

describe('stripRedundantIssuePrefix', () => {
  it('strips matching key prefixes separated by colon, middle dot, or dashes', () => {
    expect(
      stripRedundantIssuePrefix(
        'BOTT-132 · Lập kế hoạch môi trường nghiệm thu',
        ['BOTT-132']
      )
    ).toBe('Lập kế hoạch môi trường nghiệm thu');

    expect(
      stripRedundantIssuePrefix(
        'BOTT-127: Chặn lệnh không an toàn và đối soát runner/broker',
        ['BOTT-127']
      )
    ).toBe('Chặn lệnh không an toàn và đối soát runner/broker');

    expect(
      stripRedundantIssuePrefix('[bott-128] — Nghiệm thu độc lập', ['BOTT-128'])
    ).toBe('Nghiệm thu độc lập');

    expect(
      stripRedundantIssuePrefix('BOTT-127 - Sửa kiểm coverage nến', [
        'BOTT-127',
      ])
    ).toBe('Sửa kiểm coverage nến');
  });

  it('preserves unrelated prefixes and titles without matching context keys', () => {
    expect(
      stripRedundantIssuePrefix('[Sau] LLM: giải thích quyết định Bot Brain', [
        'BOTT-16',
      ])
    ).toBe('[Sau] LLM: giải thích quyết định Bot Brain');

    expect(
      stripRedundantIssuePrefix('C11-B: Báo cáo chốt cổng 30/90 ngày', [
        'BOTT-127',
      ])
    ).toBe('C11-B: Báo cáo chốt cổng 30/90 ngày');

    expect(stripRedundantIssuePrefix('BOTT-132 · Title', [])).toBe(
      'BOTT-132 · Title'
    );
  });

  it('returns the original title when stripping would leave an empty string', () => {
    expect(stripRedundantIssuePrefix('BOTT-132:', ['BOTT-132'])).toBe(
      'BOTT-132:'
    );
  });
});
