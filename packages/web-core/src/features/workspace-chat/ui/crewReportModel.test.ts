import { it, expect } from 'vitest';
import { reportHistory, reportBlock } from './crewReportModel';
import { splitBrowserContext, withContext } from './browserContext';
import type { CrewReport } from '@vibe/ui/lib/platform';
const base: CrewReport = {
  workspace: 'w',
  execution: 'a',
  at: 100,
  url: 'file:///private/myfile',
  issues: [
    {
      id: 'i',
      kind: 'console',
      count: 3,
      title: '<script>',
      detail: 'example',
      response: 'private',
    },
    { id: 'n', kind: 'network', count: 6, title: 'GET', detail: 'failed' },
  ],
};
const done = { status: 'completed' };
it('isolates visible finished reports and counts repeated events', () => {
  const result = reportHistory(
    [
      base,
      { ...base, workspace: 'z' },
      { ...base, execution: 'missing' },
      { ...base, execution: 'live' },
      { ...base, execution: 'b', at: 200, issues: [base.issues[0]] },
    ],
    'w',
    { a: done, b: done, live: { status: 'running' } }
  );
  expect(result.rows.map((r) => r.execution)).toEqual(['b', 'a']);
  expect(result).toMatchObject({ consoleCount: 6, network: 6, peak: 9 });
  expect(result.rows[1].source).toBe('Tệp cục bộ');
});
it('keeps an empty or uniform history neutral', () => {
  expect(reportHistory([], 'w', {}).rows).toEqual([]);
  expect(reportHistory([base], 'w', { a: done }).peak).toBeNull();
});
it('adds one removable browser context block without response bodies or raw markup', () => {
  const row = reportHistory([base], 'w', { a: done }).rows[0];
  const raw = reportBlock(row);
  expect(raw).not.toContain('private');
  expect(raw).not.toContain('<script>');
  const { body, blocks } = splitBrowserContext(withContext('draft', [{ raw }]));
  expect(body).toBe('draft');
  expect(blocks).toHaveLength(1);
  expect(blocks[0].kind).toBe('issues');
  expect(blocks[0].items).toHaveLength(2);
});
