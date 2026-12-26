import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';

export type Run = {
  id: string;
  project: string;
  card: string;
  executor: string;
  status: string;
  evidence?: string;
  verdict: string;
  check: string;
  revision: number;
  time: string;
};
export type Proposal = {
  id: string;
  project: string;
  kind: string;
  target: string;
  content: string;
  job?: string | null;
  basis?: string;
  base: string;
  state: string;
  time: string;
};
export type Repo = {
  project: string;
  id: string;
  name: string;
  setup: string | null;
  cleanup: string | null;
  dev: string | null;
};
export type Snapshot = {
  benchmarkModel: string | null;
  benchmarks: Benchmark[];
  canShare: boolean;
  projects: {
    benchmarkRoute: string | null;
    sharing: boolean;
    id: string;
    name: string;
    enabled: boolean;
    prompt: string;
  }[];
  repos: Repo[];
  skills: {
    target: string;
    version: string;
    base: string;
    enabled: boolean;
    roles: string[];
    boards: string[];
    clis: string[];
  }[];
  notes: { project: string; check: string; content: string | null }[];
  runs: Run[];
  changes: Proposal[];
  history: { id: string; time: string; state: string }[];
};
export async function request<T>(body?: object): Promise<T> {
  const response = await makeLocalApiRequest(
    '/api/hivemind',
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {}
  );
  const result = await response.json();
  if (!response.ok || !result.success)
    throw new Error(result.message || 'Could not load HiveMind');
  return result.data;
}
export const hiveQuery = {
  queryKey: ['hivemind'],
  queryFn: () => request<Snapshot>(),
  staleTime: 30000,
};
export function performanceBy(runs: Run[], field: 'check' | 'executor') {
  const groups = new Map<string, Map<string, Run>>();
  for (const run of runs) {
    const key = run[field];
    if (!key || run.verdict === 'unknown') continue;
    const cards = groups.get(key) ?? new Map<string, Run>();
    const id = run.project + '/' + run.card;
    if (!cards.has(id)) cards.set(id, run);
    groups.set(key, cards);
  }
  return Array.from(groups, ([name, cards]) => ({
    name,
    total: cards.size,
    passed: Array.from(cards.values()).filter((r) => r.verdict === 'pass')
      .length,
  }));
}

export async function pendingCount() {
  const response = await makeLocalApiRequest('/api/hivemind/count');
  if (!response.ok) return 0;
  return (await response.json()).data as number;
}

export type Benchmark = {
  change: string;
  model: string;
  suite: string;
  time: string;
  trials: { task: string; arm: 'A' | 'B'; passed: boolean; ms: number }[];
};

export function summarize(trials: Benchmark['trials']) {
  const pairs = new Map<string, Partial<Record<'A' | 'B', boolean>>>();
  for (const t of trials) {
    const pair = pairs.get(t.task) ?? {};
    if (pair[t.arm] !== undefined) return 'Incomplete';
    pair[t.arm] = t.passed;
    pairs.set(t.task, pair);
  }
  if (!pairs.size || trials.length !== 2 * pairs.size) return 'Incomplete';
  if (!trials.some((trial) => trial.passed)) return 'Neither passed';
  if ([...pairs.values()].some((p) => p.A && !p.B)) return 'Regression';
  return [...pairs.values()].some((p) => !p.A && p.B)
    ? 'Improved on this suite'
    : 'Tie';
}
