import { resultState } from './results';
import { useMind } from './useMind';
import { pluginsApi } from '@/shared/dialogs/settings/settings/plugins/pluginsApi';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { summarize, type Run, type Proposal, type Snapshot } from './model';
const box = 'hm-card hm-stack';
const button =
  'rounded border border-border bg-secondary px-3 py-1.5 hover:text-high hover:border-brand disabled:opacity-50';
const primary = 'hm-primary px-3 py-1.5 font-medium disabled:opacity-50';
const input =
  'rounded border border-border bg-secondary text-normal p-2 max-w-full';
const muted = 'text-low text-base';
type Send = (body: object) => void;
export function Evidence({
  run,
  checks,
  send,
  enabled,
}: {
  run: Run;
  checks: string[];
  send: Send;
  enabled: boolean;
}) {
  const tr = useMind();
  const [check, setCheck] = useState(run.check || '');
  return (
    <div className={box}>
      <div className="flex items-center gap-2 flex-wrap">
        <code title={run.id}>{run.id.slice(0, 8)}</code>
        <span>{run.executor}</span>
        <span className={muted}>
          {tr.time(run.time)} {tr('Process')} {tr.status(run.status)}
        </span>
        <span className="ml-auto font-ibm-plex-mono">
          {run.check && run.check + ' · '}
          {tr.status(resultState(run))}{' '}
          {run.revision > 0 &&
            ' · ' +
              (run.evidence === 'test' ? tr('Crew verification') : tr('Owner'))}
        </span>
      </div>
      {run.observation && (
        <div className="hm-stack">
          <small>
            {run.inheritedReport
              ? tr('Observation only')
              : tr('Crew verification')}
          </small>
          {run.observation.checks.map((c, index) => (
            <div key={index + c.directory + c.command} className="hm-row">
              <code>
                {c.directory && c.directory + ' · '}
                {c.command}
              </code>
              <b>{tr.status(c.state)}</b>
            </div>
          ))}
          {run.observation.reason && <p>{tr(run.observation.reason)}</p>}
          <details>
            <summary>{tr('Revision')}</summary>
            {run.observation.revision.map((v) => (
              <code className="block break-all" key={v}>
                {v}
              </code>
            ))}
          </details>
        </div>
      )}
      {enabled && (
        <details>
          <summary>{tr('Manual correction')}</summary>
          <div className="flex flex-wrap items-center gap-2">
            {tr('Report verified test')}
            <select
              aria-label={tr('Test command')}
              className={input}
              value={check}
              onChange={(e) => setCheck(e.target.value)}
            >
              <option value="" disabled>
                {tr('Test command')}
              </option>
              {checks.map((x) => (
                <option key={x} value={x}>
                  {x === 'Crew verification' ? tr(x) : x}
                </option>
              ))}
            </select>
            {['pass', 'fail', 'unknown'].map((verdict) => (
              <button
                disabled={!check}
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
                {verdict === 'unknown' ? tr('Clear') : tr.status(verdict)}
              </button>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

export function Editor({
  data,
  project,
  send,
}: {
  data: Snapshot;
  project: string;
  send: Send;
}) {
  const tr = useMind();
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
    return <p className={box}>{tr('Select a project to propose a change.')}</p>;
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
        <strong>{tr('New proposal')}</strong>
        <select
          className={input}
          aria-label={tr('Change type')}
          value={kind}
          onChange={(e) => {
            setKind(e.target.value);
            setKey('');
            setDraft('');
          }}
        >
          {Object.entries({
            overlay: tr('Skill overlay'),
            skill: tr('Learned skill'),
            prompt: tr('Captain prompt'),
            setup: tr('Setup script'),
            cleanup: tr('Cleanup script'),
            dev: tr('Dev server script'),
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
              aria-label={tr('Target')}
              required
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                setDraft('');
              }}
            >
              <option value="">{tr('Choose target')}</option>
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
        <p>
          {tr(
            'Only add project guidance. The installed skill remains unchanged.'
          )}
        </p>
      ) : kind === 'skill' ? (
        <p>
          {tr(
            'Available to supported project agents. Check existing extensions first.'
          )}
        </p>
      ) : (
        <>
          <p>
            {kind === 'prompt'
              ? tr('Project prompt')
              : tr(
                  'Repository-wide script · affects all projects using this repository'
                )}
          </p>
          <pre className="whitespace-pre-wrap break-all text-low">
            {base || tr('Empty')}
          </pre>
          {base && (
            <button
              className={button}
              type="button"
              onClick={() => setDraft(base)}
            >
              {tr('Copy current text')}
            </button>
          )}
        </>
      )}
      <textarea
        required
        className={input + ' w-full font-ibm-plex-mono'}
        rows={5}
        value={draft}
        placeholder={tr('Proposed instructions')}
        onChange={(e) => setDraft(e.target.value)}
      />
      <button
        className={primary}
        disabled={
          !target || base === undefined || !draft.trim() || draft === base
        }
      >
        {tr('Send to Inbox')}
      </button>
    </form>
  );
}
export function SourceSkill({ target }: { target: string }) {
  const tr = useMind();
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
        {tr('Original skill · Extensions · read-only')}
      </summary>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all">
        {source.error
          ? tr.error(source.error.message)
          : source.data?.content || tr('Loading…')}
      </pre>
    </details>
  );
}
export function Review({
  item,
  onTest,
  data,
  send,
}: {
  item: Proposal;
  onTest?: () => void;
  data: Snapshot;
  send: Send;
}) {
  const tr = useMind();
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
        <span className="hm-tag">{tr.status(item.kind)}</span>
        {item.state === 'pending' && (
          <span className={repo ? 'text-error' : 'text-low'}>
            {repo ? tr('Repository-wide') : tr('Project only')}
          </span>
        )}
        <strong>{repo?.name || item.target}</strong>
        <span className={muted}>
          {data.projects.find((p) => p.id === item.project)?.name} ·{' '}
          {item.state === 'pending' && evaluation?.last && !evaluation.reason
            ? tr('Automatic evaluation')
            : tr.status(item.state)}{' '}
          · {tr.time(item.time)}
        </span>
      </div>
      {evaluation ? (
        <p className="text-brand">
          {tr('Full-auto ·')}{' '}
          {tr.status(
            evaluation.reason || evaluation.last || 'Awaiting eligible replays'
          )}{' '}
          · {evaluation.samples}
          {tr('/5 scored ·')} {evaluation.wins} {tr('test wins')}
        </p>
      ) : (
        item.state === 'pending' && (
          <p className={muted}>{tr('Owner review required')}</p>
        )
      )}
      {source && (
        <p>
          {tr('Revision')} {source.depth} {tr('of 2 ·')}{' '}
          {tr.status(source.strategy ?? '')} {tr('· Previous result ·')}{' '}
          {tr.status(source.diagnosis)}
        </p>
      )}
      {result && (
        <p className={muted}>
          {result.child
            ? tr('Created revision') + ' ' + result.depth
            : tr('No further revision')}{' '}
          · {tr.status(result.diagnosis)}
        </p>
      )}
      {item.basis && (
        <p>
          {tr('Repeated')} {item.basis} {tr('failures ·')}{' '}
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
          {tr(
            'Paused · Installed skill disabled, changed or unavailable. Review a new proposal.'
          )}
        </p>
      )}
      {repo && (
        <p>
          {tr(
            'Repository-wide change. The next configured lifecycle event may run this script.'
          )}
        </p>
      )}
      {item.kind === 'prompt' && item.state === 'pending' && (
        <p>{tr('This affects future Captain sessions in this project.')}</p>
      )}
      <div className="hm-diff">
        <div>
          <h3>
            {tr(item.state === 'pending' ? 'Current' : 'Previous version')}
          </h3>
          {item.kind === 'overlay' ? (
            <>
              <SourceSkill target={item.target} />
              <p>
                {tr(
                  'Only add project guidance. The installed skill remains unchanged.'
                )}
              </p>
            </>
          ) : (
            <pre>{item.base || tr('Empty')}</pre>
          )}
        </div>
        <div>
          <h3>
            {tr(
              ['active', 'disabled', 'reverted'].includes(item.state)
                ? 'Applied version'
                : 'Proposed'
            )}
          </h3>
          <pre>{draft ?? item.content}</pre>
        </div>
      </div>
      {draft !== null && draft !== item.content && (
        <p className="text-brand">{tr('Edited text has not been tested.')}</p>
      )}
      {draft !== null && item.state === 'pending' && (
        <textarea
          aria-label={tr('Edited proposal')}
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
              onClick={() => {
                if (
                  (managed && !repo) ||
                  window.confirm(
                    tr('Apply the proposed change?') +
                      ' ' +
                      (repo?.name || item.target)
                  )
                )
                  decide('active');
              }}
            >
              {draft === null
                ? tr('Approve & save')
                : tr('Save edit & approve')}
            </button>
            <button
              className={button}
              onClick={() => setDraft(draft === null ? item.content : null)}
            >
              {draft === null ? tr('Edit') : tr('Discard edit')}
            </button>
            <button
              className={button}
              onClick={() => {
                if (
                  window.confirm(
                    tr('Reject this proposal and stop automatic revisions?')
                  )
                )
                  decide('rejected');
              }}
            >
              {tr('Reject')}
            </button>
            {onTest && (
              <button
                className={button + ' ml-auto'}
                disabled={blocked || draft !== null}
                onClick={onTest}
              >
                {tr('Test first')}
              </button>
            )}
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
                  {item.state === 'active' ? tr('Disable') : tr('Enable')}
                </button>
              )}
              <button
                className={button}
                onClick={() => {
                  if (
                    window.confirm(
                      [
                        tr('Restore the previous version?'),
                        data.projects.find((p) => p.id === item.project)?.name,
                        repo?.name || item.target,
                        tr('Remove') + ' · ' + item.content.slice(0, 240),
                        !managed &&
                          tr('Restore') +
                            ' · ' +
                            (item.base.slice(0, 240) || tr('Empty')),
                      ]
                        .filter(Boolean)
                        .join('\n')
                    )
                  )
                    decide('reverted');
                }}
              >
                {tr('Roll back')}
              </button>
            </>
          )
        )}
      </div>
    </section>
  );
}

