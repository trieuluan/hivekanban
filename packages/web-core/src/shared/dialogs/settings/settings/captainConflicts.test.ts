import { describe, it, expect } from 'vitest';
import { captainConflicts } from './captainConflicts';
describe('global Captain prompt overlap', () => {
  it('recognizes legacy tier rules once each', () => {
    expect(
      captainConflicts(
        'Executor tiering & quy tắc thẻ:\nTier: fast\nTầng rẻ\nmở workspace mới\nRun log: foo\nđúng 1 tag\nmockup-notes.md'
      )
    ).toEqual(['routing', 'economy', 'escalate', 'run_log', 'tag', 'notes']);
  });
  it('leaves unrelated instructions alone', () => {
    expect(
      captainConflicts('Trả lời bằng tiếng Việt. Đọc README trước khi sửa.')
    ).toEqual([]);
  });
});
