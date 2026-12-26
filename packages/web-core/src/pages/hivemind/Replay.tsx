import { useState } from 'react';
import { replayVerdict, type Snapshot } from './model';

const field =
  'rounded border border-border bg-secondary text-normal p-2 min-w-0 w-full';
const panel = 'rounded border border-border bg-panel p-base space-y-3';
const phases = ['setup', 'cleanup', 'dev'];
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
                  source: guidance ? source.trim() : '',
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
                  onChange={(e) => setChange(e.target.value)}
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
                  onChange={(e) => setRuntime(e.target.value)}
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
                  onChange={(e) => setTest(e.target.value)}
                  required={!!selected && !script}
                />
              </label>
              {guidance && (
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
              <label className="flex gap-2">
                <input
                  type="checkbox"
                  checked={lifecycle}
                  onChange={(e) => setLifecycle(e.target.checked)}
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
            {guidance && (
              <p>
                {localModel
                  ? 'Two requests to ' +
                    localModel +
                    ' on loopback. Each gets the card title, guidance and a source excerpt to propose one edit on the original commit.'
                  : 'Configure a local Ollama benchmark model for guidance replay.'}
              </p>
            )}
            <p className="text-low text-sm">
              {script
                ? 'Both versions run on the same snapshot. '
                : selected
                  ? 'Both runs use the selected test from the final commit. '
                  : ''}
              Each run uses a fresh offline Docker container with a copy of
              committed files. Dependencies must already be available.
            </p>
            <button
              disabled={busy || (guidance && !localModel)}
              className="rounded bg-brand px-3 py-1.5 font-medium text-white disabled:opacity-50"
            >
              {busy ? 'Running…' : selected ? 'Replay task' : 'Test lifecycle'}
            </button>
          </form>
        )}
      </section>
      {records.map(({ id, time, report: r }) => (
        <section className={panel} key={id}>
          <h3 className="font-medium text-high">
            {data.repos.find((x) => x.id === r.repo)?.name} · {r.card} ·{' '}
            {r.mode} {r.proposal} · {replayVerdict(r.trials)}
          </h3>
          <p className="text-low text-sm">
            {[...new Set(r.commits.map((c) => c.slice(0, 9)))].join(' → ')} ·{' '}
            {[r.image.split('@')[0], r.model, r.source, r.test, time + ' UTC']
              .filter(Boolean)
              .join(' · ')}
          </p>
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
