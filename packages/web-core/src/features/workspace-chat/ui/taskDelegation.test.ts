import { describe, expect, it } from 'vitest';
import { taskMessage } from './taskDelegation';

describe('direct task messages', () => {
  it('requires a card ID and a single line', () => {
    expect(taskMessage('BOTT-132 lên VPS test trực tiếp')).toBe(true);
    for (const text of [
      '> BOTT-132 kiểm tra schema local',
      'BOTT-132 test\nBOTT-128 test',
      'test VPS',
      'BOTT-132',
    ]) {
      expect(taskMessage(text)).toBe(false);
    }
  });
});
