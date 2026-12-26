import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  replayCost,
  type AgentReplay,
  replayModels,
  replayVerdict,
  type Snapshot,
} from './model';

const field =
  'rounded border border-border bg-secondary text-normal p-2 min-w-0 w-full';
const panel = 'rounded border border-border bg-panel p-base space-y-3';
const phases = ['setup', 'cleanup', 'dev'];
function ReplayMetrics({
  agent,
  bothPassed,
}: {
  agent: AgentReplay;
  bothPassed: boolean;
}) {
  const { comparison, arms } = agent;
  if (!arms.some((a) => a.metrics)) return null;
  const count = (n: number | null) => n?.toLocaleString() ?? '—';
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm tabular-nums whitespace-nowrap">
          <thead className="text-low">
            <tr>
              {[
                'Arm',
                'Tokens',
                'USD',
                'Time',
                'Edits / retries',
                'Diff',
                'Warnings / blockers',
              ].map((label) => (
                <th key={label} className="pr-3 py-1">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {arms.map(
              ({ arm, metrics: m, quality: q, order, edits, revisions }) =>
                m && (
                  <tr key={arm} className="border-t border-border">
                    <th className="pr-3 py-2">
                      {arm} · #{order}
                    </th>
                    <td className="pr-3">{count(m.tokens)}</td>
                    <td className="pr-3">{replayCost(m.usd, m.estimated)}</td>
                    <td className="pr-3">{(m.ms / 1000).toFixed(1)} s</td>
                    <td className="pr-3">
                      {edits} / {revisions}
                    </td>
                    <td className="pr-3">
                      {q ? '+' + q.added + ' / −' + q.removed : '—'}
                    </td>
                    <td className={q?.blockers ? 'text-error' : ''}>
                      {q ? q.warnings + ' / ' + q.blockers : '—'}
                    </td>
                  </tr>
                )
            )}
          </tbody>
        </table>
      </div>
      {comparison && bothPassed && (
        <p className="font-medium">
          B vs A · {comparison.points > 0 ? '+' : ''}
          {comparison.points}{' '}
          {Math.abs(comparison.points) === 1 ? 'point' : 'points'} ·{' '}
          {comparison.eligible
            ? comparison.points >= 5
              ? 'Efficiency win'
              : 'Below win threshold'
            : comparison.cost === null
              ? 'Comparable pricing unavailable'
              : 'Outside efficiency limits'}
        </p>
      )}
      <details className="text-sm text-low">
        <summary className="cursor-pointer">
          Token breakdown and scoring
        </summary>
        {arms.map(
          ({ arm, metrics: m }) =>
            m && (
              <p key={arm}>
                {arm} · {m.calls} requests · {count(m.input)} input (including{' '}
                {count(m.cached)} cached) · {count(m.output)} output
              </p>
            )
        )}
        <p>
          ≈ uses reference rates. A dash means unavailable. Edits count changed
          snapshots. Retries exclude the first edit. Static checks flag added
          debug statements, suppressions and unfinished work.
        </p>
        <p>
          Lower is better for tokens (20%), USD (20%), time (25%), retries (15%)
          and warnings (20%). Each gain uses the larger of A and B as the
          denominator. A blocker in B prevents activation.
        </p>
        <p>
          Efficiency requires comparable USD costs, no extra warnings, token and
          cost scores of at least −20 each, and a time score of at least −25.
        </p>
      </details>
    </div>
  );
}

export function Replay({
  data,
  project,
  send,
  busy,
}: {
  data: Snapshot;
  project: string;
  send: (body: object) => void;
  busy: boolean;
}) {
  const repos = data.repos.filter((r) => r.project === project);
  const [repoId, setRepo] = useState('');
  const [key, setKey] = useState('');
  const [change, setChange] = useState('');
  const [test, setTest] = useState('');
  const [agentEnabled, setAgent] = useState(false);
  const [cli, setCli] = useState(false);
  const [route, setRoute] = useState('ollama');
  const [routerModel, setRouterModel] = useState('');
  const [paths, setPaths] = useState('');
  const [consent, setConsent] = useState(false);
  const [diagnostics, setDiagnostics] = useState(false);
  const [source, setSource] = useState('');
  const [runtime, setRuntime] = useState('node');
  const [lifecycle, setLifecycle] = useState(false);
  const [port, setPort] = useState('');
  const repo = repos.find((r) => r.id === repoId) ?? repos[0];
  const { history, sources, localModel } = data.replay;
  const tasks = sources.filter(
    (r) => r.project === project && r.repo === repo?.id
  );
  const selected = tasks.find((t) => t.execution + t.issue === key);
  const pending = data.changes.filter(
    (c) =>
      c.project === project &&
      c.state === 'pending' &&
      (phases.includes(c.kind) ? c.target === repo?.id : !!selected)
  );
  const proposal = pending.find((c) => c.id === change);
  const script = !!proposal && phases.includes(proposal.kind);
  const guidance = !!proposal && !script;
  const agent = agentEnabled && !!selected && !script;
  const remote = agent && route === 'hiverouter';
  const codex = remote && cli && runtime === 'node';
  const models = useQuery({
    queryKey: ['hivemind', 'replay-models'],
    queryFn: replayModels,
    enabled: remote,
    retry: false,
    staleTime: 60000,
  });
  const files = paths
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const model = remote ? routerModel : localModel;
  const canRun =
    !!model &&
    files.length > 0 &&
    files.length <= 8 &&
    (!remote ||
      (consent &&
        !models.error &&
        !models.isFetching &&
        models.data?.includes(routerModel)));
  const scripts = script || !selected || lifecycle;
  const records = history.filter((r) => !project || r.project === project);
  return (
    <>
      <section className={panel}>
        <h2 className="font-medium text-high">Project replay & lifecycle</h2>
        {!repo ? (
          <p className="text-low">
            Select a project with a linked Git repository to replay a task.
          </p>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (agent && !canRun) return;
              setConsent(false);
              send({
                action: 'replay',
                input: {
                  project,
                  repo: repo.id,
                  issue: selected?.issue ?? null,
                  execution: selected?.execution ?? null,
                  change: proposal?.id ?? null,
                  test: test.trim(),
                  runtime,
                  agent: agent
                    ? {
                        route,
                        model,
                        files,
                        consent: remote && consent,
                        codex,
                        diagnostics: !codex && diagnostics,
                      }
                    : null,
                  source: guidance && !agent ? source.trim() : '',
                  port: scripts ? Number(port) : 0,
                  lifecycle: scripts,
                },
              });
            }}
          >
            <div className="grid gap-3 md:grid-cols-2">
              <label>
                Repository
                <select
                  className={field}
                  value={repo.id}
                  onChange={(e) => {
                    setRepo(e.target.value);
                    setKey('');
                    setChange('');
                    setAgent(false);
                    setConsent(false);
                    setPaths('');
                    setTest('');
                    setSource('');
                    setLifecycle(false);
                  }}
                >
                  {repos.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Recorded execution
                <select
                  className={field}
                  value={selected ? key : ''}
                  onChange={(e) => {
                    setKey(e.target.value);
                    setChange('');
                    setAgent(false);
                    setConsent(false);
                    setPaths('');
                    setLifecycle(false);
                  }}
                >
                  <option value="">Current HEAD · lifecycle only</option>
                  {tasks.map((t) => (
                    <option
                      key={t.execution + t.issue}
                      value={t.execution + t.issue}
                    >
                      {t.card} · {t.before.slice(0, 8)} → {t.after.slice(0, 8)}{' '}
                      · {t.title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Comparison
                <select
                  className={field}
                  value={proposal?.id ?? ''}
                  onChange={(e) => {
                    setChange(e.target.value);
                    setConsent(false);
                  }}
                >
                  <option value="">
                    {selected ? 'Recorded before vs after' : 'Current scripts'}
                  </option>
                  {pending.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.kind} ·{' '}
                      {phases.includes(c.kind) ? repo.name : c.target} ·{' '}
                      {c.time}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Offline runtime
                <select
                  className={field}
                  value={runtime}
                  onChange={(e) => {
                    setRuntime(e.target.value);
                    setConsent(false);
                    setCli(false);
                  }}
                >
                  <option value="node">Node 22 · node --test</option>
                  <option value="python">Python 3.13 · unittest</option>
                </select>
              </label>
              <label>
                Test file {(!selected || script) && '(optional)'}
                <input
                  className={field}
                  value={test}
                  placeholder={
                    runtime === 'node'
                      ? 'src/example.test.js'
                      : 'tests/test_example.py'
                  }
                  onChange={(e) => {
                    setTest(e.target.value);
                    setConsent(false);
                  }}
                  required={!!selected && !script}
                />
              </label>
              {guidance && !agent && (
                <label>
                  Changed source file
                  <input
                    className={field}
                    value={source}
                    required
                    onChange={(e) => setSource(e.target.value)}
                  />
                </label>
              )}
              {scripts && (
                <label>
                  Dev server port (optional)
                  <input
                    type="number"
                    min="1"
                    max="65535"
                    className={field}
                    value={port}
                    placeholder="Check process for 3 seconds"
                    onChange={(e) => setPort(e.target.value)}
                  />
                </label>
              )}
            </div>
            {selected && (
              <p>
                {selected.card} · {selected.title}
              </p>
            )}
            {selected && !script && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={agentEnabled}
                  onChange={(e) => {
                    setAgent(e.target.checked);
                    setConsent(false);
                  }}
                />
                Run agent workflow{' '}
                {guidance
                  ? '· compare current and proposed guidance'
                  : '· start from original commit'}
              </label>
            )}
            {agent && (
              <div className="space-y-3 rounded border border-border p-base">
                <p className="font-medium text-high">
                  Baseline → Plan → Edit → Test → Repair → Review
                </p>
                <div className="grid md:grid-cols-2 gap-3">
                  <label>
                    Inference route
                    <select
                      aria-label="Inference route"
                      className={field}
                      value={route}
                      onChange={(e) => {
                        setRoute(e.target.value);
                        setCli(false);
                        setConsent(false);
                      }}
                    >
                      <option value="ollama">Local Ollama</option>
                      <option value="hiverouter">HiveRouter</option>
                    </select>
                  </label>
                  {remote ? (
                    <label>
                      HiveRouter model
                      <select
                        aria-label="HiveRouter model"
                        className={field}
                        required
                        value={routerModel}
                        onChange={(e) => {
                          setRouterModel(e.target.value);
                          setConsent(false);
                        }}
                      >
                        <option value="">
                          {models.isFetching
                            ? 'Loading models…'
                            : 'Choose a model or Auto policy'}
                        </option>
                        {models.data?.map((id) => (
                          <option key={id}>{id}</option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <p className="self-end py-2">
                      {localModel ||
                        'Configure local Ollama or select HiveRouter.'}
                    </p>
                  )}
                </div>
                {remote && (
                  <div className="flex gap-2 text-sm">
                    <button
                      type="button"
                      className="text-brand"
                      onClick={() => void models.refetch()}
                    >
                      Refresh models
                    </button>
                    {models.error?.message ??
                      (models.data === null
                        ? 'HiveRouter is unavailable.'
                        : null)}
                  </div>
                )}
                {remote && runtime === 'node' && (
                  <label className="flex gap-2 items-center">
                    <input
                      type="checkbox"
                      checked={cli}
                      onChange={(e) => {
                        setCli(e.target.checked);
                        setConsent(false);
                      }}
                    />
                    Run a Codex CLI session · requires a local CLI image and a
                    Responses model
                  </label>
                )}
                <label className="block">
                  Editable files · one tracked path per line
                  <textarea
                    aria-label="Editable files"
                    className={field + ' font-mono'}
                    rows={3}
                    required
                    placeholder={'src/math.js\nsrc/format.js'}
                    value={paths}
                    onChange={(e) => {
                      setPaths(e.target.value);
                      setConsent(false);
                    }}
                  />
                </label>
                {codex ? (
                  <p className="text-sm text-low">
                    {files.length}/8 selected files · Up to {guidance ? 80 : 40}{' '}
                    requests. Codex can run commands and create up to 8 new
                    source files. The selected files (1.5 MB total), test,
                    command output and task context may be sent to the provider.
                    Verification runs again in a clean container.
                  </p>
                ) : (
                  <>
                    <p className="text-sm text-low">
                      {files.length}/8 files · Up to {guidance ? 10 : 5}{' '}
                      requests. Each retry runs on a clean snapshot. Only
                      selected files or excerpts, task title, guidance and stage
                      outcomes go to the model.
                    </p>
                    <label className="flex gap-2 items-center">
                      <input
                        type="checkbox"
                        checked={diagnostics}
                        onChange={(e) => {
                          setDiagnostics(e.target.checked);
                          setConsent(false);
                        }}
                      />
                      Include up to 2 KiB of failed test output. It may contain
                      sensitive data.
                    </label>
                  </>
                )}
                {remote && (
                  <label className="flex gap-2 items-start">
                    <input
                      className="mt-1"
                      type="checkbox"
                      checked={consent}
                      onChange={(e) => setConsent(e.target.checked)}
                    />
                    Allow this run to send the selected code and task context
                    through HiveRouter. Providers may be external.
                  </label>
                )}
              </div>
            )}
            {selected && !script && (
              <label className="flex gap-2">
                <input
                  type="checkbox"
                  checked={lifecycle}
                  onChange={(e) => {
                    setLifecycle(e.target.checked);
                    setConsent(false);
                  }}
                />
                Include configured lifecycle scripts
              </label>
            )}
            {scripts && (
              <details>
                <summary className="cursor-pointer">
                  Inspect setup, dev, cleanup and archive scripts
                </summary>
                {(['setup', 'dev', 'cleanup', 'archive'] as const).map((k) => (
                  <div key={k}>
                    {k}
                    <pre className="whitespace-pre-wrap break-all">
                      {repo[k] || 'Not configured'}
                    </pre>
                    {proposal?.kind === k && (
                      <pre className="whitespace-pre-wrap break-all text-brand">
                        B · {proposal.content}
                      </pre>
                    )}
                  </div>
                ))}
              </details>
            )}
            {guidance && !agent && (
              <p>
                {localModel
                  ? 'Two requests to ' +
                    localModel +
                    ' on loopback. Each gets the card title, guidance and a source excerpt to propose one edit on the original commit.'
                  : 'Configure a local Ollama benchmark model for guidance replay.'}
              </p>
            )}
            <p className="text-low text-sm">
              {agent
                ? 'Edits stay in the sandbox. '
                : script
                  ? 'Both versions run on the same snapshot. '
                  : selected
                    ? 'Both runs use the selected test from the final commit. '
                    : ''}
              Each run uses a fresh offline Docker container with a copy of
              committed files. Dependencies must already be available.
            </p>
            <button
              type="submit"
              disabled={busy || (agent ? !canRun : guidance && !localModel)}
              className="rounded bg-brand px-3 py-1.5 font-medium text-white disabled:opacity-50"
            >
              {busy
                ? 'Running…'
                : agent
                  ? 'Run agent'
                  : selected
                    ? 'Replay task'
                    : 'Test lifecycle'}
            </button>
          </form>
        )}
      </section>
      {records.map(({ id, time, revision, report: r }) => (
        <section className={panel} key={id}>
          <h3 className="font-medium text-high">
            {data.repos.find((x) => x.id === r.repo)?.name} · {r.card} ·{' '}
            {r.mode} {r.proposal} {revision && `· Revision ${revision}`} ·{' '}
            {replayVerdict(r.trials)}
          </h3>
          <p className="text-low text-sm">
            {[...new Set(r.commits.map((c) => c.slice(0, 9)))].join(' → ')} ·{' '}
            {[r.image.split('@')[0], r.model, r.source, r.test, time + ' UTC']
              .filter(Boolean)
              .join(' · ')}
          </p>
          {r.agent && (
            <div className="space-y-2">
              <p>
                {r.agent.codex && 'Codex CLI · '}
                {r.agent.route} · {r.agent.requested} · {r.agent.calls} requests
              </p>
              {!!r.agent.recoveries &&
                r.agent.reservedRequests !== undefined && (
                  <p className="text-brand">
                    Recovered · {r.agent.recoveries} of 2 retries · 1 budget
                    slot · {r.agent.reservedRequests} requests reserved,
                    including {r.agent.reservedRequests - r.agent.calls} from
                    interrupted work. Scores use completed arms only.
                  </p>
                )}
              {r.agent.baseline && (
                <p className="text-low">
                  Original run ·{' '}
                  {r.agent.baseline
                    .filter((t) => t.status !== 'Not configured')
                    .map((t) => t.task + ' ' + t.status)
                    .join(' · ')}
                </p>
              )}
              <ReplayMetrics
                agent={r.agent}
                bothPassed={replayVerdict(r.trials) === 'Both passed'}
              />
              {r.agent.arms.map((arm) => (
                <div key={arm.arm} className="space-y-1">
                  <p>
                    {arm.arm} · {arm.changed.join(', ') || 'No edits applied'} ·
                    Review · {arm.review}
                  </p>
                  {!!arm.created?.length && (
                    <p>Created · {arm.created.join(', ')}</p>
                  )}
                  <div className="flex flex-wrap gap-2 text-sm">
                    {arm.steps.map((step, i) => (
                      <span
                        key={i}
                        className={
                          'rounded bg-secondary px-2 py-1 ' +
                          (step.passed === false ? 'text-error' : 'text-low')
                        }
                      >
                        {step.action}{' '}
                        {step.passed === false
                          ? 'failed'
                          : step.passed
                            ? 'passed'
                            : ''}{' '}
                        · {step.ms} ms
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
          <table className="w-full text-left">
            <thead>
              <tr>
                <th>Stage</th>
                <th>A</th>
                {r.commits.length > 1 && <th>B</th>}
              </tr>
            </thead>
            <tbody>
              {r.trials
                .filter((t) => t.arm === 'A')
                .map((a) => (
                  <tr key={a.task}>
                    <td>{a.task}</td>
                    {r.trials
                      .filter((t) => t.task === a.task)
                      .map((t) => (
                        <td
                          key={t.arm}
                          className={t.passed ? '' : 'text-error'}
                        >
                          {t.status}
                          {t.ms > 0 ? ' · ' + t.ms + ' ms' : ''}
                        </td>
                      ))}
                  </tr>
                ))}
            </tbody>
          </table>
        </section>
      ))}
    </>
  );
}
