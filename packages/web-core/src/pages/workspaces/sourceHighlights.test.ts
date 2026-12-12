import { expect, it } from 'vitest';
import { sourceHighlights } from './sourceHighlights';

it('surfaces QA evidence ahead of logs without reordering the cache', () => {
  const files = [
    'vite.log',
    'cdp.mjs',
    'qa.md',
    'mobile.PNG',
    'preview.html',
    'old.pdf',
  ].map((name) => ({ name }));
  expect(sourceHighlights(files)).toEqual(files.slice(2, 5));
  expect(files[0].name).toBe('vite.log');
  expect(sourceHighlights(files.slice(0, 3))).toEqual([
    files[2],
    files[0],
    files[1],
  ]);
});
