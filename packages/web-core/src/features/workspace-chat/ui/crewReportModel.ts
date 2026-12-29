import type { BrowserIssue, CrewReport } from '@vibe/ui/lib/platform';
import { browserContext, scrubBrowserEndpoint } from './browserContext';

export function count(
  rows: BrowserIssue[],
  kind: 'console' | 'network' | 'all'
) {
  return rows.reduce(
    (sum, r) => sum + (kind === 'all' || r.kind === kind ? r.count : 0),
    0
  );
}

export function reportHistory(
  history: CrewReport[],
  workspace: string,
  runs: Record<string, { status: string }>
) {
  const rows = history
    .filter(
      (r) =>
        r.workspace === workspace &&
        runs[r.execution] &&
        runs[r.execution].status !== 'running' &&
        r.issues.length
    )
    .sort((a, b) => b.at - a.at)
    .map((r) => {
      const consoleCount = count(r.issues, 'console');
      const network = count(r.issues, 'network');
      const source = scrubBrowserEndpoint(r.url);
      return {
        ...r,
        consoleCount,
        network,
        total: consoleCount + network,
        source: source === 'file:' ? 'Tệp cục bộ' : source || 'Chromium',
        date: new Date(r.at).toLocaleDateString('vi-VN'),
        time: new Date(r.at).toLocaleTimeString('vi-VN', { hour12: false }),
      };
    });
  const max = Math.max(0, ...rows.map((r) => r.total));
  return {
    rows,
    peak: rows.some((r) => r.total < max) ? max : null,
    consoleCount: rows.reduce((s, r) => s + r.consoleCount, 0),
    network: rows.reduce((s, r) => s + r.network, 0),
  };
}

export function reportBlock(
  report: ReturnType<typeof reportHistory>['rows'][number]
) {
  return browserContext(
    'Chromium · ' +
      report.date +
      ' ' +
      report.time +
      ' · ' +
      report.total +
      ' lỗi',
    report.issues.map(({ kind, title, detail, count }) => ({
      kind,
      title,
      detail,
      count,
    }))
  );
}
