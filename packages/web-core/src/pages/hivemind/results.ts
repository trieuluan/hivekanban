import type { Run } from './model';

export function resultState(run: Run) {
  if (run.verdict !== 'unknown') return run.verdict;
  if (run.revision > 0) return 'Cleared';
  const report = run.observation;
  if (!report) return 'Insufficient evidence';

  if (
    report.state === 'blocked' ||
    report.state === 'running' ||
    report.checks.some(
      (c) =>
        c.state === 'blocked' ||
        c.state === 'running' ||
        (c.state === 'failed' && !c.confirmedFailure)
    )
  )
    return 'Blocked';
  if (report.state === 'skipped' || !report.checks.length) return 'Skipped';
  if (report.partial) return 'Partial coverage';
  return 'Insufficient evidence';
}

export function byIssue(runs: Run[]) {
  const groups = new Map<string, Run[]>();
  for (const run of runs) {
    const key = run.project + '/' + run.card;
    const group = groups.get(key);
    if (group) group.push(run);
    else groups.set(key, [run]);
  }
  return Array.from(groups.values());
}
