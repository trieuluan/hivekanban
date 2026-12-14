import { stripOwnerReceipt } from '../model/ownerReceipt';
import { afterEach, expect, it, vi } from 'vitest';
import { ownerPrompt } from './taskDelegation';

afterEach(() => vi.unstubAllGlobals());

it('submits natural text without a card prefix and attaches only the returned receipt', async () => {
  const message = 'Nhờ bạn đối chiếu cấu trúc\ncủa thẻ đang làm.';
  const send = vi
    .fn()
    .mockResolvedValue(
      Response.json({ success: true, data: { marker: '<!-- receipt -->' } })
    );
  vi.stubGlobal('fetch', send);
  expect(await ownerPrompt('s', message)).toBe(message + '<!-- receipt -->');
  expect(send).toHaveBeenCalledWith(
    '/api/sessions/s/remediation/owner-turn',
    expect.objectContaining({ body: JSON.stringify(message) })
  );
});
it('keeps ordinary chat unchanged when there is no receipt', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(
        Response.json({ success: true, data: { marker: null } })
      )
  );
  expect(await ownerPrompt('s', 'hello')).toBe('hello');
  expect(await ownerPrompt('s', 'hello')).toBe('hello');
});

it('strips only the trailing transport receipt when displaying and editing', () => {
  const id = '31aaa7d1-588a-4819-b2a0-1358999db553';
  const text = 'Hello <!-- owner-turn -->';
  expect(
    stripOwnerReceipt(
      text + '\n\n<!-- owner-turn session_id=' + id + ' turn_id=' + id + ' -->'
    )
  ).toBe(text);
  expect(stripOwnerReceipt(text)).toBe(text);
});
