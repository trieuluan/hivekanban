import { expect, it } from 'vitest';
import { parseBackgroundWait } from './backgroundWait';

it('keeps the server name when localizing a wait', () => {
  expect(
    parseBackgroundWait(
      'Waiting for 1 background task(s) to finish · npm run dev'
    )
  ).toEqual({ count: 1, suffix: ' · npm run dev' });
});

it('accepts existing waits and ignores unrelated messages', () => {
  for (const message of [
    'Waiting for 2 background tasks…',
    'Đang chờ 2 tác vụ nền…',
  ]) {
    expect(parseBackgroundWait(message)).toEqual({ count: 2, suffix: '' });
  }
  expect(parseBackgroundWait(null)).toBeNull();
  expect(parseBackgroundWait('Waiting for input')).toBeNull();
});
