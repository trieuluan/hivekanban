import { describe, it, expect } from 'vitest';
import { decisionIntent } from './decisionIntent';

describe('Owner composer decision shortcuts', () => {
  it('maps the visible one-based index and normalizes card IDs', () => {
    expect(decisionIntent('Duyệt PA 1 cho bott-128')).toEqual({
      card: 'BOTT-128',
      index: 0,
    });
    expect(decisionIntent('Approve option #2 for APP-1.')).toEqual({
      card: 'APP-1',
      index: 1,
    });
    expect(decisionIntent('Tạm dừng BOTT-128')).toEqual({
      card: 'BOTT-128',
      mode: 'pause',
    });
    expect(decisionIntent('ok, chạy đi')).toEqual({ mode: 'run' });
  });
  it.each([
    '> Duyệt PA 1',
    'Duyệt PA 0',
    'chọn PA 12',
    'chọn PA 1 hay 2?',
    'pause A-1 and B-2',
    'ok',
    'đừng chạy đi',
  ])('passes other text through: %s', (text) =>
    expect(decisionIntent(text)).toBeNull()
  );
});