export function QuickTest({
  data,
  project,
  changes,
  pending,
  send,
  busy,
}: {
  data: Snapshot;
  project?: Snapshot['projects'][number];
  changes: Proposal[];
  pending: Proposal[];
  send: Send;
  busy: boolean;
}) {
  const tr = useMind();
  return (
    <>
      <section className={box}>
        <h2 className="font-medium text-high">
          {tr('Isolated A/B · Python expressions')}
        </h2>
        <p className={muted}>
          {tr(
            'A uses current guidance. B uses the saved proposal. Three tasks run in alternating order with offline Docker grading. Review results before approval.'
          )}
        </p>
        {data.benchmarkModel ? (
          <p>
            {tr('Six requests using')} {data.benchmarkModel}
            {tr(
              '. Current and proposed instructions are sent to the provider. Charges may apply.'
            )}
          </p>
        ) : (
          <p>
            {tr(
              'Set HIVEDECK_BENCHMARK_MODEL and install the pinned Docker image to enable trials.'
            )}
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
            {tr(
              'Automatically benchmark future prompts, skills and overlays in'
            )}{' '}
            {project.name}
          </label>
        )}
        {project?.benchmarkRoute &&
          project.benchmarkRoute !== data.benchmarkModel && (
            <p>
              {tr('Paused. Turn off and re-enable to use the current model.')}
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
                  ? tr('Running…')
                  : c.job === 'queued'
                    ? tr('Queued · Run now')
                    : c.job === 'failed'
                      ? tr('Failed · Retry')
                      : tr('Run A/B')}
              </button>
            </div>
          ))}
        {!pending.some((c) =>
          ['prompt', 'skill', 'overlay'].includes(c.kind)
        ) && <p>{tr('No pending prompts, skills or overlays.')}</p>}
        {busy && <p role="status">{tr('Running paired trials…')}</p>}
      </section>
      {data.benchmarks?.map((b) => {
        const change = changes.find((c) => c.id === b.change);
        if (!change) return null;
        return (
          <section key={b.change + b.time} className={box}>
            <h3 className="font-medium text-high">
              {change.target} · {tr(summarize(b.trials))}
            </h3>
            <p className={muted}>
              {b.model} · {tr.time(b.time)} · {b.suite}
            </p>
            <table className="w-full text-left">
              <thead>
                <tr>
                  <th>{tr('Test')}</th>
                  <th>{tr('A · Current')}</th>
                  <th>{tr('B · Proposed')}</th>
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
                            ? (r.passed ? tr('Pass') : tr('Fail')) +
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
  );
}
