import { useMind } from './useMind';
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
const panel = 'hm-card hm-stack';
const phases = ['setup', 'cleanup', 'dev'];
function ReplayMetrics({
  agent,
  bothPassed,
}: {
  agent: AgentReplay;
  bothPassed: boolean;
}) {
  const tr = useMind();
  const { comparison, arms } = agent;
  if (!arms.some((a) => a.metrics)) return null;
  const a = arms.find((arm) => arm.arm === 'A');
  const b = arms.find((arm) => arm.arm === 'B');
  const count = (n: number | null) => n?.toLocaleString(tr.locale) ?? '—';
  return (
    <div className="space-y-2">
      {a?.metrics && b?.metrics && (
        <div className="hm-metrics">
          {[
            [tr('Tokens'), count(a.metrics.tokens), count(b.metrics.tokens)],
            [
              tr('Time'),
              count(a.metrics.ms) + ' ms',
              count(b.metrics.ms) + ' ms',
            ],
            [
              tr('Estimated cost'),
              replayCost(a.metrics.usd, a.metrics.estimated, tr.locale),
              replayCost(b.metrics.usd, b.metrics.estimated, tr.locale),
            ],
            [tr('Edits'), a.edits ?? '—', b.edits ?? '—'],
            [
              tr('Blockers'),
              a.quality?.blockers ?? '—',
              b.quality?.blockers ?? '—',
            ],
          ].map(([label, first, last]) => (
            <div key={label}>
              <span>{label}</span>
              <strong>B · {last}</strong>
              <span>A · {first}</span>
            </div>
          ))}
        </div>
      )}
      <details open={!b?.metrics}>
        <summary>{tr('Detailed comparison')}</summary>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-base tabular-nums whitespace-nowrap">
            <thead className="text-low">
              <tr>
                {[
                  tr('Arm'),
                  tr('Tokens'),
                  tr('USD'),
                  tr('Time'),
                  tr('Edits / retries'),
                  tr('Diff'),
                  tr('Warnings / blockers'),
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
      </details>
      {comparison && bothPassed && (
        <p className="font-medium">
          {tr('B vs A ·')} {comparison.points > 0 ? '+' : ''}
          {comparison.points}{' '}
          {Math.abs(comparison.points) === 1 ? tr('point') : tr('points')} ·{' '}
          {comparison.eligible
            ? comparison.points >= 5
              ? tr('Efficiency win')
              : tr('Below win threshold')
            : comparison.cost === null
              ? tr('Comparable pricing unavailable')
              : tr('Outside efficiency limits')}
        </p>
      )}
      <details className="text-base text-low">
        <summary className="cursor-pointer">
          {tr('Token breakdown and scoring')}
        </summary>
        {arms.map(
          ({ arm, metrics: m }) =>
            m && (
              <p key={arm}>
                {arm} · {m.calls} {tr('requests ·')} {count(m.input)}{' '}
                {tr('input (including')} {count(m.cached)} {tr('cached) ·')}{' '}
                {count(m.output)} {tr('output')}
              </p>
            )
        )}
        <p>
          {tr(
            '≈ uses reference rates. A dash means unavailable. Edits count changed snapshots. Retries exclude the first edit. Static checks flag added debug statements, suppressions and unfinished work.'
          )}
        </p>
        <p>
          {tr(
            'Lower is better for tokens (20%), USD (20%), time (25%), retries (15%) and warnings (20%). Each gain uses the larger of A and B as the denominator. A blocker in B prevents activation.'
          )}
        </p>
        <p>
          {tr(
            'Efficiency requires comparable USD costs, no extra warnings, token and cost scores of at least −20 each, and a time score of at least −25.'
          )}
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
  initialChange,
}: {
  data: Snapshot;
  project: string;
  send: (body: object) => void;
  busy: boolean;
  initialChange: string;
}) {
  const tr = useMind();
  const repos = data.repos.filter((r) => r.project === project);
  const requested = data.changes.find(
    (c) =>
      c.project === project && c.id === initialChange && c.state === 'pending'
  );
  const [record, setRecord] = useState('');
  const [repoId, setRepo] = useState(
    requested && phases.includes(requested.kind) ? requested.target : ''
  );
  const [key, setKey] = useState('');
  const [change, setChange] = useState(initialChange);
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
  const missing = !!change && !proposal;
  const scripts = script || !selected || lifecycle;
  const records = history.filter((r) => !project || r.project === project);
  const shown = records.find((r) => r.id === record) ?? records[0];
  return (
    <>
      <details
        className="hm-card"
        open={!!initialChange || (!records.length && !!repo)}
      >
        <summary className="hm-launch">{tr('New test')}</summary>
        <div className="hm-stack">
          <h2 className="font-medium text-high">
            {tr('Project replay & lifecycle')}
          </h2>
          {!repo ? (
            <p className="text-low">
              {tr(
                'Select a project with a linked Git repository to replay a task.'
              )}
            </p>
          ) : (
            <form
              onChange={(e) => {
                if ((e.target as HTMLInputElement).name !== 'confirmReplay')
                  setConsent(false);
              }}
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (missing || (agent && !canRun)) return;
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
              {missing && (
                <div className="hm-note">
                  {requested && !selected
                    ? tr('Select a recorded execution to test the proposal.')
                    : tr(
                        'The proposal is no longer available for this selection.'
                      )}{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setChange('');
                      setConsent(false);
                    }}
                  >
                    {tr('Clear')}
                  </button>
                </div>
              )}
              <div className="grid gap-3 md:grid-cols-2">
                <label>
                  {tr('Repository')}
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
                  {tr('Recorded execution')}
                  <select
                    className={field}
                    value={selected ? key : ''}
                    onChange={(e) => {
                      setKey(e.target.value);
                      setChange(requested?.id ?? '');
                      setAgent(false);
                      setConsent(false);
                      setPaths('');
                      setLifecycle(false);
                    }}
                  >
                    <option value="">
                      {tr('Current HEAD · lifecycle only')}
                    </option>
                    {tasks.map((t) => (
                      <option
                        key={t.execution + t.issue}
                        value={t.execution + t.issue}
                      >
                        {t.card} · {t.before.slice(0, 8)} →{' '}
                        {t.after.slice(0, 8)} · {t.title}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {tr('Comparison')}
                  <select
                    className={field}
                    value={proposal?.id ?? ''}
                    onChange={(e) => {
                      setChange(e.target.value);
                      setConsent(false);
                    }}
                  >
                    <option value="">
                      {selected
                        ? tr('Recorded before vs after')
                        : tr('Current scripts')}
                    </option>
                    {pending.map((c) => (
                      <option key={c.id} value={c.id}>
                        {tr.status(c.kind)} ·{' '}
                        {phases.includes(c.kind) ? repo.name : c.target} ·{' '}
                        {c.time}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {tr('Offline runtime')}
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
                  {tr('Test file')} {(!selected || script) && tr('(optional)')}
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
                    {tr('Changed source file')}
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
                    {tr('Dev server port (optional)')}
                    <input
                      type="number"
                      min="1"
                      max="65535"
                      className={field}
                      value={port}
                      placeholder={tr('Check process for 3 seconds')}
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
                  {tr('Run agent workflow')}{' '}
                  {guidance
                    ? tr('· compare current and proposed guidance')
                    : tr('· start from original commit')}
                </label>
              )}
              {agent && (
                <div className="space-y-3 rounded border border-border p-base">
                  <p className="font-medium text-high">
                    {tr('Baseline → Plan → Edit → Test → Repair → Review')}
                  </p>
                  <div className="grid md:grid-cols-2 gap-3">
                    <label>
                      {tr('Inference route')}
                      <select
                        aria-label={tr('Inference route')}
                        className={field}
                        value={route}
                        onChange={(e) => {
                          setRoute(e.target.value);
                          setCli(false);
                          setConsent(false);
                        }}
                      >
                        <option value="ollama">{tr('Local Ollama')}</option>
                        <option value="hiverouter">{tr('HiveRouter')}</option>
                      </select>
                    </label>
                    {remote ? (
                      <label>
                        {tr('HiveRouter model')}
                        <select
                          aria-label={tr('HiveRouter model')}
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
                              ? tr('Loading models…')
                              : tr('Choose a model or Auto policy')}
                          </option>
                          {models.data?.map((id) => (
                            <option key={id}>{id}</option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <p className="self-end py-2">
                        {localModel ||
                          tr('Configure local Ollama or select HiveRouter.')}
                      </p>
                    )}
                  </div>
                  {remote && (
                    <div className="flex gap-2 text-base">
                      <button
                        type="button"
                        className="text-brand"
                        onClick={() => void models.refetch()}
                      >
                        {tr('Refresh models')}
                      </button>
                      {models.error
                        ? tr.error(models.error.message)
                        : models.data === null
                          ? tr('HiveRouter is unavailable.')
                          : null}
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
                      {tr(
                        'Run a Codex CLI session · requires a local CLI image and a Responses model'
                      )}
                    </label>
                  )}
                  <label className="block">
                    {tr('Editable files · one tracked path per line')}
                    <textarea
                      aria-label={tr('Editable files')}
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
                    <p className="text-base text-low">
                      {files.length}
                      {tr('/8 selected files · Up to')} {guidance ? 80 : 40}{' '}
                      {tr(
                        'requests. Codex can run commands and create up to 8 new source files. The selected files (1.5 MB total), test, command output and task context may be sent to the provider. Verification runs again in a clean container.'
                      )}
                    </p>
                  ) : (
                    <>
                      <p className="text-base text-low">
                        {files.length}
                        {tr('/8 files · Up to')} {guidance ? 10 : 5}{' '}
                        {tr(
                          'requests. Each retry runs on a clean snapshot. Only selected files or excerpts, task title, guidance and stage outcomes go to the model.'
                        )}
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
                        {tr(
                          'Include up to 2 KiB of failed test output. It may contain sensitive data.'
                        )}
                      </label>
                    </>
                  )}
                  {remote && (
                    <label className="flex gap-2 items-start">
                      <input
                        className="mt-1"
                        type="checkbox"
                        name="confirmReplay"
                        checked={consent}
                        onChange={(e) => setConsent(e.target.checked)}
                      />
                      {tr(
                        'Allow this run to send the selected code and task context through HiveRouter. Providers may be external.'
                      )}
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
                  {tr('Include configured lifecycle scripts')}
                </label>
              )}
              {scripts && (
                <details>
                  <summary className="cursor-pointer">
                    {tr('Inspect setup, dev, cleanup and archive scripts')}
                  </summary>
                  {(['setup', 'dev', 'cleanup', 'archive'] as const).map(
                    (k) => (
                      <div key={k}>
                        {tr.status(k)}
                        <pre className="whitespace-pre-wrap break-all">
                          {repo[k] || tr('Not configured')}
                        </pre>
                        {proposal?.kind === k && (
                          <pre className="whitespace-pre-wrap break-all text-brand">
                            B · {proposal.content}
                          </pre>
                        )}
                      </div>
                    )
                  )}
                </details>
              )}
              {guidance && !agent && (
                <p>
                  {localModel
                    ? tr('Two requests to') +
                      ' ' +
                      localModel +
                      tr(
                        ' on loopback. Each gets the card title, guidance and a source excerpt to propose one edit on the original commit.'
                      )
                    : tr(
                        'Configure a local Ollama benchmark model for guidance replay.'
                      )}
                </p>
              )}
              <p className="text-low text-base">
                {agent
                  ? tr('Edits stay in the sandbox.') + ' '
                  : script
                    ? tr('Both versions run on the same snapshot.') + ' '
                    : selected
                      ? tr(
                          'Both runs use the selected test from the final commit.'
                        ) + ' '
                      : ''}
                {tr(
                  'Each run uses a fresh offline Docker container with a copy of committed files. Dependencies must already be available.'
                )}
              </p>
              <button
                type="submit"
                disabled={
                  missing || busy || (agent ? !canRun : guidance && !localModel)
                }
                className="hm-primary"
              >
                {busy
                  ? tr('Running…')
                  : agent
                    ? tr('Run agent')
                    : selected
                      ? tr('Replay task')
                      : tr('Test lifecycle')}
              </button>
            </form>
          )}
        </div>
      </details>
      {!shown && (
        <p className="hm-card">
          {tr(
            'No tests yet. Start with a recorded task or check lifecycle scripts.'
          )}
        </p>
      )}
      {shown && (
        <div className="hm-split" data-detail={shown.id === record}>
          <div className="hm-choices">
            {records.map(({ id, time, report }) => (
              <button
                key={id}
                className="hm-entry"
                aria-pressed={shown.id === id}
                onClick={() => setRecord(id)}
              >
                <strong>{report.card || tr.status(report.mode)}</strong>
                <span>
                  {tr(replayVerdict(report.trials))} · {tr.time(time)}
                </span>
              </button>
            ))}
          </div>
          {[shown].map(({ id, time, revision, report: r }) => (
            <section className={panel} key={id}>
              <button className="hm-back" onClick={() => setRecord('')}>
                ← {tr('Back')}
              </button>
              <h3 className="font-medium text-high">
                {data.repos.find((x) => x.id === r.repo)?.name} · {r.card} ·{' '}
                {tr.status(r.mode)} {r.proposal}{' '}
                {revision && `· ${tr('Revision')} ${revision}`} ·{' '}
                {tr(replayVerdict(r.trials))}
              </h3>
              <p className="text-low text-base">
                {[...new Set(r.commits.map((c) => c.slice(0, 9)))].join(' → ')}{' '}
                ·{' '}
                {[
                  r.image.split('@')[0],
                  r.model,
                  r.source,
                  r.test,
                  tr.time(time),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {r.agent && (
                <div className="space-y-2">
                  <p>
                    {r.agent.codex && 'Codex CLI · '}
                    {r.agent.route} · {r.agent.requested} · {r.agent.calls}{' '}
                    {tr('requests')}
                  </p>
                  {!!r.agent.recoveries &&
                    r.agent.reservedRequests !== undefined && (
                      <p className="text-brand">
                        {tr('Recovered ·')} {r.agent.recoveries}{' '}
                        {tr('of 2 retries · 1 budget slot ·')}{' '}
                        {r.agent.reservedRequests}{' '}
                        {tr('requests reserved, including')}{' '}
                        {r.agent.reservedRequests - r.agent.calls}{' '}
                        {tr(
                          'from interrupted work. Scores use completed arms only.'
                        )}
                      </p>
                    )}
                  {r.agent.baseline && (
                    <p className="text-low">
                      {tr('Original run ·')}{' '}
                      {r.agent.baseline
                        .filter((t) => t.status !== 'Not configured')
                        .map(
                          (t) => tr.status(t.task) + ' ' + tr.status(t.status)
                        )
                        .join(' · ')}
                    </p>
                  )}
                  <ReplayMetrics
                    agent={r.agent}
                    bothPassed={replayVerdict(r.trials) === 'Both passed'}
                  />
                  <details>
                    <summary>{tr('Files and agent steps')}</summary>{' '}
                    {r.agent.arms.map((arm) => (
                      <div key={arm.arm} className="space-y-1">
                        <p>
                          {arm.arm} ·{' '}
                          {arm.changed.join(', ') || tr('No edits applied')}{' '}
                          {tr('· Review ·')} {tr.status(arm.review)}
                        </p>
                        {!!arm.created?.length && (
                          <p>
                            {tr('Created ·')} {arm.created.join(', ')}
                          </p>
                        )}
                        <div className="flex flex-wrap gap-2 text-base">
                          {arm.steps.map((step, i) => (
                            <span
                              key={i}
                              className={
                                'rounded bg-secondary px-2 py-1 ' +
                                (step.passed === false
                                  ? 'text-error'
                                  : 'text-low')
                              }
                            >
                              {tr.status(step.action)}{' '}
                              {step.passed === false
                                ? tr('Fail')
                                : step.passed
                                  ? tr('Pass')
                                  : ''}{' '}
                              · {step.ms} ms
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </details>{' '}
                </div>
              )}
              <details>
                <summary>{tr('Stage results')}</summary>
                <table className="w-full text-left">
                  <thead>
                    <tr>
                      <th>{tr('Stage')}</th>
                      <th>A</th>
                      {r.commits.length > 1 && <th>B</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {r.trials
                      .filter((t) => t.arm === 'A')
                      .map((a) => (
                        <tr key={a.task}>
                          <td>{tr.status(a.task)}</td>
                          {r.trials
                            .filter((t) => t.task === a.task)
                            .map((t) => (
                              <td
                                key={t.arm}
                                className={t.passed ? '' : 'text-error'}
                              >
                                {tr.status(t.status)}
                                {t.ms > 0 ? ' · ' + t.ms + ' ms' : ''}
                              </td>
                            ))}
                        </tr>
                      ))}
                  </tbody>
                </table>
              </details>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
