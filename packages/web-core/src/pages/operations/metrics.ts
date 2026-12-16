import type { Measurement, Run } from '@/shared/hooks/useOperations';

export function modelKey(r: Measurement) {
  return JSON.stringify([
    r.executor,
    r.model,
    r.provider,
    r.route,
    r.source,
    r.basis,
    r.billing,
  ]);
}

export function summarize(rows: Measurement[], duration = 24) {
  const groups = new Map<string, Measurement>();
  const hours = Array.from({ length: duration }, (_, i) => ({
    hour: duration - 1 - i,
    input: 0,
    output: 0,
    measured: 0,
  }));
  const seen = new Set<string>();
  const missing = new Set<string>();
  const knownIds = new Set<string>();
  const measuredIds = new Set<string>();
  const perGroup = new Map<string, Set<string>>();
  let totalInput = 0,
    totalOutput = 0,
    totalCacheWrite = 0,
    totalCacheRead = 0,
    costSum = 0,
    requests = 0,
    pricedRequests = 0;
  let billed: number | null = null,
    savings: number | null = null;
  let hasPrice = false;
  for (const [index, r] of rows.entries()) {
    const id = r.execution ?? String(index);
    seen.add(id);
    if (!r.priced) missing.add(id);
    if (r.measured) measuredIds.add(id);
    if (r.model) knownIds.add(id);
    const key = modelKey(r);
    const group = groups.get(key);
    const ids = perGroup.get(key) ?? new Set<string>();
    if (!group) groups.set(key, { ...r });
    else {
      if (!ids.has(id)) {
        group.runs += r.runs;
        group.measured += r.measured;
        group.priced += r.priced;
      }
      for (const field of [
        'input',
        'output',
        'cache_write',
        'cache_read',
        'cost',
        'billed',
        'savings',
      ] as const) {
        const value = r[field];
        if (value != null) group[field] = (group[field] ?? 0) + value;
      }
    }
    ids.add(id);
    perGroup.set(key, ids);
    const hour = hours[duration - 1 - r.hour];
    if (hour) {
      hour.input += r.input ?? 0;
      hour.output += r.output ?? 0;
      hour.measured += r.measured;
    }
    requests += r.requests ?? 0;
    pricedRequests += r.priced_requests ?? 0;
    totalInput += r.input ?? 0;
    totalOutput += r.output ?? 0;
    totalCacheRead += r.cache_read ?? 0;
    totalCacheWrite += r.cache_write ?? 0;
    if (r.cost != null) {
      costSum += r.cost;
      hasPrice = true;
    }
    if (r.billed != null) billed = (billed ?? 0) + r.billed;
    if (r.savings != null) savings = (savings ?? 0) + r.savings;
  }
  const runs = seen.size;
  const priced = runs - missing.size;
  const measured = measuredIds.size;
  const known = knownIds.size;
  return {
    rows: [...groups.values()].sort((a, b) => b.runs - a.runs),
    hours,
    runs,
    measured,
    priced,
    known,
    totalInput,
    totalOutput,
    totalCacheWrite,
    totalCacheRead,
    billed,
    savings,
    requests,
    pricedRequests,
    totalCost: hasPrice ? costSum : null,
  };
}

export function defaultRun(runs: Run[]) {
  return (
    runs.find((r) => !r.captain && !r.retired && r.seq != null) ??
    runs.find((r) => !r.captain && r.items.length) ??
    runs[0]
  );
}

export function timelineEvents(runs: Run[]) {
  return runs
    .flatMap((run) =>
      [run.start, run.end].flatMap((time, index) =>
        time ? [{ run, time, end: index === 1 }] : []
      )
    )
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
}

export function formatDurationSeconds(
  startIso: string,
  endIso?: string | null
): string {
  if (!endIso) return 'Đang chạy';
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs)
    return '—';
  const totalSec = Math.round((endMs - startMs) / 1000);
  if (totalSec < 60) return `${totalSec} giây`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins} phút ${secs} giây` : `${mins} phút`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours} giờ ${remMins} phút` : `${hours} giờ`;
}
