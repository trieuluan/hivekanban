import type { Measurement, Run } from '@/shared/hooks/useOperations';

export function summarize(rows: Measurement[]) {
  const groups = new Map<string, Measurement>();
  const hours = Array.from({ length: 24 }, (_, i) => ({
    hour: 23 - i,
    input: 0,
    output: 0,
    measured: 0,
  }));
  let measured = 0,
    priced = 0,
    known = 0,
    runs = 0,
    totalInput = 0,
    totalOutput = 0,
    totalCacheWrite = 0,
    costSum = 0;

  for (const r of rows) {
    const key = JSON.stringify([r.model, r.source]);
    const group = groups.get(key);
    if (!group) groups.set(key, { ...r });
    else {
      for (const field of ['runs', 'measured', 'priced'] as const)
        group[field] += r[field];
      for (const field of ['input', 'output', 'cache_write', 'cost'] as const)
        if (r[field] != null) group[field] = (group[field] ?? 0) + r[field];
    }
    const hour = hours[23 - r.hour];
    if (hour) {
      hour.input += r.input ?? 0;
      hour.output += r.output ?? 0;
      hour.measured += r.measured;
    }
    runs += r.runs;
    measured += r.measured;
    priced += r.priced;
    totalInput += r.input ?? 0;
    totalOutput += r.output ?? 0;
    totalCacheWrite += r.cache_write ?? 0;
    if (r.cost != null) costSum += r.cost;
    if (r.model) known += r.runs;
  }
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
    totalCost: priced > 0 ? costSum : null,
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
