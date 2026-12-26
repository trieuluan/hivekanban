import { FullAuto } from './FullAuto';
import { Replay } from './Replay';
import { pluginsApi } from '@/shared/dialogs/settings/settings/plugins/pluginsApi';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BrainIcon, ArrowClockwiseIcon } from '@phosphor-icons/react';
import {
  hiveQuery,
  performanceBy,
  summarize,
  request,
  type Proposal,
  type Run,
  type Snapshot,
} from './model';

const tabs = [
  'Overview',
  'Inbox',
  'Experiences',
  'Memories',
  'Skills',
  'Prompts',
  'Commands',
  'Agent Performance',
  'Benchmarks',
  'History & Rollback',
];
const box = 'rounded border border-border bg-panel p-base space-y-2';
const button =
  'rounded border border-border bg-secondary px-3 py-1.5 hover:text-high hover:border-brand disabled:opacity-50';
const primary =
  'rounded bg-brand text-white px-3 py-1.5 font-medium disabled:opacity-50';
const input =
  'rounded border border-border bg-secondary text-normal p-2 max-w-full';
const muted = 'text-low text-sm';
type Send = (body: object) => void;
function Evidence({
  run,
  send,
  enabled,
}: {
  run: Run;
  send: Send;
  enabled: boolean;
}) {
  const [check, setCheck] = useState(run.check || 'cargo test');
  return (
    <div className={box}>
      <div className="flex items-center gap-2 flex-wrap">
        <b className="text-high">{run.card}</b>
        <span>{run.executor}</span>
        <span className={muted}>
          {run.time} UTC · Process {run.status}
        </span>
        <span className="ml-auto font-ibm-plex-mono">
          {run.check} · {run.verdict}{' '}
          {run.revision > 0 &&
            ' · ' + (run.evidence === 'test' ? 'Crew verification' : 'Owner')}
        </span>
      </div>
      {enabled && (
        <div className="flex flex-wrap items-center gap-2">
          Report verified test
          <select
            aria-label="Test command"
            className={input}
            value={check}
            onChange={(e) => setCheck(e.target.value)}
          >
            {[
              'cargo test',
              'pnpm run check',
              'npm test',
              'pytest',
              'cargo check',
              'pnpm check',
              'python3 -m pytest -q',
              'Crew verification',
            ].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          {['pass', 'fail', 'unknown'].map((verdict) => (
            <button
              key={verdict}
              className={button}
              onClick={() =>
                send({
                  action: 'verify',
                  id: run.id,
                  revision: run.revision,
                  check,
                  verdict,
                })
              }
            >
              {verdict === 'unknown' ? 'Clear' : verdict}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Editor({
  data,
  project,
  send,
}: {
  data: Snapshot;
  project: string;
  send: Send;
}) {
  const [kind, setKind] = useState('overlay');
  const [key, setKey] = useState('');
  const [draft, setDraft] = useState('');
  const current = data.projects.find((p) => p.id === project);
  const skills = data.skills.filter(
    (s) => s.enabled && (!s.boards.length || s.boards.includes(project))
  );
  const repos = data.repos.filter((r) => r.project === project);
  const repo = repos.find((r) => r.id === key);
  const target = kind === 'prompt' ? 'Captain' : key;
  const base =
    kind === 'prompt'
      ? current?.prompt
      : kind === 'overlay'
        ? skills.find((s) => s.target === key)?.base
        : kind === 'skill'
          ? ''
          : (repo?.[kind as 'setup' | 'cleanup' | 'dev'] ?? '');
  if (!current)
    return <p className={box}>Select a project to propose a change.</p>;
  return (
    <form
      className={box}
      onSubmit={(e) => {
        e.preventDefault();
        send({
          action: 'propose',
          project,
          kind,
          target,
          base,
          content: draft,
        });
      }}
    >
      <div className="flex flex-wrap gap-2 items-center">
        <strong>New proposal</strong>
        <select
          className={input}
          aria-label="Change type"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value);
            setKey('');
            setDraft('');
          }}
        >
          {Object.entries({
            overlay: 'Skill overlay',
            skill: 'Learned skill',
            prompt: 'Captain prompt',
            setup: 'Setup script',
            cleanup: 'Cleanup script',
            dev: 'Dev server script',
          }).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        {kind === 'skill' ? (
          <input
            className={input}
            placeholder="learned-skill-name"
            required
            pattern="learned-[a-zA-Z0-9_\-]+"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        ) : (
          kind !== 'prompt' && (
            <select
              className={input}
              aria-label="Target"
              required
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                setDraft('');
              }}
            >
              <option value="">Choose target</option>
              {kind === 'overlay'
                ? skills.map((s) => <option key={s.target}>{s.target}</option>)
                : repos.map((r) => (
                    <option value={r.id} key={r.id}>
                      {r.name}
                    </option>
                  ))}
            </select>
          )
        )}
      </div>
      {kind === 'overlay' ? (
        <p>Only add project guidance. The installed skill remains unchanged.</p>
      ) : kind === 'skill' ? (
        <p>
          Available to supported project agents. Check existing extensions
          first.
        </p>
      ) : (
        <>
          <p>
            {kind === 'prompt'
              ? 'Project prompt'
              : 'Repository-wide script · affects all projects using this repository'}
          </p>
          <pre className="whitespace-pre-wrap break-all text-low">
            {base || 'Empty'}
          </pre>
          {base && (
            <button
              className={button}
              type="button"
              onClick={() => setDraft(base)}
            >
              Copy current text
            </button>
          )}
        </>
      )}
      <textarea
        required
        className={input + ' w-full font-ibm-plex-mono'}
        rows={5}
        value={draft}
        placeholder="Proposed instructions"
        onChange={(e) => setDraft(e.target.value)}
      />
      <button
        className={primary}
        disabled={
          !target || base === undefined || !draft.trim() || draft === base
        }
      >
        Send to Inbox
      </button>
    </form>
  );
}
function SourceSkill({ target }: { target: string }) {
  const [open, setOpen] = useState(false);
  const [plugin, name] = target.split('/');
  const source = useQuery({
    queryKey: ['installedSkill', target],
    queryFn: () => pluginsApi.getSkillContent(plugin, name),
    enabled: open,
    staleTime: 0,
  });
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-low">
        Original skill · Extensions · read-only
      </summary>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all">
        {source.error?.message || source.data?.content || 'Loading…'}
      </pre>
    </details>
  );
}
function Review({
  item,
  data,
  send,
}: {
  item: Proposal;
  data: Snapshot;
  send: Send;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const skill = data.skills.find((s) => s.target === item.target);
  const blocked =
    item.kind === 'overlay' && (!skill?.enabled || skill.base !== item.base);
  const repo = data.repos.find((r) => r.id === item.target);
  const decide = (to: string) =>
    send({
      action: 'decide',
      id: item.id,
      from: item.state,
      to,
      edit: item.state === 'pending' && to === 'active' ? draft : null,
    });
  const source = data.automation.refinements?.find((r) => r.child === item.id);
  const result = data.automation.refinements?.find((r) => r.parent === item.id);
  const evaluation = data.automation.results.find((r) => r.id === item.id);
  const managed = ['skill', 'overlay'].includes(item.kind);
  return (
    <section className={box}>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-brand">{item.kind}</span>
        <strong>{repo?.name || item.target}</strong>
        <span className={muted}>
          {data.projects.find((p) => p.id === item.project)?.name} ·{' '}
          {item.state} · {item.time}
        </span>
      </div>
      {evaluation ? (
        <p className="text-brand">
          Full-auto ·{' '}
          {evaluation.reason || evaluation.last || 'Awaiting eligible replays'}{' '}
          · {evaluation.samples}/5 scored · {evaluation.wins} test wins
        </p>
      ) : (
        item.state === 'pending' && (
          <p className={muted}>Owner review required</p>
        )
      )}
      {source && (
        <p>
          Revision {source.depth} of 2 · {source.strategy} · Previous result ·{' '}
          {source.diagnosis}
        </p>
      )}
      {result && (
        <p className={muted}>
          {result.child
            ? 'Created revision ' + result.depth
            : 'No further revision'}{' '}
          · {result.diagnosis}
        </p>
      )}
      {item.basis && (
        <p>
          Repeated {item.basis} failures ·{' '}
          {Array.from(
            new Set(
              data.runs
                .filter(
                  (r) =>
                    r.project === item.project &&
                    r.check === item.basis &&
                    r.verdict === 'fail'
                )
                .map((r) => r.card)
            )
          ).join(', ')}
        </p>
      )}
      {blocked && (
        <p className="text-error">
          Paused · Installed skill disabled, changed or unavailable. Review a
          new proposal.
        </p>
      )}
      {repo && (
        <p>
          Repository-wide change. The next configured lifecycle event may run
          this script.
        </p>
      )}
      {item.kind === 'overlay' ? (
        <SourceSkill target={item.target} />
      ) : (
        item.base && (
          <pre className="whitespace-pre-wrap break-all text-error bg-secondary p-2">
            − {item.base}
          </pre>
        )
      )}
      <pre className="whitespace-pre-wrap break-all bg-secondary text-success p-2">
        + {item.content}
      </pre>
      {draft !== null && item.state === 'pending' && (
        <textarea
          aria-label="Edited proposal"
          rows={6}
          className={input + ' w-full font-ibm-plex-mono'}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      )}
      <div className="flex flex-wrap gap-2">
        {item.state === 'pending' ? (
          <>
            <button
              className={primary}
              disabled={blocked || (draft !== null && !draft.trim())}
              onClick={() => decide('active')}
            >
              {draft === null ? 'Approve & save' : 'Save edit & approve'}
            </button>
            <button
              className={button}
              onClick={() => setDraft(draft === null ? item.content : null)}
            >
              {draft === null ? 'Edit' : 'Discard edit'}
            </button>
            <button className={button} onClick={() => decide('rejected')}>
              Reject
            </button>
          </>
        ) : (
          ['active', 'disabled'].includes(item.state) && (
            <>
              {managed && (
                <button
                  className={button}
                  disabled={blocked && item.state === 'disabled'}
                  onClick={() =>
                    decide(item.state === 'active' ? 'disabled' : 'active')
                  }
                >
                  {item.state === 'active' ? 'Disable' : 'Enable'}
                </button>
              )}
              <button className={button} onClick={() => decide('reverted')}>
                Roll back
              </button>
            </>
          )
        )}
      </div>
    </section>
  );
}
export function HiveMind() {
  const client = useQueryClient();
  const query = useQuery({
    ...hiveQuery,
    refetchInterval: (q) =>
      q.state.data?.automation.settings.length ||
      q.state.data?.changes.some(
        (c) => c.job === 'queued' || c.job === 'running'
      )
        ? 4000
        : false,
  });
  const [tab, setTab] = useState('Inbox');
  const [scope, setScope] = useState('');
  const [editing, setEditing] = useState(false);
  const mutation = useMutation({
    mutationFn: (action: object) => request<boolean>(action),
    onSuccess: async (_, body) => {
      await client.invalidateQueries({ queryKey: hiveQuery.queryKey });
      if ('action' in body && body.action === 'propose') {
        setEditing(false);
        setTab('Inbox');
      }
    },
  });
  const send = mutation.mutate;
  const data = query.data;
  if (!data)
    return (
      <div className="p-double">
        {query.error?.message || 'Loading HiveMind…'}{' '}
        {query.error && (
          <button onClick={() => void query.refetch()}>Retry</button>
        )}
      </div>
    );
  const project = data.projects.find((p) => p.id === scope);
  const full = data.automation.settings.some((s) => s.project === scope);
  const match = (x: { project: string }) => !scope || scope === x.project;
  const runs = data.runs.filter(match);
  const changes = data.changes.filter(match);
  const pending = changes.filter((c) => c.state === 'pending');
  const items = changes.filter((c) =>
    tab === 'Inbox'
      ? c.state === 'pending'
      : tab === 'Skills'
        ? ['skill', 'overlay'].includes(c.kind)
        : tab === 'Prompts'
          ? c.kind === 'prompt'
          : tab === 'Commands'
            ? ['dev', 'setup', 'cleanup'].includes(c.kind)
            : tab === 'History & Rollback' && c.state !== 'pending'
  );
  const notes = data.notes.filter(match);
  const skills = data.skills.filter(
    (s) => !scope || !s.boards.length || s.boards.includes(scope)
  );
  const scores = performanceBy(
    runs,
    tab === 'Benchmarks' ? 'check' : 'executor'
  );
  return (
    <main className="flex-1 overflow-auto bg-primary text-base text-normal">
      <header className="border-b border-border bg-secondary p-base space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <BrainIcon className="text-brand" size={19} />
          <h1 className="text-lg font-medium text-high">HiveMind</h1>
          <span className={muted}>
            {full
              ? 'Full-auto'
              : project
                ? 'Semi-automatic'
                : 'Project settings'}
          </span>
          <select
            className={input + ' ml-auto'}
            aria-label="Project scope"
            value={scope}
            onChange={(e) => {
              setScope(e.target.value);
              setEditing(false);
            }}
          >
            <option value="">All projects</option>
            <option value="global">Global extensions</option>
            {data.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            aria-label="Refresh"
            className={button}
            onClick={() => void query.refetch()}
          >
            <ArrowClockwiseIcon size={14} />
          </button>
          <button className={primary} onClick={() => setEditing(!editing)}>
            {editing ? 'Close draft' : '+ Proposal'}
          </button>
        </div>
        <nav className="flex gap-1 flex-wrap">
          {tabs.map((x) => (
            <button
              key={x}
              onClick={() => setTab(x)}
              className={
                'px-2 py-1.5 border-b-2 ' +
                (tab === x
                  ? 'text-brand border-brand'
                  : 'text-low border-transparent hover:text-high')
              }
            >
              {x}
              {x === 'Inbox' && ' ' + pending.length}
            </button>
          ))}
        </nav>
      </header>
      <fieldset
        disabled={mutation.isPending}
        className="max-w-5xl mx-auto p-base space-y-3 min-w-0"
      >
        {project ? (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={project.enabled}
              onChange={(e) =>
                send({
                  action: 'learning',
                  project: scope,
                  enabled: e.target.checked,
                })
              }
            />
            Record new card runs for {project.name}
          </label>
        ) : (
          <p className={muted}>
            Select a project to enable local learning or propose changes.
          </p>
        )}
        {project?.enabled && (
          <label className="flex gap-2 items-center">
            <input
              type="checkbox"
              disabled={!data.canShare && !project.sharing}
              checked={project.sharing}
              onChange={(e) =>
                send({
                  action: 'sharing',
                  project: scope,
                  enabled: e.target.checked,
                })
              }
            />
            Share verified outcomes for single-request Auto runs ·{' '}
            {data.canShare
              ? 'Uses the configured HiveRouter API key'
              : 'Set HIVEDECK_ROUTER_API_KEY to connect'}
          </label>
        )}
        {(mutation.error || query.error) && (
          <p role="alert" className="text-error">
            {mutation.error?.message || query.error?.message}
          </p>
        )}
        {editing && (
          <Editor key={scope} data={data} project={scope} send={send} />
        )}
        {tab === 'Overview' && project?.enabled && (
          <FullAuto key={scope} send={send} data={data} project={scope} />
        )}
        {tab === 'Overview' && (
          <section className={box}>
            <h2>Local learning</h2>
            <p>
              {runs.length} runs · {pending.length} pending proposals ·{' '}
              {notes.filter((n) => n.content).length} active facts
            </p>
            <p>
              Report test results under Experiences. Two independent passing
              cards can add a project fact. A contrary result withdraws it.
            </p>
          </section>
        )}
        {tab === 'Experiences' && (
          <>
            <p>
              Latest 500 captured runs across all projects. Report only checks
              you verified. A completed process alone has no verdict.
            </p>
            {runs.map((r) => (
              <Evidence
                key={r.id}
                run={r}
                send={send}
                enabled={
                  !!data.projects.find((p) => p.id === r.project)?.enabled
                }
              />
            ))}
            {!runs.length && <p>No captured runs yet.</p>}
          </>
        )}
        {tab === 'Memories' && (
          <>
            {notes.map((n) => (
              <section key={n.project + n.check} className={box}>
                <b>
                  {n.check} ·{' '}
                  {data.projects.find((p) => p.id === n.project)?.name}
                </b>
                <p>{n.content || 'Withdrawn'}</p>
                {n.content && (
                  <button
                    className={button}
                    onClick={() =>
                      send({
                        action: 'revoke',
                        project: n.project,
                        check: n.check,
                      })
                    }
                  >
                    Revoke
                  </button>
                )}
              </section>
            ))}
            {!notes.length && <p>No verified facts yet.</p>}
          </>
        )}
        {tab === 'Skills' && (
          <>
            <h2>Installed · Extensions</h2>
            {skills.map((s) => (
              <div key={s.target} className={box}>
                <SourceSkill target={s.target} />
                <b>{s.target}</b> · {s.version} ·{' '}
                {s.enabled ? 'Enabled' : 'Disabled'}
                <p className={muted}>
                  {s.roles.join(', ')} · {s.clis.join(', ') || 'Supported CLIs'}
                </p>
              </div>
            ))}
            {!skills.length && <p>No installed skills in this scope.</p>}
            <h2>Project overlays and learned skills</h2>
          </>
        )}
        {tab === 'Benchmarks' && data.replay && (
          <Replay
            key={scope}
            project={scope}
            data={data}
            send={send}
            busy={mutation.isPending}
          />
        )}
        {tab === 'Benchmarks' && (
          <>
            <section className={box}>
              <h2 className="font-medium text-high">
                Isolated A/B · Python expressions
              </h2>
              <p className={muted}>
                A uses current guidance. B uses the saved proposal. Three tasks
                run in alternating order with offline Docker grading. Review
                results before approval.
              </p>
              {data.benchmarkModel ? (
                <p>
                  Six requests using {data.benchmarkModel}. Current and proposed
                  instructions are sent to the provider. Charges may apply.
                </p>
              ) : (
                <p>
                  Set HIVEDECK_BENCHMARK_MODEL and install the pinned Docker
                  image to enable trials.
                </p>
              )}
              {project?.enabled && (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={!!project.benchmarkRoute}
                    disabled={!project.benchmarkRoute && !data.benchmarkModel}
                    onChange={(e) =>
                      send({
                        action: 'auto_benchmark',
                        project: project.id,
                        route: e.target.checked ? data.benchmarkModel : null,
                      })
                    }
                  />
                  Automatically benchmark future prompts, skills and overlays in{' '}
                  {project.name}
                </label>
              )}
              {project?.benchmarkRoute &&
                project.benchmarkRoute !== data.benchmarkModel && (
                  <p>
                    Paused. Turn off and re-enable to use the current model.
                  </p>
                )}
              {pending
                .filter((c) => ['prompt', 'skill', 'overlay'].includes(c.kind))
                .map((c) => (
                  <div key={c.id} className="flex gap-3 items-center">
                    <span>
                      {data.projects.find((p) => p.id === c.project)?.name} ·{' '}
                      {c.target}
                    </span>
                    <button
                      className={button}
                      disabled={!data.benchmarkModel || c.job === 'running'}
                      onClick={() => send({ action: 'benchmark', id: c.id })}
                    >
                      {c.job === 'running'
                        ? 'Running…'
                        : c.job === 'queued'
                          ? 'Queued · Run now'
                          : c.job === 'failed'
                            ? 'Failed · Retry'
                            : 'Run A/B'}
                    </button>
                  </div>
                ))}
              {!pending.some((c) =>
                ['prompt', 'skill', 'overlay'].includes(c.kind)
              ) && <p>No pending prompts, skills or overlays.</p>}
              {mutation.isPending && (
                <p role="status">Running paired trials…</p>
              )}
            </section>
            {data.benchmarks?.map((b) => {
              const change = changes.find((c) => c.id === b.change);
              if (!change) return null;
              return (
                <section key={b.change + b.time} className={box}>
                  <h3 className="font-medium text-high">
                    {change.target} · {summarize(b.trials)}
                  </h3>
                  <p className={muted}>
                    {b.model} · {b.time} UTC · {b.suite}
                  </p>
                  <table className="w-full text-left">
                    <thead>
                      <tr>
                        <th>Test</th>
                        <th>A · Current</th>
                        <th>B · Proposed</th>
                      </tr>
                    </thead>
                    <tbody>
                      {b.trials
                        .filter((t) => t.arm === 'A')
                        .map((t) => (
                          <tr key={t.task}>
                            <td>{t.task}</td>
                            {[
                              t,
                              b.trials.find(
                                (r) => r.task === t.task && r.arm === 'B'
                              ),
                            ].map((r, i) => (
                              <td key={i}>
                                {r
                                  ? (r.passed ? 'Pass' : 'Fail') +
                                    ' · ' +
                                    r.ms +
                                    ' ms'
                                  : '—'}
                              </td>
                            ))}
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </section>
              );
            })}
          </>
        )}
        {['Agent Performance', 'Benchmarks'].includes(tab) && (
          <section className={box}>
            <h2>
              Latest verified result per card ·{' '}
              {tab === 'Benchmarks' ? 'test command' : 'executor'}
            </h2>
            {scores.map((s) => (
              <p key={s.name}>
                {s.name} · {s.passed}/{s.total} passed
              </p>
            ))}
            {!scores.length && <p>No verified results yet.</p>}
          </section>
        )}
        {tab === 'History & Rollback' &&
          data.history.map((h, i) => {
            const c = changes.find((x) => x.id === h.id);
            return c ? (
              <p key={i} className={muted}>
                {h.time} · {c.target} · {h.state}
              </p>
            ) : null;
          })}
        {items.map((c) => (
          <Review key={c.id} data={data} item={c} send={send} />
        ))}
        {!items.length &&
          ['Inbox', 'Prompts', 'Commands', 'History & Rollback'].includes(
            tab
          ) && <p className={box}>No changes in this scope.</p>}
      </fieldset>
    </main>
  );
}
