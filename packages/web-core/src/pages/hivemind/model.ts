import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';

export type Run = {
  inheritedReport?: boolean;
  observation?: {
    partial?: boolean;
    state?: string | null;
    revision: string[];
    reason: string;
    checks: {
      directory: string;
      command: string;
      state: string;
      confirmedFailure?: boolean | null;
    }[];
  } | null;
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
  trustState?: 'trusted' | 'no_git' | 'unavailable' | 'changed' | 'pending';
  path?: string;
  project: string;
  id: string;
  name: string;
  setup: string | null;
  cleanup: string | null;
  archive: string | null;
  dev: string | null;
};
export type Snapshot = {
  policies?: string[] | null;
  checks?: string[];
  automation: {
    reviews?: {
      project: string;
      parent: string;
      model: string;
      status: string;
      analysis: string | null;
      metrics: {
        tokens: number | null;
        usd: number | null;
        estimated: boolean;
        ms: number;
      } | null;
    }[];
    refinements?: {
      parent: string;
      child: string | null;
      depth: number;
      strategy: string | null;
      diagnosis: string;
    }[];
    trials: {
      revision?: number | null;
      project: string;
      card: string;
      test: string | null;
      outcome: string;
      reason: string;
      stage: string;
      budgeted: boolean;
    }[];
    settings: {
      project: string;
      route: string;
      model: string;
      limit?: number;
      used: number;
      modelReview?: boolean;
      reviewSlot?: number | null;
      nextSlot?: number | null;
    }[];
    results: {
      id: string;
      reason: string | null;
      samples: number;
      wins: number;
      last: string | null;
    }[];
    cli: boolean;
  };
  replay: ReplayData;
  benchmarkModel: string | null;
  benchmarks: Benchmark[];
  canShare: boolean;
  managedRouter?: boolean;
  routerReady?: boolean;
  feedbackReady?: boolean;
  keyReady?: boolean;
  observationDefault?: boolean;
  projects: {
    learningConfigured?: boolean;
    observation?: boolean | null;
    trusted?: number;
    configured?: boolean;
    waiting?: string | null;
    benchmarkRoute: string | null;
    sharing: boolean;
    feedbackPending?: number;
    feedbackSent?: number;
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
  checking?: { id: string; project: string; card: string }[];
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

type ReplaySource = {
  issue: string;
  execution: string;
  repo: string;
  project: string;
  card: string;
  title: string;
  before: string;
  after: string;
};
export type ReplayStage = {
  arm: 'A' | 'B';
  task: string;
  passed: boolean;
  status: string;
  ms: number;
};
export type ReplayData = {
  sources: ReplaySource[];
  localModel: string | null;
  history: {
    id: string;
    revision?: number | null;
    project: string;
    time: string;
    report: {
      repo?: string;
      agent?: AgentReplay | null;
      mode: string;
      card: string;
      image: string;
      commits: string[];
      test: string;
      model: string | null;
      source: string;
      proposal: string | null;
      trials: ReplayStage[];
    };
  }[];
};

export function replayVerdict(rows: ReplayStage[]) {
  if (rows.filter((t) => t.status === 'Invalid edit').length === 2)
    return 'No valid edits';
  const verified = rows.filter(
    (t) => t.task === 'Verification' && t.status === 'Passed'
  );
  const bad = rows.some((t) => !t.passed);
  if (!rows.some((t) => t.arm === 'B')) return bad ? 'Failed' : 'Completed';
  const passes = (arm: string) => rows.every((t) => t.arm !== arm || t.passed);
  if (passes('A') && !passes('B')) return 'Regression';
  if (!passes('B')) return 'Both failed';
  if (!passes('A')) return 'B passed';
  return verified.length === 2 ? 'Both passed' : 'Scripts completed';
}

export function replayCost(
  usd: number | null,
  estimated: boolean,
  locale = 'en-US'
) {
  if (usd === null) return '—';
  const tiny = usd > 0 && usd < 0.0001;
  const value =
    (tiny ? '<' : '') +
    (tiny ? 0.0001 : usd).toLocaleString(locale, {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 4,
      maximumFractionDigits: 4,
    });
  return estimated ? '≈ ' + value : value;
}

export type AgentReplay = {
  comparison?: {
    points: number;
    eligible: boolean;
    cost: number | null;
  } | null;
  codex?: boolean;
  baseline?: ReplayStage[];
  route: string;
  requested: string;
  calls: number;
  recoveries?: number;
  reservedRequests?: number;
  arms: {
    arm: string;
    order?: number;
    edits?: number;
    revisions?: number;
    quality?: {
      added: number;
      removed: number;
      blockers: number;
      warnings: number;
    } | null;
    metrics?: {
      calls: number;
      ms: number;
      tokens: number | null;
      input: number | null;
      output: number | null;
      cached: number | null;
      usd: number | null;
      estimated: boolean;
    };
    changed: string[];
    created?: string[];
    review: string;
    steps: { action: string; ms: number; passed?: boolean; files?: string[] }[];
  }[];
};

export async function replayModels(): Promise<string[] | null> {
  const response = await makeLocalApiRequest('/api/hivemind/replay-models', {});
  const result = await response.json();
  if (!result.success && result.message === 'HiveRouter is unavailable.')
    return null;
  if (!response.ok || !result.success)
    throw new Error(result.message || 'Unable to load HiveRouter models.');
  return result.data;
}

export function benchmarkOptions(models: string[] | null | undefined) {
  const auto = models?.filter((m) => m.startsWith('auto/')) ?? [];
  const direct =
    models?.filter((m) => m !== 'auto' && !m.startsWith('auto/')) ?? [];
  const preferred =
    auto.find((m) => m === 'auto/balanced') ??
    (auto.length === 1 ? auto[0] : '');
  return { auto, direct, preferred };
}
