import { describe, expect, it } from 'vitest';
import { filterChannels, type Channel } from './Radio';

const channels: Channel[] = Array.from({ length: 30 }, (_, i) => ({
  id: 'ws-' + i,
  name: 'BOTT-' + (172 + i),
  title: 'Bảng kiểm trước phiên',
  workspace: 'Orbit Lab ' + i,
  state:
    i === 0 ? 'failed' : i === 1 ? 'waiting' : i === 2 ? 'planning' : 'running',
  unseen: i % 2 === 0,
}));
describe('Valley radio', () => {
  it.each([1, 4, 12, 30])(
    'preserves order and identity for %i workspaces',
    (n) => {
      const visible = channels.slice(0, n);
      expect(filterChannels(visible, '', 'Tất cả')).toEqual(visible);
    }
  );
  it('filters real statuses and combines unread with accent-insensitive search', () => {
    expect(filterChannels(channels, 'bang kiem', 'Trở ngại')).toEqual([
      channels[0],
    ]);
    expect(filterChannels(channels, 'cho duyet', 'Chờ duyệt')).toEqual([
      channels[1],
    ]);
    expect(filterChannels(channels, 'bott-173', 'Chưa xem')).toEqual([]);
    expect(filterChannels(channels, ' Orbit Lab 2 ', 'Đang chạy')[0]).toBe(
      channels[2]
    );
    expect(filterChannels(channels, '', 'Chưa xem')).toHaveLength(15);
  });
  it('distinguishes multiple workspaces on a card', () => {
    const extra = { ...channels[0], id: 'alt', workspace: 'QA' };
    expect(filterChannels([channels[0], extra], 'QA', 'Tất cả')).toEqual([
      extra,
    ]);
  });
});
